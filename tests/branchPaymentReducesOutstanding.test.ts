// Regression tests for the canonical Branch Payment direction (2026-09-21 "fix Branch & Customer
// outstanding balance direction"; supersedes the 2026-09-20 "unconditional subtraction" tests this
// file used to hold).
//
// Business rule, in OUTSTANDING terms: new outstanding = previous outstanding − payment. The branch
// balance is stored SIGNED with NEGATIVE = the branch owes, so a payment is ADDED to the signed
// balance (−15,000,000 + 1,000,000 = −14,000,000: 15,000,000 owed becomes 14,000,000 owed). The
// 2026-09-20 version subtracted from the SIGNED balance, which made every payment deepen the debt.
// No sign branching, never clamped. foldBranchGoodsBalance (lib/metrics.ts) is UNCHANGED — it still
// honours each row's own stored flowDirection; only the constant NEW payments receive changed.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { deriveBranchPaymentFlowDirection, computeBranchPaymentEffect, applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { foldBranchGoodsBalance, getBranchGoodsBalanceOnly, getBranchPaymentsTotal } from "../lib/metrics";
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
  await prisma.branch.delete({ where: { id: branchId } });
  if (userId) await prisma.user.delete({ where: { id: userId } });
}

// 2026-09-21: the Branch/Customer account IS the amount owed (positive = owes Faraj —
// lib/accountSigns.ts), so this is the identity; kept so each assertion still reads "owed(...)".
const owed = (balance: number) => balance;

describe("deriveBranchPaymentFlowDirection / computeBranchPaymentEffect — a payment always reduces what the branch owes", () => {
  test("the reported case: 15,000,000 owed − 1,000,000 paid = 14,000,000 owed (positive = owes Faraj: +15,000,000 → +14,000,000)", () => {
    const effect = computeBranchPaymentEffect(15_000_000, 0, 1_000_000, 0, null);
    assert.equal(effect.flowDirection, "branch_to_us", "flowDirection is a constant — never chosen from the balance's sign");
    assert.equal(effect.afterCdf, 14_000_000);
    assert.equal(owed(effect.afterCdf), 14_000_000, "a Branch Payment must never increase the amount owed");
  });

  test("12,041.33 USD owed − 1,000 = 11,041.33 owed", () => {
    assert.ok(Math.abs(owed(computeBranchPaymentEffect(0, 12_041.33, 0, 1_000, null).afterUsd) - 11_041.33) < 1e-6);
  });

  test("10,000 owed − 3,000 = 7,000 owed", () => {
    assert.equal(owed(computeBranchPaymentEffect(10_000, 0, 3_000, 0, null).afterCdf), 7_000);
  });

  test("paying exactly what is owed reaches zero", () => {
    assert.equal(computeBranchPaymentEffect(1_000, 0, 1_000, 0, null).afterCdf, 0);
  });

  test("overpayment crosses zero into a credit — existing policy, never clamped: 1,000 owed − 1,500 = 500 credit (−500: Faraj owes the branch)", () => {
    assert.equal(computeBranchPaymentEffect(1_000, 0, 1_500, 0, null).afterCdf, -500);
  });

  test("a payment from a branch that already holds a credit grows the credit — same direction, no sign branching", () => {
    assert.equal(computeBranchPaymentEffect(-10_000, 0, 3_000, 0, null).afterCdf, -13_000, "a 10,000 credit grows to 13,000");
    assert.equal(computeBranchPaymentEffect(0, 0, 1_000, 0, null).afterCdf, -1_000);
  });

  test("CDF: 26,652,689 owed − 11,638,730 = 15,013,959 owed", () => {
    assert.equal(owed(computeBranchPaymentEffect(26_652_689, 0, 11_638_730, 0, null).afterCdf), 15_013_959);
  });

  test("USD: 500 owed − 200 = 300 owed", () => {
    assert.equal(owed(computeBranchPaymentEffect(0, 500, 0, 200, null).afterUsd), 300);
  });

  test("cross-currency: 1,000,000 CDF at 2,850 reduces BOTH balances through the canonical conversion", () => {
    const applied = applyCurrencySettlementDirection(1_000_000, 0, "both", 2_850);
    assert.ok(Math.abs(applied.usd - 350.877192982) < 0.001);
    const effect = computeBranchPaymentEffect(15_000_000, 6_550.21, 1_000_000, 0, 2_850);
    assert.equal(owed(effect.afterCdf), 14_000_000);
    assert.ok(Math.abs(owed(effect.afterUsd) - 6_199.33) < 0.01, `expected ~6199.33 owed, got ${owed(effect.afterUsd)}`);
  });

  test("deriveBranchPaymentFlowDirection takes no arguments and is a true constant", () => {
    assert.equal(deriveBranchPaymentFlowDirection.length, 0, "must not branch on any balance input");
    assert.equal(deriveBranchPaymentFlowDirection(), "branch_to_us");
  });
});

describe("foldBranchGoodsBalance — unchanged; still honours each row's own stored flowDirection", () => {
  const opening = { amountCdf: -10_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") };
  test("a 'branch_to_us' row (every new payment) reduces what is owed", () => {
    const result = foldBranchGoodsBalance([], [{ amountCdf: 3_000, amountUsd: 0, date: new Date("2026-09-21"), flowDirection: "branch_to_us" }], opening);
    assert.equal(owed(result.balanceCdf), 7_000);
  });

  test("a stored 'us_to_branch' row is a fixed fact and still applies the other way — corrected by the repair script, never silently re-derived", () => {
    const result = foldBranchGoodsBalance([], [{ amountCdf: 3_000, amountUsd: 0, date: new Date("2026-09-20"), flowDirection: "us_to_branch" }], opening);
    assert.equal(result.balanceCdf, 13_000, "10,000 owed + 3,000: the stored us_to_branch row INCREASES what is owed");
  });

  test("a row with no stored direction (pre-dates the column) reduces what is owed", () => {
    assert.equal(owed(foldBranchGoodsBalance([], [{ amountCdf: 3_000, amountUsd: 0, date: new Date("2026-03-01") }], opening).balanceCdf), 7_000);
  });
});

describe("Preview vs. saved transaction — ONE canonical calculation, no drift (integration, real DB)", () => {
  test("the form preview, the direction persisted on the payment, and the balance read back after saving all agree", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-preview-reduce");
    const user = await makeUser("preview-user-reduce");
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -15_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
      const before = await getBranchGoodsBalanceOnly(branch.id);
      assert.equal(before.balanceCdf, 15_000_000, "the stored −15,000,000 (owes) opening reads +15,000,000 owed");
      const preview = computeBranchPaymentEffect(before.balanceCdf, before.balanceUsd, 1_000_000, 0, null);
      assert.equal(deriveBranchPaymentFlowDirection(), preview.flowDirection);
      assert.equal(preview.afterCdf, 14_000_000);
      // Save it exactly as createBranchPayment does (approved, with the derived direction) and read back.
      await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-09-21T00:00:00.000Z"), amountCdf: 1_000_000, amountUsd: 0, flowDirection: preview.flowDirection, status: "approved", createdById: user.id } });
      assert.equal((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf, preview.afterCdf, "saved server balance = form preview");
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
  test("TEST 10: the statement's closing IS the canonical fold's balance — even for a historical stored us_to_branch row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-statement-sub");
    const user = await makeUser("statement-user-sub");
    try {
      const opening = { amountCdf: -15_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") };
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, ...opening } });
      await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 1_000_000, amountUsd: 0, exchangeRate: 2850, flowDirection: "us_to_branch", settlementDirection: "both", status: "approved", locked: true, createdById: user.id } });
      const canonicalClosing = foldBranchGoodsBalance([], [{ amountCdf: 1_000_000, amountUsd: 0, date: new Date("2026-02-15"), flowDirection: "us_to_branch" }], opening);
      assert.equal(canonicalClosing.balanceCdf, 16_000_000);
      const statement = await getBranchStatement({ branchId: branch.id, from: new Date("2026-01-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, 15_000_000);
      assert.equal(cdf.closingBalance, canonicalClosing.balanceCdf, "no display transform — the statement shows the canonical signed balance");
    } finally {
      await cleanup(branch.id, user.id);
    }
  });
});
