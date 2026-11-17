// 2026-11-17 — EXCHANGE-RATE STANDARDIZATION (owner decision). ONE resolution rule everywhere a rate is needed:
//   (1) a valid SAVED historical rate — always wins and is never overwritten;
//   (2) otherwise the ACTIVE Finance → Exchange Rate, and the figure is flagged as a Finance-rate fallback;
//   (3) otherwise nothing is invented: the amount is shown unconverted and identified (never a silent 0).
// Pure checks of the shared service and of every place that applies it (Central Stock, View All unit prices, Transport, Dashboard / General Report wiring).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveRate, validRate, cdfToUsd, tallyRate, emptyRateUsage, RATE_SOURCE_LABEL } from "../lib/rateResolution";
import { centralLandedValue, centralFallback, centralTotal, centralUnitPrice, type CentralPriceRow } from "../lib/centralStockDisplay";
import { declarerPurchasePriceIn, declarerLandedCostIn, declarerLayersValueIn, declarerExtraIn, type UnitCostRowIn } from "../lib/inventoryExport";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const near = (a: number | null, b: number, eps = 1e-9) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} vs ${b}`);

describe("the resolution service: saved rate → active Finance rate → none", () => {
  test("priority: the transaction's own rate, then its source's saved rate, then the active Finance rate, then none", () => {
    assert.deepEqual(resolveRate({ own: 2500, source: 2400, fallback: 2350 }), { rate: 2500, source: "transaction" });
    assert.deepEqual(resolveRate({ source: 2400, fallback: 2350 }), { rate: 2400, source: "source" });
    assert.deepEqual(resolveRate({ fallback: 2350 }), { rate: 2350, source: "finance-fallback" });
    assert.deepEqual(resolveRate({}), { rate: null, source: "none" });
  });
  test("a saved rate is NEVER replaced by the Finance rate — whatever today's rate is; an invalid saved rate (0, negative, NaN, text) counts as no saved rate", () => {
    for (const bad of [0, -1, NaN, Infinity, "", "abc", null, undefined]) assert.equal(validRate(bad), null);
    assert.equal(resolveRate({ own: 2500, fallback: 9_999 }).rate, 2500);
    assert.equal(resolveRate({ own: 0, fallback: 2350 }).source, "finance-fallback");
  });
  test("no rate at all is reported, never converted: cdfToUsd is null (not 0); the fallback is named", () => {
    assert.equal(cdfToUsd(100_000, resolveRate({})), null); near(cdfToUsd(235_000, resolveRate({ fallback: 2350 })), 100);
    assert.match(RATE_SOURCE_LABEL["finance-fallback"], /Finance rate \(fallback\)/); assert.match(RATE_SOURCE_LABEL.none, /No rate/);
    const u = emptyRateUsage(); tallyRate(u, "finance-fallback", 50_000); tallyRate(u, "none", 10_000); assert.deepEqual([u["finance-fallback"].count, u["finance-fallback"].cdf, u.none.count], [1, 50_000, 1]);
  });
});

describe("Central Stock: a rate-gap value is shown at the Finance rate (flagged); with no Finance rate it is unavailable", () => {
  const row = (o: Partial<CentralPriceRow>): CentralPriceRow => ({ available: 10, stockValueCdf: 23_500, stockValueUsd: 10, unitCost: 2_350, costCurrency: "CDF", costed: true, ...o });
  test("saved-rate rows are not flagged; a gap row with a Finance rate is shown + flagged + counted; a gap row without one is null + counted as unvalued", () => {
    const clean = row({}), gap = row({ rateGapUsd: true, financeRate: true }), none = row({ rateGapUsd: true, financeRate: false, stockValueUsd: 0 });
    assert.equal(centralFallback(clean, "USD"), false); assert.equal(centralFallback(gap, "USD"), true); assert.equal(centralFallback(gap, "CDF"), false);
    near(centralLandedValue(gap, "USD"), 10); assert.equal(centralLandedValue(none, "USD"), null);
    const t = centralTotal([clean, gap, none], "USD"); near(t.total, 20); assert.deepEqual([t.fallback, t.unvalued], [1, 1]);
    near(centralUnitPrice(gap, "USD"), 1); assert.equal(centralUnitPrice(none, "USD"), null, "never a price from a value that does not exist");
  });
  test("a nothing-on-hand product is a real 0, never a fallback", () => { assert.equal(centralFallback(row({ available: 0, rateGapUsd: true, financeRate: true, stockValueUsd: 0, stockValueCdf: 0 }), "USD"), false); });
});

describe("Declarer View All unit prices: the layer's saved rate, then the Finance rate (flagged *), then —", () => {
  const layer = (o: Partial<NonNullable<UnitCostRowIn["layers"]>[number]>) => ({ remaining: 10, costKnown: true, currency: "CDF", exchangeRate: null, unitCost: 2_350, landedUnitCost: 2_450, declarationFee: 100, transportCost: 0, valueRemaining: 24_500, ...o });
  test("a layer with a saved rate uses it (Finance rate ignored); one with none uses the Finance rate and is flagged; with no Finance rate it is unavailable", () => {
    const saved: UnitCostRowIn = { unitCost: 2_450, currency: "CDF", layers: [layer({ exchangeRate: 2_000, fallbackRate: 9_999 })] };
    assert.equal(declarerPurchasePriceIn(saved, "USD").text, "$1.18"); assert.ok(!declarerPurchasePriceIn(saved, "USD").text.includes("*"));
    const fb: UnitCostRowIn = { unitCost: 2_450, currency: "CDF", layers: [layer({ fallbackRate: 2_350 })] };
    assert.equal(declarerPurchasePriceIn(fb, "USD").text, "$1*"); assert.match(declarerLandedCostIn(fb, "USD").note ?? "", /active Finance exchange rate \(fallback\)/); near(declarerLayersValueIn(fb, "USD"), 24_500 / 2_350);
    assert.equal(declarerExtraIn(fb, "declarationFee", "USD").endsWith("*"), true);
    const none: UnitCostRowIn = { unitCost: 2_450, currency: "CDF", layers: [layer({})] };
    assert.deepEqual(declarerPurchasePriceIn(none, "USD"), { text: "—", unavailable: true }); assert.equal(declarerLayersValueIn(none, "USD"), null);
  });
  test("a layer already in the selected currency is exact — never converted, never flagged", () => { const r: UnitCostRowIn = { unitCost: 2_450, currency: "CDF", layers: [layer({ fallbackRate: 2_350 })] }; assert.equal(declarerPurchasePriceIn(r, "CDF").text, "2,350 FC"); });
});

describe("source guards: the rule is applied where amounts are valued, and nowhere is today's rate allowed to overwrite a saved one", () => {
  test("Transport, Expenses and Cash resolve through lib/rateResolution.ts; Dashboard and General Report read the ONE Transport position", () => {
    for (const f of ["lib/transport.ts", "lib/drivers.ts"]) assert.match(code(f), /resolveRate\(/, `${f} uses the shared service`);
    assert.match(code("lib/expenses.ts"), /rateResolution/); assert.match(code("lib/metrics.ts"), /rateResolution/);
    assert.match(code("lib/managementSummary.ts"), /getTransportPayablePosition\(\)/); assert.match(code("lib/dashboardOverview.ts"), /getTransportPayablePosition\(\)/);
  });
  test("a saved rate is written once and never rewritten by a display loader: no loader updates an exchangeRate column", () => {
    for (const f of ["lib/centralStockDisplay.ts", "lib/inventoryExport.ts", "lib/dashboardOverview.ts", "lib/managementSummary.ts", "lib/systemReconciliation.ts"]) assert.doesNotMatch(code(f), /prisma\.\w+\.(update|updateMany|upsert)\(/, `${f} is read-only`);
  });
  test("Central Stock values a purchase / settlement with no saved rate at the active Finance rate (flagged), never drops it to 0", () => {
    const d = code("lib/distribution.ts"); assert.match(d, /pu\.exchangeRate \?\? undefined/); assert.match(d, /l\.purchase\.exchangeRate \?\? undefined/); assert.match(d, /l\.settlement\.exchangeRate \?\? undefined/); assert.match(d, /financeRate: rate != null/);
  });
});
