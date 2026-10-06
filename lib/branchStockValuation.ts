// BRANCH STOCK CARRYING VALUE (2026-10-07 "Branch Stock valuation — inventory value moves with the
// goods"). Pure: no database, no server-only, so screens, scripts and tests share it.
//
// A branch's stock of one product is valued at the Central Stock carrying cost the goods LEFT
// Central with — the `inventoryUnitCost` snapshotted on each approved Branch Goods Dispatch line at
// approval (see BranchGoodsDispatchLine's schema comment) — never Product.baseCost, never the
// dispatch's transfer price (unitPrice, the branch's receivable), never today's Central price.
//
//   Branch Unit Cost  = Σ(dispatched qty × snapshot) / Σ(dispatched qty)   — over every COSTED inflow
//   Branch Stock Value = costed units on hand × Branch Unit Cost
//
// The average is the same quantity-weighted formula Central Stock uses (calculateCentralStockPrice,
// with nothing available yet: Σ value / Σ quantity) — a perpetual average over the FULL costed pool,
// the same "total in − total out, no per-batch depletion" model Declarer Stock already uses; it is
// how two dispatches at 2,100 and 2,300 give 2,166.67 and how an earlier snapshot is never rewritten
// by a later one. Pools are per currency (each snapshot carries its own): the pool with the larger
// quantity supplies the unit cost in ITS currency — never blended across currencies at a rate — and a
// minority-currency pool's units are reported as uncosted rather than valued at a guessed rate.
//
// UNCOSTED units — inflows that carry no snapshot: every dispatch line approved before the column
// existed (NULL), stock received straight at the branch (StockReceipt) and positive adjustments —
// are counted and reported (`uncostedQuantity`), never valued: no base cost, no invented figure.
// Outflows (goods returned to Central, negative adjustments) are taken from the uncosted units first
// and only then from the costed pool at the current average, so a captured value is only released
// when the units it belongs to can no longer be on hand. The value of the costed units is always
// exactly what left Central for them.
import { calculateCentralStockPrice } from "./centralStockPrice";

export type BranchStockInflow = { quantity: number; unitCost: number | null; currency: string | null };
export type BranchStockValuation = {
  // The weighted carrying unit cost of the costed pool, in `currency` (0 / the fallback currency when nothing is costed).
  unitCost: number; currency: string;
  // Units on hand that carry a captured cost, and units on hand whose cost was never captured.
  costedQuantity: number; uncostedQuantity: number;
  // costedQuantity × unitCost — the inventory carrying value of this stock.
  value: number;
};

export function branchStockValuation(
  inflows: BranchStockInflow[], uncostedInflow: number, outflow: number, fallbackCurrency: string,
): BranchStockValuation {
  const pools = new Map<string, { qty: number; value: number }>();
  let uncostedIn = uncostedInflow > 0 ? uncostedInflow : 0;
  for (const f of inflows) {
    if (!(f.quantity > 0)) continue;
    if (f.unitCost == null || f.currency == null || !Number.isFinite(f.unitCost)) { uncostedIn += f.quantity; continue; }
    const pool = pools.get(f.currency) ?? { qty: 0, value: 0 };
    pool.qty += f.quantity; pool.value += f.quantity * f.unitCost;
    pools.set(f.currency, pool);
  }
  let chosen: { currency: string; qty: number; value: number } | null = null;
  for (const [currency, pool] of pools) { if (!chosen || pool.qty > chosen.qty) chosen = { currency, ...pool }; }
  for (const [currency, pool] of pools) if (chosen && currency !== chosen.currency) uncostedIn += pool.qty;
  const out = outflow > 0 ? outflow : 0;
  // Outflows leave the uncosted units first, then the costed pool.
  const uncostedOnHand = Math.max(0, uncostedIn - out);
  const outFromCosted = Math.max(0, out - uncostedIn);
  const costedOnHand = chosen ? chosen.qty - outFromCosted : 0;
  // The ONE weighted-average formula, with nothing available yet: Σ value ÷ Σ quantity.
  const unitCost = chosen ? calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: chosen.qty, newStockValue: chosen.value }) : 0;
  return { unitCost, currency: chosen?.currency ?? fallbackCurrency, costedQuantity: costedOnHand, uncostedQuantity: uncostedOnHand, value: costedOnHand * unitCost + 0 };
}
