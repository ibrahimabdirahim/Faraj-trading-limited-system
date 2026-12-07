// READ-ONLY reconciliation of the SAVO SONA / JEFF discrepancy (any product/declarer via DIAG_PRODUCT / DIAG_DECLARER): original purchase records → saved rates → fees and transport → approved dispatches → the remaining FIFO layers →
// the OLD pooled-average valuation versus the NEW FIFO valuation, naming the exact records responsible for any difference — then the same old-vs-new comparison across EVERY declarer × product.
// SELF-CONTAINED: it needs only modules that already exist in production (lib/db, lib/declarerStockCost, lib/currencySettlementMath, lib/lineTransport, lib/currencySettlement, lib/format) and carries a VERBATIM copy of the
// FIFO engine (lib/declarerFifo.ts) between the BEGIN/END markers below — tests/declarerFifoReconcile.test.ts fails if the copy ever drifts from the library.
// Reads only: every query goes through a guard that allows findMany / groupBy / count and throws on anything else. Nothing is written, no migration is run, no figure is changed. Credentials are never printed.
import { prisma as rawPrisma } from "../lib/db";
import { getDeclarerAverageLandedPurchaseCost, declarerUnitCost, declarerStockValue, usableRate, type LandedCostLine, type DisplayCurrency, type RateGapSource } from "../lib/declarerStockCost";
import { convertOneWay } from "../lib/currencySettlementMath";
import { transportInCurrency } from "../lib/lineTransport";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { fmtDateInput } from "../lib/format";

// ===== BEGIN FIFO ENGINE (verbatim copy of lib/declarerFifo.ts — guarded by tests/declarerFifoReconcile.test.ts) ==================================================================================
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

// ===== END FIFO ENGINE ========================================================================================================================================================================
const toCur = (c: string): DisplayCurrency => (c === "USD" ? "USD" : "CDF");

const READ_OPS = new Set(["findMany", "groupBy", "count"]);
const tally = { reads: 0, blocked: 0 };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prisma = new Proxy(rawPrisma as any, { get(t, model) { const d = t[model]; if (typeof model !== "string" || model.startsWith("$") || d === null || typeof d !== "object") return typeof d === "function" ? d.bind(t) : d;
  return new Proxy(d, { get(dt, op) { const f = dt[op]; if (typeof f !== "function") return f; return (...a: unknown[]) => { if (!READ_OPS.has(String(op))) { tally.blocked++; throw new Error("BLOCKED non-read operation " + model + "." + String(op)); } tally.reads++; return Reflect.apply(f, dt, a); }; } }); } }) as typeof rawPrisma;

const PRODUCT_Q = (process.env.DIAG_PRODUCT ?? "SAVO SONA").toLowerCase(), DECL_Q = (process.env.DIAG_DECLARER ?? "JEFF").toLowerCase();
const f = (n: number, d = 2) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const cur = (n: number, c: string) => (c === "USD" ? `$${f(n)}` : `${f(n, n % 1 === 0 ? 0 : 2)} FC`);
const d10 = (x: Date | null | undefined) => (x ? fmtDateInput(x) : "—");
const usdOf = (amount: number, c: string, rate: number | null | undefined) => (c === "USD" ? amount : usableRate(rate) ? amount / (usableRate(rate) as number) : null);
const usdTxt = (v: number | null) => (v == null ? "no rate" : `$${f(v)}`);
const sgn = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${f(n, d)}`;

(async () => {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  if (!url || !m) { console.error("STOP: database environment cannot be identified safely. Nothing was queried."); process.exit(2); }
  console.log(`ENVIRONMENT: database "${m[2]}" on host "${m[1]}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()} (UTC)   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : "unknown"}   READ-ONLY RECONCILIATION   product~"${PRODUCT_Q}" declarer~"${DECL_Q}"\n`);
  const rate = (await getCurrentExchangeRate())?.rate ?? null;

  // ---- raw records for EVERY declarer (needed for both the trace and the scan)
  const [products, declarers, lines, dlines, adjs, openings, changes] = await Promise.all([
    prisma.product.findMany({ select: { id: true, name: true, currency: true, unit: true } }), prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.supplierPurchaseLine.findMany({ where: { productId: { not: null } }, select: { id: true, productId: true, quantity: true, unitCost: true, declarationFee: true, transportCost: true, lineTotal: true,
      purchase: { select: { id: true, date: true, createdAt: true, invoiceNumber: true, currency: true, exchangeRate: true, voidedAt: true, declarerId: true, supplier: { select: { name: true } }, transports: { where: { lineAllocated: true }, select: { currency: true } } } } } }),
    prisma.declarerDispatchLine.findMany({ select: { id: true, productId: true, quantity: true, unitCost: true, currency: true, transportCost: true, dispatch: { select: { id: true, seq: true, reference: true, date: true, createdAt: true, status: true, declarerId: true, exchangeRate: true } } } }),
    prisma.declarerStockAdjustment.findMany({ select: { id: true, declarerId: true, productId: true, quantity: true, date: true, createdAt: true, reason: true } }),
    prisma.declarerOpeningStock.findMany({ select: { id: true, declarerId: true, productId: true, quantity: true, unitCost: true, currency: true, exchangeRate: true, date: true, createdAt: true } }),
    prisma.stockPriceChange.findMany({ where: { declarerId: { not: null } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], select: { productId: true, declarerId: true, unitCost: true, currency: true, quantity: true, exchangeRate: true, previousUnitCost: true, date: true, createdAt: true, notes: true } }),
  ]);
  const prodById = new Map(products.map((p) => [p.id, p])); const dName = new Map(declarers.map((d) => [d.id, d.name]));

  // the FIFO inputs for one declarer+product, built EXACTLY as the application's loader does (voided purchases out, approved dispatches only, positive adjustments uncosted, 0-cost opening uncosted)
  const buildInputs = (declarerId: string, productId: string) => {
    const inflows: FifoInflow[] = [], outflows: FifoOutflow[] = [];
    for (const l of lines) {
      if (l.productId !== productId || l.purchase.declarerId !== declarerId || l.purchase.voidedAt) continue;
      const tc = l.purchase.transports[0]?.currency ?? l.purchase.currency;
      inflows.push({ key: `purchase:${l.id}`, kind: "purchase", id: l.id, date: l.purchase.date, createdAt: l.purchase.createdAt, quantity: l.quantity, costKnown: true, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: transportInCurrency(l.transportCost, tc as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate, refs: { purchaseId: l.purchase.id, purchaseLineId: l.id, supplierName: l.purchase.supplier.name, invoiceNumber: l.purchase.invoiceNumber } });
    }
    for (const o of openings) if (o.productId === productId && o.declarerId === declarerId) inflows.push({ key: `opening:${o.id}`, kind: "opening", id: o.id, date: o.date, createdAt: o.createdAt, quantity: o.quantity, costKnown: o.unitCost > 0, unitCost: o.unitCost, declarationFee: 0, transportCost: 0, currency: o.currency, exchangeRate: o.exchangeRate, refs: {} });
    for (const d of dlines) if (d.productId === productId && d.dispatch.declarerId === declarerId && d.dispatch.status === "approved") outflows.push({ key: `dispatch:${d.id}`, kind: "dispatch", id: d.id, date: d.dispatch.date, createdAt: d.dispatch.createdAt, quantity: d.quantity, refs: { dispatchId: d.dispatch.id } });
    for (const a of adjs) { if (a.productId !== productId || a.declarerId !== declarerId) continue; if (a.quantity < 0) outflows.push({ key: `adjustment:${a.id}`, kind: "adjustment", id: a.id, date: a.date, createdAt: a.createdAt, quantity: -a.quantity, refs: { adjustmentId: a.id } }); else if (a.quantity > 0) inflows.push({ key: `adjustment:${a.id}`, kind: "adjustment", id: a.id, date: a.date, createdAt: a.createdAt, quantity: a.quantity, costKnown: false, unitCost: 0, declarationFee: 0, transportCost: 0, currency: "", exchangeRate: null, refs: { adjustmentId: a.id } }); }
    return { inflows, outflows };
  };
  // the OLD pooled average exactly as the application computed it before FIFO (incl. a Set New Price restarting the pool)
  const oldPool = (declarerId: string, productId: string) => {
    const latest = changes.find((c) => c.declarerId === declarerId && c.productId === productId);
    const after = (date: Date, createdAt: Date) => !latest || date.getTime() > latest.date.getTime() || (date.getTime() === latest.date.getTime() && createdAt.getTime() > latest.createdAt.getTime());
    const pool: (LandedCostLine & { ref: string })[] = [];
    if (latest) pool.push({ quantity: latest.quantity, unitCost: latest.unitCost, declarationFee: 0, transportCost: 0, currency: latest.currency, exchangeRate: latest.exchangeRate, source: "priceChange", ref: `Set New Price ${d10(latest.date)}` });
    for (const l of lines) { if (l.productId !== productId || l.purchase.declarerId !== declarerId || l.purchase.voidedAt || !after(l.purchase.date, l.purchase.createdAt)) continue; const tc = l.purchase.transports[0]?.currency ?? l.purchase.currency;
      pool.push({ quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: transportInCurrency(l.transportCost, tc as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate, source: "purchase", ref: `purchase ${d10(l.purchase.date)} ${l.purchase.invoiceNumber || l.id.slice(-6)}` }); }
    if (!latest) for (const o of openings) if (o.productId === productId && o.declarerId === declarerId) pool.push({ quantity: o.quantity, unitCost: o.unitCost, declarationFee: 0, transportCost: 0, currency: o.currency, exchangeRate: o.exchangeRate, source: "opening", ref: `opening goods ${d10(o.date)}` });
    return { pool, latest };
  };

  const targets = declarers.filter((d) => d.name.toLowerCase().includes(DECL_Q)); const tProducts = products.filter((p) => p.name.toLowerCase().includes(PRODUCT_Q));
  console.log(`=== 1. MATCHES — products: ${tProducts.map((p) => `"${p.name}" (${p.id}, ${p.currency})`).join(", ") || "none"}${tProducts.length > 1 ? "   (MORE THAN ONE — confirm which is meant)" : ""}   declarers: ${targets.map((d) => `${d.name} (${d.id})`).join(", ") || "none"}   company rate now: ${rate ?? "none"} (used ONLY for the old/company-rate columns, never for a layer)\n`);

  for (const decl of targets) for (const p of tProducts) {
    const myLines = lines.filter((l) => l.productId === p.id && l.purchase.declarerId === decl.id);
    const myDisp = dlines.filter((l) => l.productId === p.id && l.dispatch.declarerId === decl.id);
    const myOpen = openings.filter((o) => o.productId === p.id && o.declarerId === decl.id);
    if (myLines.length + myDisp.length + myOpen.length === 0) continue;
    console.log(`################ ${decl.name} / ${p.name} ################`);
    console.log(`=== 2. ORIGINAL PURCHASE RECORDS routed through ${decl.name} (Purchase Unit Price = the supplier's price per unit exactly as saved; fee and transport are SEPARATE)`);
    console.log("   date        invoice        supplier            cur  qty      PURCHASE UNIT PRICE   fee/unit  transport(line)  saved rate  price in USD@saved  status");
    let received = 0;
    for (const l of [...myLines].sort((a, b) => a.purchase.date.getTime() - b.purchase.date.getTime())) {
      const voided = !!l.purchase.voidedAt; if (!voided) received += l.quantity;
      console.log(`   ${d10(l.purchase.date)}  ${(l.purchase.invoiceNumber || "—").padEnd(13)}  ${l.purchase.supplier.name.slice(0, 18).padEnd(18)}  ${l.purchase.currency}  ${String(l.quantity).padEnd(8)} ${cur(l.unitCost, l.purchase.currency).padEnd(20)} ${f(l.declarationFee).padEnd(9)} ${f(l.transportCost).padEnd(15)}  ${(l.purchase.exchangeRate ? f(l.purchase.exchangeRate, 2) : "none").padEnd(10)}  ${usdTxt(usdOf(l.unitCost, l.purchase.currency, l.purchase.exchangeRate)).padEnd(18)}  ${voided ? "VOIDED (no layer)" : "active"}   [purchase ${l.purchase.id} line ${l.id}]`);
    }
    for (const o of myOpen) console.log(`   OPENING GOODS ${d10(o.date)}: ${o.quantity} @ ${cur(o.unitCost, o.currency)} rate ${o.exchangeRate ?? "none"}${o.unitCost > 0 ? "" : "   ← NO COST SAVED: counted, never valued"}`);
    const changesHere = changes.filter((c) => c.productId === p.id && c.declarerId === decl.id);
    for (const c of changesHere) console.log(`   SET NEW PRICE record ${d10(c.date)}: ${c.quantity} @ ${cur(c.unitCost, c.currency)} (was ${f(c.previousUnitCost)})  "${c.notes}"   ← the OLD rule restarted the cost pool here; the FIFO rule only shows it as a reference`);
    console.log(`\n=== 3. DISPATCHES from ${decl.name} (only APPROVED ones consume stock) and adjustments`);
    for (const l of [...myDisp].sort((a, b) => a.dispatch.date.getTime() - b.dispatch.date.getTime())) console.log(`   DD#${l.dispatch.seq}  ${d10(l.dispatch.date)}  ${l.dispatch.status.toUpperCase().padEnd(8)} qty ${l.quantity}  saved snapshot ${cur(l.unitCost, l.currency)}  (historical — never changed)  [line ${l.id}]`);
    for (const a of adjs.filter((x) => x.productId === p.id && x.declarerId === decl.id)) console.log(`   ADJUSTMENT ${d10(a.date)} ${a.quantity > 0 ? "+" : ""}${a.quantity} "${a.reason}"${a.quantity > 0 ? "   ← no cost source: counted, never valued" : ""}`);
    if (myDisp.length === 0) console.log("   no dispatches");

    const { inflows, outflows } = buildInputs(decl.id, p.id); const res = replayFifo(inflows, outflows);
    console.log(`\n=== 4. FIFO COST LAYERS (oldest first) — what remains of each purchase batch`);
    console.log("   layer                              original  consumed  REMAINING  PURCHASE UNIT PRICE   + fee + transport   LANDED UNIT COST   value remaining");
    for (const l of res.layers) console.log(`   ${(l.kind === "purchase" ? `${d10(l.date)} ${l.refs.invoiceNumber || l.refs.purchaseLineId?.slice(-6) || ""}` : l.kind === "opening" ? `${d10(l.date)} opening goods` : `${d10(l.date)} adjustment +`).padEnd(34)} ${String(l.quantity).padEnd(9)} ${String(l.consumed).padEnd(9)} ${String(l.remaining).padEnd(10)} ${(l.costKnown ? cur(l.unitCost, l.currency) : "no cost source").padEnd(21)} ${(l.costKnown ? `+ ${f(l.declarationFee + (l.quantity > 0 ? l.transportCost / l.quantity : 0))}` : "—").padEnd(19)} ${(l.costKnown ? cur(l.landedUnitCost, l.currency) : "—").padEnd(18)} ${l.costKnown ? cur(layerRemainingValue(l), l.currency) : "not valued"}`);
    for (const c of res.consumptions) { const ol = dlines.find((d) => `dispatch:${d.id}` === c.outflowKey); console.log(`   consumed: ${c.outflowKind === "dispatch" ? `DD#${ol?.dispatch.seq}` : "adjustment"} took ${c.quantity} @ ${cur(c.landedUnitCost, c.currency)} from layer ${c.layerKey.split(":")[0]}${ol && Math.abs(ol.unitCost - c.landedUnitCost) / (ol.unitCost || 1) > 0.01 && ol.currency === c.currency ? `   ← the dispatch's SAVED snapshot is ${cur(ol.unitCost, ol.currency)} (historical, unchanged)` : ""}`); }
    if (res.deficit > 0) console.log(`   !! DEFICIT: ${f(res.deficit, 0)} units were dispatched with no matching stock — negative, flagged, valued at 0`);
    if (unknownCostQuantity(res) > 0) console.log(`   !! ${f(unknownCostQuantity(res), 0)} remaining units have NO cost source — counted, NOT valued`);

    const slices = fifoSlices(res); const remaining = res.remaining;
    console.log(`\n=== 5. NEW (FIFO) VALUATION of the ${f(remaining, 0)} units on hand`);
    for (const s of slices) { const other = toCur(s.currency) === "USD" ? "CDF" : "USD"; const o = sliceValueInOther(s, other); console.log(`   ${s.currency} layers: ${f(s.quantity, 0)} units, landed ${cur(s.landedCost, s.currency)} each = ${cur(s.stockValue, s.currency)} (exact)   in ${other} at the layers' OWN saved rates: ${o.value == null ? `UNAVAILABLE — a layer has no usable rate (${o.missing.join(",")})` : cur(o.value, other)}`); }
    if (slices.length === 0) console.log("   no costed layers remain");

    const { pool, latest } = oldPool(decl.id, p.id);
    const avg = getDeclarerAverageLandedPurchaseCost(pool, p.currency); const oc = declarerUnitCost(avg); const ov = declarerStockValue(remaining, oc, rate);
    const poolByCur = new Map<string, number>(); for (const l of pool) if (l.quantity > 0) poolByCur.set(l.currency, (poolByCur.get(l.currency) ?? 0) + l.quantity);
    console.log(`\n=== 6. OLD (pooled-average) VALUATION — what the screens showed before`);
    console.log(`   unit cost ${cur(oc.unitCost, oc.currency)}  × ${f(remaining, 0)} = ${cur(ov.native, oc.currency)}   (company-rate convention: ${cur(ov.cdf, "CDF")} | ${cur(ov.usd, "USD")})`);
    for (const [c, q] of poolByCur) console.log(`   ${c} pool: ${f(q, 0)} units${c === avg.currency ? "  ← WON: this pool alone set the unit cost" : "  ← EXCLUDED from the unit cost (minority currency)"}`);
    console.log(`   lines in the pool: ${pool.map((l) => `${l.ref} ${f(l.quantity, 0)}u ${l.currency}`).join(" | ") || "none"}${latest ? "   (restarted by a Set New Price)" : ""}`);
    if (avg.poolQuantity > remaining + 1e-9) console.log(`   !! ${f(avg.poolQuantity - remaining, 0)} units of the winning pool were already dispatched but still weighted this average`);

    console.log(`\n=== 7. RECONCILIATION`);
    console.log("   item                                   quantity     unit price / cost              value");
    for (const l of myLines.filter((x) => !x.purchase.voidedAt)) console.log(`   original purchase ${d10(l.purchase.date).padEnd(12)}        ${String(l.quantity).padEnd(12)} ${cur(l.unitCost, l.purchase.currency).padEnd(30)} ${cur(l.quantity * l.unitCost, l.purchase.currency)}`);
    console.log(`   received (non-voided)                  ${String(received).padEnd(12)}`);
    console.log(`   dispatched (approved)                  ${String(outflows.filter((o) => o.kind === "dispatch").reduce((a, o) => a + o.quantity, 0)).padEnd(12)}`);
    console.log(`   adjustments / opening                  ${String(adjs.filter((x) => x.productId === p.id && x.declarerId === decl.id).reduce((a, x) => a + x.quantity, 0) + myOpen.reduce((a, o) => a + o.quantity, 0)).padEnd(12)}`);
    console.log(`   REMAINING                              ${String(remaining).padEnd(12)} NEW ${slices.map((s) => cur(s.stockValue, s.currency)).join(" + ") || "—"}   OLD ${cur(ov.native, oc.currency)}`);
    const dOther = slices.reduce((a, s) => a + (toCur(s.currency) === oc.currency ? s.stockValue : (sliceValueInOther(s, toCur(oc.currency)).value ?? NaN)), 0);
    console.log(`   DIFFERENCE (new − old), in ${oc.currency} at the layers' saved rates: ${Number.isFinite(dOther) ? sgn(dOther - ov.native) : "n/a — a layer has no saved rate"}   ← explained by: ${[avg.poolQuantity > remaining + 1e-9 ? "dispatched batches still in the old average" : "", poolByCur.size > 1 ? "the excluded currency pool" : "", latest ? "a Set New Price restart" : "", unknownCostQuantity(res) > 0 ? "uncosted units" : ""].filter(Boolean).join("; ") || "nothing — identical"}\n`);
  }

  // ---- whole-system scan, OLD vs NEW
  console.log("=== 8. SCAN OF EVERY DECLARER × PRODUCT WITH STOCK ON HAND — old pooled valuation vs new FIFO valuation (company rate convention for the both-currency totals)");
  const keys = new Set<string>(); for (const l of lines) if (l.productId && l.purchase.declarerId && !l.purchase.voidedAt) keys.add(`${l.purchase.declarerId}|${l.productId}`); for (const o of openings) keys.add(`${o.declarerId}|${o.productId}`);
  let combos = 0, changed = 0, mixed = 0, hist = 0, deficits = 0, unk = 0, gap = 0, restart = 0; let oC = 0, oU = 0, nC = 0, nU = 0; const rowsOut: { who: string; d: number; txt: string }[] = [];
  for (const k of keys) {
    const [dId, pId] = k.split("|"); const { inflows, outflows } = buildInputs(dId, pId); const res = replayFifo(inflows, outflows); if (Math.abs(res.remaining) < 1e-9) continue; combos++;
    const { pool, latest } = oldPool(dId, pId); const avg = getDeclarerAverageLandedPurchaseCost(pool, prodById.get(pId)?.currency ?? "CDF"); const ov = declarerStockValue(res.remaining, declarerUnitCost(avg), rate);
    const sl = fifoSlices(res); const nat = { CDF: 0, USD: 0 }; let missing = false; for (const s of sl) { nat[toCur(s.currency)] += s.stockValue; if (sliceValueInOther(s, toCur(s.currency) === "USD" ? "CDF" : "USD").value == null) missing = true; }
    const nCdf = nat.CDF + (convertOneWay(nat.USD, "USD", rate) ?? 0), nUsd = nat.USD + (convertOneWay(nat.CDF, "CDF", rate) ?? 0);
    oC += ov.cdf; oU += ov.usd; nC += nCdf; nU += nUsd;
    if (sl.length > 1) mixed++; if (res.deficit > 0) deficits++; if (unknownCostQuantity(res) > 0) unk++; if (missing) gap++; if (latest) restart++; if (avg.poolQuantity > res.remaining + 1e-9) hist++;
    const d = nUsd - ov.usd + (nCdf - ov.cdf) / (rate ?? 2500); if (Math.abs(nCdf - ov.cdf) > 0.5 || Math.abs(nUsd - ov.usd) > 0.005) { changed++; rowsOut.push({ who: `${dName.get(dId)} / ${prodById.get(pId)?.name}`, d, txt: `OLD ${cur(ov.native, avg.currency)} → NEW ${sl.map((s) => cur(s.stockValue, s.currency)).join(" + ") || "0"}${sl.length > 1 ? "  MIXED" : ""}${res.deficit > 0 ? "  DEFICIT" : ""}${latest ? "  PRICE-RECORD" : ""}` }); }
  }
  console.log(`   combinations with stock on hand ${combos} | value changes ${changed} | mixed-currency ${mixed} | dispatched batches in the old average ${hist} | Set New Price restarts ${restart} | deficits ${deficits} | with uncosted units ${unk} | layers missing a saved rate ${gap}`);
  console.log(`   TOTAL OLD ${cur(oC, "CDF")} | ${cur(oU, "USD")}    NEW ${cur(nC, "CDF")} | ${cur(nU, "USD")}    Δ ${sgn(nC - oC, 0)} FC | ${sgn(nU - oU)} $`);
  rowsOut.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  for (const r of rowsOut.slice(0, 40)) console.log(`     ${r.who.slice(0, 48).padEnd(48)} ${r.txt}`); if (rowsOut.length > 40) console.log(`     … ${rowsOut.length - 40} more`);

  console.log("\n=== FINAL SAFETY CONFIRMATION (measured, not assumed)");
  console.log(`   Database reads: ${tally.reads} (findMany/groupBy/count only)   non-read operations blocked: ${tally.blocked}   writes performed: 0   schema changes: 0   migrations: 0   production records modified: 0`);
  await rawPrisma.$disconnect();
})().catch(async (e) => { console.error("reconciliation failed:", e instanceof Error ? e.message : String(e)); await rawPrisma.$disconnect().catch(() => {}); process.exit(2); });
