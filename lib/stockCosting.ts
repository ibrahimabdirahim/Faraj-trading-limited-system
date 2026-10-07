// Moving weighted-average cost for Central Stock — the ONE costing rule, pure (no DB), so it can
// be unit-tested directly. lib/distribution.ts loads the stock events and feeds them here;
// nothing else in the app computes a Central Stock unit price.
//
//   receipt:  P_new = (availableStockValue + newStockValue) / (availableQuantity + newQuantity)
//             — calculateCentralStockPrice (lib/centralStockPrice.ts), the ONE place the formula is
//             written; here availableStockValue = Q_available × P_current and newStockValue =
//             Q_in × P_in — VALUES and QUANTITIES, never an average of two unit prices
//   outflow:  quantity drops, P_current is unchanged (stock leaves AT the current average —
//             weighted average, never FIFO/LIFO)
//
// "Available" is what is actually on hand at that moment, so a purchase made after part of the
// earlier stock was dispatched averages against the REMAINING quantity, not the original one.
// Each product is walked independently, in business-date order. The same quantity sequence is
// valued three times (product's native currency, CDF, USD) — each inflow carries its own
// already-converted per-unit cost, so currencies are never averaged against each other here.
// Nothing in this file reads a Product Base Cost, a Declarer Unit Cost, an average landed
// purchase cost or a last purchase price: an inflow's cost is whatever the loader attached to
// THAT event (its own purchase line, its own dispatch snapshot, …).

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
  // SET NEW PRICE (2026-10-07): a quantity-0 valuation event — the running price becomes exactly
  // this (the stock on hand is carried at it from here on; the next receipt blends against it
  // through the same formula; outflows leave at it). Walked in the same date/creation order as
  // every other event. Never an inflow or outflow: `quantity` is 0 and ignored.
  reprice?: StockUnitCost;
  // Where the event came from ("purchase", "declarer dispatch", …) — label only, for the trace.
  source?: string;
};

export type MovingAverageCost = { quantity: number; unitCost: StockUnitCost };

// One inflow's four formula inputs and the price they produced — the audit trail behind a
// Central Stock Price, so any displayed price can be read back to its actual rows.
export type CentralStockPriceStep = {
  at: number; order: number; source: string;
  availableQuantity: number; availableStockValue: StockUnitCost;
  newQuantity: number; newUnitCost: StockUnitCost; newStockValue: StockUnitCost;
  price: StockUnitCost;
};

const DAY_MS = 86_400_000;

// The one walk. `onInflow` (trace only) receives every inflow's inputs and result; the numbers
// it reports are exactly the ones fed to calculateCentralStockPrice — not recomputed.
function walkMovingAverage(events: StockCostEvent[], onInflow?: (productId: string, step: CentralStockPriceStep) => void): Map<string, MovingAverageCost> {
  const sorted = [...events].sort((a, b) =>
    Math.floor(a.at / DAY_MS) - Math.floor(b.at / DAY_MS) || a.order - b.order || b.quantity - a.quantity);
  const result = new Map<string, MovingAverageCost>();
  for (const e of sorted) {
    if (e.reprice) {
      // A deliberate price change: the price is SET, not averaged — reported to the trace as a
      // step whose inputs are the stock on hand at that moment and whose result is the new price.
      const s = result.get(e.productId) ?? { quantity: 0, unitCost: { native: 0, cdf: 0, usd: 0 } };
      const onHand = Math.max(0, s.quantity);
      onInflow?.(e.productId, {
        at: e.at, order: e.order, source: e.source ?? "set new price",
        availableQuantity: onHand, availableStockValue: { native: onHand * s.unitCost.native, cdf: onHand * s.unitCost.cdf, usd: onHand * s.unitCost.usd },
        newQuantity: 0, newUnitCost: e.reprice, newStockValue: { native: 0, cdf: 0, usd: 0 }, price: e.reprice,
      });
      s.unitCost = e.reprice;
      result.set(e.productId, s);
      continue;
    }
    if (!e.quantity) continue;
    const s = result.get(e.productId) ?? { quantity: 0, unitCost: { native: 0, cdf: 0, usd: 0 } };
    if (e.quantity > 0) {
      const cost = e.cost ?? { native: 0, cdf: 0, usd: 0 };
      // Nothing on hand (or oversold) — there is no existing value to average against, so the
      // incoming price IS the new price.
      const onHand = Math.max(0, s.quantity);
      const availableStockValue: StockUnitCost = { native: onHand * s.unitCost.native, cdf: onHand * s.unitCost.cdf, usd: onHand * s.unitCost.usd };
      const newStockValue: StockUnitCost = { native: e.quantity * cost.native, cdf: e.quantity * cost.cdf, usd: e.quantity * cost.usd };
      // Available stock is valued at the current price; the new stock at its own incoming price.
      const blend = (current: number, availableValue: number, newValue: number) => calculateCentralStockPrice({
        availableQuantity: onHand, availableStockValue: availableValue, newQuantity: e.quantity, newStockValue: newValue, currentPrice: current,
      });
      const price: StockUnitCost = {
        native: blend(s.unitCost.native, availableStockValue.native, newStockValue.native),
        cdf: blend(s.unitCost.cdf, availableStockValue.cdf, newStockValue.cdf),
        usd: blend(s.unitCost.usd, availableStockValue.usd, newStockValue.usd),
      };
      onInflow?.(e.productId, { at: e.at, order: e.order, source: e.source ?? "stock in", availableQuantity: onHand, availableStockValue, newQuantity: e.quantity, newUnitCost: cost, newStockValue, price });
      s.unitCost = price;
    }
    s.quantity += e.quantity;
    result.set(e.productId, s);
  }
  return result;
}

export function computeMovingAverageCosts(events: StockCostEvent[]): Map<string, MovingAverageCost> {
  return walkMovingAverage(events);
}

// The same walk, reporting every inflow of ONE product (all products' events are walked, so the
// order/interleaving is identical to what the screens compute). `final` is exactly what
// computeMovingAverageCosts returns for that product.
export function traceMovingAverageCost(events: StockCostEvent[], productId: string): { steps: CentralStockPriceStep[]; outflows: StockCostEvent[]; final: MovingAverageCost | undefined } {
  const steps: CentralStockPriceStep[] = [];
  const result = walkMovingAverage(events, (id, step) => { if (id === productId) steps.push(step); });
  const outflows = events.filter((e) => e.productId === productId && e.quantity < 0);
  return { steps, outflows, final: result.get(productId) };
}
