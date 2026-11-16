// 2026-10-07 "Unify currency handling across transaction forms": the currency selected on a
// transaction form is the currency of that transaction — every active monetary value is displayed
// and totalled in it. A product's stored / purchase / landed-cost currency is source information
// only and never leaks into the table (the Declarer Dispatch bug: Currency = USD, JIMBO "$3.86",
// KUNGFU "35,544.98 FC" in the same table).
//
// Conversion is the EXISTING mechanism, never a new one: convertOneWay (lib/currencySettlementMath.ts,
// rate = CDF per 1 USD: USD → CDF multiplies, CDF → USD divides) — for Declarer Dispatch at the
// company's current configured rate (the one rate every dispatch value already uses, see
// lib/dispatchSummary.ts), for the Goods Dispatch / Goods Settlement / Sale forms at the FORM's own
// exchange rate (defaultUnitPriceIn, lib/productDefaultPrice.ts). No rate → "—" / blank, never a
// bare foreign number under the wrong symbol, never a guess. Stock costing (landed cost, its
// currency, what the server stores on a dispatch line) is untouched — the form only EXPRESSES it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dispatchLineInCurrency, dispatchSummaryTotals, amountInCurrency } from "../lib/dispatchSummary";
import { convertOneWay } from "../lib/currencySettlementMath";
import { defaultUnitPriceIn } from "../lib/productDefaultPrice";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const near = (a: number | null, b: number, eps = 1e-9) => a != null && Math.abs(a - b) < eps;
const RATE = 2290; // CDF per 1 USD — the company rate used in the local data

// The two products from the bug report, each with its own landed-cost currency.
const JIMBO = { landedCost: 3.86, currency: "USD" as const };
const KUNGFU = { landedCost: 35_544.98, currency: "CDF" as const };
const line = (p: { landedCost: number; currency: "CDF" | "USD" }, quantity: number, transport: number, transportCurrency: "CDF" | "USD") => ({ ...p, quantity, transport, transportCurrency });

describe("Declarer Dispatch — every monetary figure of a line in the SELECTED currency", () => {
  test("1. source USD, form USD → the amount is the USD landed cost, unconverted", () => {
    const r = dispatchLineInCurrency(line(JIMBO, 100, 50, "USD"), "USD", RATE);
    assert.deepEqual([r.price, r.goods, r.transport, r.total, r.converted], [3.86, 386, 50, 436, false]);
  });
  test("2. source CDF, form CDF → the amount is the CDF landed cost, unconverted", () => {
    const r = dispatchLineInCurrency(line(KUNGFU, 100, 20_000, "CDF"), "CDF", RATE);
    assert.deepEqual([r.price, r.transport, r.converted], [35_544.98, 20_000, false]); assert.ok(near(r.goods, 3_554_498) && near(r.total, 3_574_498), "float residue only");
  });
  test("3. source CDF, form USD → CDF ÷ rate, through convertOneWay (the existing direction)", () => {
    const r = dispatchLineInCurrency(line(KUNGFU, 100, 50, "USD"), "USD", RATE);
    assert.ok(near(r.price, 35_544.98 / RATE), `price ${r.price}`); assert.ok(near(r.goods, 3_554_498 / RATE));
    assert.equal(r.price, convertOneWay(35_544.98, "CDF", RATE), "the one canonical helper, not a second formula");
    assert.equal(r.transport, 50, "transport was entered in USD already — untouched"); assert.ok(near(r.total, 3_554_498 / RATE + 50)); assert.equal(r.converted, true);
  });
  test("4. source USD, form CDF → USD × rate, through convertOneWay", () => {
    const r = dispatchLineInCurrency(line(JIMBO, 100, 20_000, "CDF"), "CDF", RATE);
    assert.ok(near(r.price, 3.86 * RATE)); assert.ok(near(r.goods, 386 * RATE)); assert.equal(r.price, convertOneWay(3.86, "USD", RATE));
    assert.equal(r.transport, 20_000); assert.ok(near(r.total, 386 * RATE + 20_000)); assert.equal(r.converted, true);
  });
  test("5. mixed source currencies, form USD → EVERY line and every total in USD; nothing in CDF", () => {
    const lines = [line(JIMBO, 100, 50, "USD"), line(KUNGFU, 100, 50, "USD"), line({ landedCost: 1.25, currency: "USD" }, 10, 0, "USD"), line({ landedCost: 4_580, currency: "CDF" }, 10, 0, "USD")];
    const shown = lines.map((l) => dispatchLineInCurrency(l, "USD", RATE));
    assert.deepEqual(shown.map((s) => s.price), [3.86, 35_544.98 / RATE, 1.25, 2], "each price in USD (CDF ones divided by the rate)");
    assert.ok(shown.every((s) => s.price != null && s.goods != null && s.total != null), "no cell left in the other currency");
    const total = dispatchSummaryTotals(lines.map((l) => ({ currency: l.currency, goods: l.quantity * l.landedCost, transportCurrency: l.transportCurrency, transport: l.transport })), "USD", RATE);
    assert.ok(near(total.goods, 386 + 3_554_498 / RATE + 12.5 + 20)); assert.equal(total.transport, 100); assert.ok(near(total.grandTotal, 386 + 3_554_498 / RATE + 12.5 + 20 + 100));
    assert.ok(near(shown.reduce((a, s) => a + (s.total ?? 0), 0), total.grandTotal!), "9. the lines' totals add up to the summary's grand total");
  });
  test("6. mixed source currencies, form CDF → EVERY line and every total in CDF; nothing in USD", () => {
    const lines = [line(JIMBO, 100, 20_000, "CDF"), line(KUNGFU, 100, 20_000, "CDF"), line({ landedCost: 1.25, currency: "USD" }, 10, 0, "CDF"), line({ landedCost: 4_580, currency: "CDF" }, 10, 0, "CDF")];
    const shown = lines.map((l) => dispatchLineInCurrency(l, "CDF", RATE));
    assert.deepEqual(shown.map((s) => s.price), [3.86 * RATE, 35_544.98, 1.25 * RATE, 4_580]);
    const total = dispatchSummaryTotals(lines.map((l) => ({ currency: l.currency, goods: l.quantity * l.landedCost, transportCurrency: l.transportCurrency, transport: l.transport })), "CDF", RATE);
    assert.ok(near(total.goods, 386 * RATE + 3_554_498 + 12.5 * RATE + 45_800)); assert.equal(total.transport, 40_000);
    assert.ok(near(shown.reduce((a, s) => a + (s.total ?? 0), 0), total.grandTotal!), "9. lines' totals = grand total");
  });
  test("7 & 8. switching USD → CDF and CDF → USD re-expresses every figure; switching back returns the original value (no drift, no sign change)", () => {
    const l = line(KUNGFU, 100, 50, "USD");
    const usd = dispatchLineInCurrency(l, "USD", RATE), cdf = dispatchLineInCurrency({ ...l, transport: 50 * RATE, transportCurrency: "CDF" }, "CDF", RATE);
    assert.ok(near(cdf.price, 35_544.98)); assert.ok(near(cdf.goods, 3_554_498)); assert.ok(near(cdf.transport, 50 * RATE)); assert.ok(near(cdf.total, 3_554_498 + 50 * RATE));
    assert.ok(near(usd.total! * RATE, cdf.total!), "the same transaction, two expressions");
    assert.ok(usd.price! > 0 && cdf.price! > 0, "no sign is ever reversed");
  });
  test("10–12. transport, goods value and grand total all follow the selected currency; with no rate a foreign line is withheld, never relabelled", () => {
    const r = dispatchLineInCurrency(line(KUNGFU, 100, 50, "USD"), "USD", null);
    assert.deepEqual([r.price, r.goods, r.total], [null, null, null], "no rate → nothing is guessed");
    assert.equal(r.transport, 50, "transport in the selected currency never needed a rate");
    const total = dispatchSummaryTotals([{ currency: "CDF", goods: 3_554_498, transportCurrency: "USD", transport: 50 }], "USD", null);
    assert.equal(total.grandTotal, null); assert.deepEqual(total.unconvertible, ["CDF"]);
    assert.equal(amountInCurrency(0, "CDF", "USD", null), 0, "a zero needs no rate");
  });
});

describe("Goods Dispatch / Receive Goods / Goods Settlement — the saved product price is expressed in the form's currency at the form's own rate", () => {
  const usdProduct = { lastPurchasePrice: 3.86, lastPurchaseCurrency: "USD", baseCost: 9_000, currency: "CDF" };
  const cdfProduct = { lastPurchasePrice: 35_545, lastPurchaseCurrency: "CDF" };
  test("same currency → the saved price; other currency → converted at the form rate (whole francs / cents); no rate → null (manual entry)", () => {
    assert.equal(defaultUnitPriceIn(usdProduct, "USD", RATE), 3.86); assert.equal(defaultUnitPriceIn(usdProduct, "CDF", RATE), Math.round(3.86 * RATE));
    assert.equal(defaultUnitPriceIn(cdfProduct, "CDF", RATE), 35_545); assert.equal(defaultUnitPriceIn(cdfProduct, "USD", RATE), Math.round((35_545 / RATE) * 100) / 100);
    assert.equal(defaultUnitPriceIn(cdfProduct, "USD", null), null); assert.equal(defaultUnitPriceIn(cdfProduct, "USD", 0), null);
    assert.equal(defaultUnitPriceIn(usdProduct, "CDF", RATE), convertOneWay(3.86, "USD", RATE) && Math.round(convertOneWay(3.86, "USD", RATE)!), "the same canonical helper");
  });
});

describe("wiring (source) — the forms, the exports, and what must NOT have changed", () => {
  test("Declarer Dispatch: Price / Value / Total columns carry the selected currency's symbol and read dispatchLineInCurrency; the Value FC / Value $ pair is gone; the source landed cost survives only as a labelled tooltip", () => {
    const f = code("components/suppliers/DeclarerDispatchForm.tsx");
    assert.match(f, /<th className="num" style=\{\{ width: 110 \}\}>Price \(\{S\}\)<\/th>/); assert.match(f, /Value \(\{S\}\)<\/th>/); assert.match(f, /Total \(\{S\}\)<\/th>/);
    assert.doesNotMatch(f, /Value FC|Value \$/, "no per-currency value columns in a one-currency transaction");
    assert.match(f, /const shown = dispatchLineInCurrency\(\{ landedCost: unit, currency: cur, quantity: qty, transport, transportCurrency: tCur \}, tCur, rate\);/);
    assert.match(f, /c\.opt && c\.shown\.price != null \? unitMoney\(c\.shown\.price, tCur\) : "—"/, "the Price cell is in the selected currency, or withheld");
    assert.doesNotMatch(f, />\{c\.opt \? unitMoney\(c\.opt\.landedCost, c\.cur\) : "—"\}/, "the landed cost is never printed as the active price");
    assert.match(f, /Declarer Unit Cost \(source\): \$\{unitMoney\(c\.unit, c\.cur\)\}/, "…but stays available, labelled as source, in the tooltip (the FIFO cost of the units this line takes — 2026-11-16)");
    assert.match(f, /summary\.goods != null \? money\(summary\.goods, tCur\) : "—"/, "Total Amount (goods) in the selected currency only");
    assert.match(f, /summary\.grandTotal != null \? money\(summary\.grandTotal, tCur\) : "—"/);
    assert.doesNotMatch(f, /goodsByCurrency/, "no per-currency goods buckets in the summary");
    assert.doesNotMatch(f, /Math\.abs/);
    // What is SAVED is unchanged: the server still derives each line's landed cost and currency itself.
    const actions = code("app/actions.ts");
    assert.match(actions, /out\.push\(\{ productId: l\.productId, quantity: l\.quantity, unitCost: cost\.unitCost, currency: cost\.currency \|\| opt\?\.currency \|\| "USD", transportCost: resolveLineTransportAmount\(l\) \}\);/, "resolveDeclarerDispatchLineCosts: stored cost + currency come from the server's own FIFO layers (2026-11-16), never the client");
    assert.match(f, /transport: canRecordTransport \? \{ transporterName: transportDraft\.transporterName\.trim\(\), currency: txCurrency \} : undefined,/, "the selected currency is what the server receives for the transaction's own obligation");
  });
  test("Goods Dispatch (also Branch Manager Receive Goods) and Goods Settlement: a product saved in the other currency is expressed at the form rate on pick; switching currency re-expresses typed values", () => {
    const d = code("components/branches/accounts/RecordBranchDispatchForm.tsx"), s = code("components/suppliers/RecordGoodsSettlementForm.tsx");
    // 2026-10-08: the default is the Central Stock price (defaultCentralPriceIn) — the same conversion rule as before.
    assert.match(d, /const price = savedPrice && savedPrice > 0 \? defaultCentralPriceIn\(product, effectiveCurrency as "CDF" \| "USD", rateNum\) : null;/);
    assert.match(d, /unitPrice: price != null \? String\(price\) : "",\s*autoFilled: price != null,/);
    assert.match(d, /function handleCurrencyChange\(newCurrency: string\) \{[\s\S]*convertOneWay\(n, currency as "CDF" \| "USD", rateNum\)/, "switching re-expresses every typed unit price");
    assert.match(s, /const price = savedPrice && savedPrice > 0 \? defaultCentralPriceIn\(product, effectiveCurrency as "CDF" \| "USD", rateVal\) : null;/);
    assert.match(s, /function handleCurrencyChange\(newCurrency: string\) \{[\s\S]*convertOneWay\(n, lineCurrency as "CDF" \| "USD", rateVal\)/);
    assert.match(s, /onChange=\{\(e\) => handleCurrencyChange\(e\.target\.value\)\}/);
    assert.match(read("app/(app)/branch-manager/receive-goods/page.tsx"), /RecordBranchDispatchForm/, "Receive Goods IS the Goods Dispatch form");
  });
  test("the Central Stock gate is intact in both workflows (the currency work is independent of it)", () => {
    const actions = code("app/actions.ts"), d = code("components/branches/accounts/RecordBranchDispatchForm.tsx"), s = code("components/suppliers/RecordGoodsSettlementForm.tsx");
    for (const fn of ["createBranchGoodsDispatch", "updateBranchGoodsDispatch", "approveBranchGoodsDispatch", "createSupplierGoodsSettlement", "updateSupplierGoodsSettlement", "approveSupplierGoodsSettlement"]) {
      const a = actions.indexOf(`export async function ${fn}`); const body = actions.slice(a, actions.indexOf("\n}\n", a));
      assert.match(body, /checkCentralStockAvailability\([^)]*\{ client: tx \}\)/, `${fn}: the gate, inside the locked transaction`);
      assert.match(body, /LOCK\.WAREHOUSE_STOCK/, `${fn}: under the Central Branch's stock lock`);
    }
    for (const f of [d, s]) { assert.match(f, /disabled=\{saving \|\| !!stockIssue\}/); assert.match(f, /centralStockLinesIssue\(stockLines, central\)/); }
  });
  test("no shared accounting reader, costing formula or exchange-rate rule was touched; no new rate source", () => {
    const summary = code("lib/dispatchSummary.ts");
    assert.match(summary, /return convertOneWay\(amount, from, validRate\(rate\)\);/, "the one conversion");
    assert.equal((summary.match(/convertOneWay\(/g) ?? []).length, 1, "dispatchLineInCurrency goes through amountInCurrency, never a second formula");
    assert.doesNotMatch(summary + code("lib/productDefaultPrice.ts"), /\* *rate\b|\/ *rate\b|Math\.abs|2290|2800|getCurrentExchangeRate/, "no inline arithmetic, no hard-coded rate, no live lookup");
    const math = code("lib/currencySettlementMath.ts");
    assert.match(math, /return currency === "CDF"\s*\? applyCurrencySettlementDirection\(amount, 0, "cdf_to_usd", rate\)\.usd\s*: applyCurrencySettlementDirection\(0, amount, "usd_to_cdf", rate\)\.cdf;/, "convertOneWay is as committed: CDF ÷ rate, USD × rate");
    for (const f of ["lib/declarerStockCost.ts", "lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/metrics.ts", "lib/expenses.ts", "lib/expensesReport.ts", "lib/customers.ts"]) assert.doesNotMatch(code(f), /dispatchLineInCurrency|defaultUnitPriceIn/, `${f}: untouched by the display rule`);
  });
});
