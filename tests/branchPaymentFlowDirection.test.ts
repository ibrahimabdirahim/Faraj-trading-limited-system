// Regression tests for the Branch Payment outstanding-balance direction rule. Current rule
// (2026-09-20): a Branch Payment ALWAYS SUBTRACTS its effect from the current balance, regardless
// of the balance's sign — no toward-zero or sign-based branching. This supersedes the 2026-09-17
// rule (added unconditionally) and restores the 2026-09-14 "FINAL CORRECTION" rule (subtracted
// unconditionally) as the deliberate, confirmed-correct final behavior. See
// lib/currencySettlementMath.ts's deriveBranchPaymentFlowDirection and lib/metrics.ts's
// foldBranchGoodsBalance for the functions under test, and scripts/fix-branch-payment-flow-direction.ts
// for the historical-data correction an earlier rule change required.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deriveBranchPaymentFlowDirection, computeBranchPaymentEffect } from "../lib/currencySettlementMath";
import { foldBranchGoodsBalance } from "../lib/metrics";
import { classifyEra, ERA_B_START, ERA_C_START } from "../scripts/fix-branch-payment-flow-direction";

describe("deriveBranchPaymentFlowDirection / computeBranchPaymentEffect — unconditional subtraction, no sign branching (2026-09-20)", () => {
  test("new payments always resolve to 'us_to_branch' (subtracts)", () => {
    assert.equal(deriveBranchPaymentFlowDirection(), "us_to_branch");
  });

  test("a payment against an existing debt (negative balance) DEEPENS the debt — never moves it toward zero", () => {
    const effect = computeBranchPaymentEffect(-10_000, 0, 5_000, 0, null);
    assert.equal(effect.flowDirection, "us_to_branch");
    assert.equal(effect.afterCdf, -15_000, "a 5,000 payment against a 10,000 debt must deepen it to 15,000 owed, not reduce it to 5,000");
  });

  test("a payment against a positive balance (branch credit) reduces the credit", () => {
    const effect = computeBranchPaymentEffect(10_000, 0, 5_000, 0, null);
    assert.equal(effect.afterCdf, 5_000);
  });
});

describe("foldBranchGoodsBalance — reads flowDirection generically, both values still work correctly", () => {
  test("a 'branch_to_us' payment adds to the balance (reduces debt)", () => {
    const result = foldBranchGoodsBalance(
      [], // no dispatches
      [{ amountCdf: 5_000, amountUsd: 0, date: new Date("2026-09-17"), flowDirection: "branch_to_us" }],
      { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, -5_000, "branch_to_us must reduce debt (move toward zero)");
  });

  test("REGRESSION: an 'us_to_branch' payment (a genuine Era B reversal, or a real HQ-to-branch advance) still subtracts — this fix must not break the other direction", () => {
    const result = foldBranchGoodsBalance(
      [],
      [{ amountCdf: 5_000, amountUsd: 0, date: new Date("2026-09-13"), flowDirection: "us_to_branch" }],
      { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, -15_000, "us_to_branch must still deepen debt — this value must remain meaningful for historical/reviewed rows");
  });

  test("Goods Dispatched still correctly increases debt (unchanged — item 8 of the ticket needed no code change)", () => {
    const result = foldBranchGoodsBalance(
      [{ totalValue: 50_000, currency: "CDF", date: new Date("2026-09-17"), exchangeRate: null }],
      [],
      { amountCdf: -100_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, -150_000, "a dispatch must deepen debt, exactly as before this ticket");
  });
});

describe("scripts/fix-branch-payment-flow-direction.ts — era-bucketing boundaries (verified against git log/git show)", () => {
  test("a row created 1 second before ERA_B_START is Era A (already correct, never touched)", () => {
    assert.equal(classifyEra(new Date(ERA_B_START.getTime() - 1000)), "A");
  });
  test("a row created exactly at ERA_B_START is Era B (genuine staff choice — manual review only)", () => {
    assert.equal(classifyEra(ERA_B_START), "B");
  });
  test("a row created 1 second before ERA_C_START is still Era B", () => {
    assert.equal(classifyEra(new Date(ERA_C_START.getTime() - 1000)), "B");
  });
  test("a row created exactly at ERA_C_START is Era C (mechanically flawed — safe to auto-correct)", () => {
    assert.equal(classifyEra(ERA_C_START), "C");
  });
});
