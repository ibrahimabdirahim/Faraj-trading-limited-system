"use client";
import Icon from "@/components/shared/Icon";
import { fmt, money } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { convertOneWay } from "@/lib/currencySettlementMath";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { purchaseStockHint } from "@/lib/centralStockLineCheck";
import { transportInCurrency, lineTransportFromPerUnit } from "@/lib/lineTransport";

export { transportInCurrency };

// One shared table-style product-line editor for Purchase and Goods Received (2026-09-12 "make
// Purchase and Goods Received UI identical" ticket) — same columns, same calculations, same
// Add/Remove interaction, so the two forms can never visually or behaviorally drift apart. Every
// number shown here is still QUANTITY × PER-UNIT VALUE via the one shared calculateLineTotal
// helper — this component only decides which columns to show/edit, never a second calculation.
// transportCost (2026-09-21 "transport per product line") — optional so every other consumer's
// lines are untouched. A LINE amount in `transportCurrency`, never per unit, and never part of
// supplierTotal/declarationTotal/stockValue below: those stay exactly what the Supplier, the
// Declarer and the stock are worth. It only feeds the Transport column and the displayed Value.
// transportPerUnit (2026-09-25 "per-unit transport", same model as Declarer Dispatch): what the
// editable Transport column now takes. The line's transport is quantity × transportPerUnit via the
// SAME lineTransportFromPerUnit the server stores with; transportCost stays for readonly display.
export type TransactionLine = { productId: string | null; productName: string; quantity: string; unitCost: string; declarationFee: string; transportCost?: string; transportPerUnit?: string };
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

// Sum of the started lines' own transport — the ONLY source of a purchase's transport total (there
// is no separately typed total anywhere).
export function transactionTransportTotal(lines: TransactionLine[]): number {
  return lines.reduce((a, l) => a + (isLineStarted(l) ? transactionLineTransport(l) : 0), 0);
}

// THE canonical purchase Inventory Value (2026-09-26 "Inventory Value must include transport"):
//
//   Inventory Value = Goods Value + Declaration Cost + Transport Cost
//                   = Σ(qty × price) + Σ(qty × declarationFee) + Σ(line transport)
//
// Three SEPARATE obligations (Supplier · Declarer · Transporter) whose costs all land in the
// stock: `goods` is what the Supplier is owed, `declaration` what the Declarer is owed,
// `transport` what the transporter is owed (in ITS own currency, `transportCurrency`) — none is
// ever added to another's account; only the inventory figure sums them. Transport in a different
// currency is expressed in the purchase currency through transportInCurrency at the purchase's own
// rate; with no rate it is unconvertible and `inventoryValue` is null (never a fabricated figure).
// Built on transactionLineTotals + transactionTransportTotal — the same two sums the table's own
// footer shows — so this is one formula, counted once: nothing here re-adds transport to a total
// that already contains it.
export type TransactionInventoryValue = { goods: number; declaration: number; transport: number; transportInPurchaseCurrency: number | null; inventoryValue: number | null };
export function transactionInventoryValue(lines: TransactionLine[], declarationMode: LineFieldMode, transportMode: LineFieldMode, transportCurrency: "CDF" | "USD", currency: "CDF" | "USD", rate: number | null): TransactionInventoryValue {
  const totals = transactionLineTotals(lines, declarationMode);
  const transport = transportMode === "hidden" ? 0 : transactionTransportTotal(lines);
  const transportInPurchaseCurrency = transportInCurrency(transport, transportCurrency, currency, rate);
  return {
    goods: totals.supplierTotal, declaration: totals.declarationTotal, transport, transportInPurchaseCurrency,
    inventoryValue: transportInPurchaseCurrency == null ? null : totals.stockValue + transportInPurchaseCurrency,
  };
}

// One line's transport: quantity × per unit when the line is entered per unit (the editable
// column), otherwise the line amount it carries (readonly display of a saved purchase).
export function transactionLineTransport(l: TransactionLine): number {
  if (l.transportPerUnit != null) return lineTransportFromPerUnit(parseLineNum(l.quantity), parseLineNum(l.transportPerUnit));
  return parseLineNum(l.transportCost ?? "");
}

export default function TransactionProductLines({
  lines, onChange, products, onProductCreated, canCreateProduct, requireProductSelection,
  currency, priceMode, declarationMode, addLabel = "Add Product", quantityLabel = "Qty",
  showConvertedValue = false, exchangeRate = null, transportMode = "hidden", transportCurrency, availableStock,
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
  // Opt-in per-line Transport column (Supplier Purchases only). Default "hidden" = this table is
  // byte-for-byte what it was for every other consumer.
  transportMode?: LineFieldMode;
  transportCurrency?: "CDF" | "USD";
  // Opt-in (Supplier → New Purchase only): the Central Stock on hand under each chosen product, as the Goods Dispatch form shows it.
  // undefined = off, so every other consumer renders exactly as before.
  availableStock?: Record<string, number> | null | "error";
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
  const showTransport = transportMode !== "hidden" && showCostValue;
  const tCurrency = transportCurrency ?? currency;
  // Value = the line's existing value (qty × cost, unchanged) + that line's own transport.
  const lineTransport = (l: TransactionLine) => (showTransport ? transactionLineTransport(l) : 0);
  const tSym = tCurrency === "USD" ? "$" : "FC";
  const valueWithTransport = (goodsValue: number, transport: number) => {
    const t = transportInCurrency(transport, tCurrency, currency, rateNum);
    return t == null ? null : goodsValue + t;
  };
  const transportTotal = showTransport ? transactionTransportTotal(lines) : 0;
  // The footer's Value total IS the canonical Inventory Value (goods + declaration + transport) —
  // the same helper the purchase form's summary reads, so the two can never disagree.
  const totalValue = transactionInventoryValue(lines, declarationMode, showTransport ? "editable" : "hidden", tCurrency, currency, rateNum).inventoryValue;
  const totalConverted = canConvert && totalValue != null ? convertedOf(totalValue) : null;

  return (
    <div>
      <div className="txf-section-head">
        <label className="field-label" style={{ margin: 0 }}>Products</label>
        <button type="button" className="mini-btn" onClick={() => onChange([...lines, { ...EMPTY_TRANSACTION_LINE }])}>
          <Icon name="plus" size={13} stroke={2.2} className="ico" />{addLabel}
        </button>
      </div>
      <div className="card table-wrap txf-table-wrap">
        <table className="txf-table">
          <thead>
            <tr>
              <th style={{ width: 30 }}>#</th>
              <th>Product</th>
              <th className="num" style={{ width: 90 }}>{quantityLabel}</th>
              {priceMode !== "hidden" && <th className="num" style={{ width: 100 }}>{priceLabel}</th>}
              {declarationMode !== "hidden" && <th className="num" style={{ width: 110 }}>Declaration</th>}
              {showCostValue && <th className="num" style={{ width: 90 }}>Cost</th>}
              {/* Entered PER UNIT; the stored line amount is quantity × per unit (lib/lineTransport.ts) —
                  the derived Total Transport column makes the two meanings unmistakable. */}
              {showTransport && <th className="num" style={{ width: 120 }}>Transport / Unit ({tSym})</th>}
              {showTransport && <th className="num" style={{ width: 120 }} title="Quantity × Transport / Unit">Total Transport ({tSym})</th>}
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
                    {availableStock !== undefined && (() => {
                      const hint = purchaseStockHint(l, availableStock, products.find((p) => p.id === l.productId)?.unit);
                      return hint ? <div className={`central-stock-hint${hint.tone === "zero" ? " is-short" : ""}`} data-stock-hint={hint.tone}>{hint.text}</div> : null;
                    })()}
                  </td>
                  <td className="num"><input className="field num" placeholder="0" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} /></td>
                  {priceMode !== "hidden" && (
                    <td className="num">
                      {priceMode === "editable"
                        ? <input className="field num" placeholder="0" value={l.unitCost} onChange={(e) => updateLine(i, { unitCost: e.target.value })} />
                        : (started ? fmt(price, 2) : "—")}
                      {/* Same value in the other currency at this form's own rate — display only.
                          Nothing renders for a consumer that passes no exchangeRate. */}
                      <UnitValueEquivalent amount={price} currency={currency} rate={rateNum} />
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
                  {showTransport && (
                    <td className="num">
                      {transportMode === "editable"
                        ? <div className="cur-input"><span className="pre">{tSym}</span><input className="num" inputMode="decimal" placeholder="0" value={l.transportPerUnit ?? ""} onChange={(e) => updateLine(i, { transportPerUnit: e.target.value })} aria-label="Transport per unit" /></div>
                        : (started && qty > 0 ? fmt(lineTransport(l) / qty, 2) : "—")}
                    </td>
                  )}
                  {showTransport && <td className="num" title={started ? `${fmt(qty)} × ${fmt(parseLineNum(l.transportPerUnit ?? ""), 2)}` : undefined}>{started && lineTransport(l) > 0 ? money(lineTransport(l), tCurrency) : "—"}</td>}
                  {showCostValue && !canConvert && (() => { const v = valueWithTransport(qty * cost, lineTransport(l)); return <td className="num">{started && v != null ? fmt(v) : "—"}</td>; })()}
                  {canConvert && (() => {
                    const native = valueWithTransport(qty * cost, lineTransport(l));
                    const converted = started && native != null ? convertedOf(native) : null;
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
                {showTransport && <td className="num">—</td>}
                {showTransport && <td className="num">{money(transportTotal, tCurrency)}</td>}
                {!canConvert && <td className="num">{totalValue != null ? money(totalValue, currency) : "—"}</td>}
                {canConvert && (() => {
                  const cdfTotal = currency === "CDF" ? totalValue : totalConverted;
                  const usdTotal = currency === "USD" ? totalValue : totalConverted;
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
