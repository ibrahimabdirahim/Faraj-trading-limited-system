// 2026-10-19 "Apply two UI text corrections". Presentation only: (1) the branch Goods Dispatched
// form no longer prints "Auto-filled from Central Stock price" under the Unit Price, while the
// auto-fill itself (authoritative Central Stock price, same currency, cleared on manual edit) and
// the Branch Manager price-lock notes are untouched; (2) the Dashboard dual-currency cards drop the
// "Negative Balance" badge — the signed red amount already says it — while the badge stays on the
// Finance and Branches screens and the negative flags/red class are unchanged.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");

describe("Correction 1 — Goods Dispatched form", () => {
  const form = code("components/branches/accounts/RecordBranchDispatchForm.tsx");
  test("the auto-fill note is gone from the Unit Price cell", () => {
    assert.doesNotMatch(form, /Auto-filled from Central Stock price/);
    assert.doesNotMatch(form, /l\.autoFilled && <div/);
  });
  test("the auto-fill itself is unchanged: price from the option, same currency, flag set, cleared on manual edit", () => {
    assert.match(form, /unitPrice: price != null \? String\(price\) : "",\s*autoFilled: price != null,/);
    assert.match(form, /onChange=\{\(e\) => \{ if \(lockPrices\) return; setLines\(lines\.map\(\(x, j\) => j === i \? \{ \.\.\.x, unitPrice: e\.target\.value, autoFilled: false \}/);
  });
  test("Branch Manager price-lock notes stay", () => {
    assert.match(form, /\{lockPrices && <div className="txf-cell-note">\{l\.productId && !l\.unitPrice\.trim\(\) \? "No Head Office price yet" : "Price set by Head Office"\}<\/div>\}/);
  });
  test("the supplier Goods Settlement form keeps its own note (out of scope, not shared)", () => {
    assert.match(code("components/suppliers/RecordGoodsSettlementForm.tsx"), /Auto-filled from Central Stock price/);
  });
});

describe("Correction 2 — Dashboard Negative Balance badges", () => {
  const stat = code("components/dashboard/DualCurrencyStat.tsx");
  test("DualCurrencyStat renders no badge and no longer imports it", () => {
    assert.doesNotMatch(stat, /NegativeBalanceBadge/);
  });
  test("negative detection still drives the red class on each currency line", () => {
    assert.match(stat, /<div className=\{`dual-plain-val \$\{cdfNegative \? "negative" : ""\}`\}>\{cdf\}<span className="unit">CDF<\/span><\/div>/);
    assert.match(stat, /<div className=\{`dual-plain-val \$\{usdNegative \? "negative" : ""\}`\}>\{usd\}<span className="unit">USD<\/span><\/div>/);
    assert.match(read("app/globals.css"), /\.dual-plain-val\.negative\{color:var\(--crit\)\}/);
  });
  test("every Dashboard dual-currency card goes through DualCurrencyStat; the badge stays elsewhere", () => {
    const section = code("components/dashboard/DashboardFilteredSection.tsx");
    assert.doesNotMatch(section, /NegativeBalanceBadge/);
    for (const l of ['label="Supplier Outstanding"', 'label="Branch Outstanding"']) assert.ok(section.includes(l), l);
    for (const p of ["app/(app)/finance/page.tsx", "components/branches/BranchOutstandingByCurrencyPanel.tsx", "components/branches/BranchPerformanceOverviewTable.tsx"]) assert.match(code(p), /<NegativeBalanceBadge \/>/, p);
    assert.match(code("components/shared/NegativeBalanceBadge.tsx"), /Negative Balance/);
  });
});
