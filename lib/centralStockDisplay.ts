// Central Stock table — the Landed Stock Value in ONE currency (2026-10-29, third revision of the Central Stock selector).
// PURE: no database, no rate. Each row carries the value in BOTH currencies that the loader (getWarehouseStockRowsForWarehouses,
// lib/distribution.ts) built from the moving-average engine, every inflow converted at ITS OWN source's recorded historical rate
// (purchase rate, the rate captured when a Declarer Dispatch entered Central Stock, a settlement's or price change's stored rate) —
// never today's. Choosing a currency picks the value in that currency; nothing is recalculated here.
//
// RATE RESOLUTION (owner decision 2026-11-17): a saved historical rate always wins. When any inflow still blended into a product's price had no
// usable recorded rate in the currency being shown (the loader flags it: rateGapCdf / rateGapUsd) the loader valued that part at the ACTIVE
// Finance → Exchange Rate (never an external or invented rate) — the figure is then SHOWN and counted, and flagged as a Finance-rate fallback
// (centralFallback; screens mark it, downloads footnote it). Only when no Finance rate exists at all is the value unavailable (null → "—", left
// out of the total and counted, never a silent 0). A product with nothing on hand has no value to express: its 0 is a real 0.
export type CentralDisplayCurrency = "CDF" | "USD";
// financeRate = an active Finance exchange rate existed when the row was valued (so a rate-gap part was valued at it rather than dropped to 0).
export type CentralDisplayRow = { available: number; stockValueCdf: number; stockValueUsd: number; rateGapCdf?: boolean; rateGapUsd?: boolean; financeRate?: boolean };

export function centralLandedValue(r: CentralDisplayRow, currency: CentralDisplayCurrency): number | null {
  const value = currency === "USD" ? r.stockValueUsd : r.stockValueCdf;
  const gap = currency === "USD" ? r.rateGapUsd : r.rateGapCdf;
  if (gap && r.available !== 0 && !r.financeRate) return null;
  return value;
}

// True when the value shown for this row/currency includes a part valued at the active Finance rate (no saved rate) — the screen/report/download marks it.
export function centralFallback(r: CentralDisplayRow, currency: CentralDisplayCurrency): boolean {
  const gap = currency === "USD" ? r.rateGapUsd : r.rateGapCdf;
  return !!gap && r.available !== 0 && !!r.financeRate;
}

// The summary total: the Landed Stock Value column summed in the chosen currency over the rows that CAN be expressed in it;
// `unvalued` counts the rows left out so the screen can say so.
export function centralTotal(rows: CentralDisplayRow[], currency: CentralDisplayCurrency): { total: number; unvalued: number; fallback: number } {
  let total = 0, unvalued = 0, fallback = 0;
  for (const r of rows) { const v = centralLandedValue(r, currency); if (v == null) unvalued++; else { total += v; if (centralFallback(r, currency)) fallback++; } }
  return { total: total + 0, unvalued, fallback };
}

// PRICE PER PRODUCT (2026-11-17) — the Central landed unit cost, in ONE currency (screen, Excel/CSV/PDF/Print all call this).
// It is the same landed cost the existing valuation uses (never the catalogue base cost, never a Declarer price):
//   • a product with no recorded cost (costed = false) → null ("—"): the base-cost fallback is not a landed cost;
//   • the currency the cost was recorded in → that exact recorded figure (no conversion at all);
//   • the other currency → the landed value in that currency (each inflow already converted at ITS OWN saved historical rate by the
//     loader) ÷ quantity on hand, so quantity × price = the Stock Value shown; no usable saved rate (value unavailable) or nothing on
//     hand to divide by → null. Today's company rate is never used and nothing is invented.
export type CentralPriceRow = CentralDisplayRow & { unitCost: number; costCurrency: string; costed?: boolean };
export function centralUnitPrice(r: CentralPriceRow, currency: CentralDisplayCurrency): number | null {
  if (r.costed === false) return null;
  // A zero (or negative) cost is not a reliable cost — an opening quantity of a product whose catalogue cost was never set carries 0: shown "—", never "0" and never an assumed price.
  if (r.costCurrency === currency) return r.unitCost > 0 ? r.unitCost : null;
  const value = centralLandedValue(r, currency);
  if (value == null || !(r.available > 0)) return null;
  const price = value / r.available;
  return price > 0 ? price : null;
}
