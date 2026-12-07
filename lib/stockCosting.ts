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

import { calculateCentralStockPrice, priceAfterSetNewPrice } from "./centralStockPrice";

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
  // When an inflow was RECORDED (ms; never its approval). A Set New Price never reprices stock recorded after it (2026-12-07 owner rule), however that stock is dated.
  recorded?: number;
  // Where the event came from ("purchase", "declarer dispatch", …) — label only, for the trace.
  source?: string;
  // RATE GAP (2026-10-29): the cost above (or the reprice) needed an exchange rate to be expressed in the other currency and the
  // source had NO recorded historical rate of its own — it was expressed at the current company rate, or not at all (0). `cdf: true`
  // means the CDF figure of this event is not backed by a recorded historical rate; `usd: true` likewise for USD. Presentation-only:
  // no number in the walks below ever reads it. Read by computeMovingAverageGaps.
  gap?: RateGap;
};
export type RateGap = { cdf: boolean; usd: boolean };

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
// The ONE event order every walk uses (business day, then creation time, then inflows before outflows).
function orderedEvents(events: StockCostEvent[]): StockCostEvent[] {
  return [...events].sort((a, b) => Math.floor(a.at / DAY_MS) - Math.floor(b.at / DAY_MS) || a.order - b.order || b.quantity - a.quantity);
}

function walkMovingAverage(events: StockCostEvent[], onInflow?: (productId: string, step: CentralStockPriceStep) => void): Map<string, MovingAverageCost> {
  const sorted = orderedEvents(events);
  const result = new Map<string, MovingAverageCost>();
  // Per product, how much of each recorded inflow is still in the pool (outflows leave every part in proportion, as the average itself does) — so a price change can leave later-recorded stock at its own cost.
  const held = new Map<string, { quantity: number; recorded: number; cost: StockUnitCost }[]>();
  for (const e of sorted) {
    if (e.reprice) {
      // A deliberate price change: the price is SET, not averaged — reported to the trace as a
      // step whose inputs are the stock on hand at that moment and whose result is the new price.
      const s = result.get(e.productId) ?? { quantity: 0, unitCost: { native: 0, cdf: 0, usd: 0 } };
      const onHand = Math.max(0, s.quantity);
      // The new price covers the units recorded up to the moment it was set. Units recorded later but dated earlier are already in the pool at this point: they keep their own cost.
      const later = (held.get(e.productId) ?? []).filter((h) => h.recorded > e.order && h.quantity > 0);
      const laterQuantity = later.reduce((a, h) => a + h.quantity, 0);
      const kept = Math.min(laterQuantity, onHand);
      const priced = (k: keyof StockUnitCost) => kept > 0 ? priceAfterSetNewPrice(e.reprice![k], onHand, kept, later.reduce((a, h) => a + h.quantity * h.cost[k], 0) * (kept / laterQuantity)) : e.reprice![k];
      const price: StockUnitCost = { native: priced("native"), cdf: priced("cdf"), usd: priced("usd") };
      onInflow?.(e.productId, {
        at: e.at, order: e.order, source: e.source ?? "set new price",
        availableQuantity: onHand, availableStockValue: { native: onHand * s.unitCost.native, cdf: onHand * s.unitCost.cdf, usd: onHand * s.unitCost.usd },
        newQuantity: 0, newUnitCost: e.reprice, newStockValue: { native: 0, cdf: 0, usd: 0 }, price,
      });
      s.unitCost = price;
      result.set(e.productId, s);
      continue;
    }
    if (!e.quantity) continue;
    const s = result.get(e.productId) ?? { quantity: 0, unitCost: { native: 0, cdf: 0, usd: 0 } };
    const parts = held.get(e.productId) ?? [];
    if (e.quantity < 0) { const share = s.quantity > 0 ? Math.max(0, s.quantity + e.quantity) / s.quantity : 0; for (const h of parts) h.quantity *= share; }
    else if (e.recorded != null) { parts.push({ quantity: Math.min(e.quantity, Math.max(0, s.quantity + e.quantity)), recorded: e.recorded, cost: e.cost ?? { native: 0, cdf: 0, usd: 0 } }); held.set(e.productId, parts); }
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

// WHICH CURRENCY'S VALUE IS NOT BACKED BY A RECORDED HISTORICAL RATE (2026-10-29 "Central Stock: convert at the historical rate or show —").
// The moving average blends every inflow's per-unit cost (each already converted at its own source's rate), so a stock value in one
// currency is only as historical as every inflow still blended into it. This walks the SAME events in the SAME order as the average and
// carries the same state: an inflow into an empty pool (or an oversold one) STARTS the pool — its own gap becomes the pool's; an inflow
// into stock on hand BLENDS — any gap in either contaminates the average; a Set New Price event sets the price — its own gap becomes the
// pool's; outflows leave the average (and its gap) as they found it. Returns, per product, the currencies whose value is unavailable.
// Pure; never changes any cost. A product with no entry has no gap.
export function computeMovingAverageGaps(events: StockCostEvent[]): Map<string, RateGap> {
  const state = new Map<string, { quantity: number; gap: RateGap; recorded: { at: number; gap?: RateGap }[] }>();
  for (const e of orderedEvents(events)) {
    const s = state.get(e.productId) ?? { quantity: 0, gap: { cdf: false, usd: false }, recorded: [] };
    if (e.reprice) {
      // Stock recorded after the price change keeps its own cost, so it keeps its own gap too.
      const later = s.recorded.filter((r) => r.at > e.order);
      s.gap = { cdf: !!e.gap?.cdf || later.some((r) => !!r.gap?.cdf), usd: !!e.gap?.usd || later.some((r) => !!r.gap?.usd) }; state.set(e.productId, s); continue;
    }
    if (!e.quantity) continue;
    if (e.quantity > 0) {
      const onHand = Math.max(0, s.quantity);
      s.gap = onHand > 0 ? { cdf: s.gap.cdf || !!e.gap?.cdf, usd: s.gap.usd || !!e.gap?.usd } : { cdf: !!e.gap?.cdf, usd: !!e.gap?.usd };
      if (onHand === 0) s.recorded = [];
      if (e.recorded != null) s.recorded.push({ at: e.recorded, gap: e.gap });
    }
    s.quantity += e.quantity; state.set(e.productId, s);
  }
  const out = new Map<string, RateGap>();
  for (const [id, s] of state) if (s.gap.cdf || s.gap.usd) out.set(id, s.gap);
  return out;
}
