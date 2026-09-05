"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createGoodsReceipt, updateGoodsReceipt, getOpenDeclarationsForSupplierAction, createDeclaration } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { fmtDate, money, fmtDateInput } from "@/lib/format";
import SupplierSelect from "./SupplierSelect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
type DeclarationOption = { id: string; declarationNumber: string; date: Date; reference: string; currency: string; totalAmount: number; paid: number; outstanding: number };
const NEW_DECLARATION = "__new__";
// productName only ever drives ProductQuickEntry's own display/search text — it's never sent
// to the server. This form (unlike Purchases/Dispatch/Settlement/Daily Reports) requires a real
// registered product: it drives an actual StockReceipt, so productId must resolve to a real
// Product before the row counts as valid (see validLines below) — free text is never accepted.
// declarationId lives PER LINE, never once for the whole form — one Goods Received transaction
// can mix products under different declarations (or none) in the same save.
type Line = { productId: string; productName: string; quantity: string; declarationId: string };
type EditingReceipt = {
  id: string; supplierId: string; branchId: string; date: string; note: string; attachment: string | null;
  lines: { productId: string; productName: string; quantity: number; declarationId?: string | null }[];
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", productName: "", quantity: "", declarationId: "" };

export default function RecordGoodsReceivedForm({
  suppliers, branches, products, receipt, trigger, canCreateProduct = false,
}: {
  suppliers: Supplier[]; branches: Branch[]; products: ProductOption[]; receipt?: EditingReceipt; trigger?: React.ReactNode;
  canCreateProduct?: boolean;
}) {
  const router = useRouter();
  const editing = !!receipt;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(receipt?.supplierId ?? "");
  const [branchId, setBranchId] = useState(receipt?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(receipt?.date ?? today());
  const [note, setNote] = useState(receipt?.note ?? "");
  const [attachment, setAttachment] = useState(receipt?.attachment ?? "");
  const [lines, setLines] = useState<Line[]>(
    receipt?.lines.length
      ? receipt.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), declarationId: l.declarationId ?? "" }))
      : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);
  // The supplier's own open declarations — never forced (Part 5's own rule: "Do not
  // automatically force a Declaration"), shared by every line's own picker since all lines in
  // one Goods Received share the same supplier. Keyed by supplierId (mirrors
  // RecordBranchPaymentForm's balanceData pattern) so a stale fetch for a previously-selected
  // supplier is never mistaken for the current one — `null` means "not loaded yet", not "zero".
  const [declarationsData, setDeclarationsData] = useState<{ supplierId: string; rows: DeclarationOption[] } | null>(null);
  // Which line (by index) currently has the inline "Create New Declaration" panel open, if any —
  // only one at a time, shared fields below.
  const [creatingForLine, setCreatingForLine] = useState<number | null>(null);
  const [newDeclNumber, setNewDeclNumber] = useState("");
  const [newDeclDate, setNewDeclDate] = useState(today());
  const [newDeclCurrency, setNewDeclCurrency] = useState("USD");
  const [newDeclTotal, setNewDeclTotal] = useState("");
  const [newDeclNotes, setNewDeclNotes] = useState("");
  const [creatingDecl, setCreatingDecl] = useState(false);

  useEffect(() => {
    if (!open || !supplierId) return;
    let cancelled = false;
    getOpenDeclarationsForSupplierAction(supplierId)
      .then((rows) => { if (!cancelled) setDeclarationsData({ supplierId, rows }); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, supplierId]);

  const declarations = declarationsData?.supplierId === supplierId ? declarationsData.rows : null;
  const declarationsLoading = open && !!supplierId && declarations === null;

  function reset() {
    setSupplierId(""); setBranchId(branches[0]?.id ?? ""); setDate(today()); setNote(""); setAttachment(""); setLines([{ ...EMPTY_LINE }]);
    setCreatingForLine(null);
  }

  function resetNewDeclFields() {
    setNewDeclNumber(""); setNewDeclDate(today()); setNewDeclCurrency("USD"); setNewDeclTotal(""); setNewDeclNotes("");
  }

  // Clearing every line's stale declaration link only happens the moment the user actively
  // picks a DIFFERENT supplier — never as a reactive effect — so an existing receipt's original
  // links are never silently wiped out just because a fetch hasn't resolved yet.
  function onSupplierChange(id: string) {
    if (id !== supplierId) {
      setLines((p) => p.map((l) => ({ ...l, declarationId: "" })));
      setCreatingForLine(null);
    }
    setSupplierId(id);
  }

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  function onLineDeclarationChange(i: number, value: string) {
    if (value === NEW_DECLARATION) { resetNewDeclFields(); setCreatingForLine(i); return; }
    setCreatingForLine(null);
    updateLine(i, { declarationId: value });
  }

  async function createDeclarationForLine(i: number) {
    setError(null);
    if (!newDeclNumber.trim()) { setError("Enter a declaration number."); return; }
    if (parseNum(newDeclTotal) <= 0) { setError("Total declaration amount must be greater than zero."); return; }
    setCreatingDecl(true);
    try {
      const res = await createDeclaration({
        declarationNumber: newDeclNumber.trim(), supplierId, date: newDeclDate, reference: "",
        currency: newDeclCurrency, totalAmount: parseNum(newDeclTotal), notes: newDeclNotes,
      });
      if (!res.ok || !res.id) { setError(res.error ?? "Could not create the declaration."); return; }
      const created: DeclarationOption = {
        id: res.id, declarationNumber: newDeclNumber.trim(), date: new Date(newDeclDate + "T00:00:00"),
        reference: "", currency: newDeclCurrency, totalAmount: parseNum(newDeclTotal), paid: 0, outstanding: parseNum(newDeclTotal),
      };
      setDeclarationsData((d) => ({ supplierId, rows: [created, ...(d?.supplierId === supplierId ? d.rows : [])] }));
      updateLine(i, { declarationId: created.id });
      setCreatingForLine(null);
      toast("Declaration created", created.declarationNumber);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      setError("Something went wrong creating the declaration. Please try again.");
    } finally {
      setCreatingDecl(false);
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Invalid file", "Please choose an image file", "err"); return; }
    const dataUrl = await resizeToDataUrl(file);
    setAttachment(dataUrl);
  }

  async function save() {
    setError(null);
    if (creatingForLine !== null) { setError("Finish or cancel the declaration you're creating before saving."); return; }
    const startedLines = lines.filter((l) => l.productName.trim() || l.quantity.trim());
    const unresolved = startedLines.some((l) => !l.productId);
    if (unresolved) { setError("Select or create a matching product for every row — free text alone isn't enough here, since this updates real inventory."); return; }
    const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
    if (!supplierId || !branchId || validLines.length === 0) { setError("Supplier, branch and at least one product/quantity are required."); return; }
    setSaving(true);
    try {
      const input = {
        supplierId, branchId, date, note, attachment: attachment || undefined,
        lines: validLines.map((l) => ({ productId: l.productId, quantity: parseNum(l.quantity), declarationId: l.declarationId || null })),
      };
      const res = editing ? await updateGoodsReceipt({ ...input, id: receipt.id }) : await createGoodsReceipt(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Goods receipt updated" : "Goods received recorded", "Inventory updated");
        router.refresh();
      } else setError(res.error ?? "Could not record goods received.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Record goods received</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal-head"><Icon name="inventory" size={20} stroke={2} /><h3>{editing ? "Edit Goods Received" : "Record Goods Received"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Supplier</label>
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={onSupplierChange} />
                </div>
                <div className="fg"><label className="field-label">Branch</label>
                  <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              <label className="field-label">Goods, quantity &amp; declaration</label>
              <div style={{ marginTop: 4 }}>
                {lines.map((l, i) => {
                  const sel = declarations?.find((d) => d.id === l.declarationId) ?? null;
                  return (
                    <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)" }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 100px 30px", gap: 8, alignItems: "center" }}>
                        <ProductQuickEntry
                          products={productList}
                          value={{ productId: l.productId || null, productName: l.productName }}
                          onChange={(v) => updateLine(i, { productId: v.productId ?? "", productName: v.productName })}
                          onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                          canCreateProduct={canCreateProduct}
                          requireSelection
                        />
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} />
                        <button type="button" className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                      </div>

                      {supplierId && (
                        <div style={{ marginTop: 8 }}>
                          {declarationsLoading ? (
                            <div style={{ fontSize: 12, color: "var(--muted)" }}>Checking for open declarations…</div>
                          ) : (
                            <select className="field" value={creatingForLine === i ? NEW_DECLARATION : l.declarationId} onChange={(e) => onLineDeclarationChange(i, e.target.value)}>
                              <option value="">No Declaration</option>
                              {(declarations ?? []).map((d) => (
                                <option key={d.id} value={d.id}>{d.declarationNumber} · {fmtDate(d.date)} · Outstanding {money(d.outstanding, d.currency as "CDF" | "USD")}</option>
                              ))}
                              <option value={NEW_DECLARATION}>+ Create New Declaration…</option>
                            </select>
                          )}

                          {sel && creatingForLine !== i && (
                            <div className="review-block" style={{ marginTop: 8 }}>
                              <div className="review-line"><span className="rl">Declaration #</span><span className="rv">{sel.declarationNumber}</span></div>
                              <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(sel.date)}</span></div>
                              <div className="review-line"><span className="rl">Total</span><span className="rv num">{money(sel.totalAmount, sel.currency as "CDF" | "USD")}</span></div>
                              <div className="review-line"><span className="rl">Paid</span><span className="rv num">{money(sel.paid, sel.currency as "CDF" | "USD")}</span></div>
                              <div className="review-line"><span className="rl">Outstanding</span><span className="rv num" style={{ fontWeight: 700 }}>{money(sel.outstanding, sel.currency as "CDF" | "USD")}</span></div>
                            </div>
                          )}

                          {creatingForLine === i && (
                            <div className="card" style={{ padding: 10, marginTop: 8 }}>
                              <div className="field-row">
                                <div className="fg"><label className="field-label">Declaration Number</label>
                                  <input className="field" placeholder="e.g. DEC-2026-001" value={newDeclNumber} onChange={(e) => setNewDeclNumber(e.target.value)} /></div>
                                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                                  <input type="date" className="field num" value={newDeclDate} onChange={(e) => setNewDeclDate(e.target.value)} /></div>
                              </div>
                              <div className="field-row">
                                <div className="fg"><label className="field-label">Currency</label>
                                  <select className="field" value={newDeclCurrency} onChange={(e) => setNewDeclCurrency(e.target.value)}>
                                    <option value="USD">USD</option><option value="CDF">CDF</option>
                                  </select>
                                </div>
                                <div className="fg"><label className="field-label">Total Declaration Cost</label>
                                  <div className="cur-input"><span className="pre">{newDeclCurrency === "USD" ? "$" : "FC"}</span>
                                    <input className="num" inputMode="numeric" value={newDeclTotal} onChange={(e) => setNewDeclTotal(e.target.value)} placeholder="0" /></div>
                                </div>
                              </div>
                              <label className="field-label">Notes</label>
                              <textarea className="field" rows={2} value={newDeclNotes} onChange={(e) => setNewDeclNotes(e.target.value)} placeholder="Optional" />
                              <div className="notice" style={{ marginTop: 8 }}>
                                <Icon name="info" className="ico" size={16} />
                                <div>Creating this Declaration saves it immediately. If you cancel this Goods Received afterward, the Declaration stays saved and can still be used later.</div>
                              </div>
                              <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                                <button type="button" className="btn" onClick={() => setCreatingForLine(null)}>Cancel</button>
                                <div className="spacer" />
                                <button type="button" className="btn btn-primary" disabled={creatingDecl} onClick={() => createDeclarationForLine(i)}>{creatingDecl ? "Creating…" : "Create & link"}</button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>Delivery note / invoice image (optional)</label>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {attachment && <img src={attachment} alt="Attachment" style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />}
                <label className="btn" style={{ cursor: "pointer" }}>
                  <Icon name="camera" className="ico" size={15} />{attachment ? "Change image" : "Upload image"}
                  <input type="file" accept="image/*" hidden onChange={onFile} />
                </label>
              </div>

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record goods received"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
