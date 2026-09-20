"use client";
import Icon from "@/components/shared/Icon";
import { fmt, money } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { convertOneWay } from "@/lib/currencySettlementMath";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";

// One shared table-style product-line editor for Purchase and Goods Received (2026-09-12 "make
// Purchase and Goods Received UI identical" ticket) — same columns, same calculations, same
// Add/Remove interaction, so the two forms can never visually or behaviorally drift apart. Every
// number shown here is still QUANTITY × PER-UNIT VALUE via the one shared calculateLineTotal
// helper — this component only decides which columns to show/edit, never a second calculation.
export type TransactionLine = { productId: string | null; productName: string; quantity: string; unitCost: string; declarationFee: string };
export const EMPTY_TRANSACTION_LINE: TransactionLine = { productId: null, productName: "", quantity: "", unitCost: "", declarationFee: "" };

export const parseLineNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// "editable": a real input the user types into. "readonly": a real number, just not editable here
// (Goods Received linked to a Purchase — the number belongs to the Purchase, shown for
// reference). "hidden": the column doesn't apply at all (no declarer; Goods Received with no
// linked Purchase, which has no cost data of its own — see StockReceipt's own schema comment).
export type LineFieldMode = "editable" | "readonly" | "hidden";

function isLineStarted(l: TransactionLine): boolean {
  return l.productName.trim().length > 0 && parseLineNum(l.quantity) > 0;
}

export function transactionLineTotals(lines: TransactionLine[], declarationMode: LineFieldMode) {
  let supplierTotal = 0, declarationTotal = 0, stockValue = 0;
  for (const l of lines) {
    if (!isLineStarted(l)) continue;
    const qty = parseLineNum(l.quantity);
    const price = parseLineNum(l.unitCost);
    const fee = declarationMode === "hidden" ? 0 : parseLineNum(l.declarationFee);
    supplierTotal += calculateLineTotal(qty, price);
    declarationTotal += calculateLineTotal(qty, fee);
    stockValue += calculateLineTotal(qty, price + fee);
  }
  return { supplierTotal, declarationTotal, stockValue };
}

export default function TransactionProductLines({
  lines, onChange, products, onProductCreated, canCreateProduct, requireProductSelection,
  currency, priceMode, declarationMode, addLabel = "Add Product", quantityLabel = "Qty",
  showConvertedValue = false, exchangeRate = null,
}: {
  lines: TransactionLine[];
  onChange: (lines: TransactionLine[]) => void;
  products: ProductOption[];
  onProductCreated?: (p: ProductOption) => void;
  canCreateProduct: boolean;
  requireProductSelection: boolean;
  currency: "CDF" | "USD";
  priceMode: LineFieldMode;
  declarationMode: LineFieldMode;
  addLabel?: string;
  quantityLabel?: string;
  // 2026-09-20 "Redesign the Transport form" — optional, additive-only (default false/null):
  // every OTHER consumer of this shared component (Goods Received, Sales) renders exactly as
  // before, byte-for-byte, since they never pass these two props. When enabled (Supplier
  // Purchases only), each line's existing native "Value" (qty × cost, already computed below)
  // is ALSO shown converted into the other currency via the SAME canonical convertOneWay utility
  // (lib/currencySettlementMath.ts) every other dual-currency display in this app already uses —
  // never a new FX formula, never a hardcoded rate, and never a change to the native "Value" or
  // any other column's own meaning/calculation.
  showConvertedValue?: boolean;
  exchangeRate?: number | null;
}) {
  function updateLine(i: number, patch: Partial<TransactionLine>) {
    onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }
  function removeLine(i: number) {
    onChange(lines.filter((_, j) => j !== i));
  }

  const showCostValue = priceMode !== "hidden";
  const anyStarted = lines.some(isLineStarted);
  const totals = transactionLineTotals(lines, declarationMode);
  // Column header only — always "Price" regardless of declarationMode (2026-09-12: was
  // "Supplier Price" when a Declarer is involved). Purely a label change: the underlying field is
  // still unitCost, still Quantity × Price for the Supplier's own account, never touched here.
  const priceLabel = "Price";
  const rateNum = exchangeRate && exchangeRate > 0 ? exchangeRate : null;
  const canConvert = showConvertedValue && showCostValue;
  // Native value is whatever "Value" already is (qty × cost, in `currency`) — the converted side
  // is read back via convertOneWay, the exact same utility every other dual-currency preview in
  // this app already uses. null rate -> null converted value, never fabricated.
  const convertedOf = (nativeValue: number) => (rateNum ? convertOneWay(nativeValue, currency, rateNum) : null);
  const totalConverted = canConvert ? convertedOf(totals.stockValue) : null;

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <label className="field-label" style={{ margin: 0 }}>Products</label>
        <button type="button" className="mini-btn" onClick={() => onChange([...lines, { ...EMPTY_TRANSACTION_LINE }])}>
          <Icon name="plus" size={13} stroke={2.2} className="ico" />{addLabel}
        </button>
      </div>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 30 }}>#</th>
              <th>Product</th>
              <th className="num" style={{ width: 90 }}>{quantityLabel}</th>
              {priceMode !== "hidden" && <th className="num" style={{ width: 100 }}>{priceLabel}</th>}
              {declarationMode !== "hidden" && <th className="num" style={{ width: 110 }}>Declaration</th>}
              {showCostValue && <th className="num" style={{ width: 90 }}>Cost</th>}
              {showCostValue && !canConvert && <th className="num" style={{ width: 110 }}>Value</th>}
              {canConvert && <th className="num" style={{ width: 110 }}>Value FC</th>}
              {canConvert && <th className="num" style={{ width: 110 }}>Value $</th>}
              <th style={{ width: 36 }}></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const started = isLineStarted(l);
              const qty = parseLineNum(l.quantity);
              const price = parseLineNum(l.unitCost);
              const fee = declarationMode === "hidden" ? 0 : parseLineNum(l.declarationFee);
              const cost = price + fee;
              return (
                <tr key={i}>
                  <td className="t-sub">{i + 1}</td>
                  <td style={{ minWidth: 200 }}>
                    <ProductQuickEntry
                      products={products}
                      value={{ productId: l.productId, productName: l.productName }}
                      onChange={(v) => updateLine(i, { productId: v.productId, productName: v.productName })}
                      onProductCreated={onProductCreated}
                      canCreateProduct={canCreateProduct}
                      requireSelection={requireProductSelection}
                      placeholder="e.g. Bunga, Cement, Diesel…"
                    />
                  </td>
                  <td className="num"><input className="field num" placeholder="0" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} /></td>
                  {priceMode !== "hidden" && (
                    <td className="num">
                      {priceMode === "editable"
                        ? <input className="field num" placeholder="0" value={l.unitCost} onChange={(e) => updateLine(i, { unitCost: e.target.value })} />
                        : (started ? fmt(price, 2) : "—")}
                    </td>
                  )}
                  {declarationMode !== "hidden" && (
                    <td className="num">
                      {declarationMode === "editable"
                        ? <input className="field num" placeholder="0" value={l.declarationFee} onChange={(e) => updateLine(i, { declarationFee: e.target.value })} />
                        : (started ? fmt(fee, 2) : "—")}
                    </td>
                  )}
                  {showCostValue && <td className="num">{started ? fmt(cost, 2) : "—"}</td>}
                  {showCostValue && !canConvert && <td className="num">{started ? fmt(qty * cost) : "—"}</td>}
                  {canConvert && (() => {
                    const native = qty * cost;
                    const converted = started ? convertedOf(native) : null;
                    const cdfValue = currency === "CDF" ? native : converted;
                    const usdValue = currency === "USD" ? native : converted;
                    return (
                      <>
                        <td className="num">{started && cdfValue != null ? fmt(cdfValue) : "—"}</td>
                        <td className="num">{started && usdValue != null ? fmt(usdValue, 2) : "—"}</td>
                      </>
                    );
                  })()}
                  <td><button type="button" className="rm-line" onClick={() => removeLine(i)}><Icon name="x" size={15} /></button></td>
                </tr>
              );
            })}
          </tbody>
          {showCostValue && anyStarted && (
            <tfoot>
              <tr className="report-totals-row">
                <td colSpan={2}>TOTAL</td>
                <td></td>
                <td className="num">{money(totals.supplierTotal, currency)}</td>
                {declarationMode !== "hidden" && <td className="num">{money(totals.declarationTotal, currency)}</td>}
                {/* Per-unit Cost has no meaningful sum across different products (adding
                    $/unit of one product to $/unit of another isn't a real quantity) — shown as
                    "—" rather than a dimensionally meaningless number, same convention this app's
                    other totals rows already use for non-summable per-unit columns (e.g.
                    PaymentsTable's Rate column). */}
                <td className="num">—</td>
                {!canConvert && <td className="num">{money(totals.stockValue, currency)}</td>}
                {canConvert && (() => {
                  const cdfTotal = currency === "CDF" ? totals.stockValue : totalConverted;
                  const usdTotal = currency === "USD" ? totals.stockValue : totalConverted;
                  return (
                    <>
                      <td className="num">{cdfTotal != null ? fmt(cdfTotal) : "—"}</td>
                      <td className="num">{usdTotal != null ? fmt(usdTotal, 2) : "—"}</td>
                    </>
                  );
                })()}
                <td></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
