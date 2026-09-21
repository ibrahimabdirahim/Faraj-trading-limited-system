// THE canonical Declarer Stock unit cost (2026-09-22) — for EVERY product and EVERY declarer:
//
//   Declarer Unit Cost  = the product's Base Cost (Product.baseCost, in Product.currency)
//   Declarer Stock Value = Declarer Quantity × Declarer Unit Cost
//
// Product Base Cost is the authoritative product-level cost; the declarer stock screens, the
// Declarer Stock report and its exports, the dashboard / General Report declarer-stock value and
// the API all take the unit cost from HERE — there is no second formula and no product-specific
// case. Three price concepts stay deliberately separate:
//   • Product Base Cost      — Product.baseCost, maintained on the product form (never written here)
//   • Declarer Unit Cost     — this file: the product's base cost
//   • Central Stock Price    — lib/centralStockPrice.ts: the quantity-weighted average of receipts
// and transaction prices (purchase, declarer-dispatch snapshot, branch dispatch, sale, settlement)
// are historical facts of their own rows, never rewritten by this rule.
//
// The REAL landed cost of a declarer's purchases (supplier price + declaration fee, weighted by
// quantity) is still computed by getDeclarerStockRows as `landedCost` — it is what a Declarer
// Dispatch snapshots onto its lines, i.e. the true cost at which goods ENTER Central Stock and
// feed the Central Stock Price. It is shown as "landed cost", never as the declarer unit cost.
//
// A product whose base cost was never set (≤ 0) has no catalog price to use; rather than value its
// stock at 0, the real landed cost is used for that product and the row says so (`source`).
//
// Currency: the unit cost stays in the product's own currency. The other currency's figure converts
// at the CURRENT company rate — a base cost has no historical rate of its own (the same convention
// Central Stock uses for its base-cost fallback) — and contributes 0 when no rate exists; never an
// invented rate. Full precision; rounding is a display concern. Pure: no database, no server-only.
import { convertOneWay } from "./currencySettlementMath";

export type DeclarerUnitCostSource = "product-base-cost" | "landed-cost-fallback";
export type DeclarerUnitCost = { unitCost: number; currency: string; source: DeclarerUnitCostSource };

export function declarerUnitCost(
  product: { baseCost: number; currency: string } | null | undefined,
  landed?: { landedCost: number; currency: string },
): DeclarerUnitCost {
  if (product && product.baseCost > 0) return { unitCost: product.baseCost, currency: product.currency, source: "product-base-cost" };
  return { unitCost: landed?.landedCost ?? 0, currency: landed?.currency ?? product?.currency ?? "CDF", source: "landed-cost-fallback" };
}

export function declarerStockValue(quantity: number, cost: Pick<DeclarerUnitCost, "unitCost" | "currency">, currentRate: number | null): { native: number; cdf: number; usd: number } {
  const native = quantity * cost.unitCost;
  const cur = cost.currency === "USD" ? "USD" : "CDF";
  return {
    native,
    cdf: cur === "CDF" ? native : (convertOneWay(native, "USD", currentRate) ?? 0),
    usd: cur === "USD" ? native : (convertOneWay(native, "CDF", currentRate) ?? 0),
  };
}
