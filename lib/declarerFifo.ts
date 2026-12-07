// DECLARER STOCK — FIFO COST LAYERS (2026-11-16, owner decision after the SAVO SONA / JEFF investigation).
// PURE: no database, no rate lookup, no "server-only", no clock — scripts, tests and "use client" screens can import it.
//
// WHY: the old rule (lib/declarerStockCost.ts getDeclarerAverageLandedPurchaseCost) took ONE quantity-weighted average over EVERY purchase a declarer ever received for a product — so batches already
// dispatched kept weighting the cost of what was left — and, with purchases in both currencies, let the larger-quantity currency pool set the unit cost while the other pool was EXCLUDED.
// THIS RULE: every purchase line (and every Opening Goods row, and every positive adjustment) is its own COST LAYER with its own quantity, landed cost, currency and saved exchange rate. Approved
// dispatches (and negative adjustments) consume the OLDEST layer first; a partly consumed layer keeps its original cost; a fully consumed layer holds nothing and no longer affects the valuation.
// Remaining stock is valued from the layers that are actually left — in each layer's OWN currency. No currency pool is ever dropped and no CDF and USD amounts are averaged together.
//
// The layers are DERIVED, deterministically, from the immutable source records every time (nothing is stored, nothing historical is rewritten, no backfill is needed): a purchase line, an Opening Goods
// row, an adjustment and an approved dispatch line are the facts; the layers are their replay in a fixed order — business date, then inflows before outflows on the same date, then creation time, then id.
// Total remaining quantity is therefore always Σ inflows − Σ outflows, i.e. exactly the figure getDeclarerStockMap has always produced.
import { convertOneWay } from "./currencySettlementMath";
import { usableRate, type DisplayCurrency, type LandedCostLine, type RateGapSource } from "./declarerStockCost";

export type FifoLayerKind = "purchase" | "opening" | "adjustment";
export type FifoRefs = { purchaseId?: string; purchaseLineId?: string; supplierName?: string; invoiceNumber?: string; adjustmentId?: string; dispatchId?: string };

export type FifoInflow = {
  key: string; kind: FifoLayerKind; date: Date; createdAt: Date; id: string;
  quantity: number;
  // false = no reliable cost source exists (a positive Declarer Stock Adjustment carries a quantity only). Such units are COUNTED but never given an invented cost.
  costKnown: boolean;
  // unit purchase cost + declaration fee are PER UNIT; transportCost is the layer's TOTAL transport (already in `currency`, at the purchase's own stored rate) — never × quantity again.
  unitCost: number; declarationFee: number; transportCost: number;
  currency: string; exchangeRate: number | null; refs: FifoRefs;
};
export type FifoOutflow = { key: string; kind: "dispatch" | "adjustment"; date: Date; createdAt: Date; id: string; quantity: number; refs: FifoRefs };

// SET NEW PRICE on a declarer's stock (2026-12-03, owner decision): the units ON HAND at the price's business date are valued at the new LANDED unit price from then on — a valuation event, never a charge, a balance or a
// rewrite of anything already dispatched. Applied in the replay in order (date, then with the outflows, then creation time): a dispatch dated/created before it keeps the cost it consumed, a later one consumes the new
// cost. A layer in another currency than the price is converted at the price's own saved rate, and is left untouched when that rate is missing (never today's rate, never invented).
export type FifoReprice = { id: string; date: Date; createdAt: Date; unitCost: number; currency: string; exchangeRate: number | null };
// landedRate: the rate saved WITH the new price. It converts the repriced landed cost only (2026-12-07) — the batch's purchase facts keep converting at their own exchangeRate — so a price entered
// in one currency reads back as exactly that figure even when the batch was bought in the other currency at another rate.
export type FifoLayer = FifoInflow & { remaining: number; consumed: number; landedUnitCost: number; repricedAt?: Date; landedRate?: number | null };
// The rate that converts a layer's LANDED cost into the other currency.
export const landedRateOf = (l: FifoLayer): number | null => l.landedRate ?? l.exchangeRate;
export type FifoConsumption = { outflowKey: string; outflowKind: FifoOutflow["kind"]; layerKey: string; quantity: number; landedUnitCost: number; currency: string; exchangeRate: number | null; costKnown: boolean };
export type FifoResult = {
  layers: FifoLayer[]; consumptions: FifoConsumption[];
  // Units dispatched/removed that no layer could cover (a dispatch recorded before the stock existed): a flagged DEFICIT, never hidden. remaining = Σ layer.remaining − deficit.
  deficit: number; deficits: { outflowKey: string; quantity: number }[];
  remainingLayerQuantity: number; remaining: number;
};

const eventOrder = (a: { t: number; kind: 0 | 1; c: number; id: string }, b: { t: number; kind: 0 | 1; c: number; id: string }) => a.t - b.t || a.kind - b.kind || a.c - b.c || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const landedUnit = (i: Pick<FifoInflow, "quantity" | "unitCost" | "declarationFee" | "transportCost">) => (i.quantity > 0 ? i.unitCost + i.declarationFee + i.transportCost / i.quantity : 0);

export function replayFifo(inflowsIn: FifoInflow[], outflowsIn: FifoOutflow[], repricesIn: FifoReprice[] = []): FifoResult {
  type Ev = { t: number; kind: 0 | 1; c: number; id: string; inflow?: FifoInflow; outflow?: FifoOutflow; reprice?: FifoReprice };
  const events: Ev[] = [];
  for (const i of inflowsIn) if (i.quantity > 0) events.push({ t: i.date.getTime(), kind: 0, c: i.createdAt.getTime(), id: i.id, inflow: i }); // a line with quantity ≤ 0 contributes nothing, exactly as before
  for (const o of outflowsIn) if (o.quantity > 0) events.push({ t: o.date.getTime(), kind: 1, c: o.createdAt.getTime(), id: o.id, outflow: o });
  for (const r of repricesIn) if (r.unitCost > 0) events.push({ t: r.date.getTime(), kind: 1, c: r.createdAt.getTime(), id: r.id, reprice: r });
  events.sort(eventOrder);

  const layers: FifoLayer[] = []; const consumptions: FifoConsumption[] = []; const pending: { outflow: FifoOutflow; qty: number }[] = [];
  const take = (layer: FifoLayer, outflow: FifoOutflow, want: number): number => {
    const q = Math.min(want, layer.remaining); if (q <= 0) return 0;
    layer.remaining -= q; layer.consumed += q;
    consumptions.push({ outflowKey: outflow.key, outflowKind: outflow.kind, layerKey: layer.key, quantity: q, landedUnitCost: layer.landedUnitCost, currency: layer.currency, exchangeRate: landedRateOf(layer), costKnown: layer.costKnown });
    return q;
  };
  for (const ev of events) {
    if (ev.reprice) {
      const r = ev.reprice; const from: DisplayCurrency = r.currency === "USD" ? "USD" : "CDF"; const rate = usableRate(r.exchangeRate);
      for (const layer of layers) {
        if (!(layer.remaining > 0)) continue;
        // RECORDED AFTER THE CHANGE (2026-12-07, owner rule): a batch not yet in the books when the price was set keeps its own cost — back-dated or dated the same day alike. The RECORDING time decides, never the approval time.
        if (layer.createdAt.getTime() > r.createdAt.getTime()) continue;
        const own: DisplayCurrency = layer.currency === "USD" ? "USD" : layer.currency === "CDF" ? "CDF" : from;
        // The new price is in the price's currency; a layer held in the other currency is expressed at the price's own saved rate (CDF per USD), and skipped when there is none.
        const price = own === from ? r.unitCost : rate == null ? null : convertOneWay(r.unitCost, from, rate);
        if (price == null) continue;
        // The recorded purchase facts (supplier price, declaration fee, transport) stay as they were; only the landed cost the units are now valued at changes.
        layer.landedUnitCost = price; layer.costKnown = true; layer.repricedAt = r.date; layer.landedRate = rate;
        if (!layer.currency) layer.currency = r.currency;
      }
    } else if (ev.inflow) {
      const layer: FifoLayer = { ...ev.inflow, remaining: ev.inflow.quantity, consumed: 0, landedUnitCost: landedUnit(ev.inflow) };
      layers.push(layer);
      // Units already dispatched before this stock arrived (an earlier deficit) are covered by the first stock that arrives — they were physically sent from it.
      for (const p of pending) { if (layer.remaining <= 0) break; p.qty -= take(layer, p.outflow, p.qty); }
      for (let i = pending.length - 1; i >= 0; i--) if (pending[i].qty <= 1e-9) pending.splice(i, 1);
    } else if (ev.outflow) {
      let want = ev.outflow.quantity;
      for (const layer of layers) { if (want <= 1e-9) break; if (layer.remaining > 0) want -= take(layer, ev.outflow, want); }
      if (want > 1e-9) pending.push({ outflow: ev.outflow, qty: want });
    }
  }
  const deficits = pending.map((p) => ({ outflowKey: p.outflow.key, quantity: p.qty }));
  const deficit = deficits.reduce((a, d) => a + d.quantity, 0);
  const remainingLayerQuantity = layers.reduce((a, l) => a + l.remaining, 0);
  return { layers, consumptions, deficit: deficit + 0, deficits, remainingLayerQuantity: remainingLayerQuantity + 0, remaining: remainingLayerQuantity - deficit + 0 };
}

// ---- A layer's remaining value (own currency) -------------------------------------------------
// (unit + fee) × remaining + the layer's transport pro-rated to the units still in it.
export const layerRemainingValue = (l: FifoLayer): number => l.repricedAt && l.costKnown ? l.remaining * l.landedUnitCost + 0 : (l.costKnown ? l.remaining * (l.unitCost + l.declarationFee) + (l.quantity > 0 ? l.transportCost * (l.remaining / l.quantity) : 0) : 0) + 0;

// ---- One CURRENCY SLICE of the remaining stock ---------------------------------------------------
// Remaining layers of ONE currency (cost-known only). This is the unit every valuation helper already understands (one currency, one value, a value at the recorded rates in the other currency),
// so a product holding layers in two currencies simply has two slices — neither is ever excluded.
export type FifoSlice = {
  currency: string; quantity: number; layers: number;
  supplierPrice: number; declarationFee: number; transportCost: number; landedCost: number; stockValue: number;
  // The slice's remaining layers as the cost lines landedCostInOtherCurrency expects (quantity = what is LEFT; transport pro-rated) — so the other-currency value uses each layer's OWN saved rate.
  lines: LandedCostLine[];
};
export function fifoSlices(result: FifoResult): FifoSlice[] {
  const by = new Map<string, { qty: number; goods: number; fee: number; transport: number; adj: number; layers: number; lines: LandedCostLine[] }>();
  for (const l of result.layers) {
    if (!(l.remaining > 0) || !l.costKnown) continue;
    const g = by.get(l.currency) ?? { qty: 0, goods: 0, fee: 0, transport: 0, adj: 0, layers: 0, lines: [] };
    const tShare = l.quantity > 0 ? l.transportCost * (l.remaining / l.quantity) : 0;
    g.qty += l.remaining; g.goods += l.remaining * l.unitCost; g.fee += l.remaining * l.declarationFee; g.transport += tShare; g.layers++;
    // A repriced layer is valued at its new landed price: the difference to its recorded cost is carried as one adjustment, so supplier price / fee / transport stay the recorded facts.
    if (l.repricedAt) g.adj += l.remaining * l.landedUnitCost - (l.remaining * (l.unitCost + l.declarationFee) + tShare);
    g.lines.push(l.repricedAt
      ? { quantity: l.remaining, unitCost: l.landedUnitCost, declarationFee: 0, transportCost: 0, currency: l.currency, exchangeRate: landedRateOf(l), source: l.kind === "opening" ? "opening" : "purchase" }
      : { quantity: l.remaining, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: tShare, currency: l.currency, exchangeRate: l.exchangeRate, source: l.kind === "opening" ? "opening" : "purchase" });
    by.set(l.currency, g);
  }
  return [...by.entries()].map(([currency, g]) => {
    const supplierPrice = g.goods / g.qty, declarationFee = g.fee / g.qty, transportCost = g.transport / g.qty;
    const stockValue = g.goods + g.fee + g.transport + g.adj + 0;
    return { currency, quantity: g.qty, layers: g.layers, supplierPrice, declarationFee, transportCost, landedCost: g.adj === 0 ? supplierPrice + declarationFee + transportCost : stockValue / g.qty, stockValue, lines: g.lines };
  });
}

// The remaining quantity that has NO reliable cost (positive adjustments) — counted in stock, shown in the row, never valued with an invented cost.
export const unknownCostQuantity = (result: FifoResult): number => result.layers.reduce((a, l) => a + (l.costKnown ? 0 : l.remaining), 0) + 0;

// What a dispatch of `quantity` units would consume RIGHT NOW (oldest layers first among the layers still holding stock) — the dispatch form's cost preview and the per-currency split of the lines it creates.
// Units beyond what the layers hold are reported as `shortfall` (the stock check refuses them before this matters).
export type FifoDraw = { currency: string; quantity: number; landedUnitCost: number; exchangeRate: number | null; costKnown: boolean; layerKey: string };
// The minimum a layer needs to be drawn from — a FifoLayer, or the light copy the dispatch form receives from the server.
export type FifoDrawable = { key: string; remaining: number; landedUnitCost: number; currency: string; exchangeRate: number | null; costKnown: boolean; purchaseUnitCost?: number };
// Several requested quantities of the SAME product (one dispatch can list a product on more than one line) drawn in order: each draw sees what the earlier ones already took.
export function previewFifoDraws(layers: FifoDrawable[], quantities: number[]): { draws: FifoDraw[]; shortfall: number }[] {
  const left = layers.map((l) => l.remaining);
  return quantities.map((quantity) => {
    let want = quantity; const draws: FifoDraw[] = [];
    layers.forEach((l, i) => {
      if (want <= 1e-9 || !(left[i] > 0)) return;
      const q = Math.min(want, left[i]); want -= q; left[i] -= q;
      draws.push({ currency: l.currency, quantity: q, landedUnitCost: l.landedUnitCost, exchangeRate: l.exchangeRate, costKnown: l.costKnown, layerKey: l.key });
    });
    return { draws, shortfall: Math.max(0, want) + 0 };
  });
}
export const previewFifoDraw = (source: { layers: FifoDrawable[] }, quantity: number) => previewFifoDraws(source.layers, [quantity])[0];

// A draw grouped by currency: the quantity, and the landed cost per unit in THAT currency over ALL units drawn (units with no cost source count at 0 — counted, never given an invented cost).
export function groupDrawByCurrency(draws: FifoDraw[]): { currency: string; quantity: number; unitCost: number; exchangeRate: number | null; unknownCostQuantity: number }[] {
  const by = new Map<string, { qty: number; value: number; unknown: number; rateQty: number; rateSum: number }>();
  for (const d of draws) {
    const g = by.get(d.currency) ?? { qty: 0, value: 0, unknown: 0, rateQty: 0, rateSum: 0 };
    g.qty += d.quantity;
    if (d.costKnown) g.value += d.quantity * d.landedUnitCost; else g.unknown += d.quantity;
    const r = usableRate(d.exchangeRate); if (r != null) { g.rateQty += d.quantity; g.rateSum += d.quantity * r; }
    by.set(d.currency, g);
  }
  return [...by.entries()].map(([currency, g]) => ({ currency, quantity: g.qty, unitCost: g.qty > 0 ? g.value / g.qty : 0, exchangeRate: g.rateQty === g.qty && g.qty > 0 ? g.rateSum / g.rateQty : null, unknownCostQuantity: g.unknown }));
}

// The single cost a DeclarerDispatchLine carries (one unitCost + one currency — what Central Stock's valuation reads), from the layers a dispatch line consumes.
// ONE currency consumed (the normal case) → exactly that cost in that currency. SEVERAL currencies consumed → the whole line expressed in the currency holding most units, each other currency's cost
// converted at ITS OWN layers' saved rate when they all have one, else at the dispatch's own historical rate (the rate recorded WITH the dispatch) — never silently today's rate and never dropped;
// with neither rate available the line cannot be costed and the caller must refuse it with this message. The exact per-layer costs always stay available from the replay.
export type FifoLineCost = { ok: true; unitCost: number; currency: string; mixedCurrency: boolean; unknownCostQuantity: number } | { ok: false; error: string };
export function fifoLineCost(draws: FifoDraw[], dispatchRate: number | null): FifoLineCost {
  const groups = groupDrawByCurrency(draws.filter((d) => d.quantity > 0));
  if (groups.length === 0) return { ok: true, unitCost: 0, currency: "USD", mixedCurrency: false, unknownCostQuantity: 0 };
  const unknown = groups.reduce((a, g) => a + g.unknownCostQuantity, 0);
  if (groups.length === 1) return { ok: true, unitCost: groups[0].unitCost, currency: groups[0].currency, mixedCurrency: false, unknownCostQuantity: unknown };
  const dominant = [...groups].sort((a, b) => b.quantity - a.quantity)[0];
  let value = 0, qty = 0;
  for (const g of groups) {
    const native = g.quantity * g.unitCost; qty += g.quantity;
    if (g.currency === dominant.currency) { value += native; continue; }
    const r = g.exchangeRate ?? usableRate(dispatchRate);
    const c = native === 0 ? 0 : r == null ? null : convertOneWay(native, toDisp(g.currency), r);
    if (c == null) return { ok: false, error: `This stock was bought in both ${dominant.currency} and ${g.currency}, and there is no exchange rate to express the ${g.currency} part in ${dominant.currency} (none was saved on its purchase and this dispatch has none). Enter an exchange rate on the dispatch and try again.` };
    value += c;
  }
  return { ok: true, unitCost: qty > 0 ? value / qty : 0, currency: dominant.currency, mixedCurrency: true, unknownCostQuantity: unknown };
}
const toDisp = (c: string): DisplayCurrency => (c === "USD" ? "USD" : "CDF");

// ---- Value of a slice in the OTHER currency at the layers' own saved rates (null = a layer has no usable rate; never the company's current rate) ----
export function sliceValueInOther(slice: FifoSlice, target: DisplayCurrency): { value: number | null; missing: RateGapSource[] } {
  const from: DisplayCurrency = slice.currency === "USD" ? "USD" : "CDF";
  if (from === target) return { value: slice.stockValue, missing: [] };
  let total = 0; const missing = new Set<RateGapSource>();
  for (const l of slice.lines) {
    const v = l.quantity * (l.unitCost + l.declarationFee) + (l.transportCost ?? 0); const r = usableRate(l.exchangeRate);
    const c = v === 0 ? 0 : r == null ? null : convertOneWay(v, from, r);
    if (c == null) { missing.add(l.source ?? "purchase"); continue; }
    total += c;
  }
  return missing.size > 0 ? { value: null, missing: [...missing] } : { value: total + 0, missing: [] };
}
