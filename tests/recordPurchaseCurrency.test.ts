// 2026-11-17 — Record Purchase: switching the purchase currency converts the NUMBERS (amount, unit cost AND the per-unit declaration fee), never just the label.
// Root cause (proved below): the form re-expressed Amount and Unit Cost but not Declaration Fee, so the "Declarer Total" at the bottom kept its number and only changed currency label.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reexpressPurchaseDraft, reexpressDraftAmount } from "../lib/purchaseDraftCurrency";
import { transactionInventoryValue, type TransactionLine } from "../components/suppliers/TransactionProductLines";

const RATE = 2_500; // FC per 1 USD — the application's own direction: CDF → USD divides, USD → CDF multiplies
const line = (unitCost: string, declarationFee: string, quantity = "10"): TransactionLine => ({ productId: "p", productName: "Cement", quantity, unitCost, declarationFee });
const totals = (lines: TransactionLine[], cur: "CDF" | "USD") => transactionInventoryValue(lines, "editable", "hidden", cur, cur, RATE);

describe("Record Purchase — currency switch converts every currency-denominated figure", () => {
  test("10 + 11 CDF and USD purchase totals: 10 × 1,000 FC goods, 10 × 100 FC declaration (FC); and the same stock entered in USD", () => {
    const cdf = totals([line("1000", "100")], "CDF"); assert.deepEqual([cdf.goods, cdf.declaration, cdf.inventoryValue], [10_000, 1_000, 11_000]);
    const usd = totals([line("0.4", "0.04")], "USD"); assert.deepEqual([usd.goods, usd.declaration].map((n) => Math.round(n * 1e6) / 1e6), [4, 0.4]);
  });

  test("12 direction: CDF → USD DIVIDES by the rate, USD → CDF MULTIPLIES — for the amount, the unit cost AND the declaration fee", () => {
    const toUsd = reexpressPurchaseDraft({ amount: "10000", lines: [line("1000", "100")] }, "CDF", "USD", RATE);
    assert.equal(toUsd.converted, true); assert.deepEqual([toUsd.amount, toUsd.lines[0].unitCost, toUsd.lines[0].declarationFee], ["4", "0.4", "0.04"]);
    const toCdf = reexpressPurchaseDraft({ amount: "4", lines: [line("0.4", "0.04")] }, "USD", "CDF", RATE);
    assert.deepEqual([toCdf.amount, toCdf.lines[0].unitCost, toCdf.lines[0].declarationFee], ["10000", "1000", "100"]);
  });

  test("13 REGRESSION (the reported bug): after switching CDF → USD the Declarer Total is 1,000 FC ÷ 2,500 = $0.40 — NOT '1,000' relabelled; goods and the Inventory Value follow", () => {
    const before = totals([line("1000", "100")], "CDF");
    const d = reexpressPurchaseDraft({ amount: "10000", lines: [line("1000", "100")] }, "CDF", "USD", RATE);
    const after = totals(d.lines, "USD");
    assert.notEqual(after.declaration, before.declaration, "the number changed — it is not only the label");
    assert.ok(Math.abs(after.declaration - before.declaration / RATE) < 1e-9, `declaration ${after.declaration} = ${before.declaration} ÷ ${RATE}`);
    assert.ok(Math.abs(after.goods - before.goods / RATE) < 1e-9); assert.ok(Math.abs((after.inventoryValue as number) - (before.inventoryValue as number) / RATE) < 1e-9, "the stock's value is the same value, in USD");
    // the old behaviour (fee left untouched) is exactly the defect: it would read 10 × 100 = 1,000 "dollars"
    const old = totals([{ ...d.lines[0], declarationFee: "100" }], "USD"); assert.equal(old.declaration, 1_000, "what the form used to show");
  });

  test("12b a round trip CDF → USD → CDF returns the typed values; recalculation is immediate (pure, no async)", () => {
    const a = reexpressPurchaseDraft({ amount: "12345", lines: [line("617.25", "50")] }, "CDF", "USD", RATE);
    const b = reexpressPurchaseDraft(a, "USD", "CDF", RATE);
    assert.ok(Math.abs(Number(b.lines[0].unitCost) - 617.25) < 1e-9 && Math.abs(Number(b.lines[0].declarationFee) - 50) < 1e-9 && Math.abs(Number(b.amount) - 12_345) < 1e-9);
  });

  test("14 saved snapshots stay unchanged: nothing is mutated, no rate → nothing converted, blank / zero fields stay exactly as typed, same currency is a no-op", () => {
    const input = { amount: "10000", lines: [line("1000", "100"), line("", ""), line("500", "")] }; const frozen = JSON.stringify(input);
    const out = reexpressPurchaseDraft(input, "CDF", "USD", RATE); assert.equal(JSON.stringify(input), frozen, "the input draft is never mutated");
    assert.deepEqual([out.lines[1].unitCost, out.lines[1].declarationFee, out.lines[2].declarationFee], ["", "", ""], "blank stays blank");
    assert.equal(reexpressPurchaseDraft(input, "CDF", "USD", null).converted, false); assert.equal(reexpressPurchaseDraft(input, "CDF", "USD", 0).converted, false);
    assert.equal(reexpressPurchaseDraft(input, "CDF", "CDF", RATE).converted, false);
    assert.equal(reexpressDraftAmount("0", "CDF", RATE), "0"); assert.equal(reexpressDraftAmount("abc", "CDF", RATE), "abc");
  });

  test("the form wires it: handleCurrencyChange re-expresses amount + unit cost + declaration fee through the shared helper, only touches draft state, and never the saved rate", () => {
    const f = readFileSync(new URL("../components/suppliers/RecordPurchaseForm.tsx", import.meta.url), "utf8");
    const fn = f.slice(f.indexOf("function handleCurrencyChange"), f.indexOf("// LAST PURCHASE PRICE AUTOFILL"));
    assert.match(fn, /reexpressPurchaseDraft\(\{ amount, lines \}, currency as "CDF" \| "USD", newCurrency as "CDF" \| "USD", rateNum \|\| null\)/);
    assert.match(fn, /setAmount\(next\.amount\); setLines\(next\.lines\);/); assert.doesNotMatch(fn, /setExchangeRate/, "the rate the purchase was entered with is never changed by a currency switch");
    assert.match(readFileSync(new URL("../lib/purchaseDraftCurrency.ts", import.meta.url), "utf8"), /declarationFee: conv\(l\.declarationFee\)/);
  });
});
