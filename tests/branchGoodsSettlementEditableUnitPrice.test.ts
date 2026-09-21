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
// This value remains PURELY DESCRIPTIVE everywhere it already was: it has never driven the
// settlement's real Amount Settled/outstanding-balance effect (that's always the independently
// entered amountCdf/amountUsd, via computeBranchPaymentEffect/foldBranchGoodsBalance) — this fix
// does not change that in any way.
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

  test("a valid, non-negative override wins over the auto-computed default", () => {
    assert.match(fn, /const defaultUnitCost = opt\?\.lastPurchasePrice \?\? opt\?\.unitCost \?\? 0;/);
    assert.match(fn, /const unitCost = l\.unitCost != null && Number\.isFinite\(l\.unitCost\) && l\.unitCost >= 0 \? l\.unitCost : defaultUnitCost;/);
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

describe("server: the override is still purely descriptive — it never reaches the settlement's real financial effect", () => {
  for (const fnName of ["export async function createBranchGoodsSettlement(", "export async function updateBranchGoodsSettlement("]) {
    test(`${fnName} never derives amountCdf/amountUsd from the resolved lines`, () => {
      const fn = extractFn(actionsSrc, fnName);
      assert.doesNotMatch(fn, /amountCdf:\s*lines|amountUsd:\s*lines/);
      assert.match(fn, /amountCdf: v\.amountCdf, amountUsd: v\.amountUsd/);
    });
  }

  test("computeBranchPaymentEffect (the balance preview/effect) takes only amountCdf/amountUsd/exchangeRate — never a per-line unitCost", () => {
    const mathSrc = fs.readFileSync(path.join(__dirname, "../lib/currencySettlementMath.ts"), "utf8");
    const fn = extractFn(mathSrc, "export function computeBranchPaymentEffect(");
    assert.doesNotMatch(fn, /unitCost/);
  });
});

describe("UI: Unit Value is a real editable input, prefilled with the same default as before", () => {
  test("the disabled auto-priced input is gone", () => {
    assert.doesNotMatch(formSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} value=\{opt \? fmt\(unitCost, unitCost % 1 === 0 \? 0 : 2\) : "0"\} disabled \/>/);
  });

  test("Unit Value is now a controlled text input wired to per-line state", () => {
    assert.match(formSrc, /<input className="num" style=\{\{ textAlign: "right" \}\} placeholder="0" value=\{l\.unitCost\} onChange=\{\(e\) => updateLine\(i, \{ unitCost: e\.target\.value \}\)\} \/>/);
  });

  test("picking a product still prefills the price with effectiveUnitCost — the same default rule, not removed", () => {
    assert.match(formSrc, /unitCost: v\.productId \? String\(effectiveUnitCost\(opt\)\) : ""/);
  });

  test("Line/EMPTY_LINE carry the new unitCost field, and an edited settlement seeds it from the saved line", () => {
    assert.match(formSrc, /type Line = \{ productId: string \| null; productName: string; quantity: string; unitCost: string \};/);
    assert.match(formSrc, /const EMPTY_LINE: Line = \{ productId: null, productName: "", quantity: "", unitCost: "" \};/);
    assert.match(formSrc, /quantity: String\(l\.quantity\), unitCost: String\(l\.unitCost\)/);
  });

  test("row Total and the 'Goods Returned total' both recalculate from the field's own value, not the old auto-computed unitCost", () => {
    assert.match(formSrc, /const rowTotal = parseNum\(l\.quantity\) \* parseNum\(l\.unitCost\);/);
    assert.match(formSrc, /const linesTotal = validLines\.reduce\(\(a, l\) => a \+ parseNum\(l\.quantity\) \* parseNum\(l\.unitCost\), 0\);/);
  });

  test("save() sends the (possibly overridden) unit price to the server", () => {
    assert.match(formSrc, /return \{ productId: l\.productId!, productName: opt\?\.productName \?\? "", quantity: parseNum\(l\.quantity\), unitCost: parseNum\(l\.unitCost\) \};/);
  });
});

describe("scope discipline — nothing else about this form changed", () => {
  test("Amount Settled / Exchange Rate / New Outstanding Balance fields and their own state are untouched", () => {
    assert.match(formSrc, /AMOUNT SETTLED — enter CDF, USD, or both in the same settlement/);
    assert.match(formSrc, /const effect = balance \? computeBranchGoodsSettlementEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\) : null;/);
  });

  test("stock-availability validation (exceedingLine / checkBranchGoodsSettlementStock) is untouched — still keyed on quantity only", () => {
    assert.match(formSrc, /const exceedingLine = \(l: Line\): StockOption \| null => \{/);
    assert.match(formSrc, /return opt && qty > opt\.available \? opt : null;/);
  });

  test("the currency shown beside the price still comes from effectiveCurrency(opt) — unrelated to the manual price edit", () => {
    assert.match(formSrc, /const rowCurrency = effectiveCurrency\(opt\);/);
  });
});
