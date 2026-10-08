"use client";
import Icon from "@/components/shared/Icon";
import { fmt, money } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { defaultCentralPriceIn, centralProductPrice } from "@/lib/productDefaultPrice";
import { centralStockLineIssue, availableText } from "@/lib/centralStockLineCheck";

// Product-line editor for a Customer Sale (§7 of the Customers feature spec: Product, Quantity,
// Unit Price, Total — Quantity × Unit Price = Line Total). Deliberately its OWN small component
// rather than reusing TransactionProductLines (the Purchase/Goods Received shared editor) — that
// one is purpose-built around a Supplier Price + Declaration Fee = Cost/Value shape that doesn't
// apply here (a Sale has no declaration-fee concept at all), so forcing it in would produce a
// redundant "Cost" column duplicating "Unit Price". Same underlying calculateLineTotal helper as
// every other product-line editor in this app — never a second formula, just a leaner column set.
export type SaleLine = { productId: string | null; productName: string; quantity: string; unit: string; unitPrice: string };
export const EMPTY_SALE_LINE: SaleLine = { productId: null, productName: "", quantity: "", unit: "", unitPrice: "" };

export const parseLineNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

function isLineStarted(l: SaleLine): boolean {
  return l.productName.trim().length > 0 && parseLineNum(l.quantity) > 0;
}

export function saleLineTotal(lines: SaleLine[]): number {
  let total = 0;
  for (const l of lines) {
    if (!isLineStarted(l)) continue;
    total += calculateLineTotal(parseLineNum(l.quantity), parseLineNum(l.unitPrice));
  }
  return total;
}

export default function SaleProductLines({
  lines, onChange, products, onProductCreated, canCreateProduct, currency, exchangeRate = null, onCurrencySuggested, onCurrencyChange, centralStock,
}: {
  // CENTRAL STOCK AVAILABILITY (2026-10-07): productId → the canonical Central Stock quantity the
  // sale will be checked against (null while loading; omitted = this editor shows no stock
  // information). Each catalogue line shows "Available: N" under the product, or the exact
  // shortfall — the same mirror Branch Goods Dispatch / Supplier Goods Settlement use
  // (lib/centralStockLineCheck.ts). A courtesy only; the server's gate is the rule.
  centralStock?: Record<string, number> | null;
  // The sale form's "Priced in" control, rendered in this section's head (2026-10-07 design pass)
  // — the same place Declarer Dispatch keeps its own Currency select. Omitted = no control.
  onCurrencyChange?: (currency: "CDF" | "USD") => void;
  lines: SaleLine[];
  onChange: (lines: SaleLine[]) => void;
  products: ProductOption[];
  onProductCreated?: (p: ProductOption) => void;
  canCreateProduct: boolean;
  currency: "CDF" | "USD";
  // The sale form's own Exchange Rate — display only, for the other-currency line under Unit Price.
  exchangeRate?: number | null;
  // Offered ONLY when the first product is picked in an otherwise blank sale and its saved price
  // is in the other currency — the parent may then switch "Priced in" to match (same convention
  // as Branch Goods Dispatch). Omitted (e.g. when editing) = the sale's currency is never touched.
  onCurrencySuggested?: (currency: "CDF" | "USD", nextLines: SaleLine[]) => void;
}) {
  function updateLine(i: number, patch: Partial<SaleLine>) {
    onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }
  function removeLine(i: number) {
    onChange(lines.filter((_, j) => j !== i));
  }

  const anyStarted = lines.some(isLineStarted);
  const total = saleLineTotal(lines);
  const stockLines = lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: parseLineNum(l.quantity) }));

  return (
    <section className="txf-section">
      <div className="txf-section-head"><h4>Products</h4>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {onCurrencyChange && (
            <>
              <label className="field-label" style={{ margin: 0 }} htmlFor="sale-line-currency">Priced in</label>
              <select id="sale-line-currency" className="field" style={{ width: "auto" }} value={currency} onChange={(e) => onCurrencyChange(e.target.value as "CDF" | "USD")} title="The currency every product on this sale is priced in">
                <option value="CDF">CDF</option><option value="USD">USD</option>
              </select>
            </>
          )}
          <button type="button" className="mini-btn" onClick={() => onChange([...lines, { ...EMPTY_SALE_LINE }])}>
            <Icon name="plus" size={13} stroke={2.2} className="ico" />Add Product
          </button>
        </div>
      </div>
      <div className="card table-wrap txf-table-wrap">
        <table className="txf-table txf-table-sm">
          <thead>
            <tr>
              <th style={{ width: 30 }}>#</th>
              <th>Product</th>
              <th className="num" style={{ width: 100 }}>Qty</th>
              <th className="num" style={{ width: 150 }}>Unit Price ({currency === "USD" ? "$" : "FC"})</th>
              <th className="num" style={{ width: 140 }}>Total</th>
              <th style={{ width: 36 }}></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const started = isLineStarted(l);
              const qty = parseLineNum(l.quantity);
              const price = parseLineNum(l.unitPrice);
              return (
                <tr key={i}>
                  <td className="t-sub">{i + 1}</td>
                  <td style={{ minWidth: 200 }}>
                    <ProductQuickEntry
                      products={products}
                      value={{ productId: l.productId, productName: l.productName }}
                      onChange={(v) => {
                        // ProductQuickEntry's own onChange only ever emits {productId,
                        // productName} — never the full ProductOption — so a registered
                        // product's own catalog Unit (e.g. "Piece", "Kg") is looked up here and
                        // carried onto the line, matching the ticket's own "Product, Quantity,
                        // Unit, Selling Price, Amount" Sale Detail columns. A free-text (no
                        // productId) line keeps whatever unit was already typed, if any.
                        const matched = v.productId ? products.find((p) => p.id === v.productId) : null;
                        // Default Unit Price = the CURRENT CENTRAL STOCK PRICE of this exact product
                        // (owner rule, 2026-10-08 — goods sold leave Central Stock; never the last
                        // purchase price or the catalog cost; no costed Central history = no
                        // default). Written ONCE, here, when the product changes — nothing else ever
                        // writes unitPrice, so an edited price survives quantity/rate/any other
                        // change. Same product re-confirmed = untouched.
                        const productChanged = v.productId !== l.productId;
                        const saved = centralProductPrice(matched);
                        const othersBlank = lines.every((x, j) => j === i || (!x.productName.trim() && !x.quantity.trim() && !x.unitPrice.trim()));
                        const switchTo = productChanged && saved && saved.currency !== currency && othersBlank && onCurrencySuggested ? saved.currency : null;
                        const price = productChanged ? defaultCentralPriceIn(matched, switchTo ?? currency, exchangeRate) : null;
                        const next = lines.map((x, j) => (j === i ? {
                          ...x, productId: v.productId, productName: v.productName, ...(matched ? { unit: matched.unit } : {}),
                          ...(productChanged ? { unitPrice: price != null ? String(price) : "" } : {}),
                        } : x));
                        if (switchTo) onCurrencySuggested!(switchTo, next); else onChange(next);
                      }}
                      onProductCreated={onProductCreated}
                      canCreateProduct={canCreateProduct}
                      requireSelection={false}
                      placeholder="e.g. FROMA, AFRICA…"
                    />
                    {centralStock !== undefined && (() => {
                      const unit = l.productId ? products.find((p) => p.id === l.productId)?.unit : undefined;
                      const issue = centralStockLineIssue(stockLines[i], stockLines, centralStock, unit);
                      if (issue) return <div className="central-stock-hint is-short" role="alert">{issue}</div>;
                      if (l.productId) return <div className="central-stock-hint">{availableText(centralStock?.[l.productId], unit)}</div>;
                      return null;
                    })()}
                  </td>
                  <td className="num"><input className="field num" placeholder="0" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} /></td>
                  <td className="num"><input className="field num" placeholder="0" value={l.unitPrice} onChange={(e) => updateLine(i, { unitPrice: e.target.value })} /><UnitValueEquivalent amount={price} currency={currency} rate={exchangeRate} /></td>
                  <td className="num">{started ? fmt(qty * price, 2) : "—"}</td>
                  <td><button type="button" className="rm-line" onClick={() => removeLine(i)}><Icon name="x" size={15} /></button></td>
                </tr>
              );
            })}
          </tbody>
          {anyStarted && (
            <tfoot>
              <tr className="report-totals-row">
                <td colSpan={4}>SALE TOTAL</td>
                <td className="num">{money(total, currency)}</td>
                <td></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}
