// Regression tests for the 2026-09-20 "Goods Dispatch and Supplier Purchases must show prices in
// selected currency" ticket (Change 2 of the multi-part UI/report/pricing update).
//
// Audit found a confirmed bug: switching the currency selector in RecordBranchDispatchForm.tsx and
// RecordPurchaseForm.tsx only re-labeled the $/FC prefix — the raw number typed under the OLD
// currency stayed exactly as-is under the NEW currency label (5000 CDF -> "$5000" after switching
// to USD, silently misrepresenting the value). Both forms now reconvert every already-typed amount
// through handleCurrencyChange(), reusing the SAME convertOneWay utility (lib/currencySettlementMath.ts)
// every other currency-aware preview in this app already uses — never a new FX formula.
//
// This only ever touches the LIVE, in-progress draft in component state — no saved
// dispatch/purchase is ever reconverted; each keeps its own stored currency/exchangeRate/
// unitPrice/unitCost/totalAmount forever, exactly as before (see each form's own "editing" seed
// from props, untouched by this change).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const dispatchFormSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchDispatchForm.tsx"), "utf8");
const purchaseFormSrc = fs.readFileSync(path.join(__dirname, "../components/suppliers/RecordPurchaseForm.tsx"), "utf8");

function extractFn(src: string, marker: string): string {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `could not locate "${marker}"`);
  const end = src.indexOf("\n  }", start);
  return src.slice(start, end);
}

describe("5: Branch Goods Dispatch — currency switch reconverts existing Unit Prices", () => {
  const fn = extractFn(dispatchFormSrc, "function handleCurrencyChange(newCurrency: string)");

  test("reuses convertOneWay (no new FX formula) and never runs when no rate is entered", () => {
    assert.match(fn, /convertOneWay\(n, currency as "CDF" \| "USD", rateNum\)/);
    assert.match(fn, /if \(rateNum > 0\)/);
  });

  test("reconverts every line's unitPrice, keyed off the OLD currency (read before setCurrency runs)", () => {
    assert.match(fn, /setLines\(lines\.map\(\(l\) => \{/);
    assert.match(fn, /unitPrice: String\(converted\)/);
  });

  test("the currency <select> is wired to handleCurrencyChange, not a bare setCurrency", () => {
    assert.match(dispatchFormSrc, /<select className="field" value=\{currency\} onChange=\{\(e\) => handleCurrencyChange\(e\.target\.value\)\}>/);
  });

  test("7: only touches live component state — never calls a save/update action or touches `dispatch` (the editing prop/saved record)", () => {
    assert.doesNotMatch(fn, /updateBranchGoodsDispatch|createBranchGoodsDispatch|dispatch\./);
  });
});

describe("6: Supplier Purchases — currency switch reconverts Amount and every line's Unit Cost", () => {
  const fn = extractFn(purchaseFormSrc, "function handleCurrencyChange(newCurrency: string)");

  test("reuses convertOneWay (no new FX formula) and never runs when no rate is entered", () => {
    // 2026-11-17 (S4): the conversion moved into lib/purchaseDraftCurrency.ts (same convertOneWay) so the declaration fee converts too.
    assert.match(fn, /reexpressPurchaseDraft\(\{ amount, lines \}, currency as "CDF" \| "USD", newCurrency as "CDF" \| "USD", rateNum \|\| null\)/);
    assert.match(read("lib/purchaseDraftCurrency.ts"), /convertOneWay\(n, from, rate\)|convertOneWay\(/);
    assert.match(read("lib/purchaseDraftCurrency.ts"), /rate == null \|\| !\(rate > 0\)|!\(rate > 0\)|rate > 0/);
  });

  // 2026-09-20 "Correct Transport Workflow" — Transport is no longer a field on this form at all
  // (moved to its own separate RecordTransportForm, triggered from the Purchases table once a
  // purchase is saved), so there is no longer a transportCost value for this handler to reconvert.
  test("reconverts Amount and every line's unitCost — the two price fields this form still has", () => {
    assert.match(fn, /setAmount\(next\.amount\); setLines\(next\.lines\);/);
    assert.match(read("lib/purchaseDraftCurrency.ts"), /unitCost: conv\(l\.unitCost\)[\s\S]*declarationFee: conv\(l\.declarationFee\)/);
    assert.doesNotMatch(fn, /transportCost/);
  });

  test("the currency <select> is wired to handleCurrencyChange, not a bare setCurrency", () => {
    assert.match(purchaseFormSrc, /<select className="field" value=\{currency\} onChange=\{\(e\) => handleCurrencyChange\(e\.target\.value\)\}>/);
  });

  test("7: only touches live component state — never calls a save/update action or touches `purchase` (the editing prop/saved record)", () => {
    assert.doesNotMatch(fn, /updateSupplierPurchase|createSupplierPurchase|purchase\./);
  });
});

describe("no other business rule touched by this change", () => {
  test("Branch Goods Dispatch's own balance-fold/validation functions are unchanged — reconversion happens only in the currency-switch handler", () => {
    assert.match(dispatchFormSrc, /applyCurrencySettlementDirection\(currency === "CDF" \? totalValue : 0, currency === "USD" \? totalValue : 0, "both", rateNum \|\| null\)/);
  });

  test("Supplier Purchase's own totalAmount/settlePurchases balance logic is unchanged — Transport still never folds into Amount", () => {
    const actionsSrc = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    assert.doesNotMatch(actionsSrc, /totalAmount:\s*input\.totalAmount\s*\+\s*input\.transportCost/);
  });
});
