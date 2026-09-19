// Regression tests for the 2026-09-20 "Correct the Branch Payment Rule Again" ticket.
//
// This SUPERSEDES tests/branchPaymentTowardZero.test.ts's own rule (deleted — see git history if
// needed): that file tested a sign-dependent "move toward zero" rule (positive subtracts, negative
// adds), which turned out to be WRONG per an explicit, worked-example correction. The actual
// canonical rule (deriveBranchPaymentFlowDirection / computeBranchPaymentEffect,
// lib/currencySettlementMath.ts) is simpler and has NO sign branching at all:
//   newBalance = currentBalance - paymentEffect, always, regardless of the balance's sign.
// A positive balance shrinks (moves toward zero); a negative balance gets MORE negative (moves
// away from zero) — a positive balance means Faraj owes the branch, so a Branch Payment increases
// that obligation. foldBranchGoodsBalance itself (lib/metrics.ts) is UNCHANGED — it already reads
// flowDirection generically; only the CONSTANT value new payments get changed (back to
// "us_to_branch", i.e. subtract, for every new payment — no longer balance-dependent).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { deriveBranchPaymentFlowDirection, computeBranchPaymentEffect, applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { foldBranchGoodsBalance, getBranchGoodsBalanceOnly, getBranchPaymentsTotal } from "../lib/metrics";
import { createLinkedBranchPaymentForReport } from "../lib/branchDailyLink";
import { getBranchStatement } from "../lib/statementReport";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

async function makeBranch(name: string) {
  return prisma.branch.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}` } });
}
async function makeUser(name: string) {
  const role = await prisma.role.upsert({ where: { key: "branch_manager" }, update: {}, create: { key: "branch_manager", name: "Branch Manager" } });
  const uniq = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  return prisma.user.create({ data: { name: `[test] ${name} ${uniq}`, email: `test-${uniq}@example.invalid`, username: `test${uniq}`, passwordHash: "x", roleId: role.id } });
}
async function cleanup(branchId: string, userId?: string) {
  await prisma.branchPayment.deleteMany({ where: { branchId } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
  if (userId) await prisma.user.delete({ where: { id: userId } });
}

describe("deriveBranchPaymentFlowDirection / computeBranchPaymentEffect — unconditional subtraction, no sign branching", () => {
  test("TEST 1: +15,000,000 - 1,000,000 = +14,000,000 (positive balance shrinks)", () => {
    const effect = computeBranchPaymentEffect(15_000_000, 0, 1_000_000, 0, null);
    assert.equal(effect.flowDirection, "us_to_branch");
    assert.equal(effect.afterCdf, 14_000_000);
  });

  test("TEST 2 (the reported case): -15,000,000 - 1,000,000 = -16,000,000 (negative balance gets MORE negative)", () => {
    const effect = computeBranchPaymentEffect(-15_000_000, 0, 1_000_000, 0, null);
    assert.equal(effect.flowDirection, "us_to_branch", "flowDirection is now a constant — never chosen from the balance's sign");
    assert.equal(effect.afterCdf, -16_000_000, "a Branch Payment must NOT move a negative balance toward zero — it deepens it, per the corrected rule");
  });

  test("+10,000 - 3,000 = +7,000", () => {
    assert.equal(computeBranchPaymentEffect(10_000, 0, 3_000, 0, null).afterCdf, 7_000);
  });

  test("-10,000 - 3,000 = -13,000 (NOT -7,000 — the superseded toward-zero rule's own answer)", () => {
    assert.equal(computeBranchPaymentEffect(-10_000, 0, 3_000, 0, null).afterCdf, -13_000);
  });

  test("+10,000 - 15,000 = -5,000 (crosses zero, never clamped)", () => {
    assert.equal(computeBranchPaymentEffect(10_000, 0, 15_000, 0, null).afterCdf, -5_000);
  });

  test("-10,000 - 15,000 = -25,000 (NOT 5,000 — never reverses toward zero)", () => {
    assert.equal(computeBranchPaymentEffect(-10_000, 0, 15_000, 0, null).afterCdf, -25_000);
  });

  test("TEST 5 & 6: CDF payment, positive and negative balance", () => {
    assert.equal(computeBranchPaymentEffect(26_652_689, 0, 11_638_730, 0, null).afterCdf, 15_013_959);
    assert.equal(computeBranchPaymentEffect(-26_652_689, 0, 11_638_730, 0, null).afterCdf, -38_291_419);
  });

  test("TEST 6: USD payment against a USD balance follows the same unconditional-subtract rule", () => {
    assert.equal(computeBranchPaymentEffect(0, 500, 0, 200, null).afterUsd, 300);
    assert.equal(computeBranchPaymentEffect(0, -500, 0, 200, null).afterUsd, -700, "negative USD balance also just subtracts, deepening it — no sign branching for USD either");
  });

  test("TEST 7 & 8: cross-currency payment — the exact screenshot scenario (1,000,000 CDF at rate 2,850 against -$6,550.21)", () => {
    // 1,000,000 CDF / 2,850 = $350.877... — the existing applyCurrencySettlementDirection cross-
    // conversion math, completely unchanged; only the sign applied to the result changed.
    const applied = applyCurrencySettlementDirection(1_000_000, 0, "both", 2_850);
    assert.ok(Math.abs(applied.usd - 350.877192982) < 0.001);
    const effect = computeBranchPaymentEffect(-15_000_000, -6_550.21, 1_000_000, 0, 2_850);
    assert.equal(effect.afterCdf, -16_000_000);
    assert.ok(Math.abs(effect.afterUsd - -6_901.09) < 0.01, `expected ~-6901.09, got ${effect.afterUsd}`);
  });

  test("zero balance: unaffected by the removal of the old zero-balance-preserves-default special case — it's just balance - payment like anything else", () => {
    assert.equal(computeBranchPaymentEffect(0, 0, 1_000, 0, null).afterCdf, -1_000);
  });

  test("deriveBranchPaymentFlowDirection takes no arguments and is a true constant", () => {
    assert.equal(deriveBranchPaymentFlowDirection.length, 0, "must not branch on any balance input");
    assert.equal(deriveBranchPaymentFlowDirection(), "us_to_branch");
  });
});

describe("foldBranchGoodsBalance — unchanged; still reads flowDirection generically (historical rows keep their own stored value)", () => {
  test("a historical 'branch_to_us' (add) row still applies as ADD — never rewritten retroactively", () => {
    const result = foldBranchGoodsBalance([], [{ amountCdf: 3_000, amountUsd: 0, date: new Date("2026-09-01"), flowDirection: "branch_to_us" }], { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    assert.equal(result.balanceCdf, -7_000, "a historical row's own stored direction is a fixed fact, never re-derived under the new rule");
  });

  test("a new 'us_to_branch' (subtract) row applies as SUBTRACT, for either balance sign", () => {
    const positive = foldBranchGoodsBalance([], [{ amountCdf: 3_000, amountUsd: 0, date: new Date("2026-09-20"), flowDirection: "us_to_branch" }], { amountCdf: 10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    assert.equal(positive.balanceCdf, 7_000);
    const negative = foldBranchGoodsBalance([], [{ amountCdf: 3_000, amountUsd: 0, date: new Date("2026-09-20"), flowDirection: "us_to_branch" }], { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") });
    assert.equal(negative.balanceCdf, -13_000);
  });
});

describe("Preview vs. saved transaction — ONE canonical calculation, no drift (integration, real DB)", () => {
  test("TEST 9: createBranchPayment-equivalent flowDirection matches computeBranchPaymentEffect's own preview", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-preview-sub");
    const user = await makeUser("preview-user-sub");
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -15_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
      const before = await getBranchGoodsBalanceOnly(branch.id);
      assert.equal(before.balanceCdf, -15_000_000);
      const persistedDirection = deriveBranchPaymentFlowDirection();
      const preview = computeBranchPaymentEffect(before.balanceCdf, before.balanceUsd, 1_000_000, 0, null);
      assert.equal(persistedDirection, preview.flowDirection);
      assert.equal(preview.afterCdf, -16_000_000);
    } finally {
      await cleanup(branch.id, user.id);
    }
  });

  test("TEST 8 & 11: Daily Report's Branch Payment step uses the SAME calculation, creating exactly ONE BranchPayment", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-dailyreport-sub");
    const user = await makeUser("dr-user-sub");
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -15_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), createdById: user.id } });
      const result = await createLinkedBranchPaymentForReport(prisma, user.id, branch.id, new Date("2026-02-15"), { amountCdf: 1_000_000, amountUsd: 0, exchangeRate: 2850, method: "Cash", referenceNumber: "", notes: "" }, report.id);
      assert.ok(!("error" in result));
      const payments = await prisma.branchPayment.findMany({ where: { branchId: branch.id } });
      assert.equal(payments.length, 1, "exactly one BranchPayment — no duplicate created by the rule correction");
      assert.equal(payments[0].flowDirection, "us_to_branch");
      const afterBalance = await getBranchGoodsBalanceOnly(branch.id); // still pending, not yet approved — not counted yet
      assert.equal(afterBalance.balanceCdf, -15_000_000, "a pending payment must not count toward the balance yet — only approval does");
    } finally {
      await cleanup(branch.id, user.id);
    }
  });
});

describe("Cash Flow — unaffected by the rule correction", () => {
  test("getBranchPaymentsTotal sums amountCdf/amountUsd unconditionally, regardless of flowDirection — never reversed", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-cashflow-sub");
    const user = await makeUser("cashflow-user-sub");
    try {
      await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 7_000, amountUsd: 0, exchangeRate: 2290, flowDirection: "us_to_branch", settlementDirection: "both", status: "approved", locked: true, createdById: user.id } });
      const total = await getBranchPaymentsTotal(new Date("2026-01-01"));
      assert.ok(total.cdf >= 7_000, "the payment's full physical amount must be present in Cash Flow's own total regardless of its balance-fold direction");
    } finally {
      await cleanup(branch.id, user.id);
    }
  });

  test("source check: getBranchPaymentsTotal's query never selects or filters by flowDirection", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "lib/metrics.ts"), "utf8");
    const fnStart = src.indexOf("export const getBranchPaymentsTotal");
    const fnBody = src.slice(fnStart, fnStart + 1200);
    assert.doesNotMatch(fnBody, /flowDirection/);
  });
});

describe("Branch Statement — consistent with the corrected canonical calculation (integration)", () => {
  test("TEST 10: statement's displayed closing stays mathematically consistent with the canonical fold (2*opening - canonicalClosing)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-statement-sub");
    const user = await makeUser("statement-user-sub");
    try {
      const opening = { amountCdf: -15_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") };
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, ...opening } });
      await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 1_000_000, amountUsd: 0, exchangeRate: 2850, flowDirection: "us_to_branch", settlementDirection: "both", status: "approved", locked: true, createdById: user.id } });
      const canonicalClosing = foldBranchGoodsBalance([], [{ amountCdf: 1_000_000, amountUsd: 0, date: new Date("2026-02-15"), flowDirection: "us_to_branch" }], opening);
      assert.equal(canonicalClosing.balanceCdf, -16_000_000);
      const statement = await getBranchStatement({ branchId: branch.id, from: new Date("2026-01-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, -15_000_000);
      assert.equal(cdf.closingBalance, 2 * -15_000_000 - canonicalClosing.balanceCdf, "the statement's own display transform (unrelated to and untouched by this correction) must stay consistent with the canonical fold");
    } finally {
      await cleanup(branch.id, user.id);
    }
  });
});

describe("No duplicate transactions — still holds under the corrected rule", () => {
  test("TEST 11 & 12: a Daily-Report-linked payment remains ONE BranchPayment, excluded from the 'reference' listing exactly once", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-noduplicate-sub");
    const user = await makeUser("nodupe-user-sub");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 0, cashUsd: 0, createdById: user.id } });
      const result = await createLinkedBranchPaymentForReport(prisma, user.id, branch.id, new Date("2026-02-15"), { amountCdf: 4_000, amountUsd: 0, exchangeRate: 2290, method: "Cash", referenceNumber: "", notes: "" }, report.id);
      assert.ok(!("error" in result));
      const payments = await prisma.branchPayment.findMany({ where: { branchId: branch.id } });
      assert.equal(payments.length, 1);
      assert.equal(payments[0].dailyReportId, report.id);
      const referenceReports = await prisma.dailyReport.findMany({ where: { branchId: branch.id, deletedAt: null, source: { not: "Branch Payment" }, branchPayments: { none: {} } } });
      assert.equal(referenceReports.length, 0);
    } finally {
      await cleanup(branch.id, user.id);
    }
  });
});
