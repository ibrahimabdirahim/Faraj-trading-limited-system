// Regression tests for "Fix Branch Expense reporting-only workflow" (2026-09-23). Live finding: the
// Mipeto 1 / 23 Sep 2026 Daily Report reached the database with ZERO expense lines although the
// branch had entered them — every save path filtered lines with `e.description && e.amount`, so a
// line entered as just "Transport · 500" (the category picker having made a free-text description
// redundant) was silently dropped, while the wizard's Review total still counted it. The Branch
// Expenses page was not "missing" them; they were never written. Fixed with ONE shared rule,
// normalizeBranchExpenseLines (lib/branchExpenses.ts): any positive amount is saved, description
// optional (defaults to the category). This file covers the ticket's §23 list.
//
// createDailyReport/updateDailyReport need a real session — not callable from a plain test (see
// dailyReportLinkedPaymentConsistency.test.ts's header). These tests run the exact normalizer those
// actions call and create the exact rows they create, then exercise the real loaders/accounting.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";
import { normalizeBranchExpenseLines, getBranchExpenseRows, getMonthlyBranchExpenseSummary, branchExpenseGrandTotals } from "../lib/branchExpenses";
import { getCashLedger, branchRunningBalanceBefore, getBranchGoodsBalanceOnly, getSuppliersWithBalances, getApprovedCompanyExpensesTotal } from "../lib/metrics";
import { branchExpenseNumber, reportNumber } from "../lib/format";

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
// The ticket's §22 case: Transport 500,000 + Food 1,000,000 + Other 500,000 — descriptions blank,
// exactly as a branch types them now that the category picker exists.
const TICKET_LINES = [
  { category: "Transport", description: "", amount: 500_000, currency: "CDF" },
  { category: "Food", description: "", amount: 1_000_000, currency: "CDF" },
  { category: "Other", description: "", amount: 500_000, currency: "CDF" },
];

async function makeBranch() { return prisma.branch.create({ data: { name: `[test] Mipeto 1 ${uniq()}`, type: "branch" } }); }
async function cleanup(branchId: string) {
  await prisma.branchExpense.deleteMany({ where: { report: { branchId } } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
}
// Exactly createDailyReport's write: normalize, then nested-create the lines on the report.
async function submitReport(branchId: string, lines = TICKET_LINES) {
  const n = normalizeBranchExpenseLines(lines);
  assert.ok(n.ok);
  return prisma.dailyReport.create({ data: { branchId, date: DATE, cashCdf: 1_000_000, cashUsd: 1_000, status: "pending", expenses: { create: n.lines } }, include: { expenses: true } });
}

describe("the root cause — one shared rule for which lines are saved", () => {
  test("a line with a category and an amount but NO description is saved (it used to be silently dropped); description defaults to the category", () => {
    const n = normalizeBranchExpenseLines(TICKET_LINES);
    assert.ok(n.ok);
    assert.equal(n.lines.length, 3, "all three lines survive");
    assert.deepEqual(n.lines.map((l) => l.description), ["Transport", "Food", "Other"]);
  });
  test("a typed description is kept verbatim; a blank amount line is skipped; an invalid currency is an error, never guessed", () => {
    const n = normalizeBranchExpenseLines([{ category: "Fuel", description: "  Diesel  ", amount: 10, currency: "USD" }, { category: "Food", description: "", amount: 0, currency: "CDF" }]);
    assert.ok(n.ok);
    assert.deepEqual(n.lines, [{ category: "Fuel", description: "Diesel", amount: 10, currency: "USD" }]);
    const bad = normalizeBranchExpenseLines([{ category: "Food", description: "", amount: 5, currency: "EUR" }]);
    assert.equal(bad.ok, false);
  });
  test("source: createDailyReport, updateDailyReport, the wizard and the edit modal all stopped requiring a description", () => {
    const actions = read("app/actions.ts");
    assert.doesNotMatch(actions, /e\.description && e\.amount/, "no description-required filter left in the actions");
    // 2026-09-27 "Completely remove Expenses from Daily Reports": neither action collects expenses
    // any more, so neither runs the normalizer (it stays in lib/branchExpenses for the historical
    // rows' contract, pinned above); the wizard and edit modal carry no expense inputs at all.
    assert.equal((actions.match(/normalizeBranchExpenseLines\(input\.expenses\)/g) ?? []).length, 0, "no action collects expense lines any more");
    for (const f of ["components/daily-reports/ReportWizard.tsx", "components/daily-reports/ReportRowActions.tsx"]) {
      const src = read(f);
      assert.doesNotMatch(src, /e\.description && e\.amount/, `${f}: no description-required filter`);
      assert.doesNotMatch(src, /parseNum\(e\.amount\) > 0|Description \(optional\)/, `${f}: no expense input left`);
    }
  });
});

describe("§1-3/§11/§16: saved, shown in Branch Expenses, ONE record each, Daily Report reference retained", () => {
  test("the §22 case: three lines -> three BranchExpense rows -> three Branch Expenses page rows, total 2,000,000 CDF, each with BE-xxxx and RPT-M1-… references", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch();
    try {
      const report = await submitReport(branch.id);
      assert.equal(report.expenses.length, 3, "§1: saved");
      assert.equal(await prisma.branchExpense.count({ where: { reportId: report.id } }), 3, "§3: one record per line, no copy elsewhere");
      const rows = await getBranchExpenseRows({ branchId: branch.id });
      assert.equal(rows.length, 3, "§2: the same records appear in Branch Expenses");
      assert.deepEqual(rows.map((r) => [r.category, r.description, r.amount, r.currency]).sort(), [["Food", "Food", 1_000_000, "CDF"], ["Other", "Other", 500_000, "CDF"], ["Transport", "Transport", 500_000, "CDF"]]);
      assert.deepEqual(branchExpenseGrandTotals(rows), [{ currency: "CDF", amount: 2_000_000 }]);
      for (const r of rows) {
        assert.equal(r.dailyReportId, report.id, "§16: Daily Report reference retained");
        assert.equal(r.dailyReportNumber, reportNumber(branch.name, DATE));
        assert.equal(r.number, branchExpenseNumber(r.seq));
        assert.match(r.number, /^BE-\d{4,}$/);
        assert.equal(r.reportStatus, "pending");
      }
      assert.equal(await prisma.branchExpense.count({ where: { reportId: report.id } }), 3, "viewing the page created nothing");
    } finally { await cleanup(branch.id); }
  });
});

describe("§4/§5: refresh and resubmission never duplicate", () => {
  test("reading the Branch Expenses view repeatedly is a pure read — the count never grows", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch();
    try {
      await submitReport(branch.id);
      for (let i = 0; i < 3; i++) assert.equal((await getBranchExpenseRows({ branchId: branch.id })).length, 3);
      assert.equal(await prisma.branchExpense.count({ where: { report: { branchId: branch.id } } }), 3);
    } finally { await cleanup(branch.id); }
  });
  test("resubmitting the same branch/date cannot produce a second report (DB @@unique([branchId, date])) — and the edit path's delete-then-recreate keeps exactly one set of lines, updated in place", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch();
    try {
      const report = await submitReport(branch.id);
      await assert.rejects(submitReport(branch.id), (err) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002", "a retry/refresh re-submission hits the unique constraint — never a second report with a second set of expenses");
      assert.equal(await prisma.branchExpense.count({ where: { report: { branchId: branch.id } } }), 3);
      // §13: edit Transport 500,000 -> 750,000 exactly as updateDailyReport does.
      const edited = normalizeBranchExpenseLines([{ category: "Transport", description: "", amount: 750_000, currency: "CDF" }, { category: "Food", description: "", amount: 1_000_000, currency: "CDF" }, { category: "Other", description: "", amount: 500_000, currency: "CDF" }]);
      assert.ok(edited.ok);
      await prisma.$transaction(async (tx) => {
        await tx.branchExpense.deleteMany({ where: { reportId: report.id } });
        await tx.branchExpense.createMany({ data: edited.lines.map((l) => ({ reportId: report.id, ...l })) });
      });
      const rows = await getBranchExpenseRows({ branchId: branch.id });
      assert.equal(rows.length, 3, "still three lines, not six");
      assert.equal(rows.find((r) => r.category === "Transport")!.amount, 750_000, "the page shows the edited amount");
    } finally { await cleanup(branch.id); }
  });
});

describe("§6-§10/§18: reporting only — no balance, cash, cash-flow, supplier, customer or General Expense effect", () => {
  test("Branch Balance (canonical goods-ledger fold), Available-Cash ledger, Supplier balances and approved Company Expenses are all byte-for-byte identical before and after 2,000,000 CDF of reported expenses", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch();
    try {
      // Seed the report with cash but no expenses first, so the only delta is the expenses.
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: DATE, cashCdf: 1_000_000, cashUsd: 1_000, status: "approved" } });
      const before = {
        branchBalance: await getBranchGoodsBalanceOnly(branch.id),
        running: await branchRunningBalanceBefore(branch.id, new Date("2026-09-24")),
        ledger: (await getCashLedger({ branchId: branch.id, from: DATE, to: new Date("2026-09-24") })).filter((r) => r.description.includes(branch.name)),
        suppliers: await getSuppliersWithBalances(),
        companyExpenses: await getApprovedCompanyExpensesTotal(),
        customerRows: await prisma.customer.count(),
      };
      const n = normalizeBranchExpenseLines(TICKET_LINES); assert.ok(n.ok);
      await prisma.branchExpense.createMany({ data: n.lines.map((l) => ({ reportId: report.id, ...l })) });
      const after = {
        branchBalance: await getBranchGoodsBalanceOnly(branch.id),
        running: await branchRunningBalanceBefore(branch.id, new Date("2026-09-24")),
        ledger: (await getCashLedger({ branchId: branch.id, from: DATE, to: new Date("2026-09-24") })).filter((r) => r.description.includes(branch.name)),
        suppliers: await getSuppliersWithBalances(),
        companyExpenses: await getApprovedCompanyExpensesTotal(),
        customerRows: await prisma.customer.count(),
      };
      assert.deepEqual(after.branchBalance, before.branchBalance, "§5 Branch Balance unchanged");
      assert.deepEqual(after.running, { cdf: 1_000_000, usd: 1_000 }, "§6 the branch's cash position is its cash collected — the expenses subtract nothing");
      assert.deepEqual(after.ledger, before.ledger, "§7 Cash Flow unchanged — no outflow row");
      assert.equal(after.ledger.length, 1); assert.equal(after.ledger[0].type, "Revenue");
      assert.deepEqual(after.suppliers, before.suppliers, "§9 Supplier balances unchanged");
      assert.deepEqual(after.companyExpenses, before.companyExpenses, "§11/§18 General (Company) Expense totals unchanged — never merged");
      assert.equal(await prisma.companyExpense.count({ where: { description: { in: ["Transport", "Food", "Other"] }, date: DATE } }), 0, "no CompanyExpense was created");
      assert.equal(after.customerRows, before.customerRows, "§10 nothing touched customers");
    } finally { await cleanup(branch.id); }
  });
  test("source: no customer/supplier statement or balance code reads the Daily-Report BranchExpense table", () => {
    // 2026-09-27 "Expense Settlement": the branch statement/ledger now read APPROVED CompanyExpense rows
    // saved under the branch-balance rule (affectsBranchBalance) — a different model. The reporting-only
    // BranchExpense table (Daily Report lines) is still never read by any balance/statement code.
    for (const f of ["lib/statementBuilders.ts", "lib/branchGoodsLedger.ts", "lib/accountSigns.ts"]) {
      assert.doesNotMatch(read(f), /prisma\.branchExpense|client\.branchExpense|from "\.\/branchExpenses"|BranchExpenseRow|branchExpense\.(find|group|aggregate|count)/, `${f} never reads the reporting-only BranchExpense table`);
    }
    assert.match(read("lib/statementBuilders.ts"), /companyExpenses: \{ where: \{ status: "approved", affectsBranchBalance: true \}/, "the statement reads only approved, balance-affecting CompanyExpense rows");
  });
});

describe("§12-§15/§17: monthly totals, branch/date filters, CDF/USD, export columns", () => {
  test("monthly summary and filters reconcile with the rows; USD stays USD", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b1 = await makeBranch(); const b2 = await makeBranch();
    try {
      await submitReport(b1.id);
      await submitReport(b2.id, [{ category: "Transport", description: "", amount: 1_200_000, currency: "CDF" }, { category: "Food", description: "", amount: 25, currency: "USD" }]);
      await prisma.dailyReport.create({ data: { branchId: b1.id, date: new Date("2026-10-01"), cashCdf: 0, cashUsd: 0, expenses: { create: [{ category: "Other", description: "October", amount: 999, currency: "CDF" }] } } });
      const monthly = await getMonthlyBranchExpenseSummary(9, 2026, { branchIds: [b1.id, b2.id] });
      assert.deepEqual(monthly.find((r) => r.branchId === b1.id)!.totals, [{ currency: "CDF", amount: 2_000_000 }], "§12");
      assert.deepEqual(monthly.find((r) => r.branchId === b2.id)!.totals.sort((a, b) => a.currency.localeCompare(b.currency)), [{ currency: "CDF", amount: 1_200_000 }, { currency: "USD", amount: 25 }], "§15 CDF/USD separate");
      assert.equal((await getBranchExpenseRows({ branchId: b1.id })).length, 4, "§13 branch filter");
      assert.equal((await getBranchExpenseRows({ branchId: b1.id, from: new Date("2026-09-01"), to: new Date("2026-10-01") })).length, 3, "§14 date filter excludes October");
      assert.equal((await getBranchExpenseRows({ branchIds: [b1.id, b2.id], currency: "USD" })).length, 1);
    } finally { await cleanup(b1.id); await cleanup(b2.id); }
  });
  test("§17/§10: the table's export and columns carry Reference, Date, Branch, Description, Category, Amount CDF, Amount USD, Daily Report, Status — and the Cash Flow export never lists them", () => {
    const table = read("components/expenses/BranchExpensesTable.tsx");
    assert.match(table, /const exportColumns = \["Reference", "Date", "Branch", "Expense Description", "Category", "Amount CDF", "Amount USD", "Daily Report", "Status", "Reported By"\];/);
    assert.match(table, /<StatusBadge status=\{r\.reportStatus\}/);
    assert.match(table, /href=\{dailyReportHref\(r\)\}/, "Actions/Daily Report open the source report");
    assert.doesNotMatch(read("lib/metrics.ts"), /type: "Expense"/, "the Cash Ledger (Cash Flow export) has no branch-expense row type");
  });
});
