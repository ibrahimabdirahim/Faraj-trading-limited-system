"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createGoodsReceipt, updateGoodsReceipt, getOpenDeclarationsForSupplierAction, createDeclaration } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { fmtDate, money } from "@/lib/format";
import SupplierSelect from "./SupplierSelect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
type DeclarationOption = { id: string; declarationNumber: string; date: Date; reference: string; currency: string; totalAmount: number; paid: number; outstanding: number };
// "none": no declaration involved, the default. "existing": link to one of the supplier's own
// open declarations, picked from a dropdown. "new": create a declaration inline, right here,
// and link this receipt to it the moment both save successfully.
type DeclarationMode = "none" | "existing" | "new";
// productName only ever drives ProductQuickEntry's own display/search text — it's never sent
// to the server. This form (unlike Purchases/Dispatch/Settlement/Daily Reports) requires a real
// registered product: it drives an actual StockReceipt, so productId must resolve to a real
// Product before the row counts as valid (see validLines below) — free text is never accepted.
type Line = { productId: string; productName: string; quantity: string };
type EditingReceipt = {
  id: string; supplierId: string; branchId: string; date: string; note: string; attachment: string | null;
  declarationId?: string | null;
  lines: { productId: string; productName: string; quantity: number }[];
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", productName: "", quantity: "" };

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
  const [declarationId, setDeclarationId] = useState(receipt?.declarationId ?? "");
  const [declarationMode, setDeclarationMode] = useState<DeclarationMode>(receipt?.declarationId ? "existing" : "none");
  // Never forced — purely "does this supplier happen to have an open Declaration?". Keyed by
  // supplierId (mirrors RecordBranchPaymentForm's balanceData pattern) so a stale fetch for a
  // previously-selected supplier is never mistaken for the current one — `null` means "not
  // loaded for this supplier yet", not "supplier has zero declarations".
  const [declarationsData, setDeclarationsData] = useState<{ supplierId: string; rows: DeclarationOption[] } | null>(null);
  // Inline "Create New Declaration" fields — only read when declarationMode === "new".
  const [newDeclNumber, setNewDeclNumber] = useState("");
  const [newDeclDate, setNewDeclDate] = useState(today());
  const [newDeclCurrency, setNewDeclCurrency] = useState("USD");
  const [newDeclTotal, setNewDeclTotal] = useState("");
  const [newDeclNotes, setNewDeclNotes] = useState("");
  const [lines, setLines] = useState<Line[]>(
    receipt?.lines.length ? receipt.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity) })) : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);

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
    setDeclarationId(""); setDeclarationMode("none");
    setNewDeclNumber(""); setNewDeclDate(today()); setNewDeclCurrency("USD"); setNewDeclTotal(""); setNewDeclNotes("");
  }

  // Clearing a stale declaration link only happens the moment the user actively picks a
  // DIFFERENT supplier — never as a reactive effect — so an existing receipt's original link
  // is never silently wiped out just because that declaration has since closed or its fetch
  // hasn't resolved yet.
  function onSupplierChange(id: string) {
    if (id !== supplierId) { setDeclarationId(""); setDeclarationMode("none"); }
    setSupplierId(id);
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
    const startedLines = lines.filter((l) => l.productName.trim() || l.quantity.trim());
    const unresolved = startedLines.some((l) => !l.productId);
    if (unresolved) { setError("Select or create a matching product for every row — free text alone isn't enough here, since this updates real inventory."); return; }
    const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
    if (!supplierId || !branchId || validLines.length === 0) { setError("Supplier, branch and at least one product/quantity are required."); return; }
    if (declarationMode === "existing" && !declarationId) { setError("Select a declaration, or switch to “No Declaration”."); return; }
    if (declarationMode === "new") {
      if (!newDeclNumber.trim()) { setError("Enter a declaration number."); return; }
      if (parseNum(newDeclTotal) <= 0) { setError("Total declaration amount must be greater than zero."); return; }
    }
    setSaving(true);
    try {
      // "Create New Declaration" happens first, as its own real Declaration record (visible on
      // the Declarations page afterward, open for future payments) — this Goods Received
      // transaction then links to it exactly like it would to any pre-existing declaration. If
      // this step succeeds but the Goods Received save below fails, the declaration is simply
      // left unlinked (a completely normal, valid state — same as one created from the
      // Declarations page directly), never a partial/corrupt record.
      let linkedDeclarationId: string | null = null;
      if (declarationMode === "existing") linkedDeclarationId = declarationId;
      else if (declarationMode === "new") {
        const declRes = await createDeclaration({
          declarationNumber: newDeclNumber.trim(), supplierId, date: newDeclDate, reference: "",
          currency: newDeclCurrency, totalAmount: parseNum(newDeclTotal), notes: newDeclNotes,
        });
        if (!declRes.ok || !declRes.id) { setError(declRes.error ?? "Could not create the declaration."); setSaving(false); return; }
        linkedDeclarationId = declRes.id;
      }

      const input = {
        supplierId, branchId, date, note, attachment: attachment || undefined,
        declarationId: linkedDeclarationId,
        lines: validLines.map((l) => ({ productId: l.productId, quantity: parseNum(l.quantity) })),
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
      if (isStaleActionError(err)) return reloadForStaleAction();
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
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Record goods received</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-head"><Icon name="inventory" size={20} stroke={2} /><h3>{editing ? "Edit Goods Received" : "Record Goods Received"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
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

              {supplierId && (
                <div style={{ margin: "0 0 16px" }}>
                  <label className="field-label">Declaration</label>
                  <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                    <button type="button" className={`btn ${declarationMode === "none" ? "btn-primary" : ""}`} style={{ flex: 1 }} onClick={() => setDeclarationMode("none")}>No Declaration</button>
                    <button type="button" className={`btn ${declarationMode === "existing" ? "btn-primary" : ""}`} style={{ flex: 1 }} onClick={() => setDeclarationMode("existing")}>Use Existing</button>
                    <button type="button" className={`btn ${declarationMode === "new" ? "btn-primary" : ""}`} style={{ flex: 1 }} onClick={() => setDeclarationMode("new")}>Create New</button>
                  </div>

                  {declarationMode === "none" && (
                    <div className="notice"><Icon name="info" className="ico" size={18} /><div>No Declaration linked. You can continue receiving goods without a Declaration.</div></div>
                  )}

                  {declarationMode === "existing" && (
                    declarationsLoading ? (
                      <div className="notice"><Icon name="info" className="ico" size={18} /><div>Checking for open declarations…</div></div>
                    ) : !declarations || declarations.length === 0 ? (
                      <div className="notice"><Icon name="info" className="ico" size={18} /><div>{supplierId ? "This supplier has no open declarations yet — create one instead." : "Select a supplier first."}</div></div>
                    ) : (
                      <div>
                        <select className="field" value={declarationId} onChange={(e) => setDeclarationId(e.target.value)}>
                          <option value="">Select a declaration…</option>
                          {declarations.map((d) => (
                            <option key={d.id} value={d.id}>{d.declarationNumber} · {fmtDate(d.date)} · Outstanding {money(d.outstanding, d.currency as "CDF" | "USD")}</option>
                          ))}
                        </select>
                        {(() => {
                          const sel = declarations.find((d) => d.id === declarationId);
                          if (!sel) return null;
                          const cur = sel.currency as "CDF" | "USD";
                          return (
                            <div className="review-block" style={{ marginTop: 8 }}>
                              <div className="review-line"><span className="rl">Declaration #</span><span className="rv">{sel.declarationNumber}</span></div>
                              <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(sel.date)}</span></div>
                              <div className="review-line"><span className="rl">Currency</span><span className="rv">{sel.currency}</span></div>
                              <div className="review-line"><span className="rl">Total</span><span className="rv num">{money(sel.totalAmount, cur)}</span></div>
                              <div className="review-line"><span className="rl">Paid</span><span className="rv num">{money(sel.paid, cur)}</span></div>
                              <div className="review-line"><span className="rl">Outstanding</span><span className="rv num" style={{ fontWeight: 700 }}>{money(sel.outstanding, cur)}</span></div>
                            </div>
                          );
                        })()}
                      </div>
                    )
                  )}

                  {declarationMode === "new" && (
                    <div>
                      <div className="field-row">
                        <div className="fg"><label className="field-label">Declaration Number</label>
                          <input className="field" placeholder="e.g. DEC-2026-001" value={newDeclNumber} onChange={(e) => setNewDeclNumber(e.target.value)} /></div>
                        <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Declaration Date</label>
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
                    </div>
                  )}
                </div>
              )}

              <label className="field-label">Goods &amp; quantity</label>
              <div style={{ marginTop: 4 }}>
                {lines.map((l, i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 120px 30px", gap: 8, marginBottom: 8, alignItems: "center" }}>
                    <ProductQuickEntry
                      products={productList}
                      value={{ productId: l.productId || null, productName: l.productName }}
                      onChange={(v) => setLines((p) => p.map((x, j) => j === i ? { ...x, productId: v.productId ?? "", productName: v.productName } : x))}
                      onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                      canCreateProduct={canCreateProduct}
                      requireSelection
                    />
                    <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => setLines((p) => p.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} />
                    <button className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                  </div>
                ))}
                <button className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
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
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record goods received"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
