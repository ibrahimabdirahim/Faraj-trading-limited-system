// Regression tests for the 2026-09-19 "CRITICAL FINANCIAL CORRECTNESS FIXES — Critical #1" ticket.
//
// Bug: lib/reports.ts's supplierStatus() (feeds the Daily Report's Supplier section) independently
// reimplemented the Paid/Partial/Unpaid rule and only looked at paidCdf/paidUsd — never
// settledCdf/settledUsd. A supplier fully settled purely via Goods Settlement (paidCdf=paidUsd=0,
// balance zeroed out by settledCdf/settledUsd alone) showed "Unpaid" in the Daily Report while
// lib/metrics.ts's supplierPaymentStatus() (used by the Suppliers page and Dashboard) correctly
// showed "paid" for the exact same supplier — a live disagreement about the same financial fact.
//
// Fix: supplierStatus() now delegates to the canonical supplierPaymentStatus(), only translating
// its "paid"/"partial"/"unpaid" into this report's own display wording ("Paid"/"Partially
// Paid"/"Unpaid"). No second copy of the rule may ever be reintroduced here.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { supplierPaymentStatus } from "../lib/metrics";
import { supplierStatus } from "../lib/reports";

// The exact old (buggy) formula, kept here only to positively prove the new behavior diverges
// from it for the case that mattered — never reintroduce this as production code.
function oldBuggySupplierStatus(bal: { balanceCdf: number; balanceUsd: number; paidCdf: number; paidUsd: number }): string {
  if (bal.paidCdf <= 0 && bal.paidUsd <= 0) return "Unpaid";
  if (bal.balanceCdf >= 0 && bal.balanceUsd >= 0) return "Paid";
  return "Partially Paid";
}

describe("supplierStatus (lib/reports.ts) now agrees with canonical supplierPaymentStatus (lib/metrics.ts)", () => {
  test("1. Unpaid balance (no payment, no settlement, still owed) => Unpaid", () => {
    const bal = { balanceCdf: -500_000, balanceUsd: 0, paidCdf: 0, paidUsd: 0, settledCdf: 0, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "unpaid");
    assert.equal(supplierStatus(bal), "Unpaid");
  });

  test("2. Fully settled by cash Supplier Payment alone => Paid", () => {
    const bal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 800_000, paidUsd: 0, settledCdf: 0, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "paid");
    assert.equal(supplierStatus(bal), "Paid");
  });

  test("3. Fully settled by Goods Settlement alone (paidCdf/paidUsd both 0) => Paid — the exact bug scenario", () => {
    const bal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 0, paidUsd: 0, settledCdf: 900_000, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "paid", "canonical rule already treats a goods settlement like a cash payment");
    assert.equal(supplierStatus(bal), "Paid", "Daily Report must now agree with the canonical status");
    // Positive proof of the regression: the OLD formula gets this case wrong.
    assert.equal(oldBuggySupplierStatus(bal), "Unpaid", "documents the exact bug this fix removes — old code disagreed with canonical here");
  });

  test("4. Partially settled (balance still owed, but something has been paid/settled) => Partially Paid", () => {
    const bal = { balanceCdf: -200_000, balanceUsd: 0, paidCdf: 300_000, paidUsd: 0, settledCdf: 0, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "partial");
    assert.equal(supplierStatus(bal), "Partially Paid");
  });

  test("5. Mixed cash payment + Goods Settlement, balance fully cleared => Paid", () => {
    const bal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 400_000, paidUsd: 0, settledCdf: 400_000, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "paid");
    assert.equal(supplierStatus(bal), "Paid");
  });

  test("5b. Mixed cash payment + Goods Settlement, balance still partially owed => Partially Paid", () => {
    const bal = { balanceCdf: -100_000, balanceUsd: 0, paidCdf: 400_000, paidUsd: 0, settledCdf: 400_000, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "partial");
    assert.equal(supplierStatus(bal), "Partially Paid");
  });

  test("6. USD settlement alone clears a USD balance => Paid", () => {
    const bal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 0, paidUsd: 0, settledCdf: 0, settledUsd: 500 };
    assert.equal(supplierPaymentStatus(bal), "paid");
    assert.equal(supplierStatus(bal), "Paid");
    assert.equal(oldBuggySupplierStatus(bal), "Unpaid", "same bug, USD side");
  });

  test("7. FC/CDF settlement alone clears a CDF balance => Paid", () => {
    const bal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 0, paidUsd: 0, settledCdf: 1_200_000, settledUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "paid");
    assert.equal(supplierStatus(bal), "Paid");
  });

  test("8. Legacy caller shape (settledCdf/settledUsd omitted entirely — pre-existing call sites) still resolves without throwing", () => {
    // supplierStatus's own zeroBal fallbacks (lib/reports.ts) never carry settledCdf/settledUsd —
    // supplierPaymentStatus must default them to 0 rather than require the fields.
    const bal = { balanceCdf: 0, balanceUsd: 0, paidCdf: 0, paidUsd: 0 };
    assert.equal(supplierPaymentStatus(bal), "paid");
    assert.equal(supplierStatus(bal), "Paid");
  });

  test("Every supplierPaymentStatus outcome maps to the expected Daily Report label, for a range of balances", () => {
    const cases: { bal: Parameters<typeof supplierPaymentStatus>[0]; expected: string }[] = [
      { bal: { balanceCdf: 100, balanceUsd: 100, paidCdf: 0, paidUsd: 0 }, expected: "Paid" },
      { bal: { balanceCdf: -100, balanceUsd: 0, paidCdf: 0, paidUsd: 0, settledCdf: 0, settledUsd: 0 }, expected: "Unpaid" },
      { bal: { balanceCdf: -100, balanceUsd: 0, paidCdf: 50, paidUsd: 0 }, expected: "Partially Paid" },
    ];
    for (const { bal, expected } of cases) {
      assert.equal(supplierStatus(bal), expected, JSON.stringify(bal));
    }
  });
});
