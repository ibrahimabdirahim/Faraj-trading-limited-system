"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { updateProduct } from "@/app/actions";
import { PRODUCT_UNITS, OTHER_UNIT } from "@/lib/units";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { ProductRow } from "./ProductsTable";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

export default function EditProductForm({ product, categories, tz }: { product: ProductRow; categories: { id: string; name: string }[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const knownUnit = (PRODUCT_UNITS as readonly string[]).includes(product.unit);
  const [f, setF] = useState({
    name: product.name,
    categoryId: product.categoryId ?? categories[0]?.id ?? "",
    baseCost: product.baseCost ? String(product.baseCost) : "",
    currency: product.currency,
    unit: knownUnit ? product.unit : OTHER_UNIT,
    customUnit: knownUnit ? "" : product.unit,
    barcode: product.barcode ?? "",
    status: product.status,
    openingQuantity: String(product.openingQuantity),
    minimumStock: String(product.minimumStock),
  });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setError(null);
    if (!f.name.trim()) { toast("Name required", "Enter a product name", "err"); return; }
    const unit = f.unit === OTHER_UNIT ? f.customUnit.trim() : f.unit;
    if (!unit) { toast("Unit required", "Enter a unit of measure", "err"); return; }
    setSaving(true);
    try {
      const res = await updateProduct({
        id: product.id, name: f.name.trim(), categoryId: f.categoryId, baseCost: parseNum(f.baseCost), currency: f.currency, unit, barcode: f.barcode, status: f.status,
        openingQuantity: product.hasInventoryActivity ? product.openingQuantity : parseNum(f.openingQuantity),
        minimumStock: parseNum(f.minimumStock),
      });
      if (res.ok) { setOpen(false); toast("Product updated", f.name); router.refresh(); }
      else setError(res.error ?? "Could not save changes.");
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
      <button className="icon-btn" title="Edit product" aria-label="Edit product" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-head"><Icon name="edit" size={20} stroke={2} /><h3>Edit Product</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {product.updatedAt && (
                <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Last edited by <b>{product.updatedByName}</b> on {formatLocalDate(product.updatedAt, tz)} at {formatLocalTime(product.updatedAt, tz, { withZone: true })}.</div>
                </div>
              )}
              <div className="field-row"><div className="fg" style={{ flex: 2 }}><label className="field-label">Product name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} autoFocus /></div>
                <div className="fg"><label className="field-label">Category</label><select className="field" value={f.categoryId} onChange={(e) => set("categoryId", e.target.value)}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div></div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Base cost (Head Office)</label><div className="cur-input"><span className="pre">{f.currency === "USD" ? "$" : "FC"}</span><input className="num" value={f.baseCost} onChange={(e) => set("baseCost", e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label><select className="field" value={f.currency} onChange={(e) => set("currency", e.target.value)}><option>CDF</option><option>USD</option></select></div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Unit of measure</label>
                  <select className="field" value={f.unit} onChange={(e) => set("unit", e.target.value)}>
                    {PRODUCT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                    <option value={OTHER_UNIT}>Other…</option>
                  </select>
                </div>
              </div>
              <div className="field-row">
                <div className="fg" style={{ maxWidth: 180 }}><label className="field-label">Opening quantity</label>
                  <input
                    className="field num" inputMode="decimal" value={f.openingQuantity} disabled={product.hasInventoryActivity}
                    onChange={(e) => set("openingQuantity", e.target.value)} placeholder="0"
                  />
                </div>
                <div className="fg" style={{ maxWidth: 220 }}><label className="field-label">Minimum Stock / Reorder Level</label>
                  <input className="field num" inputMode="decimal" value={f.minimumStock} onChange={(e) => set("minimumStock", e.target.value)} placeholder="0" /></div>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "-6px 0 14px" }}>
                Determines when this product appears on the Low Stock card — left at 0, it&apos;s never flagged for reorder.
              </div>
              {product.hasInventoryActivity && (
                <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Opening quantity cannot be changed after inventory transactions exist. Use Stock Adjustment to correct current stock.</div>
                </div>
              )}
              {f.unit === OTHER_UNIT && (
                <div className="field-row">
                  <div className="fg"><label className="field-label">Custom unit</label><input className="field" value={f.customUnit} onChange={(e) => set("customUnit", e.target.value)} placeholder="e.g. Barrel" /></div>
                </div>
              )}
              <div className="field-row">
                <div className="fg"><label className="field-label">Barcode (optional)</label><input className="field" value={f.barcode} onChange={(e) => set("barcode", e.target.value)} placeholder="—" /></div>
                <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Status</label><select className="field" value={f.status} onChange={(e) => set("status", e.target.value)}><option>Active</option><option>Inactive</option><option>Low</option></select></div>
              </div>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save changes"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
