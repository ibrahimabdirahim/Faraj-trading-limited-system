// Regression tests for "Fix duplicate Branch Payment display from Daily Report" (2026-09-23).
// Live finding: ONE Daily Report (Mipeto 1, 23 Sep 2026, 1,000,000 CDF + $1,000 @ 2850) had exactly
// ONE BranchPayment row in the database (seq 6166 -> BP-7166, dailyReportId set), yet the Branch
// Payments page showed two rows. The duplicate was never a database row: the page's own initial
// query was a hand-copied twin of fetchMergedBranchPayments that lacked the shared loader's
// `branchPayments: { none: {} }` exclusion, so the report was appended again as a synthetic
// "Via Daily Report" reference row. Fixed at the data source: ONE loader (lib/branchPaymentsList.ts)
// read by the page, "Load more", totals and export alike.
//
// createDailyReport/approveBranchPayment need a real session — not callable from a plain test (see
// dailyReportLinkedPaymentConsistency.test.ts's header). These tests create the exact rows
// createDailyReport + createLinkedBranchPaymentForReport would create, then exercise the real
// production loaders/accounting functions against them.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { fetchMergedBranchPayments } from "../lib/branchPaymentsList";
import { syncApprovalToLinkedReport } from "../lib/branchDailyLink";
import { getCashLedger, getBranchGoodsBalanceOnly } from "../lib/metrics";
import { branchPaymentNumber } from "../lib/format";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const DATE = new Date("2026-09-23");

async function makeBranch() {
  return prisma.branch.create({ data: { name: `[test] Mipeto 1 ${uniq()}`, type: "branch" } });
}
async function makeUser() {
  const role = await prisma.role.upsert({ where: { key: "branch_manager" }, update: {}, create: { key: "branch_manager", name: "Branch Manager" } });
  const u = uniq();
  return prisma.user.create({ data: { name: `[test] manager ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id } });
}
// Exactly what createDailyReport does for a wizard submission with a Branch Payment step: the
// report (source stays the "WhatsApp" default) plus ONE linked BranchPayment whose amounts are the
// report's own cashCdf/cashUsd.
async function submitWizardReport(branchId: string, userId: string) {
  const report = await prisma.dailyReport.create({ data: { branchId, date: DATE, cashCdf: 1_000_000, cashUsd: 1_000, status: "pending", createdById: userId } });
  const payment = await prisma.branchPayment.create({
    data: { branchId, date: DATE, amountCdf: 1_000_000, amountUsd: 1_000, exchangeRate: 2850, settlementDirection: "both", flowDirection: "branch_to_us", method: "Cash", createdById: userId, dailyReportId: report.id },
  });
  return { report, payment };
}
async function cleanup(branchId: string, userId: string) {
  await prisma.branchPayment.deleteMany({ where: { branchId } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
  await prisma.user.delete({ where: { id: userId } });
}
const scoped = (branchId: string) => fetchMergedBranchPayments({ allBranches: false, branchIds: [branchId] }, 300);

describe("ONE Daily Report -> ONE BranchPayment -> ONE row on the Branch Payments page", () => {
  test("the ticket's scenario: submit, refresh, reopen — the page loader returns exactly one row, the canonical BP-xxxx, carrying 'Via Daily Report'", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch(); const user = await makeUser();
    try {
      const { report, payment } = await submitWizardReport(branch.id, user.id);
      assert.equal(await prisma.dailyReport.count({ where: { branchId: branch.id } }), 1, "Daily Reports: ONE report");
      assert.equal(await prisma.branchPayment.count({ where: { branchId: branch.id } }), 1, "ONE canonical BranchPayment in the database");

      // "Refresh"/"reopen" = calling the loader again; it is a pure read and must stay at one row.
      for (let i = 0; i < 3; i++) {
        const rows = await scoped(branch.id);
        assert.equal(rows.length, 1, `exactly one row on load #${i + 1} — never a second 'Via Daily Report' row`);
        const [row] = rows;
        assert.equal(row.isReference, false, "the one row is the real transaction, not a reference projection");
        assert.equal(row.id, payment.id);
        assert.deepEqual([branchPaymentNumber(row.seq), row.amountCdf, row.amountUsd, row.exchangeRate, row.status, row.reportingStatus], [branchPaymentNumber(payment.seq), 1_000_000, 1_000, 2850, "pending", "pending"]);
      }
      assert.equal(await prisma.branchPayment.count({ where: { branchId: branch.id } }), 1, "loading the page created nothing");
      assert.equal(await prisma.dailyReport.count({ where: { id: report.id } }), 1);
    } finally { await cleanup(branch.id, user.id); }
  });

  test("totals over the loader's rows count the transaction once: 1,000,000 CDF and $1,000, never doubled", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch(); const user = await makeUser();
    try {
      await submitWizardReport(branch.id, user.id);
      const rows = await scoped(branch.id);
      const totalCdf = rows.filter((r) => !r.isReference).reduce((a, r) => a + r.amountCdf, 0);
      const totalUsd = rows.filter((r) => !r.isReference).reduce((a, r) => a + r.amountUsd, 0);
      assert.deepEqual([totalCdf, totalUsd], [1_000_000, 1_000]);
      // And there is no reference row whose amount a careless sum could ever pick up.
      assert.equal(rows.filter((r) => r.isReference).length, 0);
    } finally { await cleanup(branch.id, user.id); }
  });

  test("approving the canonical Branch Payment (Branches -> Payments) keeps ONE row, now Approved; the Daily Report just reflects that status", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch(); const user = await makeUser();
    try {
      const { report, payment } = await submitWizardReport(branch.id, user.id);
      // Exactly the two writes approveBranchPayment performs inside its transaction.
      await prisma.$transaction(async (tx) => {
        await tx.branchPayment.update({ where: { id: payment.id }, data: { status: "approved", locked: true, approvedById: user.id, approvedAt: new Date() } });
        await syncApprovalToLinkedReport(tx, report.id, true, user.id);
      });
      const rows = await scoped(branch.id);
      assert.equal(rows.length, 1, "still ONE row after approval");
      assert.deepEqual([rows[0].status, rows[0].reportingStatus], ["approved", "approved"]);
      assert.equal(await prisma.branchPayment.count({ where: { branchId: branch.id } }), 1, "approval created no second payment");
      const linked = await prisma.dailyReport.findUnique({ where: { id: report.id }, include: { branchPayments: true } });
      assert.equal(linked!.branchPayments.length, 1, "the Daily Report still references exactly one payment");
      assert.equal(linked!.status, "approved", "the report reflects the payment's status — it did not need its own approval to stay in sync");
    } finally { await cleanup(branch.id, user.id); }
  });

  test("accounting counts it ONCE: the Cash Ledger has one inflow of 1,000,000 CDF / $1,000 for this branch-day, and the branch's goods balance moves by one payment", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch(); const user = await makeUser();
    try {
      const before = await getBranchGoodsBalanceOnly(branch.id);
      const { report, payment } = await submitWizardReport(branch.id, user.id);
      await prisma.$transaction(async (tx) => {
        await tx.branchPayment.update({ where: { id: payment.id }, data: { status: "approved", locked: true, approvedById: user.id, approvedAt: new Date() } });
        await syncApprovalToLinkedReport(tx, report.id, true, user.id);
      });
      const ledger = (await getCashLedger({ branchId: branch.id, from: DATE, to: new Date("2026-09-24") })).filter((r) => r.description.includes(branch.name));
      assert.equal(ledger.length, 1, "one cash movement for this transaction — never a Revenue row PLUS a Branch Payment row");
      assert.deepEqual([ledger[0].inCdf, ledger[0].inUsd], [1_000_000, 1_000]);
      const after = await getBranchGoodsBalanceOnly(branch.id);
      assert.notDeepEqual(after, before, "the one approved payment did move the balance");
      // Linearity check: a genuinely second, separate approved payment of the same size must move
      // the balance by exactly the same delta again. If the first one had been counted twice
      // (report + payment), the first delta would already be 2x and this equality would fail.
      const delta1 = { cdf: after.balanceCdf - before.balanceCdf, usd: after.balanceUsd - before.balanceUsd };
      await prisma.branchPayment.create({
        data: { branchId: branch.id, date: new Date("2026-09-24"), amountCdf: 1_000_000, amountUsd: 1_000, exchangeRate: 2850, settlementDirection: "both", flowDirection: "branch_to_us", method: "Cash", createdById: user.id, status: "approved", locked: true, approvedById: user.id, approvedAt: new Date() },
      });
      const after2 = await getBranchGoodsBalanceOnly(branch.id);
      assert.ok(Math.abs((after2.balanceCdf - after.balanceCdf) - delta1.cdf) < 1e-6 && Math.abs((after2.balanceUsd - after.balanceUsd) - delta1.usd) < 1e-6, "one payment = one delta");
      assert.equal(await prisma.branchPayment.count({ where: { branchId: branch.id, status: "approved" } }), 2);
    } finally { await cleanup(branch.id, user.id); }
  });
});

describe("Source inspection — the duplicate was removed at the data source, not hidden", () => {
  test("the page no longer builds any row from a DailyReport itself; the canonical row is where 'Via Daily Report' is shown", () => {
    const page = read("app/(app)/branches/accounts/payments/page.tsx");
    assert.doesNotMatch(page, /referenceReports/, "no separate Daily Report projection on the page");
    assert.doesNotMatch(page, /isReference: true/, "the page never fabricates a reference row itself");
    const table = read("components/branches/accounts/BranchPaymentsTable.tsx");
    assert.match(table, /r\.reportingStatus === "approved" \? "Via Daily Report · Approved" : r\.reportingStatus === "pending" \? "Via Daily Report · Pending"/);
    // No CSS/JS-only hiding of a duplicate: the table has no dedupe filter keyed on branch+date+amount.
    assert.doesNotMatch(table, /dedupe|uniqueBy|seenKeys/i);
  });
});
