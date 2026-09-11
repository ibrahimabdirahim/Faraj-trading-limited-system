"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createGoodsReceipt, updateGoodsReceipt } from "@/app/actions";
import { resizeToDataUrl } from "@/lib/image";
import { fmtDateInput } from "@/lib/format";
import SupplierSelect from "./SupplierSelect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
// productName only ever drives ProductQuickEntry's own display/search text — it's never sent
// to the server. This form (unlike Purchases/Dispatch/Settlement/Daily Reports) requires a real
// registered product: it drives an actual StockReceipt, so productId must resolve to a real
// Product before the row counts as valid (see validLines below) — free text is never accepted.
type Line = { productId: string; productName: string; quantity: string };
type EditingReceipt = {
  id: string; supplierId: string; branchId: string; date: string; note: string; attachment: string | null;
  lines: { productId: string; productName: string; quantity: number }[];
};

const today = () => fmtDateInput(new Date());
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
  const [lines, setLines] = useState<Line[]>(
    receipt?.lines.length
      ? receipt.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity) }))
      : [{ ...EMPTY_LINE }]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one line row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);

  function reset() {
    setSupplierId(""); setBranchId(branches[0]?.id ?? ""); setDate(today()); setNote(""); setAttachment(""); setLines([{ ...EMPTY_LINE }]);
  }

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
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
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={setSupplierId} />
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
                  </div>
                ))}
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
