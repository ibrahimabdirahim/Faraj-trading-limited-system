// Regression tests for the 2026-09-19 "Final Consistency Fix — Daily Report Linked Branch
// Payment" ticket — see lib/branchDailyLink.ts's dailyReportCashUpdateData (the real decision
// updateDailyReport makes, extracted so it's directly testable) and app/actions.ts's
// updateDailyReport itself.
//
// app/actions.ts's updateDailyReport requires a real session (requirePermission) — not callable
// directly from a plain test (see dailyReportStockReceiptAndPayment.test.ts's own header comment
// for this codebase's established convention). The integration tests below replicate
// updateDailyReport's exact `prisma.dailyReport.update` shape using the SAME
// dailyReportCashUpdateData function production code calls, so they exercise the real decision
// against a real database row, not a re-implemented copy of the logic.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { dailyReportCashUpdateData } from "../lib/branchDailyLink";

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
async function cleanupBranch(branchId: string) {
  await prisma.branchPayment.deleteMany({ where: { branchId } });
  await prisma.branchExpense.deleteMany({ where: { report: { branchId } } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
}

describe("dailyReportCashUpdateData — the real decision updateDailyReport makes (pure unit test)", () => {
  test("unlinked report: returns the given cashCdf/cashUsd, editable as before", () => {
    const data = dailyReportCashUpdateData(false, 2_000_000, 500);
    assert.deepEqual(data, { cashCdf: 2_000_000, cashUsd: 500 });
  });

  test("linked report: returns an empty object — cashCdf/cashUsd are never included in the update", () => {
    const data = dailyReportCashUpdateData(true, 999_999_999, 999_999);
    assert.deepEqual(data, {}, "a linked report's cash figures must never be independently overwritten, regardless of what value was submitted");
  });
});

describe("updateDailyReport's actual DB behavior (integration — replicates its exact update shape via dailyReportCashUpdateData)", () => {
  test("an UNLINKED report's cash can still be edited normally (preserves existing admin behavior)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-unlinked");
    const manager = await makeUser("manager-unlinked");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 1_000_000, cashUsd: 0, createdById: manager.id, version: 1 } });
      const hasLinkedPayment = (await prisma.branchPayment.count({ where: { dailyReportId: report.id } })) > 0;
      assert.equal(hasLinkedPayment, false);
      await prisma.dailyReport.update({
        where: { id: report.id },
        data: { ...dailyReportCashUpdateData(hasLinkedPayment, 3_500_000, 200), version: { increment: 1 } },
      });
      const reloaded = await prisma.dailyReport.findUniqueOrThrow({ where: { id: report.id } });
      assert.equal(reloaded.cashCdf, 3_500_000, "an unlinked report's admin-typed cash figure must still be editable exactly as before");
      assert.equal(reloaded.cashUsd, 200);
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("a LINKED report's cash cannot become inconsistent with its BranchPayment — an edit attempt is silently ignored for cashCdf/cashUsd", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-linked");
    const manager = await makeUser("manager-linked");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 2_000_000, cashUsd: 500, createdById: manager.id, version: 1 } });
      const payment = await prisma.branchPayment.create({
        data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 2_000_000, amountUsd: 500, exchangeRate: 2290, flowDirection: "branch_to_us", settlementDirection: "both", createdById: manager.id, dailyReportId: report.id },
      });
      const hasLinkedPayment = (await prisma.branchPayment.count({ where: { dailyReportId: report.id } })) > 0;
      assert.equal(hasLinkedPayment, true);

      // Simulates an admin trying to type a DIFFERENT cash figure into the edit form.
      await prisma.dailyReport.update({
        where: { id: report.id },
        data: { ...dailyReportCashUpdateData(hasLinkedPayment, 999_999_999, 999_999), version: { increment: 1 } },
      });

      const reloadedReport = await prisma.dailyReport.findUniqueOrThrow({ where: { id: report.id } });
      assert.equal(reloadedReport.cashCdf, 2_000_000, "must remain exactly what the linked payment set it to — never overwritten by the attempted edit");
      assert.equal(reloadedReport.cashUsd, 500);

      // The linked BranchPayment itself must remain the single source of truth: untouched,
      // unmutated, un-recreated, and no second payment created as a side effect of this edit.
      const payments = await prisma.branchPayment.findMany({ where: { branchId: branch.id } });
      assert.equal(payments.length, 1, "editing the report must never create a duplicate payment");
      assert.equal(payments[0].id, payment.id, "the SAME payment row — never deleted/recreated");
      assert.equal(payments[0].amountCdf, 2_000_000, "the linked BranchPayment's own amounts are completely unaffected by the report edit attempt");
      assert.equal(payments[0].amountUsd, 500);
      assert.equal(payments[0].dailyReportId, report.id, "the dailyReportId relationship must be preserved");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("existing Branch Payment totals remain unchanged after a linked report's edit attempt", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-totals");
    const manager = await makeUser("manager-totals");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 1_500_000, cashUsd: 0, createdById: manager.id, version: 1 } });
      await prisma.branchPayment.create({
        data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 1_500_000, amountUsd: 0, exchangeRate: 2290, flowDirection: "branch_to_us", settlementDirection: "both", createdById: manager.id, dailyReportId: report.id },
      });
      const totalBefore = (await prisma.branchPayment.aggregate({ where: { branchId: branch.id }, _sum: { amountCdf: true } }))._sum.amountCdf ?? 0;

      await prisma.dailyReport.update({
        where: { id: report.id },
        data: { ...dailyReportCashUpdateData(true, 7_000_000, 0), version: { increment: 1 } },
      });

      const totalAfter = (await prisma.branchPayment.aggregate({ where: { branchId: branch.id }, _sum: { amountCdf: true } }))._sum.amountCdf ?? 0;
      assert.equal(totalAfter, totalBefore, "Branch Payment totals must be completely unaffected by a Daily Report edit attempt");
      assert.equal(totalAfter, 1_500_000);
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });
});

describe("Source inspection — the guard is actually wired into updateDailyReport, and the UI matches", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

  test("updateDailyReport fetches branchPayments and passes hasLinkedPayment into dailyReportCashUpdateData", () => {
    const src = read("app/actions.ts");
    const fnStart = src.indexOf("export async function updateDailyReport");
    const fnBody = src.slice(fnStart, fnStart + 3200);
    assert.match(fnBody, /branchPayments:\s*\{\s*select:\s*\{\s*id:\s*true\s*\}\s*\}/, "must fetch the linked-payment relation to decide");
    assert.match(fnBody, /dailyReportCashUpdateData\(hasLinkedPayment/, "must actually use the shared decision function, not a re-implemented copy");
  });

  test("ReportRowActions.tsx renders the cash fields read-only when the row has a linked payment", () => {
    const src = read("components/daily-reports/ReportRowActions.tsx");
    assert.match(src, /row\.linkedPaymentCount > 0/, "the edit modal must branch on whether this report has a linked payment");
    assert.match(src, /Branch Payments/, "must point the admin at where to actually make the change");
  });
});
