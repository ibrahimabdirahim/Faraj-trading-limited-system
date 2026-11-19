// 2026-10-19 "Interactive currency selector for Declarer Stock". Root cause of the mixed cell: the
// per-declarer summary row rendered EVERY native-currency total joined into one string
// ("1,200,000 CDF · 800 USD"). The aggregation underneath was never blended — it was the
// presentation. These tests pin the pure per-currency valuation, the one-currency cells/totals,
// the selector, and that nothing in costing, valuation snapshots or the summary cards moved.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { declarerValuationIn, valuationCell, landedCostInOtherCurrency, usableRate, getDeclarerAverageLandedPurchaseCost } from "../lib/declarerStockCost";
import { CURRENCY_OPTIONS, isCurrencyCode } from "../lib/currencyOptions";
import { money } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");

describe("purchase-rate valuation — landedCostInOtherCurrency (the pool's landed cost at each line's OWN recorded rate)", () => {
  const RATE_A = 2_800, RATE_B = 3_000;
  // Two CDF purchases of one product for one declarer, entered at different recorded rates.
  const a = { quantity: 100, unitCost: 1_500, declarationFee: 100, transportCost: 20_000, currency: "CDF", exchangeRate: RATE_A }; // landed line value 160,000 + 20,000 = 180,000 FC
  const b = { quantity: 50, unitCost: 1_800, declarationFee: 0, transportCost: 0, currency: "CDF", exchangeRate: RATE_B };          // 90,000 FC
  const pool = { currency: "CDF", poolQuantity: 150 };
  test("multiple purchases with different rates: each line is converted at ITS rate, then quantity-weighted — never one picked rate, never an average of rates", () => {
    const r = landedCostInOtherCurrency([a, b], pool, "USD");
    const expected = (180_000 / RATE_A + 90_000 / RATE_B) / 150; // $ per unit
    assert.ok(Math.abs((r.unitCost ?? 0) - expected) < 1e-12); assert.deepEqual([r.linesWithoutRate, r.poolLines], [0, 2]);
    assert.notEqual(r.unitCost, (270_000 / RATE_A) / 150, "not the first purchase's rate"); assert.notEqual(r.unitCost, (270_000 / RATE_B) / 150, "not the latest purchase's rate");
    assert.notEqual(r.unitCost, (270_000 / ((RATE_A + RATE_B) / 2)) / 150, "not an averaged rate");
    // The native pool cost is unchanged by any of this (the established method).
    assert.equal(getDeclarerAverageLandedPurchaseCost([a, b], "CDF").landedCost, 270_000 / 150);
  });
  test("conversion direction and the transport component: a CDF line's whole landed value (goods + fee + line transport) is divided by its FC-per-$ rate; a USD pool line is multiplied", () => {
    assert.equal(landedCostInOtherCurrency([a], { currency: "CDF", poolQuantity: 100 }, "USD").unitCost, 180_000 / RATE_A / 100);
    const u = { quantity: 10, unitCost: 20, declarationFee: 1, transportCost: 30, currency: "USD", exchangeRate: 2_500 }; // (210 + 30) $ = 240 $ → 600,000 FC
    assert.equal(landedCostInOtherCurrency([u], { currency: "USD", poolQuantity: 10 }, "CDF").unitCost, 600_000 / 10);
  });
  test("editing a LATER purchase's rate changes only that purchase's contribution — the earlier purchase keeps its own rate for ever", () => {
    const before = landedCostInOtherCurrency([a, b], pool, "USD").unitCost!;
    const after = landedCostInOtherCurrency([a, { ...b, exchangeRate: 3_500 }], pool, "USD").unitCost!;
    assert.ok(Math.abs((before - after) - (90_000 / RATE_B - 90_000 / 3_500) / 150) < 1e-12, "the difference is exactly b's own re-expression; a's 180,000 / 2,800 is untouched");
  });
  test("a pool line with no usable recorded rate (none, 0, negative, NaN, Infinity) or an Opening Goods line makes the other-currency figure UNAVAILABLE — nothing is estimated or borrowed", () => {
    for (const bad of [null, undefined, 0, -2_800, NaN, Infinity]) {
      const r = landedCostInOtherCurrency([a, { ...b, exchangeRate: bad as number | null }], pool, "USD");
      assert.deepEqual([r.unitCost, r.linesWithoutRate, r.poolLines], [null, 1, 2], String(bad));
    }
    const opening = { quantity: 30, unitCost: 1_000, declarationFee: 0, transportCost: 0, currency: "CDF", exchangeRate: null };
    assert.equal(landedCostInOtherCurrency([a, opening], { currency: "CDF", poolQuantity: 130 }, "USD").unitCost, null, "an Opening Goods line WITHOUT a recorded rate blocks the other currency");
    // 2026-10-19: an Opening Goods line WITH its own recorded rate joins the weighted conversion like any purchase line.
    const openingRated = { ...opening, exchangeRate: 2_600 };
    const r = landedCostInOtherCurrency([a, openingRated], { currency: "CDF", poolQuantity: 130 }, "USD");
    assert.ok(Math.abs((r.unitCost ?? 0) - (180_000 / RATE_A + 30_000 / 2_600) / 130) < 1e-12, "opening 30,000 FC at ITS rate 2,600; purchase a at its 2,800");
    assert.deepEqual([r.linesWithoutRate, r.poolLines], [0, 2]);
  });
  test("the excluded minority-currency pool takes no part (as in the unit cost itself); quantity ≤ 0 lines are skipped; an empty pool is unavailable", () => {
    const minority = { quantity: 5, unitCost: 10, declarationFee: 0, transportCost: 0, currency: "USD", exchangeRate: null }; // no rate, but not in the chosen CDF pool
    const r = landedCostInOtherCurrency([a, b, minority, { ...b, quantity: 0 }], pool, "USD");
    assert.deepEqual([r.linesWithoutRate, r.poolLines], [0, 2]); assert.ok(r.unitCost! > 0);
    assert.equal(landedCostInOtherCurrency([], { currency: "CDF", poolQuantity: 0 }, "USD").unitCost, null);
  });
  test("usableRate accepts only finite positive numbers", () => {
    assert.deepEqual([2_800, 0.5].map(usableRate), [2_800, 0.5]);
    assert.deepEqual([0, -1, NaN, Infinity, null, undefined].map(usableRate), [null, null, null, null, null, null]);
  });
});

describe("financial accuracy — declarerValuationIn over rows valued at purchase rates", () => {
  const row = (stockValue: number, currency: string, other: number | null) => ({ stockValue, currency, valueAtPurchaseRates: { CDF: currency === "CDF" ? stockValue : other, USD: currency === "USD" ? stockValue : other } as Record<"CDF" | "USD", number | null> });
  const rows = [row(1_200_000, "CDF", 400), row(300_000, "CDF", 100), row(800, "USD", 2_240_000), row(0, "USD", 0)];
  test("8 + 9 + 13: USD and CDF pools are aggregated independently; the other currency only ever enters through each row's purchase-rate value; totals reconcile to the rows", () => {
    const cdf = declarerValuationIn(rows, "CDF");
    assert.deepEqual([cdf.native, cdf.nativeRows, cdf.converted, cdf.convertedRows, cdf.unconvertibleRows, cdf.complete, cdf.total], [1_500_000, 2, 2_240_000, 2, 0, true, 3_740_000]);
    const usd = declarerValuationIn(rows, "USD");
    assert.deepEqual([usd.native, usd.converted, usd.total], [800, 500, 1_300]);
    assert.notEqual(cdf.total, 1_500_800, "never the raw cross-currency sum");
    assert.equal(valuationCell(cdf, money).note, `includes ${money(2_240_000, "CDF")} converted at the recorded purchase exchange rates`);
  });
  test("10 + 11: a nonzero other-currency row with no purchase-rate value → incomplete (shown as a dash); a genuine zero stays a real 0; native-only rows need nothing", () => {
    const inc = declarerValuationIn([row(1_500_000, "CDF", null), row(800, "USD", null)], "CDF");
    assert.deepEqual([inc.complete, inc.unconvertibleRows, inc.total], [false, 1, 0]);
    const cell = valuationCell(inc, money); assert.deepEqual([cell.text, cell.missing], ["—", true]); assert.match(cell.note ?? "", /1 product priced in USD — no recorded purchase exchange rate/);
    assert.deepEqual(valuationCell(declarerValuationIn([row(1_500_000, "CDF", null)], "CDF"), money), { text: "1,500,000 FC", note: null, missing: false });
    assert.deepEqual(valuationCell(declarerValuationIn([row(0, "USD", 0), row(0, "CDF", 0)], "USD"), money), { text: "$0", note: null, missing: false });
    assert.equal(valuationCell(declarerValuationIn([row(-5_000, "CDF", null)], "CDF"), money).text, "-5,000 FC", "a deficit stays negative");
    assert.equal(declarerValuationIn([row(10, "USD", NaN)], "CDF").complete, false, "a non-finite stored value is unavailable too");
  });
  test("14: costing, landed cost, valuation snapshots and the Central walk never import the display helpers; the reader wires the purchase rate onto every pool line and never the company rate into valueAtPurchaseRates", () => {
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/branchStockValuation.ts", "lib/distribution.ts", "lib/metrics.ts"]) assert.doesNotMatch(code(f), /declarerValuationIn|valuationCell|landedCostInOtherCurrency|currencyOptions/, f);
    const decl = code("lib/declarers.ts");
    assert.match(decl, /valueIn: \{ CDF: declarerValuationIn\(rows, "CDF"\), USD: declarerValuationIn\(rows, "USD"\) \},/);
    // 2026-11-16 FIFO: the reader loads each purchase line as its OWN layer carrying its purchase's stored rate; every figure below is per currency slice of the REMAINING layers.
    assert.match(decl, /currency: l\.purchase\.currency, exchangeRate: l\.purchase\.exchangeRate,\n\s+refs: \{ purchaseId/, "a purchase layer carries its purchase's own stored rate");
    assert.doesNotMatch(decl, /source: "priceChange" \}\);/, "no Set New Price restart line any more — a price record is display only");
    assert.match(decl, /currency: o\.currency, exchangeRate: o\.exchangeRate, refs: \{\} \}\);/, "an Opening Goods layer carries the rate recorded WITH it (null when none) — 2026-10-19");
    assert.match(decl, /const o = sliceValueInOther\(sl, other\);/);
    assert.match(decl, /vp\[cur\] = sl\.stockValue; vp\[other\] = o\.value;/, "native exact; the other currency only through the layers' own saved rates (null = unavailable)");
    const groupFn = decl.slice(decl.indexOf("export async function getDeclarerStockByDeclarer"), decl.indexOf("export type DeclarerProductStockDetail"));
    assert.doesNotMatch(groupFn, /getCurrentExchangeRate|currentRate/, "the per-declarer groups no longer touch the company timeline");
    assert.match(decl, /for \(const r of rows\) for \(const c of \["CDF", "USD"\] as const\) if \(r\.nativeByCurrency\[c\]\) totalValueByCurrency\.set\(c, \(totalValueByCurrency\.get\(c\) \?\? 0\) \+ r\.nativeByCurrency\[c\]\);/, "native per-currency totals — one entry per layer currency, nothing dropped");
    assert.match(decl, /stockValueCdf: nativeByCurrency\.CDF \+ \(convertOneWay\(nativeByCurrency\.USD, "USD", rate\) \?\? 0\) \+ 0/, "the pre-existing stockValueCdf/stockValueUsd (report convention) still computed the same way");
  });
});

describe("known-value cases — rows as the reader produces them", () => {
  const row = (stockValue: number, currency: string, other: number | null) => ({ stockValue, currency, valueAtPurchaseRates: { CDF: currency === "CDF" ? stockValue : other, USD: currency === "USD" ? stockValue : other } as Record<"CDF" | "USD", number | null> });
  test("USD-only, CDF-only and mixed declarers; a mixed declarer is never shown as fully valued on one pool alone", () => {
    const usdOnly = [row(1_000, "USD", 2_800_000), row(250.5, "USD", 701_400)];
    assert.deepEqual(valuationCell(declarerValuationIn(usdOnly, "USD"), money), { text: "$1,250.50", note: null, missing: false });
    assert.equal(valuationCell(declarerValuationIn(usdOnly, "CDF"), money).text, "3,501,400 FC");
    const cdfOnly = [row(86_000, "CDF", null), row(139_400, "CDF", null)];
    assert.deepEqual(valuationCell(declarerValuationIn(cdfOnly, "CDF"), money), { text: "225,400 FC", note: null, missing: false });
    assert.equal(valuationCell(declarerValuationIn(cdfOnly, "USD"), money).text, "—");
    const mixedNoRate = [row(86_000, "CDF", null), row(200_005.22, "USD", null)];
    for (const c of ["CDF", "USD"] as const) assert.equal(valuationCell(declarerValuationIn(mixedNoRate, c), money).text, "—", c);
    const mixedRated = [row(86_000, "CDF", 86_000 / 2_800), row(200_005.22, "USD", 200_005.22 * 2_800)];
    assert.equal(valuationCell(declarerValuationIn(mixedRated, "USD"), money).text, money(200_005.22 + 86_000 / 2_800, "USD"));
  });
  test("total row rule (as the table computes it): only complete declarers are summed, the count says how many; parts are aggregated before rounding", () => {
    const groups = [[row(225_400, "CDF", null)], [row(1_250.5, "USD", null)], [row(86_000, "CDF", null), row(200_005.22, "USD", null)]].map((rows) => declarerValuationIn(rows, "CDF"));
    assert.deepEqual([groups.filter((g) => g.complete).length, groups.length], [1, 3]);
    assert.equal(money(groups.filter((g) => g.complete).reduce((a, g) => a + g.total, 0), "CDF"), "225,400 FC");
    const table = code("components/inventory/DeclarerStockTable.tsx");
    assert.match(table, /const valued = groups\.filter\(\(g\) => g\.valueIn\[currency\]\.complete\);\s*const total = valued\.reduce\(\(a, g\) => a \+ g\.valueIn\[currency\]\.total, 0\) \+ 0;/);
  });
  test("table and dialog use the SAME group valuation and the SAME per-row purchase-rate value; the ONLY fallback is the marked company-rate estimate (owner decision 2026-10-20)", () => {
    const table = code("components/inventory/DeclarerStockTable.tsx"), modal = code("components/inventory/DeclarerStockGroupModal.tsx");
    assert.match(table, /valuationCell\(g\.valueIn\[currency\], money\)/); assert.match(modal, /group\.totalQuantity/); // 2026-11-18: the simplified dialog shows quantities (Stock In / Out / Balance); the valuation total stays on the card above
    // the recorded purchase-rate value always wins; only when it is null does the row fall back to the current company rate, marked "estimated"
    // the rule now lives ONCE in lib/inventoryExport.ts (declarerRowValueIn), shared by this dialog and the Download export (2026-11-07) — same logic, same order of precedence
    assert.match(code("lib/inventoryExport.ts"), /const v = r\.valueAtPurchaseRates\[currency\];\s*if \(v == null\) \{[\s\S]*?const e = r\.valueAtCompanyRate\??\.?\[currency\];\s*if \(e != null && Number\.isFinite\(e\)\) return \{ value: e, basis: "company-rate" \};\s*return \{ value: null, basis: "missing" \};\s*\}\s*return \{ value: v, basis: "converted" \};/);
    // 2026-11-18: the simplified dialog shows prices and quantities; the per-row value rule stays in lib/inventoryExport.ts (declarerRowValueIn) for the card and the Download
    // 2026-11-17: the words "company rate" are no longer shown in Declarer Stock; the estimate is still marked (basis unchanged)
    assert.doesNotMatch(modal, />at company rate</); assert.doesNotMatch(table, /at company rate/); assert.match(table, /estimated<\/span>/);
    assert.doesNotMatch(modal, /rateAvailable|stockValueCdf : r\.stockValueUsd/);
    assert.doesNotMatch(modal, /reduce\(\(a, r\) => a \+ r\.stockValue/, "the dialog never re-sums rows itself");
  });
});

describe("currency selection", () => {
  test("1 + 2: the options are the system's two book currencies with their Settings names; the initial selection is the company's Primary currency; a bad value is rejected by the guard", () => {
    assert.deepEqual(CURRENCY_OPTIONS.map((o) => [o.code, o.name]), [["USD", "US Dollar"], ["CDF", "Congolese Franc"]]);
    assert.match(read("components/settings/SettingsForm.tsx"), /<option value="CDF">CDF \(Congolese Franc\)<\/option><option value="USD">USD \(US Dollar\)<\/option>/, "same names as the Settings primary-currency control");
    assert.deepEqual([isCurrencyCode("CDF"), isCurrencyCode("USD"), isCurrencyCode("EUR"), isCurrencyCode(null)], [true, true, false, false]);
    const page = code("app/(app)/inventory/page.tsx");
    assert.match(page, /const settings = await getSettings\(\);/); assert.match(page, /defaultCurrency=\{settings\.primaryCurrency\}/);
    const table = code("components/inventory/DeclarerStockTable.tsx");
    assert.match(table, /const \[currency, setCurrency\] = useState<CurrencyCode>\(defaultCurrency\);/, "view state only — no persistence, no request");
    assert.doesNotMatch(table, /localStorage|cookie|router\.(push|replace)/);
  });
  test("3 + 4 + 5: the table shows ONE currency per cell, the heading and total label carry it, and the total sums complete valuations only", () => {
    const table = code("components/inventory/DeclarerStockTable.tsx");
    assert.match(table, /<th className="num">Stock Value \(\{currency\}\)<\/th>/);
    assert.match(table, /const c = valuationCell\(g\.valueIn\[currency\], money\);/);
    assert.doesNotMatch(table, /totalValueByCurrency\.entries\(\)\][^\n]*join\(" · "\)/, "the mixed-currency join is gone");
    assert.match(table, /const valued = groups\.filter\(\(g\) => g\.valueIn\[currency\]\.complete\);/);
    assert.match(table, /const total = valued\.reduce\(\(a, g\) => a \+ g\.valueIn\[currency\]\.total, 0\) \+ 0;/);
    assert.match(table, /<td>Total \(\{currency\}\)<\/td>/);
    assert.match(table, /\$\{valued\.length\} of \$\{groups\.length\} declarers valued/);
    assert.match(table, /\{valued\.length === 0 \? "—" : money\(total, currency\)\}/);
    assert.match(table, /\{fmt\(totalQuantity\)\} units/, "the aggregate quantity is still shown and never depends on the currency");
    // The detail dialog follows the same selection.
    assert.match(table, /<DeclarerStockGroupModal group=\{openGroup\} currency=\{currency\}/);
    const modal = code("components/inventory/DeclarerStockGroupModal.tsx");
    assert.doesNotMatch(modal, /h\(`Purchase Unit Price/, "2026-11-19: hidden in the View table"); assert.match(modal, /h\(`Landed Unit Cost \(\$\{currency\}\)`, "unitCost", "num"\)/);
    assert.doesNotMatch(modal, /\$\{fmt\(r\.stockValueUsd, 2\)\}/, "no second currency under the first in one cell");
    assert.match(modal, /CDF: \{ \.\.\.BASE_SORTERS, stockValue: \(r: Row\) => r\.valueAtPurchaseRates\.CDF \?\? Number\.NEGATIVE_INFINITY \},\s*USD: \{ \.\.\.BASE_SORTERS, stockValue: \(r: Row\) => r\.valueAtPurchaseRates\.USD \?\? Number\.NEGATIVE_INFINITY \},/, "sorting follows the shown currency's purchase-rate value, stable sorter objects");
  });
  test("7: the dropdown is a real listbox — roles, aria-expanded/-selected/-activedescendant, keyboard (arrows, Home/End, Enter/Space, Escape, Tab) and outside-tap close, checkmark on the selected option", () => {
    const sel = code("components/shared/CurrencySelect.tsx");
    for (const re of [/aria-haspopup="listbox"/, /aria-expanded=\{open\}/, /role="listbox"/, /role="option" aria-selected=\{isSelected\}/, /aria-activedescendant=/, /case "ArrowDown"/, /case "ArrowUp"/, /case "Home"/, /case "End"/, /case "Enter": case " "/, /case "Escape"/, /case "Tab"/, /document\.addEventListener\("touchstart", onDown\)/, /isSelected && <Icon name="check"/, /<span className="cur-select-name">\{o\.name\}<\/span>/]) assert.match(sel, re, String(re));
    const css = read("app/globals.css");
    assert.match(css, /\.cur-select-btn:focus-visible\{outline:2px solid var\(--brand\);outline-offset:2px\}/, "visible focus state");
    assert.match(css, /\.cur-select-menu\{position:absolute;top:calc\(100% \+ 6px\);right:0;z-index:120;min-width:220px;max-width:calc\(100vw - 32px\);/, "stays inside the viewport on phones");
  });
});

describe("regression — what must not move", () => {
  test("15 + 16 + 17: declarer name, product count, quantity, status badge, sorting and the View All / Declarer Dispatch destinations are unchanged", () => {
    const table = code("components/inventory/DeclarerStockTable.tsx");
    assert.match(table, /<td className="t-name">\{g\.declarerName\}<\/td>/);
    assert.match(table, /\{g\.rows\.length\} product\{g\.rows\.length === 1 \? "" : "s"\}/);
    assert.match(table, /\{fmt\(g\.totalQuantity\)\}\{hasDeficit \? " units \(Deficit\)" : " units"\}/);
    assert.match(table, /hasDeficit \? <StatusBadge status="Deficit" tone="missing" \/> : <StatusBadge status="Active" tone="approved" \/>/);
    assert.match(table, /declarer: \(g: DeclarerStockGroup\) => g\.declarerName, products: \(g: DeclarerStockGroup\) => g\.rows\.length, quantity: \(g: DeclarerStockGroup\) => g\.totalQuantity,/);
    assert.match(table, /<Link href="\/inventory\/declarer-dispatch" className="btn">/);
    assert.match(table, /onClick=\{\(\) => setOpenDeclarerId\(g\.declarerId\)\}/);
  });
  test("18 + 19: the summary cards (USD valuation snapshots), Central/Branch tables and the page's permission checks are untouched; the Declarer Stock card stays a quantity", () => {
    const page = code("app/(app)/inventory/page.tsx");
    assert.match(page, /\{totalUsd \? "\$" \+ compact\(totalUsd\) : "—"\}<span className="unit">central \+ branches<\/span>/);
    assert.match(page, /\{warehouse \? "\$" \+ compact\(warehouse\) : "—"\}<span className="unit">on hand, at cost<\/span>/);
    assert.match(page, /\{branchTotal \? "\$" \+ compact\(branchTotal\) : "—"\}/);
    assert.match(page, /\{fmt\(declarerStockTotalQuantity\)\}<span className="unit">units awaiting dispatch<\/span>/);
    assert.match(page, /checkPageAccess\("inventory", "view"\)/);
    // 2026-10-29 owner request: Central Stock got its OWN selector (lib/centralStockDisplay.ts, tests/centralStockCurrencySelector.test.ts) — it never touches Declarer valuation (valueIn).
    assert.match(code("components/inventory/WarehouseStockTable.tsx"), /CurrencySelect/); assert.doesNotMatch(code("components/inventory/WarehouseStockTable.tsx"), /valueIn/);
    assert.doesNotMatch(code("components/inventory/BranchStockTable.tsx"), /CurrencySelect|valueIn/);
  });
});

// S1 (2026-11-17): presentation only — no "company rate" text on any Declarer Stock screen or download note; valuation basis unchanged.
test("S1: Declarer Stock UI and download notes never say 'company rate'; the estimate basis is untouched", () => {
  for (const p of ["components/inventory/DeclarerStockTable.tsx", "components/inventory/DeclarerStockGroupModal.tsx", "components/inventory/DeclarerStockDetailModal.tsx"]) assert.doesNotMatch(read(p).replace(/\/\/.*$/gm, ""), /company rate/i, p);
  assert.doesNotMatch(read("lib/inventoryExport.ts").replace(/\/\/.*$/gm, ""), /`[^`]*company rate/i);
  assert.match(read("lib/inventoryExport.ts"), /basis: "company-rate"/);
});
