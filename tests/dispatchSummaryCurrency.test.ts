// 2026-09-26 "Fix currency display and totals in the Declarer Dispatch form".
//
// Before: with USD selected and goods valued in CDF, "Total Amount (goods)" still printed the CDF
// figure and Grand Total was a dash — mixed currencies in one summary. After: every summary figure
// is in the selected currency through dispatchSummaryTotals (lib/dispatchSummary.ts), which applies
// the ONE rule dispatch values already use for the other currency everywhere in Faraj OS — the
// company's configured rate (a stored Setting, never a live feed) via the canonical convertOneWay —
// and withholds the total with a reason when no valid rate exists. The selector still only decides
// the Transport obligation's currency; a line's stored landed cost/currency is never changed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dispatchSummaryTotals, amountInCurrency, validRate } from "../lib/dispatchSummary";
import { convertOneWay } from "../lib/currencySettlementMath";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const RATE = 2800; // FC per $1
const cdfGoods = (goods: number, transport = 0, transportCurrency: "CDF" | "USD" = "CDF") => ({ currency: "CDF" as const, goods, transportCurrency, transport });
const usdGoods = (goods: number, transport = 0, transportCurrency: "CDF" | "USD" = "USD") => ({ currency: "USD" as const, goods, transportCurrency, transport });

describe("USD selected with goods valued in CDF (the reported bug)", () => {
  test("with the company rate: goods are expressed in USD at that rate, transport (already USD) is added once, Grand Total is a real USD figure", () => {
    const s = dispatchSummaryTotals([cdfGoods(280_000, 50, "USD")], "USD", RATE);
    assert.deepEqual([s.currency, s.goods, s.transport, s.grandTotal, s.converted, s.unconvertible, s.rate], ["USD", 100, 50, 150, true, [], RATE]);
    assert.equal(s.goods, convertOneWay(280_000, "CDF", RATE), "the exact canonical conversion, not a second formula");
  });

  test("without a rate: no number is invented — goods/grand total are null and the unconvertible currency is named", () => {
    for (const rate of [null, 0, -5, NaN]) {
      const s = dispatchSummaryTotals([cdfGoods(280_000, 50, "USD")], "USD", rate);
      assert.deepEqual([s.goods, s.transport, s.grandTotal, s.converted, s.unconvertible, s.rate], [null, 50, null, false, ["CDF"], null], `rate ${rate}`);
    }
  });
});

describe("CDF selected with goods valued in CDF, and same-currency goods + transport", () => {
  test("no conversion happens at all — with or without a rate — and the total is exactly goods + transport", () => {
    for (const rate of [RATE, null]) {
      const s = dispatchSummaryTotals([cdfGoods(190_000, 4_700), cdfGoods(10_000, 300)], "CDF", rate);
      assert.deepEqual([s.goods, s.transport, s.grandTotal, s.converted, s.unconvertible], [200_000, 5_000, 205_000, false, []], `rate ${rate}`);
    }
    const u = dispatchSummaryTotals([usdGoods(100, 20)], "USD", null);
    assert.deepEqual([u.goods, u.transport, u.grandTotal, u.converted], [100, 20, 120, false]);
  });
});

describe("goods and transport in different currencies", () => {
  test("USD goods, CDF transport, CDF selected: goods converted, transport as-is; USD selected: transport converted, goods as-is — each amount converted at most once", () => {
    const lines = [usdGoods(100, 5_600, "CDF")];
    const cdf = dispatchSummaryTotals(lines, "CDF", RATE);
    assert.deepEqual([cdf.goods, cdf.transport, cdf.grandTotal, cdf.converted], [280_000, 5_600, 285_600, true]);
    const usd = dispatchSummaryTotals(lines, "USD", RATE);
    assert.deepEqual([usd.goods, usd.transport, usd.grandTotal, usd.converted], [100, 2, 102, true]);
    // The two are the same value seen in two currencies — one rate, no double counting.
    assert.equal(cdf.grandTotal! / RATE, usd.grandTotal!);
  });

  test("mixed goods currencies on one dispatch (CDF and USD lines): each foreign line converts, native lines don't; no rate → only the foreign currency is reported unconvertible", () => {
    const lines = [cdfGoods(140_000, 1_000), usdGoods(50, 0, "CDF")];
    const s = dispatchSummaryTotals(lines, "CDF", RATE);
    assert.deepEqual([s.goods, s.transport, s.grandTotal, s.unconvertible], [140_000 + 140_000, 1_000, 281_000, []]);
    const n = dispatchSummaryTotals(lines, "CDF", null);
    assert.deepEqual([n.goods, n.transport, n.grandTotal, n.unconvertible], [null, 1_000, null, ["USD"]], "the CDF line was fine; only USD could not be expressed");
  });
});

describe("no double counting, zero handling, and the pure primitives", () => {
  test("Grand Total = goods + transport, once each; a zero foreign amount never needs a rate; validRate rejects anything that isn't a positive finite number", () => {
    const s = dispatchSummaryTotals([cdfGoods(190_000, 4_700), cdfGoods(0, 0)], "CDF", RATE);
    assert.equal(s.grandTotal, s.goods! + s.transport!);
    assert.deepEqual(dispatchSummaryTotals([usdGoods(0, 0)], "CDF", null).grandTotal, 0, "zero goods in a foreign currency is 0 in any currency, no rate needed");
    assert.equal(amountInCurrency(0, "USD", "CDF", null), 0); assert.equal(amountInCurrency(7, "USD", "USD", null), 7);
    assert.equal(amountInCurrency(2_800, "CDF", "USD", RATE), 1); assert.equal(amountInCurrency(1, "USD", "CDF", RATE), 2_800); assert.equal(amountInCurrency(1, "USD", "CDF", null), null);
    for (const bad of [null, undefined, 0, -1, NaN, Infinity]) assert.equal(validRate(bad), null);
    assert.equal(validRate(2_800), 2_800);
    assert.deepEqual(dispatchSummaryTotals([], "USD", null), { currency: "USD", goods: 0, transport: 0, grandTotal: 0, converted: false, unconvertible: [], rate: null });
  });

  test("source: the form's summary AND its footer totals read dispatchSummaryTotals; the selector still only saves the Transport currency; no line cost is rewritten", () => {
    const form = code("components/suppliers/DeclarerDispatchForm.tsx");
    assert.match(form, /const summaryLines = startedRows\.map\(\(c\) => \(\{ currency: c\.cur, goods: c\.goods, transportCurrency: tCur, transport: c\.transport \}\)\);/);
    // 2026-10-07: one currency per table — the footer reads the SAME summary as the review block (no per-currency pair).
    assert.match(form, /const summary = dispatchSummaryTotals\(summaryLines, tCur, rate\);/);
    assert.match(form, /<td className="num" title="Total goods value">\{summary\.goods != null \? money\(summary\.goods, tCur\) : "—"\}<\/td>/);
    assert.match(form, /const shown = dispatchLineInCurrency\(/, "each line's price / value / total are expressed in the selected currency through the same module");
    assert.match(form, /const rate = currentRate && currentRate > 0 \? currentRate : null;/, "the company rate the page passes in — never a live or invented rate");
    assert.match(form, /transport: canRecordTransport \? \{ transporterName: transportDraft\.transporterName\.trim\(\), currency: txCurrency \} : undefined,/, "the selector decides the Transport obligation's currency only");
    assert.match(form, /unitCost: opt\?\.landedCost \?\? 0, currency: opt\?\.currency \?\? "USD"/, "each line still carries its own server-derived landed cost and currency");
    assert.doesNotMatch(code("lib/dispatchSummary.ts"), /Math\.abs\(|prisma|fetch\(/, "pure: no sign tricks, no database");
    assert.match(code("lib/dispatchSummary.ts"), /import \{ convertOneWay \} from "\.\/currencySettlementMath";/, "the one canonical conversion");
  });
});
