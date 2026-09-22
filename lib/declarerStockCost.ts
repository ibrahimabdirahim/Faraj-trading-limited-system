// THE canonical Declarer Stock unit cost (2026-09-22, superseding the same-day "= Product Base
// Cost" rule) — for EVERY product and EVERY declarer:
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
//     a full landed cost, so its declaration fee is 0). Lines with quantity ≤ 0 contribute nothing.
//   • Declaration fees ARE landed cost: per line, landed = unitCost + declarationFee, both in the
//     purchase's own currency (see SupplierPurchaseLine.declarationFee's schema comment).
//   • Quantity-weighted: supplierPrice = Σ(qty × unitCost) / Σqty, declarationFee =
//     Σ(qty × declarationFee) / Σqty, landedCost = supplierPrice + declarationFee — a perpetual
//     average over the FULL purchased pool, matching the quantity model (total purchased − total
//     dispatched, no per-batch depletion — see getDeclarerStockMap).
//   • Currencies (the pre-existing rule since 2026-09-14, preserved exactly): one pool per purchase
//     CURRENCY. CDF lines average among themselves, USD lines among themselves. The pool with the
//     larger total quantity supplies the unit cost, in ITS currency; the minority pool is EXCLUDED
//     from the average, never converted at a rate to be blended in (a tie keeps the pool met
//     first). Stored purchase exchange rates are NOT used for the unit cost itself — they never
//     were; a rate only ever converts a finished value into the OTHER currency for display.
//   • No purchase and no opening-stock line at all (a product this declarer holds only through
//     dispatches, i.e. a deficit): unit cost 0 in the product's own currency, `source`
//     "no-purchase-history". There is deliberately NO Product Base Cost fallback — the base cost
//     is a catalog value with no relation to what these goods cost to land; 0 is an honest "no
//     purchase cost known", and the row says so.
//
// Full precision throughout; rounding is a display concern. Pure: no database, no server-only, so
// "use client" screens, scripts and tests can import it.
import { convertOneWay } from "./currencySettlementMath";

export type DeclarerUnitCostSource = "average-landed-purchase-cost" | "no-purchase-history";
export type LandedCostLine = { quantity: number; unitCost: number; declarationFee: number; currency: string };
export type AverageLandedPurchaseCost = {
  supplierPrice: number; declarationFee: number; landedCost: number; currency: string;
  // Σqty of the pool that supplied the figures (0 when there is no purchase history).
  poolQuantity: number; source: DeclarerUnitCostSource;
};
export type DeclarerUnitCost = { unitCost: number; currency: string; source: DeclarerUnitCostSource };

export function getDeclarerAverageLandedPurchaseCost(lines: LandedCostLine[], fallbackCurrency = "CDF"): AverageLandedPurchaseCost {
  const pools = new Map<string, { qty: number; costValue: number; feeValue: number }>();
  for (const l of lines) {
    if (!(l.quantity > 0)) continue;
    const pool = pools.get(l.currency) ?? { qty: 0, costValue: 0, feeValue: 0 };
    pool.qty += l.quantity;
    pool.costValue += l.quantity * l.unitCost;
    pool.feeValue += l.quantity * l.declarationFee;
    pools.set(l.currency, pool);
  }
  let chosen: { currency: string; qty: number; costValue: number; feeValue: number } | null = null;
  for (const [currency, pool] of pools) if (!chosen || pool.qty > chosen.qty) chosen = { currency, ...pool };
  if (!chosen) return { supplierPrice: 0, declarationFee: 0, landedCost: 0, currency: fallbackCurrency, poolQuantity: 0, source: "no-purchase-history" };
  const supplierPrice = chosen.costValue / chosen.qty;
  const declarationFee = chosen.feeValue / chosen.qty;
  return { supplierPrice, declarationFee, landedCost: supplierPrice + declarationFee, currency: chosen.currency, poolQuantity: chosen.qty, source: "average-landed-purchase-cost" };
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
