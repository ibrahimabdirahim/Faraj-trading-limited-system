"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createGoodsReceipt, updateGoodsReceipt, getOpenDeclarationsForSupplierAction } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import SupplierSelect from "./SupplierSelect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import ManageDeclarationsModal, { type DeclarationOption } from "./ManageDeclarationsModal";
import { isNextRedirectError } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
// productName only ever drives ProductQuickEntry's own display/search text — it's never sent
// to the server. This form (unlike Purchases/Dispatch/Settlement/Daily Reports) requires a real
// registered product: it drives an actual StockReceipt, so productId must resolve to a real
// Product before the row counts as valid (see validLines below) — free text is never accepted.
// declarationId lives PER LINE, never once for the whole form — one Goods Received transaction
// can mix products under different declarations (or none) in the same save. It's edited only
// through the "Manage Declarations" modal below, never a picker beside each line — this form's
// own product list stays a plain product/quantity list, which is what most receipts actually
// are (no declaration involved at all).
type Line = { productId: string; productName: string; quantity: string; declarationId: string };
type EditingReceipt = {
  id: string; supplierId: string; branchId: string; date: string; note: string; attachment: string | null;
  lines: { productId: string; productName: string; quantity: number; declarationId?: string | null }[];
};

const today = () => new Date().toISOString().slice(0, 10);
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
  const [manageOpen, setManageOpen] = useState(false);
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
  // automatically force a Declaration"), shared with the Manage Declarations modal. Keyed by
  // supplierId (mirrors RecordBranchPaymentForm's balanceData pattern) so a stale fetch for a
  // previously-selected supplier is never mistaken for the current one — `null` means "not
  // loaded yet", not "zero".
  const [declarationsData, setDeclarationsData] = useState<{ supplierId: string; rows: DeclarationOption[] } | null>(null);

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
  const declaredCount = lines.filter((l) => l.declarationId).length;

  function reset() {
    setSupplierId(""); setBranchId(branches[0]?.id ?? ""); setDate(today()); setNote(""); setAttachment(""); setLines([{ ...EMPTY_LINE }]);
  }

  // Clearing every line's stale declaration link only happens the moment the user actively
  // picks a DIFFERENT supplier — never as a reactive effect — so an existing receipt's original
  // links are never silently wiped out just because a fetch hasn't resolved yet.
  function onSupplierChange(id: string) {
    if (id !== supplierId) setLines((p) => p.map((l) => ({ ...l, declarationId: "" })));
    setSupplierId(id);
  }

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  function onDeclarationCreated(d: DeclarationOption) {
    setDeclarationsData((prev) => ({ supplierId, rows: [d, ...(prev?.supplierId === supplierId ? prev.rows : [])] }));
  }

  function onSaveDeclarations(declarationIdByLine: string[]) {
    setLines((p) => p.map((l, i) => ({ ...l, declarationId: declarationIdByLine[i] ?? l.declarationId })));
    setManageOpen(false);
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
          <div className="modal" style={{ maxWidth: 560 }}>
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

              <label className="field-label">Goods &amp; quantity</label>
              <div style={{ marginTop: 4 }}>
                {lines.map((l, i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 120px 30px", gap: 8, marginBottom: 8, alignItems: "center" }}>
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
                ))}
                <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
              </div>

              {supplierId && (
                <div className="notice" style={{ margin: "14px 0 0" }}>
                  <Icon name="file" className="ico" size={18} />
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 10 }}>
                    <div>
                      <div>Some products may require a Declaration.</div>
                      {declaredCount > 0 && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>{declaredCount} of {lines.filter((l) => l.productId).length} product{lines.filter((l) => l.productId).length === 1 ? "" : "s"} currently assigned to a declaration.</div>}
                    </div>
                    <button type="button" className="btn" style={{ flex: "none" }} onClick={() => setManageOpen(true)}><Icon name="plus" size={14} className="ico" />Manage Declarations</button>
                  </div>
                </div>
              )}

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
      {manageOpen && (
        <ManageDeclarationsModal
          lines={lines.map((l) => ({ productId: l.productId, productName: l.productName, declarationId: l.declarationId }))}
          supplierId={supplierId}
          declarations={declarations}
          declarationsLoading={declarationsLoading}
          onDeclarationCreated={onDeclarationCreated}
          onSave={onSaveDeclarations}
          onClose={() => setManageOpen(false)}
        />
      )}
    </>
  );
}
