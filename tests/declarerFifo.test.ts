// 2026-11-16 — Declarer Stock FIFO cost layers (lib/declarerFifo.ts): pure engine tests. Layers are derived from immutable records; remaining stock is valued from the layers that are actually left.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { replayFifo, fifoSlices, layerRemainingValue, previewFifoDraw, groupDrawByCurrency, sliceValueInOther, unknownCostQuantity, type FifoInflow, type FifoOutflow } from "../lib/declarerFifo";
import { declarerValuationIn } from "../lib/declarerStockCost";
import { declarerRowValueIn, declarerUnitCostLabel } from "../lib/inventoryExport";

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let seq = 0;
const buy = (date: string, quantity: number, unitCost: number, currency = "USD", over: Partial<FifoInflow> = {}): FifoInflow => ({ key: `p${++seq}`, id: `p${seq}`, kind: "purchase", date: D(date), createdAt: new Date(2026, 0, 1, 0, 0, seq), quantity, costKnown: true, unitCost, declarationFee: 0, transportCost: 0, currency, exchangeRate: null, refs: {}, ...over });
const out = (date: string, quantity: number, over: Partial<FifoOutflow> = {}): FifoOutflow => ({ key: `d${++seq}`, id: `d${seq}`, kind: "dispatch", date: D(date), createdAt: new Date(2026, 0, 1, 0, 0, seq), quantity, refs: {}, ...over });
const value = (r: ReturnType<typeof replayFifo>) => r.layers.reduce((a, l) => a + layerRemainingValue(l), 0);

describe("FIFO layers", () => {
  test("1 one purchase, one dispatch: the remainder keeps the purchase cost", () => {
    const r = replayFifo([buy("2026-10-01", 100, 38.5)], [out("2026-10-05", 40)]);
    assert.equal(r.remaining, 60); assert.equal(value(r), 60 * 38.5); assert.equal(r.layers[0].remaining, 60); assert.equal(r.deficit, 0);
  });

  test("2 + 3 the owner's example: 100 @ $38.50 then 100 @ $42.00, 100 dispatched → batch 1 gone, 100 left at $42.00", () => {
    const r = replayFifo([buy("2026-09-01", 100, 38.5), buy("2026-10-01", 100, 42)], [out("2026-10-05", 100)]);
    assert.deepEqual(r.layers.map((l) => l.remaining), [0, 100]); const s = fifoSlices(r); assert.equal(s.length, 1);
    assert.equal(s[0].quantity, 100); assert.equal(s[0].landedCost, 42); assert.equal(s[0].stockValue, 4200);
    assert.deepEqual(r.consumptions.map((c) => [c.layerKey, c.quantity, c.landedUnitCost]), [[r.layers[0].key, 100, 38.5]], "the dispatch took exactly batch 1 at its own cost");
  });

  test("4 + 5 partial consumption across layers and several dispatches: oldest first, each layer keeps ITS cost", () => {
    const r = replayFifo([buy("2026-09-01", 100, 10), buy("2026-10-01", 100, 20), buy("2026-11-01", 100, 30)], [out("2026-11-02", 150), out("2026-11-03", 30)]);
    assert.deepEqual(r.layers.map((l) => l.remaining), [0, 20, 100]);
    const s = fifoSlices(r)[0]; assert.equal(s.quantity, 120); assert.equal(s.stockValue, 20 * 20 + 100 * 30);
    // dispatch 1 took 100 @10 + 50 @20 ; dispatch 2 took 30 @20
    const byOut = (k: string) => r.consumptions.filter((c) => c.outflowKey === k).map((c) => [c.quantity, c.landedUnitCost]);
    assert.deepEqual(byOut(r.consumptions[0].outflowKey), [[100, 10], [50, 20]]);
  });

  test("6 dispatched batches no longer influence what remains (the SAVO SONA defect): the average of everything ever bought would be $23.33 — FIFO says $30", () => {
    const r = replayFifo([buy("2026-09-01", 100, 10), buy("2026-10-01", 100, 20), buy("2026-11-01", 100, 30)], [out("2026-11-02", 200)]);
    assert.equal(fifoSlices(r)[0].landedCost, 30); assert.equal((10 + 20 + 30) / 3, 20);
    const pooled = (100 * 10 + 100 * 20 + 100 * 30) / 300; assert.notEqual(pooled, 30);
  });

  test("7 + 8 mixed currencies: a CDF layer and a USD layer stay separate — neither is excluded; each keeps its OWN saved rate", () => {
    const r = replayFifo([buy("2026-09-01", 150, 26.5, "USD", { exchangeRate: 2290 }), buy("2026-10-01", 100, 89_320, "CDF", { exchangeRate: 2320 })], [out("2026-10-05", 150)]);
    const s = fifoSlices(r); assert.equal(s.length, 1, "the USD layer was fully dispatched; only the CDF layer remains");
    assert.deepEqual([s[0].currency, s[0].quantity, s[0].landedCost, s[0].stockValue], ["CDF", 100, 89_320, 8_932_000]);
    assert.equal(sliceValueInOther(s[0], "USD").value, 8_932_000 / 2320, "converted at the layer's OWN saved rate (2,320 → $3,850), never the USD layer's 2,290 or today's");
    // nothing dispatched: both remain, two slices, both counted
    const all = fifoSlices(replayFifo([buy("2026-09-01", 150, 26.5, "USD", { exchangeRate: 2290 }), buy("2026-10-01", 100, 89_320, "CDF", { exchangeRate: 2320 })], []));
    assert.deepEqual(all.map((x) => [x.currency, x.quantity]).sort(), [["CDF", 100], ["USD", 150]]);
  });

  test("9 a layer with no saved rate cannot be converted: unavailable (null) — never today's rate, never guessed; native value stays exact", () => {
    const s = fifoSlices(replayFifo([buy("2026-10-01", 10, 100, "CDF", { exchangeRate: null })], []))[0];
    assert.equal(sliceValueInOther(s, "USD").value, null); assert.deepEqual(sliceValueInOther(s, "USD").missing, ["purchase"]); assert.equal(sliceValueInOther(s, "CDF").value, 1000);
  });

  test("10 ordering is deterministic: same date → inflows before outflows; ties broken by creation time then id (input order does not matter)", () => {
    const a = buy("2026-10-01", 10, 5), b = buy("2026-10-01", 10, 7), o = out("2026-10-01", 10);
    const r1 = replayFifo([a, b], [o]), r2 = replayFifo([b, a], [o]);
    assert.deepEqual(r1.layers.map((l) => l.remaining), [0, 10], "the older-created layer (a) is consumed first"); assert.deepEqual(r2.layers.map((l) => [l.key, l.remaining]).sort(), r1.layers.map((l) => [l.key, l.remaining]).sort(), "the same consumption whichever order the records arrive in");
    assert.equal(r1.deficit, 0, "a same-day purchase can supply a same-day dispatch");
    assert.equal(JSON.stringify(fifoSlices(r1)), JSON.stringify(fifoSlices(r2)));
  });

  test("11 positive adjustment: counted in the quantity but given NO invented cost (flagged); never valued", () => {
    const adj = buy("2026-10-02", 5, 0, "CDF", { kind: "adjustment", costKnown: false });
    const r = replayFifo([buy("2026-10-01", 10, 100, "CDF"), adj], []);
    assert.equal(r.remaining, 15); assert.equal(unknownCostQuantity(r), 5); assert.equal(value(r), 1000);
  });

  test("12 negative adjustment consumes by FIFO like a dispatch", () => {
    const r = replayFifo([buy("2026-09-01", 10, 1), buy("2026-10-01", 10, 2)], [out("2026-10-05", 5, { kind: "adjustment" })]);
    assert.deepEqual(r.layers.map((l) => l.remaining), [5, 10]); assert.equal(r.consumptions[0].outflowKind, "adjustment");
  });

  test("13 opening stock is just the oldest layer", () => {
    const o = buy("2026-01-01", 50, 8, "USD", { kind: "opening" });
    const r = replayFifo([o, buy("2026-10-01", 50, 12)], [out("2026-10-05", 60)]);
    assert.deepEqual(r.layers.map((l) => l.remaining), [0, 40]); assert.equal(fifoSlices(r)[0].landedCost, 12);
  });

  test("14 + 16 zero-quantity lines and fully consumed layers contribute nothing to the valuation", () => {
    const r = replayFifo([buy("2026-09-01", 0, 999), buy("2026-09-02", 10, 5), buy("2026-09-03", -3, 77)], [out("2026-10-01", 10)]);
    assert.equal(r.layers.length, 1); assert.equal(r.remaining, 0); assert.deepEqual(fifoSlices(r), []);
  });

  test("17 over-dispatch is a flagged DEFICIT, quantity reconciles with purchased − dispatched, and the next stock to arrive covers it", () => {
    const r = replayFifo([buy("2026-10-10", 10, 5)], [out("2026-10-01", 4)]);
    assert.equal(r.deficit, 0, "the later purchase covers the earlier dispatch"); assert.equal(r.remaining, 6); assert.equal(r.layers[0].remaining, 6);
    const d = replayFifo([buy("2026-10-01", 3, 5)], [out("2026-10-05", 10)]);
    assert.equal(d.deficit, 7); assert.equal(d.remaining, -7); assert.equal(d.remainingLayerQuantity, 0); assert.deepEqual(d.deficits.map((x) => x.quantity), [7]);
  });

  test("quantity ALWAYS equals Σ inflows − Σ outflows whatever the order or costs", () => {
    for (let n = 0; n < 200; n++) {
      const ins = Array.from({ length: 1 + (n % 5) }, (_, i) => buy(`2026-0${1 + ((n + i) % 9)}-10`, 1 + ((n * 7 + i * 3) % 40), 1 + i, i % 2 ? "CDF" : "USD"));
      const outs = Array.from({ length: n % 4 }, (_, i) => out(`2026-0${1 + ((n * 3 + i) % 9)}-${10 + (i % 3)}`, 1 + ((n + i * 5) % 30)));
      const r = replayFifo(ins, outs); assert.equal(Math.round(r.remaining * 1e6) / 1e6, ins.reduce((a, x) => a + x.quantity, 0) - outs.reduce((a, x) => a + x.quantity, 0));
      for (const l of r.layers) assert.ok(l.remaining >= -1e-9 && l.remaining <= l.quantity + 1e-9);
    }
  });

  test("transport and declaration fees are part of the landed layer cost and pro-rate with what is left", () => {
    const r = replayFifo([buy("2026-10-01", 100, 10, "USD", { declarationFee: 1, transportCost: 200 })], [out("2026-10-05", 40)]);
    const l = r.layers[0]; assert.equal(l.landedUnitCost, 10 + 1 + 2); assert.equal(layerRemainingValue(l), 60 * 11 + 200 * 0.6);
  });

  test("dispatch cost preview: the next units to leave, per layer, then grouped per currency (one dispatch line per currency)", () => {
    const r = replayFifo([buy("2026-09-01", 100, 10, "USD", { exchangeRate: 2300 }), buy("2026-10-01", 100, 50_000, "CDF", { exchangeRate: 2300 })], [out("2026-10-02", 30)]);
    const { draws, shortfall } = previewFifoDraw(r, 120); assert.equal(shortfall, 0);
    assert.deepEqual(draws.map((d) => [d.currency, d.quantity, d.landedUnitCost]), [["USD", 70, 10], ["CDF", 50, 50_000]]);
    assert.deepEqual(groupDrawByCurrency(draws).map((g) => [g.currency, g.quantity, g.unitCost]), [["USD", 70, 10], ["CDF", 50, 50_000]]);
    assert.equal(previewFifoDraw(r, 500).shortfall, 500 - 170);
  });
});


describe("mixed-currency rows are valued slice by slice — nothing excluded", () => {
  const slice = (cur: "CDF" | "USD", value: number, other: number | null) => ({ stockValue: value, currency: cur, valueAtPurchaseRates: (cur === "USD" ? { USD: value, CDF: other } : { CDF: value, USD: other }) as Record<"CDF" | "USD", number | null> });
  const mixedRow = { currency: "USD", stockValue: 0, valueAtPurchaseRates: { CDF: null, USD: null } as Record<"CDF" | "USD", number | null>, slices: [slice("USD", 3_975, 3_975 * 2290), slice("CDF", 8_932_000, 8_932_000 / 2320)] };
  test("a row with a USD slice and a CDF slice is the SUM of both in either currency (each slice at its own rate)", () => {
    assert.deepEqual(declarerRowValueIn(mixedRow, "USD"), { value: 3_975 + 8_932_000 / 2320, basis: "converted" });
    assert.deepEqual(declarerRowValueIn(mixedRow, "CDF"), { value: 3_975 * 2290 + 8_932_000, basis: "converted" });
  });
  test("the declarer total adds each slice once: natives exact, the rest converted — and a slice with no usable rate makes the total unavailable, never partial", () => {
    const v = declarerValuationIn([mixedRow], "USD"); assert.deepEqual([v.complete, v.native, v.converted, v.total], [true, 3_975, 8_932_000 / 2320, 3_975 + 8_932_000 / 2320]);
    const gap = { ...mixedRow, slices: [slice("USD", 3_975, 3_975 * 2290), slice("CDF", 8_932_000, null)] };
    const u = declarerValuationIn([gap], "USD"); assert.deepEqual([u.complete, u.unconvertibleRows, u.total], [false, 1, 0]);
    assert.equal(declarerRowValueIn(gap, "USD").value, null);
  });
  test("unit-cost wording: one cost plain; several costs a labelled ≈ equivalent with the layer count; two currencies 'Mixed' with each currency's own weighted cost; units with no cost source are named", () => {
    const L = (remaining: number, valueRemaining: number, currency = "USD", costKnown = true) => ({ remaining, valueRemaining, currency, costKnown });
    assert.equal(declarerUnitCostLabel({ unitCost: 42, currency: "USD", layers: [L(100, 4_200)] }).text, "$42");
    assert.equal(declarerUnitCostLabel({ unitCost: 42, currency: "USD", layers: [L(50, 2_100), L(50, 2_100)] }).text, "$42", "two layers at the SAME cost are not presented as a blend");
    const w = declarerUnitCostLabel({ unitCost: 40.25, currency: "USD", layers: [L(100, 3_850), L(100, 4_200)] }); assert.deepEqual([w.text, w.note], ["≈ $40.25", "2 cost layers (FIFO)"]);
    const m = declarerUnitCostLabel({ unitCost: 1, currency: "USD", mixedCurrency: true, layers: [L(150, 3_975), L(100, 8_932_000, "CDF")] }); assert.equal(m.text, "Mixed — $26.50 + 89,320 FC");
    assert.match(declarerUnitCostLabel({ unitCost: 10, currency: "USD", layers: [L(10, 100)], unknownCostQuantity: 5 }).note ?? "", /5 units with no cost source/);
  });
});
