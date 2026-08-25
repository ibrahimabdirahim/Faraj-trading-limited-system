"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createStockAdjustment } from "@/app/actions";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.-]/g, "")) || 0;

export default function StockAdjustmentForm({ branches, products, canCreateProduct = false }: { branches: Branch[]; products: ProductOption[]; canCreateProduct?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [productId, setProductId] = useState("");
  // productName only drives ProductQuickEntry's own display/search text, never sent to the
  // server — this form requires a real registered product (it drives a real StockMovement),
  // so productId must resolve to a real Product before submit is allowed.
  const [productName, setProductName] = useState("");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created here is immediately selectable without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setProductId(""); setProductName(""); setQuantity(""); setNote("");
  }

  async function save() {
    setError(null);
    const qty = parseNum(quantity);
    if (!branchId || !productId || !qty) { setError("Branch, a selected/created product, and a non-zero quantity are required."); return; }
    setSaving(true);
    try {
      const res = await createStockAdjustment({ branchId, productId, quantity: qty, note });
      if (res.ok) {
        setOpen(false);
        reset();
        toast("Stock adjustment recorded", "Inventory updated");
        router.refresh();
      } else setError(res.error ?? "Could not record this adjustment.");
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
      <button className="btn" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={16} />Stock Adjustment</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>Stock Adjustment</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <p style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 12 }}>Manually reconcile warehouse or branch stock — e.g. the un-returned remainder of a partial/rejected distribution. Use a negative quantity to remove stock, positive to add it.</p>
              <div className="field-row">
                <div className="fg"><label className="field-label">Branch / Warehouse</label>
                  <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg"><label className="field-label">Product</label>
                  <ProductQuickEntry
                    products={productList}
                    value={{ productId: productId || null, productName }}
                    onChange={(v) => { setProductId(v.productId ?? ""); setProductName(v.productName); }}
                    onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                    canCreateProduct={canCreateProduct}
                    requireSelection
                  />
                </div>
              </div>
              <label className="field-label">Quantity (use &quot;-&quot; to remove)</label>
              <input className="field num" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. -5 or 10" />
              <label className="field-label" style={{ marginTop: 14 }}>Note</label>
              <textarea className="field" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Record adjustment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
