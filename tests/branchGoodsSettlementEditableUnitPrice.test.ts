// Regression tests for the 2026-09-21 "Branch Goods Settlement — make Unit Price editable" fix.
//
// Before this fix, the "Goods Returned" Unit Value in RecordBranchGoodsSettlementForm.tsx was a
// disabled input: always resolveBranchSettlementLineCosts' own auto-computed figure (the
// product's most recent Supplier Purchase price, falling back to Product.baseCost), never
// user-editable. It is now a real input, still PREFILLED with that exact same default the moment
// a product is picked, but the user can type over it — and the Total column recalculates from
// whatever price is actually in the field.
//
// Server-side, resolveBranchSettlementLineCosts (app/actions.ts) now accepts an optional
// per-line unitCost and uses it whenever it's a valid, non-negative number, falling back to the
// exact same default formula as before when it's omitted — so existing callers/saved drafts that
// never send a unitCost behave byte-for-byte as before.
//
// 2026-09-27 (Goods Settlement redesign): the unit value is NO LONGER descriptive for a new
// settlement. The server sums quantity × unit value from the saved lines (buildBranchSettlementEffect,
// lib/goodsSettlementTotals.ts), adds any additional amount and stores the result as the real
// amountCdf/amountUsd effect (BranchGoodsSettlement.goodsAccounted) — the pins below that used to say
// "purely descriptive" now pin that rule instead. Settlements saved earlier keep folding as they did.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
const formSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), "utf8");

function extractFn(src: string, marker: string): string {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `could not locate "${marker}"`);
  const end = src.indexOf("\n}", start);
  return src.slice(start, end);
}

describe("server: resolveBranchSettlementLineCosts accepts and prefers a valid client unitCost override", () => {
  const fn = extractFn(actionsSrc, "async function resolveBranchSettlementLineCosts(");

  test("input type carries an optional unitCost", () => {
    assert.match(actionsSrc, /export type BranchGoodsSettlementLineInput = \{ productId: string; productName: string; quantity: number; unitCost\?: number \};/);
  });

  test("a valid, non-negative override wins over the auto-computed default (which is now expressed in the settlement's goods currency)", () => {
    assert.match(fn, /const defaultCost = opt\.centralUnitCost \?\? 0;/); // 2026-10-08: the Central Stock price
    assert.match(fn, /if \(l\.unitCost != null && Number\.isFinite\(l\.unitCost\) && l\.unitCost >= 0\) unitCost = l\.unitCost;/);
    assert.match(fn, /const converted = unitCostInCurrency\(defaultCost, defaultCurrency, goodsCurrency, rate\);/);
  });

  test("lineTotal is still Quantity × (whichever unitCost was resolved) — same one formula, never duplicated", () => {
    assert.match(fn, /lineTotal: calculateLineTotal\(l\.quantity, unitCost\)/);
    assert.equal(fn.match(/calculateLineTotal\(/g)?.length, 1);
  });

  test("omitting unitCost (every pre-existing caller/draft) falls back to the exact prior default — fully backward compatible", () => {
    // l.unitCost is `undefined` for any input that never sent it -> `!= null` is false -> defaultUnitCost is used, unchanged from before this fix.
    assert.match(fn, /l\.unitCost != null/);
  });
});

describe("server: a negative unit price is rejected, same convention as the existing quantity check", () => {
  const fn = extractFn(actionsSrc, "async function validateBranchSettlementInput(");

  test("validation rejects unitCost < 0 without requiring it to be present", () => {
    assert.match(fn, /if \(l\.unitCost !== undefined && \(!Number\.isFinite\(l\.unitCost\) \|\| l\.unitCost < 0\)\) return \{ error: "Unit price can't be negative\." \};/);
  });
});

describe("server: the unit value now drives the settlement's real effect — computed server-side, once", () => {
  for (const fnName of ["export async function createBranchGoodsSettlement(", "export async function updateBranchGoodsSettlement("]) {
    test(`${fnName} stores the server-computed effect (goods value + additional), never a client total`, () => {
      const fn = extractFn(actionsSrc, fnName);
      assert.match(fn, /const e = await buildBranchSettlementEffect\(v, input\.branchId, input\.exchangeRate\);/);
      assert.match(fn, /amountCdf: e\.amountCdf, amountUsd: e\.amountUsd, exchangeRate: input\.exchangeRate \?\? null, goodsAccounted: e\.accounted/);
      assert.doesNotMatch(fn, /amountCdf: v\.amountCdf|amountCdf: input\.amountCdf/, "the client's amount is only ever the ADDITIONAL amount");
    });
  }

  test("buildBranchSettlementEffect: goods value = Σ quantity × unit value of the RESOLVED lines, added to the matching currency's additional amount", () => {
    const fn = extractFn(actionsSrc, "async function buildBranchSettlementEffect(");
    assert.match(fn, /const goodsValue = goodsReturnedValue\(lines\);/);
    assert.match(fn, /settlementEffectAmounts\(goodsValue, goodsCurrency, v\.amountCdf, v\.amountUsd\)/);
  });

  test("computeBranchGoodsSettlementEffect (the balance preview/effect) still takes only the stored amountCdf/amountUsd/exchangeRate — never a per-line unitCost", () => {
    const mathSrc = fs.readFileSync(path.join(__dirname, "../lib/currencySettlementMath.ts"), "utf8");
    const fn = extractFn(mathSrc, "export function computeBranchGoodsSettlementEffect(");
    assert.doesNotMatch(fn, /unitCost/);
  });
});

describe("UI: Unit Value is a real editable input, prefilled with the same default as before", () => {
  test("the disabled auto-priced input is gone", () => {
    assert.doesNotMatch(formSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} value=\{opt \? fmt\(unitCost, unitCost % 1 === 0 \? 0 : 2\) : "0"\} disabled \/>/);
  });

  test("Unit Value is a controlled text input wired to per-line state", () => {
    assert.match(formSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => \{ updateLine\(i, \{ unitCost: e\.target\.value \}\); setError\(null\); \}\} \/>/);
  });

  test("picking a product still prefills the price from effectiveUnitCost — the same default rule, now expressed in the goods currency at the form's rate", () => {
    assert.match(formSrc, /unitCost: v\.productId \? defaultUnitValue\(opt, goodsCurrency, rateVal\) : ""/);
    assert.match(formSrc, /const v = unitCostInCurrency\(effectiveUnitCost\(opt\), effectiveCurrency\(opt\), goodsCurrency, rate > 0 \? rate : null\);/);
  });

  test("Line/EMPTY_LINE carry the new unitCost field, and an edited settlement seeds it from the saved line", () => {
    assert.match(formSrc, /type Line = \{ productId: string \| null; productName: string; quantity: string; unitCost: string \};/);
    assert.match(formSrc, /const EMPTY_LINE: Line = \{ productId: null, productName: "", quantity: "", unitCost: "" \};/);
    assert.match(formSrc, /quantity: String\(l\.quantity\), unitCost: String\(l\.unitCost\)/);
  });

  test("row Total and the goods total both recalculate from the field's own value, through the shared goodsReturnedValue", () => {
    assert.match(formSrc, /const rowTotal = parseNum\(l\.quantity\) \* parseNum\(l\.unitCost\);/);
    assert.match(formSrc, /const goodsValue = goodsReturnedValue\(validLines\.map\(\(l\) => \(\{ quantity: parseNum\(l\.quantity\), unitCost: parseNum\(l\.unitCost\) \}\)\)\);/);
  });

  test("save() sends the (possibly overridden) unit price to the server", () => {
    assert.match(formSrc, /return \{ productId: l\.productId!, productName: opt\?\.productName \?\? l\.productName, quantity: parseNum\(l\.quantity\), unitCost: parseNum\(l\.unitCost\) \};/);
  });
});

describe("scope discipline — what the 2026-09-27 redesign changed, and what it kept", () => {
  test("the settlement summary + balance preview run through the SAME canonical effect function, on the goods-inclusive effect", () => {
    assert.match(formSrc, /SETTLEMENT SUMMARY/);
    assert.match(formSrc, /const effect = balance \? computeBranchGoodsSettlementEffect\(balance\.balanceCdf, balance\.balanceUsd, effectAmounts\.amountCdf, effectAmounts\.amountUsd, rateVal \|\| null\) : null;/);
    assert.match(formSrc, /Total reduction to branch outstanding balance/);
  });

  test("a goods return is NOT limited by the branch's calculated stock: no stock check in the form, none on the server", () => {
    assert.doesNotMatch(formSrc, /exceedingLine|hasExceedingLine|Insufficient Branch Stock/);
    assert.doesNotMatch(actionsSrc, /checkBranchGoodsSettlementStock|Insufficient Branch Stock/);
  });

  test("each line is shown in the ONE selected goods currency (no per-product currency mix on one table)", () => {
    assert.match(formSrc, /const currencyLabel = goodsCurrency === "USD" \? "\$" : "FC";/);
    assert.match(formSrc, /<th className="num" style=\{\{ width: 170 \}\}>Unit Value \(\{currencyLabel\}\)<\/th>\s*<th className="num" style=\{\{ width: 140 \}\}>Total \(\{currencyLabel\}\)<\/th>/); // the lined product grid (2026-10-07 design pass)
  });
});
