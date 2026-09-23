// Regression tests for the 2026-09-19 "CRITICAL NO-DUPLICATION RULE" ticket — the Branch Payments
// screen (BranchPaymentsTable.tsx, powered by fetchMergedBranchPayments in app/actions.ts) must
// show each real transaction exactly once. fetchMergedBranchPayments merges two sources: real
// BranchPayment rows, plus "reference" DailyReport rows shown for visibility when a report has NO
// real payment behind it at all (a genuinely manually-typed report). Before this fix, a report the
// Daily Report wizard's own Branch Payment step created (2026-09-19 "Daily Report Stock Receipt +
// Branch Payment Flow") — which DOES have a real linked BranchPayment — still matched the
// reference-row query (`source !== "Branch Payment"`), so the SAME transaction appeared twice:
// once as the real payment, once again as a reference row with the same amount. Fixed by adding
// `branchPayments: { none: {} }` to the reference-row query.
//
// 2026-09-23 "Fix duplicate Branch Payment display": fetchMergedBranchPayments now lives in
// lib/branchPaymentsList.ts and is called DIRECTLY here — an earlier version of this file
// re-implemented its query shape instead, which is exactly how the Branch Payments page's own
// hand-copied initial query drifted from the fixed one without any test noticing.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { fetchMergedBranchPayments } from "../lib/branchPaymentsList";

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
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
}

// The REAL loader the page, "Load more", totals and export all use — scoped to one test branch.
async function mergedRowsFor(branchId: string) {
  const rows = await fetchMergedBranchPayments({ allBranches: false, branchIds: [branchId] }, 300);
  return { payments: rows.filter((r) => !r.isReference), referenceReports: rows.filter((r) => r.isReference) };
}

describe("Branch Payments screen — a wizard-linked payment appears exactly once, never as a duplicate reference row", () => {
  test("a Daily-Report-wizard-created report WITH a linked BranchPayment is NOT also shown as a reference row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-nodupe-linked");
    const manager = await makeUser("manager-nodupe-linked");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 2_000_000, cashUsd: 0, createdById: manager.id } }); // source defaults to "WhatsApp", same as every wizard-submitted report
      await prisma.branchPayment.create({
        data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 2_000_000, amountUsd: 0, exchangeRate: 2290, flowDirection: "branch_to_us", settlementDirection: "both", createdById: manager.id, dailyReportId: report.id },
      });
      const { payments, referenceReports } = await mergedRowsFor(branch.id);
      assert.equal(payments.length, 1, "the real payment must still be shown");
      assert.equal(referenceReports.length, 0, "a report with a real linked payment must NEVER also appear as a reference row — that would show the same transaction twice");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("a genuinely manually-typed report with NO linked payment still appears as a reference row (existing visibility behavior preserved)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-nodupe-manual");
    const manager = await makeUser("manager-nodupe-manual");
    try {
      await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 1_200_000, cashUsd: 0, createdById: manager.id } });
      const { payments, referenceReports } = await mergedRowsFor(branch.id);
      assert.equal(payments.length, 0, "no real payment exists for this branch");
      assert.equal(referenceReports.length, 1, "a manually-typed report with no payment behind it is the branch's ONLY record of that day's cash, so it must still be visible here");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("a standalone Branch Payment made directly (not through the wizard) that auto-created its OWN report is not double-listed either", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-nodupe-standalone");
    const manager = await makeUser("manager-nodupe-standalone");
    try {
      // Mirrors createBranchPayment's own auto-create shape (lib/branchDailyLink.ts's
      // resolveBranchPaymentLink): source: "Branch Payment" is what marks this as a payment-
      // sourced shell — already correctly excluded by the pre-existing `source !== "Branch
      // Payment"` half of the query, independent of this fix's new `branchPayments: { none: {} }`
      // clause.
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 800_000, cashUsd: 0, source: "Branch Payment", createdById: manager.id } });
      await prisma.branchPayment.create({
        data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 800_000, amountUsd: 0, exchangeRate: 2290, flowDirection: "branch_to_us", settlementDirection: "both", createdById: manager.id, dailyReportId: report.id },
      });
      const { payments, referenceReports } = await mergedRowsFor(branch.id);
      assert.equal(payments.length, 1);
      assert.equal(referenceReports.length, 0, "a payment-sourced shell report must never double-list alongside its own payment");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("totals over the merged rows count the linked transaction exactly once", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-nodupe-totals");
    const manager = await makeUser("manager-nodupe-totals");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 5_000_000, cashUsd: 0, createdById: manager.id } });
      await prisma.branchPayment.create({
        data: { branchId: branch.id, date: new Date("2026-02-15"), amountCdf: 5_000_000, amountUsd: 0, exchangeRate: 2290, flowDirection: "branch_to_us", settlementDirection: "both", createdById: manager.id, dailyReportId: report.id },
      });
      const { payments, referenceReports } = await mergedRowsFor(branch.id);
      const totalCdf = payments.reduce((a, p) => a + p.amountCdf, 0) + referenceReports.reduce((a, r) => a + r.amountCdf, 0);
      assert.equal(totalCdf, 5_000_000, "the merged view's combined total must equal the real cash exactly once, never 10,000,000");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });
});

describe("Source inspection — ONE loader, wired into both the page and the actions", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

  test("fetchMergedBranchPayments' reference-report query excludes reports that already have a linked BranchPayment", () => {
    const src = read("lib/branchPaymentsList.ts");
    assert.match(src, /branchPayments:\s*\{\s*none:\s*\{\}\s*\}/, "the reference-row query must exclude reports with any linked BranchPayment");
  });

  test("the Branch Payments page and app/actions.ts both import that one function — neither runs its own dailyReport reference query", () => {
    const page = read("app/(app)/branches/accounts/payments/page.tsx");
    const actions = read("app/actions.ts");
    assert.match(page, /import \{ fetchMergedBranchPayments \} from "@\/lib\/branchPaymentsList"/);
    assert.match(page, /fetchMergedBranchPayments\(access, 300\)/);
    assert.doesNotMatch(page, /prisma\.dailyReport\.findMany/, "the page must not carry its own copy of the reference-row query again");
    assert.doesNotMatch(page, /prisma\.branchPayment\.findMany/, "nor its own copy of the payments query");
    assert.match(actions, /import \{ fetchMergedBranchPayments, type BranchPaymentMergedRow \} from "@\/lib\/branchPaymentsList"/);
    assert.doesNotMatch(actions, /async function fetchMergedBranchPayments/, "no private second definition in the actions file");
  });
});
