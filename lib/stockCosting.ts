// Moving weighted-average cost for Central Stock — the ONE costing rule, pure (no DB), so it can
// be unit-tested directly. lib/distribution.ts loads the stock events and feeds them here;
// nothing else in the app computes a Central Stock unit price.
//
//   receipt:  P_new = (availableStockValue + newStockValue) / (availableQuantity + newQuantity)
//             — calculateCentralStockPrice (lib/centralStockPrice.ts), the ONE place the formula is
//             written; here availableStockValue = Q_available × P_current and newStockValue =
//             Q_in × P_in
//   outflow:  quantity drops, P_current is unchanged (stock leaves AT the current average —
//             weighted average, never FIFO/LIFO)
//
// "Available" is what is actually on hand at that moment, so a purchase made after part of the
// earlier stock was dispatched averages against the REMAINING quantity, not the original one.
// Each product is walked independently, in business-date order. The same quantity sequence is
// valued three times (product's native currency, CDF, USD) — each inflow carries its own
// already-converted per-unit cost, so currencies are never averaged against each other here.

import { calculateCentralStockPrice } from "./centralStockPrice";

export type StockUnitCost = { native: number; cdf: number; usd: number };

export type StockCostEvent = {
  productId: string;
  // Business date (ms). Same-day events fall back to `order` (creation time), then inflows first.
  at: number;
  order: number;
  // Signed: > 0 stock in, < 0 stock out.
  quantity: number;
  // Per-unit cost of an inflow. Ignored for outflows.
  cost?: StockUnitCost;
};

export type MovingAverageCost = { quantity: number; unitCost: StockUnitCost };

const DAY_MS = 86_400_000;

export function computeMovingAverageCosts(events: StockCostEvent[]): Map<string, MovingAverageCost> {
  const sorted = [...events].sort((a, b) =>
    Math.floor(a.at / DAY_MS) - Math.floor(b.at / DAY_MS) || a.order - b.order || b.quantity - a.quantity);
  const result = new Map<string, MovingAverageCost>();
  for (const e of sorted) {
    if (!e.quantity) continue;
    const s = result.get(e.productId) ?? { quantity: 0, unitCost: { native: 0, cdf: 0, usd: 0 } };
    if (e.quantity > 0) {
      const cost = e.cost ?? { native: 0, cdf: 0, usd: 0 };
      // Nothing on hand (or oversold) — there is no existing value to average against, so the
      // incoming price IS the new price.
      const onHand = Math.max(0, s.quantity);
      // Available stock is valued at the current price; the new stock at its own incoming price.
      const blend = (current: number, incoming: number) => calculateCentralStockPrice({
        availableQuantity: onHand, availableStockValue: onHand * current, newQuantity: e.quantity, newStockValue: e.quantity * incoming, currentPrice: current,
      });
      s.unitCost = { native: blend(s.unitCost.native, cost.native), cdf: blend(s.unitCost.cdf, cost.cdf), usd: blend(s.unitCost.usd, cost.usd) };
    }
    s.quantity += e.quantity;
    result.set(e.productId, s);
  }
  return result;
}
