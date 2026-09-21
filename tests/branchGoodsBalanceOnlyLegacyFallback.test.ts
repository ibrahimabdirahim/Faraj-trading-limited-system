// Regression tests for the 2026-09-19 "CRITICAL FINANCIAL CORRECTNESS FIXES — Critical #2" ticket.
//
// Bug: getBranchGoodsBalanceOnly (lib/metrics.ts) — used by the Branch Payment/Dispatch forms'
// live balance display and by approveBranchPayment's advisory-lock re-check — selected
// BranchGoodsSettlement rows with only { amountCdf, amountUsd, date, exchangeRate }, omitting
// totalValue/currency. foldBranchGoodsBalance's own legacy-row fallback (any settlement recorded
// before the 2026-09-14 amountCdf/amountUsd redesign, where both are 0) reads totalValue/currency
// to recover that row's real effect; without those two fields the fallback silently evaluated to
// 0, understating the balance ONLY on this code path while getBranchesWithGoodsBalances and
// getBranchGoodsOutstandingTrend (which already selected totalValue/currency) showed the correct
// figure for the exact same underlying rows — the same data producing two different balances
// depending on which function read it.
//
// Fix: getBranchGoodsBalanceOnly's settlement select now includes totalValue/currency, same as
// its sibling functions — no new/duplicate fallback was written; it reuses
// foldBranchGoodsBalance's existing one.
// 2026-09-21: the Branch account is now POSITIVE = the branch owes Faraj (lib/accountSigns.ts), so
// every expected figure below is −1 × what it was; stored opening rows keep their original
// "negative = owes" format (test 4's stored +opening is a credit = a negative balance). The legacy
// fallback behaviour under test is unchanged.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, foldBranchGoodsBalance } from "../lib/metrics";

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

async function makeBranch(openingCdf: number, openingUsd = 0) {
  const branch = await prisma.branch.create({ data: { name: `[test] legacy-fallback branch ${Date.now()}-${Math.random()}`, type: "branch" } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: openingCdf, amountUsd: openingUsd, effectiveDate: new Date("2026-01-01") } });
  return {
    branchId: branch.id,
    cleanup: async () => {
      await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchPayment.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    },
  };
}

async function makeLegacySettlement(branchId: string, totalValue: number, currency: "CDF" | "USD") {
  // amountCdf/amountUsd both 0 — the exact shape of a pre-2026-09-14 legacy row (the column
  // default before that redesign added real dual-currency amounts).
  return prisma.branchGoodsSettlement.create({
    data: { branchId, date: new Date("2026-02-10"), currency, totalValue, amountCdf: 0, amountUsd: 0, status: "approved" },
  });
}

async function makeModernSettlement(branchId: string, amountCdf: number, amountUsd: number) {
  return prisma.branchGoodsSettlement.create({
    data: { branchId, date: new Date("2026-02-10"), currency: amountUsd ? "USD" : "CDF", totalValue: amountUsd || amountCdf, amountCdf, amountUsd, status: "approved" },
  });
}

describe("getBranchGoodsBalanceOnly legacy-settlement fallback (DB-backed)", () => {
  test("1. Normal modern settlement (amountCdf/amountUsd populated) — balance reflects it", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(-1_000_000);
    try {
      await makeModernSettlement(b.branchId, 300_000, 0);
      const { balanceCdf } = await getBranchGoodsBalanceOnly(b.branchId);
      assert.equal(balanceCdf, 700_000);
    } finally {
      await b.cleanup();
    }
  });

  test("2. Legacy CDF settlement (amountCdf=amountUsd=0, totalValue/currency=CDF) is no longer dropped", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(-1_000_000);
    try {
      await makeLegacySettlement(b.branchId, 250_000, "CDF");
      const { balanceCdf } = await getBranchGoodsBalanceOnly(b.branchId);
      assert.equal(balanceCdf, 750_000, "legacy row must fall back to totalValue/currency, not contribute 0 (the exact bug)");
    } finally {
      await b.cleanup();
    }
  });

  test("3. Legacy USD settlement (amountCdf=amountUsd=0, totalValue/currency=USD) is no longer dropped", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(0, -400);
    try {
      await makeLegacySettlement(b.branchId, 150, "USD");
      const { balanceUsd } = await getBranchGoodsBalanceOnly(b.branchId);
      assert.equal(balanceUsd, 250, "legacy USD row must fall back to totalValue/currency, not contribute 0");
    } finally {
      await b.cleanup();
    }
  });

  test("4. Positive opening balance + legacy settlement resolves correctly", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(2_000_000);
    try {
      await makeLegacySettlement(b.branchId, 300_000, "CDF");
      const { balanceCdf } = await getBranchGoodsBalanceOnly(b.branchId);
      assert.equal(balanceCdf, -2_300_000);
    } finally {
      await b.cleanup();
    }
  });

  test("5. Negative opening balance + legacy settlement resolves correctly", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(-2_000_000);
    try {
      await makeLegacySettlement(b.branchId, 300_000, "CDF");
      const { balanceCdf } = await getBranchGoodsBalanceOnly(b.branchId);
      assert.equal(balanceCdf, 1_700_000);
    } finally {
      await b.cleanup();
    }
  });

  test("6. Multiple settlements (legacy + modern) sum correctly", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(-1_000_000);
    try {
      await makeLegacySettlement(b.branchId, 100_000, "CDF");
      await makeModernSettlement(b.branchId, 50_000, 0);
      const { balanceCdf } = await getBranchGoodsBalanceOnly(b.branchId);
      assert.equal(balanceCdf, 850_000);
    } finally {
      await b.cleanup();
    }
  });

  test("7/8. Payment/Dispatch form balance (getBranchGoodsBalanceOnly) now equals the canonical fold directly, given the same rows", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(-1_000_000);
    try {
      await makeLegacySettlement(b.branchId, 400_000, "CDF");
      const viaFormBalance = await getBranchGoodsBalanceOnly(b.branchId);
      const settlements = await prisma.branchGoodsSettlement.findMany({ where: { branchId: b.branchId, status: "approved" }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true, totalValue: true, currency: true } });
      const opening = await prisma.branchGoodsOpeningBalance.findUnique({ where: { branchId: b.branchId } });
      const canonical = foldBranchGoodsBalance([], [], opening, settlements);
      assert.equal(viaFormBalance.balanceCdf, canonical.balanceCdf, "the form/approval-lock balance path must equal the canonical fold given identical input rows");
    } finally {
      await b.cleanup();
    }
  });

  test("9/10. Branch List/Statement balance (getBranchesWithGoodsBalances) agrees with the Payment/Dispatch form balance (getBranchGoodsBalanceOnly) for the same legacy data", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch(-1_000_000);
    try {
      await makeLegacySettlement(b.branchId, 600_000, "CDF");
      const formBalance = await getBranchGoodsBalanceOnly(b.branchId);
      const [listRow] = await getBranchesWithGoodsBalances([b.branchId]);
      assert.equal(formBalance.balanceCdf, listRow.balanceCdf, "the same underlying settlement must produce the same balance whether read via the form/lock path or the Branch List/Statement path — this is the core fix");
      assert.equal(formBalance.balanceCdf, 400_000);
    } finally {
      await b.cleanup();
    }
  });
});
