// THE canonical Declarer Stock unit cost (2026-09-22, superseding the same-day "= Product Base
// Cost" rule; extended 2026-09-28 to include transport — see below) — for EVERY product and EVERY
// declarer:
//
//   Declarer Unit Cost   = Average Landed Purchase Cost of THAT declarer's stock of THAT product
//   Declarer Stock Value = Declarer Quantity × Declarer Unit Cost
//
// Three price concepts stay deliberately separate and independent:
//   • Product Base Cost      — Product.baseCost, maintained on the product form; NEVER read here
//   • Declarer Unit Cost     — this file: the average landed purchase cost (below)
//   • Central Stock Price    — lib/centralStockPrice.ts: the quantity-weighted moving average of
//                              what entered Central Stock (a Declarer Dispatch enters at the landed
//                              cost snapshotted on its own lines — unchanged by this file)
//
// AVERAGE LANDED PURCHASE COST — the exact calculation the screens have always shown as "Avg
// Landed Purchase Cost" (getDeclarerStockRows, lib/declarers.ts), extracted here as the one pure
// helper every consumer reads:
//   • Inputs: every non-voided SupplierPurchaseLine routed through this declarer for this product
//     (SupplierPurchase has no approval status — only `voidedAt` excludes a line; the CALLER
//     applies that filter in its query) plus any DeclarerOpeningStock row (its unitCost is already
//     a full landed cost, so its declaration fee AND transport are both 0). Lines with quantity ≤ 0
//     contribute nothing.
//   • Declaration fees ARE landed cost: per line, landed = unitCost + declarationFee + transport,
//     all in the purchase's own currency (see SupplierPurchaseLine.declarationFee's schema
//     comment).
//   • Transport IS landed cost (2026-09-28 "Fix Purchase Transport Cost and Declarer Stock
//     Valuation" — this was the one component the 2026-09-22 rule above omitted; the Record
//     Purchase form's own "Inventory Value" figure already summed goods + declaration + transport
//     since 2026-09-26, so this file's formula now matches it exactly, one formula, never two).
//     `transportCost` on a LandedCostLine is a LINE amount (matching
//     SupplierPurchaseLine.transportCost — NOT per-unit, unlike declarationFee), already converted
//     into THIS line's own `currency` by the caller (see getDeclarerStockRows, which uses
//     lib/lineTransport.ts's transportInCurrency at the purchase's own stored exchange rate — never
//     today's rate, and never fabricated when no rate exists: an unconvertible line's transport
//     contributes 0, exactly like every other cross-currency cost in this app). It is added to the
//     pool directly (already a line total), never multiplied by quantity again.
//   • Quantity-weighted: supplierPrice = Σ(qty × unitCost) / Σqty, declarationFee =
//     Σ(qty × declarationFee) / Σqty, transportCost = Σ(line transport) / Σqty, landedCost =
//     supplierPrice + declarationFee + transportCost — a perpetual average over the FULL purchased
//     pool, matching the quantity model (total purchased − total dispatched, no per-batch
//     depletion — see getDeclarerStockMap).
//   • Currencies (the pre-existing rule since 2026-09-14, preserved exactly): one pool per purchase
//     CURRENCY. CDF lines average among themselves, USD lines among themselves. The pool with the
//     larger total quantity supplies the unit cost, in ITS currency; the minority pool is EXCLUDED
//     from the average, never converted at a rate to be blended in (a tie keeps the pool met
//     first). Stored purchase exchange rates are NOT used for the unit cost itself — they never
//     were; a rate only ever converts a finished value into the OTHER currency for display (or, for
//     transport, into the pool's own currency before this file ever sees it — see above).
//   • No purchase and no opening-stock line at all (a product this declarer holds only through
//     dispatches, i.e. a deficit): unit cost 0 in the product's own currency, `source`
//     "no-purchase-history". There is deliberately NO Product Base Cost fallback — the base cost
//     is a catalog value with no relation to what these goods cost to land; 0 is an honest "no
//     purchase cost known", and the row says so.
//
// Full precision throughout; rounding is a display concern. Pure: no database, no server-only, so
// "use client" screens, scripts and tests can import it.
import { convertOneWay } from "./currencySettlementMath";

// "fifo-remaining-layers" (2026-11-16): the unit cost of a Declarer Stock row is now the weighted equivalent of the cost layers that are actually LEFT (lib/declarerFifo.ts). The
// "average-landed-purchase-cost" rule below is kept ONLY as the dry-run reconciliation's "before" figure (scripts/declarerFifoDryRun.ts) and for the product-currency fallback — no screen reads it any more.
export type DeclarerUnitCostSource = "average-landed-purchase-cost" | "fifo-remaining-layers" | "no-purchase-history";
// transportCost is OPTIONAL (undefined/missing treated as 0) so every existing caller/line that
// predates transport-aware landed cost — including every purchase that never recorded transport —
// needs no change and keeps computing exactly the same landedCost as before.
// `exchangeRate` (2026-10-19 "purchase-rate valuation"): the line's OWN recorded CDF-per-USD rate — the
// SupplierPurchase.exchangeRate snapshotted when that purchase was entered (or the rate a Set New
// Price recorded) — used ONLY to express this line's landed cost in the other currency
// (landedCostInOtherCurrency below). Optional: an Opening Goods line has none; a purchase entered
// without a rate has none. Never today's company rate.
// `source` (2026-10-20): which kind of record the line came from — used ONLY to NAME the cause when a pool
// cannot be expressed in the other currency; it never affects any figure.
export type RateGapSource = "purchase" | "opening" | "priceChange";
export type LandedCostLine = { quantity: number; unitCost: number; declarationFee: number; transportCost?: number; currency: string; exchangeRate?: number | null; source?: RateGapSource };

// Words for the unavailable-valuation cause + the supported correction (never "use today's rate").
const GAP_WORDS: Record<RateGapSource, { label: string; cause: string; fix: string }> = {
  opening: { label: "no Opening Goods rate", cause: "its Opening Goods have no recorded exchange rate", fix: "enter the real rate on the Opening Goods in Edit Declarer" },
  purchase: { label: "no purchase rate", cause: "a purchase has no recorded exchange rate", fix: "enter that purchase's real rate in Edit Purchase" },
  priceChange: { label: "no price rate", cause: "a Set New Price record has no recorded exchange rate", fix: "this record needs an authorized correction" },
};
export function rateGapLabel(sources: RateGapSource[] | undefined): string {
  const u = [...new Set(sources ?? [])]; return u.length === 1 ? GAP_WORDS[u[0]].label : "no recorded rate";
}
export function rateGapExplanation(sources: RateGapSource[] | undefined): string {
  const u = [...new Set(sources ?? [])]; if (u.length === 0) return "a line in this pool has no recorded exchange rate";
  return u.map((s) => `${GAP_WORDS[s].cause} — ${GAP_WORDS[s].fix}`).join("; ");
}
export type AverageLandedPurchaseCost = {
  supplierPrice: number; declarationFee: number; transportCost: number; landedCost: number; currency: string;
  // Σqty of the pool that supplied the figures (0 when there is no purchase history).
  poolQuantity: number; source: DeclarerUnitCostSource;
};
export type DeclarerUnitCost = { unitCost: number; currency: string; source: DeclarerUnitCostSource };

export function getDeclarerAverageLandedPurchaseCost(lines: LandedCostLine[], fallbackCurrency = "CDF"): AverageLandedPurchaseCost {
  const pools = new Map<string, { qty: number; costValue: number; feeValue: number; transportValue: number }>();
  for (const l of lines) {
    if (!(l.quantity > 0)) continue;
    const pool = pools.get(l.currency) ?? { qty: 0, costValue: 0, feeValue: 0, transportValue: 0 };
    pool.qty += l.quantity;
    pool.costValue += l.quantity * l.unitCost;
    pool.feeValue += l.quantity * l.declarationFee;
    pool.transportValue += l.transportCost ?? 0; // already a LINE total — never × quantity again
    pools.set(l.currency, pool);
  }
  let chosen: { currency: string; qty: number; costValue: number; feeValue: number; transportValue: number } | null = null;
  for (const [currency, pool] of pools) if (!chosen || pool.qty > chosen.qty) chosen = { currency, ...pool };
  if (!chosen) return { supplierPrice: 0, declarationFee: 0, transportCost: 0, landedCost: 0, currency: fallbackCurrency, poolQuantity: 0, source: "no-purchase-history" };
  const supplierPrice = chosen.costValue / chosen.qty;
  const declarationFee = chosen.feeValue / chosen.qty;
  const transportCost = chosen.transportValue / chosen.qty;
  return { supplierPrice, declarationFee, transportCost, landedCost: supplierPrice + declarationFee + transportCost, currency: chosen.currency, poolQuantity: chosen.qty, source: "average-landed-purchase-cost" };
}

// The ONE seam every Declarer Unit Cost consumer goes through (getDeclarerStockRows). Kept as a
// distinct function so the rule "unit cost IS the average landed purchase cost" has exactly one
// line of code to point at — and so a future `-> product.baseCost` regression is a visible change
// here, not a silent one somewhere else.
export function declarerUnitCost(landed: AverageLandedPurchaseCost): DeclarerUnitCost {
  return { unitCost: landed.landedCost, currency: landed.currency, source: landed.source };
}

// Declarer Stock Value = quantity × unit cost, full precision, in the unit cost's own currency;
// the OTHER currency via the CURRENT company rate (the pre-existing display convention for this
// figure — never a second, invented rate), 0 when no rate exists. Negative quantities stay
// negative — a deficit is a deficit, never Math.abs()'d or hidden.
export function declarerStockValue(quantity: number, cost: Pick<DeclarerUnitCost, "unitCost" | "currency">, currentRate: number | null): { native: number; cdf: number; usd: number } {
  // `+ 0` only turns IEEE −0 (a negative quantity × a 0 unit cost) into 0 so no screen prints
  // "−0 FC"; a real negative value is untouched.
  const native = quantity * cost.unitCost + 0;
  const cur = cost.currency === "USD" ? "USD" : "CDF";
  return {
    native,
    cdf: cur === "CDF" ? native : (convertOneWay(native, "USD", currentRate) ?? 0),
    usd: cur === "USD" ? native : (convertOneWay(native, "CDF", currentRate) ?? 0),
  };
}

// ---- The pool's landed cost in the OTHER currency, at the PURCHASE rates (2026-10-19) ----
// Owner rule: the exchange rate for a declarer's stock valuation is the rate recorded on the relevant
// Supplier Purchase, never the company's general timeline. Under the established costing method
// above (one perpetual quantity-weighted average per purchase currency, remaining quantity =
// purchased − dispatched, no per-batch depletion) the only faithful "other currency" figure is the
// SAME weighted average taken over each contributing line's landed cost converted at THAT line's own
// recorded rate:  Σ qty × (unit + fee) × r_line + Σ transport_line × r_line, over the chosen pool's
// lines, ÷ Σ qty — each purchase keeps its own rate for ever, so editing a later purchase (or the
// company rate) can never revalue an earlier one. A pool line with no usable rate (none recorded,
// an Opening Goods line, a non-finite or non-positive value) makes the figure UNAVAILABLE (null):
// nothing is estimated, averaged across rates, or borrowed from the company timeline. Lines outside
// the chosen pool (the excluded minority currency) take no part, exactly as in the unit cost itself.
export function usableRate(rate: number | null | undefined): number | null {
  return rate != null && Number.isFinite(rate) && rate > 0 ? rate : null;
}
export type LandedCostInOtherCurrency = { unitCost: number | null; currency: DisplayCurrency; linesWithoutRate: number; poolLines: number; missingSources: RateGapSource[] };
export function landedCostInOtherCurrency(lines: LandedCostLine[], pool: { currency: string; poolQuantity: number }, target: DisplayCurrency): LandedCostInOtherCurrency {
  const poolCurrency: DisplayCurrency = pool.currency === "USD" ? "USD" : "CDF";
  if (!(pool.poolQuantity > 0)) return { unitCost: null, currency: target, linesWithoutRate: 0, poolLines: 0, missingSources: [] };
  let qty = 0, value = 0, linesWithoutRate = 0, poolLines = 0; const missing = new Set<RateGapSource>();
  for (const l of lines) {
    if (!(l.quantity > 0) || l.currency !== pool.currency) continue;
    poolLines++;
    const r = usableRate(l.exchangeRate);
    if (r == null) { linesWithoutRate++; if (l.source) missing.add(l.source); continue; }
    const lineValue = l.quantity * (l.unitCost + l.declarationFee) + (l.transportCost ?? 0); // in the pool currency
    const converted = lineValue === 0 ? 0 : convertOneWay(lineValue, poolCurrency, r);
    if (converted == null) { linesWithoutRate++; if (l.source) missing.add(l.source); continue; }
    qty += l.quantity; value += converted;
  }
  if (linesWithoutRate > 0 || !(qty > 0)) return { unitCost: null, currency: target, linesWithoutRate, poolLines, missingSources: [...missing] };
  return { unitCost: value / qty, currency: target, linesWithoutRate: 0, poolLines, missingSources: [] };
}

// ---- Declarer Stock in ONE display currency (2026-10-19 "Declarer Stock currency selector") ----
// A declarer's rows each carry their own pool currency (DeclarerStockRow.currency) and, since the
// purchase-rate rule above, their value in the other currency at the recorded purchase rates
// (`valueAtPurchaseRates`, null when unavailable). Showing the declarer in one chosen currency means:
// rows already in that currency are exact (`native`); rows in the other currency contribute their
// purchase-rate value and are counted separately (`converted`) so the UI can mark them; a nonzero
// other-currency row whose value is unavailable is `unconvertible`: the valuation is then INCOMPLETE
// and must be shown as unavailable ("—"), never as a partial number or a silent 0. A genuine zero
// needs no rate and stays a real 0, distinct from "missing". Nothing is ever added across currencies
// without conversion, and no company rate is involved. Pure; tests/declarerStockCurrencySelector.test.ts.
export type DisplayCurrency = "CDF" | "USD";
export type CurrencyValuation = {
  currency: DisplayCurrency;
  native: number; converted: number; total: number;
  nativeRows: number; convertedRows: number; unconvertibleRows: number;
  complete: boolean;
  // OWNER DECISION 2026-10-20 ("show the same amount in dollars"): an other-currency row with NO usable recorded rate is
  // expressed at the CURRENT COMPANY RATE instead of "—" — counted separately here so the UI can mark it as an estimate at
  // today's rate (never presented as a historical value). Recorded purchase/Opening/price rates always win; this is only the
  // fallback, and still unavailable when no company rate exists at all.
  estimated: number; estimatedRows: number;
  // Which kinds of record lack a rate in the unavailable rows (empty when complete) — presentation only.
  missingSources: RateGapSource[];
};
// `slices` (2026-11-16 FIFO): a row whose remaining cost layers are in MORE THAN ONE currency is valued slice by slice — one slice per currency, each exact in its own currency and converted only
// through its own layers' saved rates. A row without slices is its own single slice (every pre-FIFO caller and test).
export type ValuedRow = { stockValue: number; currency: string; valueAtPurchaseRates: Record<DisplayCurrency, number | null>; valueAtCompanyRate?: Record<DisplayCurrency, number | null>; rateGap?: RateGapSource[]; slices?: ValuedRow[] };
export function declarerValuationIn(rows: ValuedRow[], currency: DisplayCurrency): CurrencyValuation {
  let native = 0, converted = 0, estimated = 0, estimatedRows = 0, nativeRows = 0, convertedRows = 0, unconvertibleRows = 0; const missingSources = new Set<RateGapSource>();
  for (const r of rows.flatMap((x) => (x.slices && x.slices.length > 0 ? x.slices : [x]))) {
    const from: DisplayCurrency = r.currency === "USD" ? "USD" : "CDF";
    if (from === currency) { native += r.stockValue; nativeRows++; continue; }
    if (r.stockValue === 0) { convertedRows++; continue; } // zero is zero in any currency — no rate needed
    const v = r.valueAtPurchaseRates[currency];
    if (v == null || !Number.isFinite(v)) {
      const e = r.valueAtCompanyRate?.[currency];
      if (e != null && Number.isFinite(e)) { estimated += e; estimatedRows++; continue; }
      unconvertibleRows++; for (const s of r.rateGap ?? []) missingSources.add(s); continue;
    }
    converted += v; convertedRows++;
  }
  const complete = unconvertibleRows === 0;
  return { currency, native: native + 0, converted: converted + 0, total: complete ? native + converted + estimated + 0 : 0, nativeRows, convertedRows, unconvertibleRows, complete, estimated: estimated + 0, estimatedRows, missingSources: [...missingSources] };
}

// What a table cell shows for one CurrencyValuation: the money text, or "—" when incomplete, plus
// the note that tells converted/incomplete apart from an exact figure. `money` is the app's one
// currency formatter (lib/format.ts) — whole francs, dollars with cents.
export function valuationCell(v: CurrencyValuation, money: (n: number, c: DisplayCurrency) => string): { text: string; note: string | null; missing: boolean } {
  if (!v.complete) {
    return { text: "—", note: `${v.unconvertibleRows} product${v.unconvertibleRows === 1 ? "" : "s"} priced in ${v.currency === "USD" ? "CDF" : "USD"} — no recorded purchase exchange rate to express ${v.unconvertibleRows === 1 ? "it" : "them"} in ${v.currency} — cause: ${rateGapExplanation(v.missingSources)}`, missing: true };
  }
  const parts: string[] = [];
  if (v.convertedRows > 0 && v.converted !== 0) parts.push(`${money(v.converted, v.currency)} converted at the recorded purchase exchange rates`);
  if (v.estimatedRows > 0) parts.push(`${money(v.estimated, v.currency)} at the current company exchange rate (no recorded historical rate)`);
  return { text: money(v.total, v.currency), note: parts.length ? `includes ${parts.join(" and ")}` : null, missing: false };
}
