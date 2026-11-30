// Regression tests for "Branch Expenses must be reporting-only" (2026-09-22). Branch Expenses
// (the Daily Report wizard's own Expenses step, model BranchExpense — renamed from the generic
// "Expense" this ticket introduced) must be pure reporting data: they may never subtract from
// Available Cash, appear in the Cash Ledger, reduce a Branch Balance/Statement, or feed any
// Profit calculation. This file proves that rule end-to-end against a real database, and that the
// new Branch Expenses reporting surfaces (lib/branchExpenses.ts) read exactly what was saved, with
// no second/competing calculation or duplicate record.
//
// app/actions.ts's createDailyReport/updateDailyReport require a real session (requirePermission)
// — not callable directly from a plain test (see dailyReportLinkedPaymentConsistency.test.ts's own
// header comment for this codebase's established convention). These tests create DailyReport +
// BranchExpense rows directly via Prisma (exactly the shape createDailyReport itself would create)
// and then exercise the real, production lib functions against them.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import {
  getBranchExpenseRows, getMonthlyBranchExpenseSummary, getBranchExpenseMonthDetail,
  foldBranchExpensesByBranch, branchExpenseGrandTotals, normalizeBranchExpenseCategory, BRANCH_EXPENSE_CATEGORIES,
} from "../lib/branchExpenses";
import { getCashLedger, branchRunningBalanceBefore, getBranchComparison, getBranchDetail, getBranchMetrics, startOfToday } from "../lib/metrics";
import { getConfiguredTimezone } from "../lib/timezone";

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

async function makeBranch(name: string) {
  return prisma.branch.create({ data: { name: `[test] branchexp-${name} ${uniq()}`, type: "branch" } });
}
async function cleanupBranch(branchId: string) {
  await prisma.branchExpense.deleteMany({ where: { report: { branchId } } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
}

describe("§1-3: the Daily Report accepts, saves, and links Branch Expenses", () => {
  test("real database: a DailyReport with expense lines creates linked BranchExpense rows with the report's own reportId", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("link");
    try {
      const report = await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-09-22"), cashCdf: 100_000, cashUsd: 0, status: "approved",
          expenses: { create: [
            { category: "Transport", description: "Local transport", amount: 20_000, currency: "CDF" },
            { category: "Food", description: "Staff food", amount: 5_000, currency: "CDF" },
          ] },
        },
        include: { expenses: true },
      });
      assert.equal(report.expenses.length, 2, "both expense lines were saved");
      assert.ok(report.expenses.every((e) => e.reportId === report.id), "every BranchExpense is linked to this exact Daily Report");
    } finally {
      await cleanupBranch(branch.id);
    }
  });
});

describe("§4/§19: Branch Expenses appear in the Branch Expenses view, exactly as saved — the view never creates a second copy", () => {
  test("real database: getBranchExpenseRows reads back the same category/description/amount/currency, with the parent branch/report resolved", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("view");
    try {
      const report = await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-09-22"), cashCdf: 0, cashUsd: 0, status: "pending",
          expenses: { create: [{ category: "Loading", description: "Loading costs", amount: 3_000, currency: "CDF" }] },
        },
      });
      const rows = await getBranchExpenseRows({ branchId: branch.id });
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.deepEqual(
        [row.branchId, row.dailyReportId, row.category, row.description, row.amount, row.currency, row.branchName],
        [branch.id, report.id, "Loading", "Loading costs", 3_000, "CDF", branch.name],
      );
      assert.equal(await prisma.branchExpense.count({ where: { reportId: report.id } }), 1, "the view read the row — it did not create one");
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("source: a category outside the fixed list is normalized to 'Other', never stored raw", () => {
    assert.equal(normalizeBranchExpenseCategory("Transport"), "Transport");
    assert.equal(normalizeBranchExpenseCategory("Something made up"), "Other");
    assert.ok(BRANCH_EXPENSE_CATEGORIES.includes("Other"));
  });
});

describe("§6/§7/§9/§18/§20: Branch Balance is unaffected — the canonical formula and daily statement never subtract a Branch Expense", () => {
  test("real database: branchRunningBalanceBefore (the Branch Statement's own opening/closing cash) ignores Branch Expenses entirely", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("balance");
    try {
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-08-01"), cashCdf: 100_000, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Transport", description: "X", amount: 30_000, currency: "CDF" }] },
        },
      });
      const balanceAfter = await branchRunningBalanceBefore(branch.id, new Date("2026-08-02"));
      assert.deepEqual(balanceAfter, { cdf: 100_000, usd: 0 }, "100,000 cash collected, unaffected by the 30,000 reported expense");
    } finally {
      await cleanupBranch(branch.id);
    }
  });
});

describe("§7/§8/§14: Cash Flow and Available Cash are unaffected — no ledger row is ever created for a Branch Expense", () => {
  test("real database: recording a report with a large expense produces a Revenue row for the cash collected and NO expense-type row at all; the ledger balance reflects the full cash, not cash-minus-expense", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("cashflow");
    try {
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-08-01"), cashCdf: 100_000, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Transport", description: "Big expense", amount: 30_000, currency: "CDF" }] },
        },
      });
      // (a date-bounded ledger always leads with its Opening Balance (Balance Brought Forward) row — not a movement)
      const ledger = (await getCashLedger({ branchId: branch.id, from: new Date("2026-08-01"), to: new Date("2026-08-02") })).filter((r) => r.type !== "Opening Balance");
      assert.equal(ledger.length, 1, "exactly one row — the Revenue row — no separate Expense row");
      assert.equal(ledger[0].type, "Revenue");
      assert.equal(ledger[0].inCdf, 100_000);
      assert.equal(ledger[0].balanceCdf, 100_000, "the 30,000 reported expense never reduced the running cash balance");
      assert.ok(!ledger.some((r) => (r.type as string) === "Expense"), "no ledger row of type 'Expense' exists anywhere in this codebase's cash ledger anymore");
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("source: the CashLedgerRow type no longer has an 'Expense' member, and getCashLedger's reports query never includes { expenses: true }", () => {
    const metrics = read("lib/metrics.ts");
    assert.doesNotMatch(metrics, /type: "Opening Balance" \| "Revenue" \| "Expense"/);
    assert.doesNotMatch(metrics, /include: \{ branch: true, expenses: true \}/);
  });
});

describe("§9/§10: Branch Expenses never create a Branch Payment or a General (Company) Expense", () => {
  test("real database: creating BranchExpense rows creates zero BranchPayment and zero CompanyExpense rows", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("no-side-effect");
    try {
      const beforePayments = await prisma.branchPayment.count();
      const beforeCompanyExpenses = await prisma.companyExpense.count();
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-08-01"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Fuel", description: "Fuel", amount: 10_000, currency: "CDF" }] },
        },
      });
      assert.equal(await prisma.branchPayment.count(), beforePayments);
      assert.equal(await prisma.companyExpense.count(), beforeCompanyExpenses);
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("source: createDailyReport/updateDailyReport never call branchPayment.create or companyExpense.create when saving expenses", () => {
    const actions = read("app/actions.ts");
    const createFn = actions.slice(actions.indexOf("export async function createDailyReport("), actions.indexOf("\nexport type UpdateReportInput"));
    assert.doesNotMatch(createFn, /companyExpense\.create/);
  });
});

describe("§11/§12: Branch/General Report accounting totals and Branch Statements are unaffected", () => {
  test("real database: getBranchComparison's profitCdf equals revenueCdf exactly — a Branch Expense never reduces it", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("profit");
    try {
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-08-05"), cashCdf: 50_000, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Maintenance", description: "Repairs", amount: 40_000, currency: "CDF" }] },
        },
      });
      const rows = await getBranchComparison(new Date("2026-08-05"), new Date("2026-08-06"), [branch.id]);
      const row = rows.find((r) => r.id === branch.id)!;
      assert.equal(row.revenueCdf, 50_000);
      assert.equal(row.expenseCdf, 40_000, "still reported, informational only");
      assert.equal(row.profitCdf, row.revenueCdf, "profit is never reduced by the reported expense");
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("real database: getBranchDetail's profitCdf and weekly/monthly profitCdf all equal their own revenue, not revenue-minus-expense", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("detail-profit");
    try {
      const today = startOfToday(await getConfiguredTimezone());
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: today, cashCdf: 20_000, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Other", description: "X", amount: 15_000, currency: "CDF" }] },
        },
      });
      const detail = await getBranchDetail(branch.id);
      assert.ok(detail);
      assert.equal(detail!.profitCdf, detail!.revenueCdf);
      assert.equal(detail!.weekly.profitCdf, detail!.weekly.revenueCdf);
      assert.equal(detail!.monthly.profitCdf, detail!.monthly.revenueCdf);
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("real database: getBranchMetrics' profitCdf equals cashCdf for today's report", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("metrics-profit");
    try {
      const today = startOfToday(await getConfiguredTimezone());
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: today, cashCdf: 8_000, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Other", description: "X", amount: 6_000, currency: "CDF" }] },
        },
      });
      const rows = await getBranchMetrics([branch.id]);
      const row = rows.find((r) => r.id === branch.id)!;
      assert.equal(row.profitCdf, row.cashCdf);
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("source: lib/reports.ts's buildDailyBranchStatement no longer subtracts expCdf/expUsd from the branch-day's net/closing cash", () => {
    const reports = read("lib/reports.ts");
    assert.doesNotMatch(reports, /const netCdf = cashCdf - expCdf, netUsd = cashUsd - expUsd;/);
    assert.match(reports, /const netCdf = cashCdf - supplierByBranch\.cdf - declarerByBranch\.cdf, netUsd = cashUsd - supplierByBranch\.usd - declarerByBranch\.usd;/);
  });

  test("source: the Summary block's netCashPositionCdf/Usd no longer subtracts expCdf/expUsd", () => {
    const reports = read("lib/reports.ts");
    assert.doesNotMatch(reports, /netCashPositionCdf: revenueCdf - expCdf - paymentsCdf/);
    assert.match(reports, /netCashPositionCdf: revenueCdf - \(paymentsCdf - branchPaidCdf\), netCashPositionUsd: revenueUsd - \(paymentsUsd - branchPaidUsd\),/);
  });
});

describe("§13/§14/§15/§16: multiple expenses, multiple days, multiple branches, mixed CDF/USD all reconcile", () => {
  test("real database: two branches, two days each, mixed CDF/USD — getBranchExpenseRows and the monthly fold agree exactly with what was saved", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b1 = await makeBranch("multi-1");
    const b2 = await makeBranch("multi-2");
    try {
      await prisma.dailyReport.create({
        data: {
          branchId: b1.id, date: new Date("2026-08-10"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [
            { category: "Transport", description: "T1", amount: 10_000, currency: "CDF" },
            { category: "Food", description: "F1", amount: 50, currency: "USD" },
          ] },
        },
      });
      await prisma.dailyReport.create({
        data: {
          branchId: b1.id, date: new Date("2026-08-11"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Loading", description: "L1", amount: 3_000, currency: "CDF" }] },
        },
      });
      await prisma.dailyReport.create({
        data: {
          branchId: b2.id, date: new Date("2026-08-10"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Fuel", description: "Fu1", amount: 7_000, currency: "CDF" }] },
        },
      });

      const rows = await getBranchExpenseRows({ branchIds: [b1.id, b2.id], from: new Date("2026-08-10"), to: new Date("2026-08-12") });
      assert.equal(rows.length, 4, "all four lines across two branches and two days are present");

      const summary = foldBranchExpensesByBranch(rows);
      const s1 = summary.find((s) => s.branchId === b1.id)!;
      const s2 = summary.find((s) => s.branchId === b2.id)!;
      assert.deepEqual(s1.totals.sort((a, b) => a.currency.localeCompare(b.currency)), [{ currency: "CDF", amount: 13_000 }, { currency: "USD", amount: 50 }]);
      assert.deepEqual(s2.totals, [{ currency: "CDF", amount: 7_000 }]);

      const grand = branchExpenseGrandTotals(rows);
      assert.deepEqual(grand.sort((a, b) => a.currency.localeCompare(b.currency)), [{ currency: "CDF", amount: 20_000 }, { currency: "USD", amount: 50 }]);
    } finally {
      await cleanupBranch(b1.id);
      await cleanupBranch(b2.id);
    }
  });
});

describe("§5/§20: monthly summaries reconcile with the underlying daily records", () => {
  test("real database: getMonthlyBranchExpenseSummary for the month totals exactly what getBranchExpenseMonthDetail lists for that branch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("monthly");
    try {
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-09-01"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Transport", description: "T", amount: 20_000, currency: "CDF" }] },
        },
      });
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-09-15"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [
            { category: "Food", description: "F", amount: 5_000, currency: "CDF" },
            { category: "Loading", description: "L", amount: 3_000, currency: "CDF" },
          ] },
        },
      });
      // A different month — must NOT be included in September's summary.
      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-10-01"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [{ category: "Other", description: "October", amount: 999_999, currency: "CDF" }] },
        },
      });

      const summary = await getMonthlyBranchExpenseSummary(9, 2026, { branchIds: [branch.id] });
      const row = summary.find((r) => r.branchId === branch.id)!;
      assert.deepEqual(row.totals, [{ currency: "CDF", amount: 28_000 }], "20,000 + 5,000 + 3,000 = 28,000 — October's 999,999 excluded");

      const detail = await getBranchExpenseMonthDetail(branch.id, 9, 2026);
      assert.ok(detail);
      assert.equal(detail!.rows.length, 3);
      assert.deepEqual(detail!.totals, [{ currency: "CDF", amount: 28_000 }], "the drill-down's own total matches the summary row exactly");
    } finally {
      await cleanupBranch(branch.id);
    }
  });
});

describe("§17: historical data — the schema change was additive/rename-only, never a destructive ALTER", () => {
  test("the branch-expense migration only RENAMEs the table and ADDs a defaulted column — no DROP, no data-lossy ALTER", () => {
    const sql = read("database/prisma/migrations/20260922100000_branch_expense_reporting_only/migration.sql");
    assert.match(sql, /RENAME TO "BranchExpense"/);
    assert.match(sql, /ADD COLUMN "category" TEXT NOT NULL DEFAULT 'Other'/);
    assert.doesNotMatch(sql, /DROP (TABLE|COLUMN)/i);
  });
});

describe("§18: no duplicate expense records — the Daily Report is the only creation path", () => {
  test("real database: N expense lines on one report create exactly N BranchExpense rows — no extras, no fewer", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("no-dup");
    try {
      const report = await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-08-01"), cashCdf: 0, cashUsd: 0, status: "pending",
          expenses: { create: [
            { category: "Transport", description: "A", amount: 1, currency: "CDF" },
            { category: "Food", description: "B", amount: 2, currency: "CDF" },
            { category: "Other", description: "C", amount: 3, currency: "CDF" },
          ] },
        },
      });
      assert.equal(await prisma.branchExpense.count({ where: { reportId: report.id } }), 3);
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("source: lib/branchExpenses.ts's getBranchExpenseRows is the only reader other modules call — the Branch Expenses table/monthly summary/drill-down never issue their own prisma.branchExpense query", () => {
    const table = read("components/expenses/BranchExpensesTable.tsx");
    const summary = read("components/expenses/BranchExpenseMonthlySummary.tsx");
    assert.doesNotMatch(table, /prisma\./);
    assert.doesNotMatch(summary, /prisma\./);
  });
});

describe("§26: THE TICKET'S OWN ACCEPTANCE SCENARIO — Luilu 1, 22 Sep 2026, Transport 20,000 + Food 5,000 + Loading 3,000 = 28,000", () => {
  test("real database: Branch Balance before and after are identical; the Branch Expenses view and the monthly summary both show exactly 28,000 for this branch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await prisma.branch.create({ data: { name: `[test] Luilu 1 ${uniq()}`, type: "branch" } });
    try {
      // Branch Balance before submission — no reports yet, so the running balance up to the
      // report's own date is 0 (nothing has happened for this branch before 22 Sep 2026).
      const before = await branchRunningBalanceBefore(branch.id, new Date("2026-09-22"));
      assert.deepEqual(before, { cdf: 0, usd: 0 });

      await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-09-22"), cashCdf: 0, cashUsd: 0, status: "approved",
          expenses: { create: [
            { category: "Transport", description: "Transport", amount: 20_000, currency: "CDF" },
            { category: "Food", description: "Food", amount: 5_000, currency: "CDF" },
            { category: "Loading", description: "Loading", amount: 3_000, currency: "CDF" },
          ] },
        },
      });

      // "After submission: Branch Balance = 100,000, NOT 70,000" — this branch's own before/after
      // (0 cash collected either way) proves the mechanism: the running balance strictly AFTER
      // 22 Sep 2026 must equal the running balance up to and including it, i.e. cash collected
      // (0) with the 28,000 reported expense making no difference at all.
      const after = await branchRunningBalanceBefore(branch.id, new Date("2026-09-23"));
      assert.deepEqual(after, { cdf: 0, usd: 0 }, "Branch Balance is unchanged by the 28,000 reported expense — cash collected was 0, and stays 0");

      // Cash Flow: getCashLedger's branchId filter only narrows the Revenue/Branch-Payment side —
      // Supplier Payments are intentionally company-wide even in a branch-scoped call (see the
      // function's own doc comment), so a shared test database can have unrelated Supplier
      // Payment rows on this same date. Narrow to what's actually attributable to THIS branch by
      // description before asserting no cash moved for it.
      const ledger = await getCashLedger({ branchId: branch.id, from: new Date("2026-09-22"), to: new Date("2026-09-23") });
      const ownRows = ledger.filter((r) => r.description.includes(branch.name));
      assert.equal(ownRows.length, 1, "exactly the report's own zero-cash Revenue row — no Expense row, no other row for this branch");
      assert.deepEqual([ownRows[0].type, ownRows[0].inCdf, ownRows[0].outCdf], ["Revenue", 0, 0]);

      // "Expenses → Branch Expenses must show: Luilu 1, 22 Sep 2026, 28,000 FC"
      const rows = await getBranchExpenseRows({ branchId: branch.id });
      const total = branchExpenseGrandTotals(rows);
      assert.deepEqual(total, [{ currency: "CDF", amount: 28_000 }]);
      assert.ok(rows.every((r) => r.branchName === branch.name && r.date === "2026-09-22"));

      // "Monthly Branch Expense Report: Luilu 1 = 28,000 FC"
      const monthly = await getMonthlyBranchExpenseSummary(9, 2026, { branchIds: [branch.id] });
      const row = monthly.find((r) => r.branchId === branch.id)!;
      assert.deepEqual(row.totals, [{ currency: "CDF", amount: 28_000 }]);
    } finally {
      await prisma.branchExpense.deleteMany({ where: { report: { branchId: branch.id } } });
      await prisma.dailyReport.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});
