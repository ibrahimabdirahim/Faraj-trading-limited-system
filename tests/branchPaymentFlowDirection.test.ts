// Regression tests for the Branch Payment outstanding-balance direction rule. Current rule
// (2026-09-21): a Branch Payment ALWAYS REDUCES what the branch owes. The balance is stored signed
// (negative = owes), so the payment is ADDED to it — no sign-based branching, never clamped. The
// 2026-09-20 version subtracted from the signed balance, which deepened the debt. See
// lib/currencySettlementMath.ts's deriveBranchPaymentFlowDirection and lib/metrics.ts's
// foldBranchGoodsBalance for the functions under test, and scripts/fix-branch-payment-flow-direction.ts
// for the historical-data correction (rows written mechanically as 'us_to_branch').
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deriveBranchPaymentFlowDirection, computeBranchPaymentEffect } from "../lib/currencySettlementMath";
import { foldBranchGoodsBalance } from "../lib/metrics";
import { classifyEra, ERA_B_START, ERA_C_START } from "../scripts/fix-branch-payment-flow-direction";

describe("deriveBranchPaymentFlowDirection / computeBranchPaymentEffect — a payment reduces what is owed, no sign branching (2026-09-21)", () => {
  test("new payments always resolve to 'branch_to_us' (reduces debt)", () => {
    assert.equal(deriveBranchPaymentFlowDirection(), "branch_to_us");
  });

  test("a payment against an existing debt (+10,000 — positive = owes Faraj, 2026-09-21) REDUCES the debt — never deepens it", () => {
    const effect = computeBranchPaymentEffect(10_000, 0, 5_000, 0, null);
    assert.equal(effect.flowDirection, "branch_to_us");
    assert.equal(effect.afterCdf, 5_000, "a 5,000 payment against a 10,000 debt must leave 5,000 owed, not 15,000");
  });

  test("a payment larger than the debt crosses zero into a credit (never clamped)", () => {
    assert.equal(computeBranchPaymentEffect(10_000, 0, 15_000, 0, null).afterCdf, -5_000, "a 5,000 credit: Faraj owes the branch");
  });
});

describe("foldBranchGoodsBalance — reads flowDirection generically, both values still work correctly", () => {
  test("a 'branch_to_us' payment reduces the balance (reduces debt); the stored opening −10,000 (owes) reads +10,000", () => {
    const result = foldBranchGoodsBalance(
      [], // no dispatches
      [{ amountCdf: 5_000, amountUsd: 0, date: new Date("2026-09-17"), flowDirection: "branch_to_us" }],
      { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, 5_000, "branch_to_us must reduce debt (move toward zero)");
  });

  test("REGRESSION: an 'us_to_branch' payment (a genuine Era B reversal, or a real HQ-to-branch advance) still INCREASES what is owed — this must not break the other direction", () => {
    const result = foldBranchGoodsBalance(
      [],
      [{ amountCdf: 5_000, amountUsd: 0, date: new Date("2026-09-13"), flowDirection: "us_to_branch" }],
      { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, 15_000, "us_to_branch must still deepen debt — this value must remain meaningful for historical/reviewed rows");
  });

  test("Goods Dispatched still correctly increases debt (unchanged — item 8 of the ticket needed no code change)", () => {
    const result = foldBranchGoodsBalance(
      [{ totalValue: 50_000, currency: "CDF", date: new Date("2026-09-17"), exchangeRate: null }],
      [],
      { amountCdf: -100_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, 150_000, "a dispatch must deepen debt");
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
