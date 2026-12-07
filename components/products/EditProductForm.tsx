"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { updateProduct } from "@/app/actions";
import { validateNewUnitCost } from "@/lib/stockPriceChange";
import { fmt, unitMoney } from "@/lib/format";
import { PRODUCT_UNITS, OTHER_UNIT } from "@/lib/units";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { ProductRow } from "./ProductsTable";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// INDEPENDENT PRICING (2026-11-05): the price field belongs to ONE stock location, never both. Opened from a declarer's stock row it is that declarer's Declarer Stock price (`declarerPricing`);
// everywhere else it is the Central Stock price. Each is its own price record (StockPriceChange.declarerId), so setting one never moves the other.
export type DeclarerPricing = { declarerId: string; declarerName: string; unitCost: number; currency: "CDF" | "USD"; quantity: number };
export default function EditProductForm({ product, categories, tz, declarerPricing = null }: { product: ProductRow; categories: { id: string; name: string }[]; tz: string; declarerPricing?: DeclarerPricing | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const knownUnit = (PRODUCT_UNITS as readonly string[]).includes(product.unit);
  // SET NEW PRICE (2026-10-08): the field that used to be "Base cost (Head Office)" is now the user's
  // Central Stock price-setting action. It shows the CURRENT Central Stock price (the figure the
  // Central Stock screen shows, when Central carries one: a costed history, or units on hand) and,
  // when the user changes it, Save routes the new price through the ONE canonical operation
  // (updateProduct → setStockPrice → lib/stockPriceChange.ts): same lock, stale check, validation,
  // StockPriceChange row and audit entry as the Set New Price dialog. Product.baseCost is never
  // read or written here any more. Left unchanged = no price event, whatever else is edited.
  const v = product.valuation;
  const where = declarerPricing ? `Declarer Stock — ${declarerPricing.declarerName}` : "Central Stock";
  const currentPrice = declarerPricing
    ? (declarerPricing.quantity > 0 && declarerPricing.unitCost > 0 ? declarerPricing.unitCost : null)
    : v && (v.costed || v.available > 0) && v.unitCost > 0 ? v.unitCost : null;
  const fresh = () => ({
    name: product.name,
    categoryId: product.categoryId ?? categories[0]?.id ?? "",
    price: currentPrice != null ? String(currentPrice) : "",
    currency: product.currency,
    unit: knownUnit ? product.unit : OTHER_UNIT,
    customUnit: knownUnit ? "" : product.unit,
    barcode: product.barcode ?? "",
    status: product.status,
    openingQuantity: String(product.openingQuantity),
    minimumStock: String(product.minimumStock),
  });
  const [f, setF] = useState(fresh);
  // The price the form was OPENED with (2026-12-07). This component stays mounted in its table row through router.refresh(), so form state created at mount kept an old price:
  // reopening showed it, and saving any other field wrote it back as a "new" price. Every open now starts from the current record, and only a price the user changed from what they saw is sent.
  const [shownPrice, setShownPrice] = useState(currentPrice);
  const openForm = () => { setF(fresh()); setShownPrice(currentPrice); setError(null); setOpen(true); };
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  // The currency the price field is IN (2026-12-07): a declarer's stock carries its own (a USD batch of a CDF product is priced in USD); Central Stock is priced in the product's currency.
  const priceCurrency = (declarerPricing ? declarerPricing.currency : f.currency) as "CDF" | "USD";

  async function save() {
    setError(null);
    if (!f.name.trim()) { toast("Name required", "Enter a product name", "err"); return; }
    const unit = f.unit === OTHER_UNIT ? f.customUnit.trim() : f.unit;
    if (!unit) { toast("Unit required", "Enter a unit of measure", "err"); return; }
    // Only an ACTUAL change of the Set New Price field becomes a price event — same validation as
    // the Set New Price dialog; an untouched or re-typed current price sends nothing.
    const typed = f.price.trim();
    const priceChanged = typed !== "" && parseNum(typed) !== (shownPrice ?? 0);
    if (priceChanged) {
      const priceError = validateNewUnitCost(parseNum(typed));
      if (priceError) { setError(priceError); return; }
      if (f.currency !== product.currency) { setError("Save the currency change first, then set the new price in that currency."); return; }
    }
    setSaving(true);
    try {
      const res = await updateProduct({
        id: product.id, name: f.name.trim(), categoryId: f.categoryId, currency: f.currency, unit, barcode: f.barcode, status: f.status,
        openingQuantity: parseNum(f.openingQuantity),
        minimumStock: parseNum(f.minimumStock),
        setNewPrice: priceChanged ? { unitCost: parseNum(typed), expectedUnitCost: shownPrice ?? 0, declarerId: declarerPricing?.declarerId ?? null } : null,
      });
      if (res.ok) { setOpen(false); toast("Product updated", priceChanged ? `${f.name} · new price ${unitMoney(parseNum(typed), priceCurrency)}` : f.name); router.refresh(); }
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
      <button className="icon-btn" title="Edit product" aria-label="Edit product" onClick={openForm}><Icon name="edit" size={15} /></button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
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
                <div className="fg"><label className="field-label" htmlFor="edit-product-set-new-price">Set New Price — {where}</label><div className="cur-input"><span className="pre">{priceCurrency === "USD" ? "$" : "FC"}</span><input id="edit-product-set-new-price" className="num" inputMode="decimal" value={f.price} onChange={(e) => { set("price", e.target.value); setError(null); }} placeholder={currentPrice != null ? "" : `No ${declarerPricing ? "Declarer Stock" : "Central Stock"} price yet`} /></div>
                  <div className="txf-help" style={{ marginTop: 4 }}>
                    {declarerPricing
                      ? (currentPrice != null
                        ? `Current ${declarerPricing.declarerName} Declarer Stock price: ${unitMoney(currentPrice, declarerPricing.currency)} · ${fmt(declarerPricing.quantity)} ${product.unit} on hand. A new price values the units on hand now at that price; purchase records, past dispatches and balances keep their own figures. Central Stock is not affected.`
                        : `${declarerPricing.declarerName} holds no stock of this product — a Declarer Stock price can be set once it does. Central Stock is not affected.`)
                      : currentPrice != null && v
                        ? `Current Central Stock price: ${unitMoney(currentPrice, v.currency)} · ${fmt(v.available)} ${product.unit} on hand. Enter a different price to set a new one. This changes Central Stock only — Declarer Stock prices are not affected.`
                        : "Central Stock carries no price for this product yet — a price can be set once it holds stock."}
                  </div></div>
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
                    className="field num" inputMode="decimal" value={f.openingQuantity}
                    onChange={(e) => set("openingQuantity", e.target.value)} placeholder="0"
                  />
                </div>
                <div className="fg" style={{ maxWidth: 220 }}><label className="field-label">Minimum Stock / Reorder Level</label>
                  <input className="field num" inputMode="decimal" value={f.minimumStock} onChange={(e) => set("minimumStock", e.target.value)} placeholder="0" /></div>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "-6px 0 14px" }}>
                Determines when this product appears on the Low Stock card — left at 0, it&apos;s never flagged for reorder.
              </div>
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
