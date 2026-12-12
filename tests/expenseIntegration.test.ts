// 2026-09-27 "Expense integration across reports, statements and cash flow".
//
// 2026-09-27 "Correct Branch Expense accounting": an approved BRANCH expense (affectsBranchBalance) has
// ONE accounting effect — it INCREASES the selected branch's outstanding balance (foldBranchGoodsBalance's
// `expenses` term) — and is REPORTED in the branch statement, pop-up ledger, branch transaction feed, the
// Expenses Report and the expense KPIs. It has NO cash effect: Available Cash, the cash ledger (cash book),
// Cash at Hand and the Cash report are untouched at every stage (draft, approve, repeat, unapprove).
// Approval is a status flip, so a repeated/concurrent approval changes nothing and unapproving /
// rejecting removes the branch effect. A HISTORICAL expense (affectsBranchBalance false) keeps its
// original behaviour — a company cash outflow — and never touches a branch balance. Legitimate company
// cash movements (supplier payments, historical expenses) still count in cash exactly as before.
// This file drives the real canonical readers against the local test database (skipped elsewhere): the
// balance reader, the statement, the branch pop-up ledger, the branch transaction feed, the Expenses
// Report, the expense dashboard figures and the cash book — and checks they agree.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchGoodsDetail, getCashAtHand, getCashLedger, getCanonicalCashWindow, getApprovedCompanyExpensesTotal, startOfToday } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { buildLedger } from "../lib/branchGoodsLedger";
import { getReportTable } from "../lib/reports";
import { getCompanyExpenseBreakdown, getExpenseManagementDashboardSummary, getCompanyExpenses } from "../lib/expenses";
import { getBranchTransactionsFeed } from "../lib/branchManagerDashboard";
import { getConfiguredTimezone } from "../lib/timezone";
import { applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { companyExpenseNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const RATE = 2290;
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

// A branch owing 1,000,000 FC (business convention), a second untouched branch, one category, one user.
// `record` writes what createCompanyExpense writes (server-decided rate / affectsBranchBalance);
// `setStatus` is the status compare-and-swap approve / unapprove / reject all use.
async function withFixture(fn: (c: {
  branchId: string; otherBranchId: string; date: Date; tz: string;
  record: (i: { amount: number; currency?: "CDF" | "USD"; affects?: boolean; rate?: number | null; notes?: string; method?: string }) => Promise<{ id: string; seq: number }>;
  setStatus: (id: string, from: string, to: string) => Promise<number>;
}) => Promise<void>) {
  const tz = await getConfiguredTimezone();
  const date = startOfToday(tz);
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] xi ${tag}`, email: `xi-${tag}@example.invalid`, username: `xi${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const branch = await prisma.branch.create({ data: { name: `[test] xi-branch ${tag}`, type: "branch" } });
  const other = await prisma.branch.create({ data: { name: `[test] xi-other ${tag}`, type: "branch" } });
  const category = await prisma.expenseCategory.create({ data: { name: `[test] Rent ${tag}` } });
  for (const b of [branch, other]) await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: 1_000_000, amountUsd: 0, convention: "business", effectiveDate: OPENING_DATE, createdById: user.id } });
  const ids: string[] = [];
  const record = async (i: { amount: number; currency?: "CDF" | "USD"; affects?: boolean; rate?: number | null; notes?: string; method?: string }) => {
    const e = await prisma.companyExpense.create({
      data: {
        date, categoryId: category.id, description: category.name, vendorName: "", branchId: branch.id, currency: i.currency ?? "CDF", amount: i.amount,
        paymentMethod: i.method ?? "Cash", notes: i.notes ?? "", createdById: user.id,
        exchangeRate: i.rate === undefined ? RATE : i.rate, affectsBranchBalance: i.affects !== false,
      },
    });
    ids.push(e.id);
    return e;
  };
  const setStatus = async (id: string, from: string, to: string) => (await prisma.companyExpense.updateMany({ where: { id, status: from }, data: { status: to } })).count;
  try {
    await fn({ branchId: branch.id, otherBranchId: other.id, date, tz, record, setStatus });
  } finally {
    await prisma.companyExpense.deleteMany({ where: { id: { in: ids } } });
    await prisma.expenseCategory.delete({ where: { id: category.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: [branch.id, other.id] } } });
    await prisma.branch.deleteMany({ where: { id: { in: [branch.id, other.id] } } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}
const cash = async () => { const c = await getCashAtHand(); return { cdf: c.cdf, usd: c.usd }; };
const stmt = async (branchId: string, currency: "CDF" | "USD") => (await getBranchStatement({ branchId, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z") }))!.statements.find((x) => x.currency === currency)!;
// 2026-10-30: the Expenses Report IS the Expense Category Balances table (Opening + Period Activity = Ending, per category / branch / currency,
// approved expenses only, an Expense Settlement subtracts) — no per-expense rows, no TOTAL (APPROVED). These assertions read that table.
const reportRows = async (branchId: string, extra: Record<string, unknown> = {}) => {
  const t = await getReportTable("company-expense", { branchId, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z"), ...extra });
  return { t, col: (n: string) => t.columns.indexOf(n) };
};

describe("the full lifecycle of a branch expense — CDF and USD — through every canonical reader", () => {
  test("draft: nothing moves anywhere (balance, cash, statement, pop-up, feed) but the Expenses Report (category balances, approved only) has no row for it", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record }) => {
      const cashBefore = await cash();
      const e = await record({ amount: 250_000, notes: "shop rent" });
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      assert.deepEqual(await cash(), cashBefore, "cash flow: a draft is not an outflow");
      assert.equal((await stmt(branchId, "CDF")).rows.length, 0, "statement has no row");
      assert.equal((await getBranchGoodsDetail(branchId))!.expenses[0]?.status, "draft");
      assert.equal(buildLedger((await getBranchGoodsDetail(branchId))!, "CDF").filter((r) => r.type === "Expense").length, 0, "pop-up ledger counts approved only");
      const feed = await getBranchTransactionsFeed(branchId, 20);
      const row = feed.find((r) => r.kind === "Expense")!;
      assert.equal(row.reference, companyExpenseNumber(e.seq)); assert.equal(row.status, "Draft"); assert.equal(row.amountCdf, 250_000);
      const { t: table, col } = await reportRows(branchId);
      assert.equal(table.rows.length, 0, "an unapproved expense is in no category balance"); assert.equal(table.totals![col("Ending Balance")], "—");
    });
  });

  test("approved CDF expense: branch +250,000 FC and NO cash effect; the statement, pop-up, feed, report, breakdown and expense KPIs agree; the cash book, Cash at Hand and Cash report have no trace of it", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, otherBranchId, date, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ amount: 250_000, notes: "shop rent", method: "Bank" });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      // -- BRANCH BALANCE, from the one fold
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceCdf, 1_250_000)); assert.ok(near(bal.balanceUsd, 250_000 / RATE), "USD view at the expense's OWN stored rate");
      assert.deepEqual(await getBranchGoodsBalanceOnly(otherBranchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      // -- CASH: no effect whatsoever — Available Cash, the cash book (branch-scoped AND company-wide) and the Cash report
      assert.deepEqual(await cash(), cashBefore, "Available Cash / Cash at Hand unchanged");
      assert.equal((await getCashLedger({ branchId })).filter((r) => r.type === "Company Expense").length, 0, "no cash-book row (branch view)");
      const win = await getCanonicalCashWindow();
      const wide = await getCashLedger({ from: win.from ?? undefined, to: win.to });
      assert.equal(wide.filter((r) => r.description.includes("[test] Rent")).length, 0, "no cash-book row (company-wide view)");
      assert.deepEqual([wide[wide.length - 1]?.balanceCdf ?? 0, wide[wide.length - 1]?.balanceUsd ?? 0], [cashBefore.cdf, cashBefore.usd], "the ledger's running balance / closing = Cash at Hand, without the expense");
      const cashReport = await getReportTable("cash", { from: date, to: new Date(date.getTime() + 86_400_000) });
      assert.doesNotMatch(JSON.stringify(cashReport.rows), /\[test\] Rent/, "Cash report has no trace of it");
      // -- STATEMENT: one Debit row, running balance, opening + rows = closing = reader
      const cdf = await stmt(branchId, "CDF"), usd = await stmt(branchId, "USD");
      const rowC = cdf.rows.find((r) => r.reference === companyExpenseNumber(e.seq))!;
      assert.ok(rowC, "statement row"); assert.ok(near(rowC.debit, 250_000)); assert.equal(rowC.credit, 0); assert.equal(rowC.exchangeRate, RATE); assert.ok(/Expense/.test(rowC.description));
      assert.ok(near(cdf.closingBalance, bal.balanceCdf)); assert.ok(near(usd.closingBalance, bal.balanceUsd));
      assert.ok(near(cdf.openingBalance + cdf.rows.reduce((a, r) => a + r.debit - r.credit, 0), cdf.closingBalance), "opening + movements = closing");
      assert.equal(cdf.rows.filter((r) => r.reference === companyExpenseNumber(e.seq)).length, 1, "the expense is on the statement exactly once");
      assert.ok(near(rowC.balance, cdf.closingBalance), "running balance");
      // -- POP-UP + FEED
      const ledger = buildLedger((await getBranchGoodsDetail(branchId))!, "CDF");
      assert.ok(near(ledger[ledger.length - 1].balanceAfter, bal.balanceCdf)); assert.equal(ledger.filter((r) => r.type === "Expense").length, 1);
      assert.equal((await getBranchTransactionsFeed(branchId, 20)).find((r) => r.kind === "Expense")!.status, "Completed");
      // -- EXPENSES REPORT: full detail, stored rate, approved total
      const { t: table, col } = await reportRows(branchId);
      const r = table.rows[0];
      assert.equal(table.rows.length, 1, "one category/branch/currency balance");
      assert.deepEqual([r[col("Branch")], r[col("Currency")], r[col("Opening Balance")], r[col("Effective Date")]], [(await prisma.branch.findUniqueOrThrow({ where: { id: branchId } })).name, "CDF", 0, "—"]);
      assert.ok(near(Number(r[col("Period Expenses")]), -250_000), "an Expense Settlement subtracts (the Reports' direction)"); assert.ok(near(Number(r[col("Ending Balance")]), -250_000));
      assert.match(String(table.totals![col("Ending Balance")]), /^CDF -250,000$/, "one CDF total; USD is never added to it");
      // -- DASHBOARD FIGURES: the same approved expense, once, in the window
      const from = date, to = new Date(date.getTime() + 86_400_000);
      const breakdown = await getCompanyExpenseBreakdown(from, to, [branchId]);
      assert.ok(near(breakdown.totalCdf, 250_000)); assert.equal(breakdown.totalUsd, 0);
      assert.ok(near(Math.abs(Number(r[col("Period Expenses")])), breakdown.totalCdf), "report period activity = dashboard breakdown");
      const summary = await getExpenseManagementDashboardSummary();
      assert.ok(summary.todayCdf >= 250_000, "today's expense KPI (expense REPORTING, not cash) includes it");
      assert.ok((await getApprovedCompanyExpensesTotal()).cdf >= 250_000, "the Expenses total (Dashboard / General Report) includes it");
      // -- the Expenses page's own list carries the rate and notes into its exports
      const listed = (await getCompanyExpenses({ branchId })).find((x) => x.id === e.id)!;
      assert.equal(listed.exchangeRate, RATE); assert.equal(listed.notes, "shop rent");
    });
  });

  test("approved USD expense: branch USD +100 and CDF +100 × ITS stored rate; NO cash effect in either currency; statement reconciles in both currencies; report keeps USD and CDF apart", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ amount: 100, currency: "USD", rate: 2500 });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceUsd, 100)); assert.ok(near(bal.balanceCdf, 1_000_000 + 100 * 2500), "historical stored rate 2,500, not the current company rate");
      assert.deepEqual(await cash(), cashBefore, "no USD cash leaves, and no CDF cash either");
      const cdf = await stmt(branchId, "CDF"), usd = await stmt(branchId, "USD");
      assert.ok(near(cdf.closingBalance, bal.balanceCdf)); assert.ok(near(usd.closingBalance, bal.balanceUsd));
      assert.ok(usd.rows.some((r) => r.reference === companyExpenseNumber(e.seq) && near(r.debit, 100)));
      assert.ok(cdf.rows.some((r) => r.reference === companyExpenseNumber(e.seq) && near(r.debit, 250_000) && /CDF equivalent/.test(r.description)), "the other currency's row is labelled an equivalent");
      const { t: table, col } = await reportRows(branchId);
      assert.deepEqual(table.rows.map((x) => [x[col("Currency")], Number(x[col("Period Expenses")])]), [["USD", -100]], "USD stays USD — never converted");
      const usdOnly = await reportRows(branchId, { currency: "USD" });
      assert.equal(usdOnly.t.rows.length, 1);
      const inCdf = await reportRows(branchId, { currency: "CDF" });
      assert.deepEqual(inCdf.t.rows.map((x) => [x[inCdf.col("Currency")], Number(x[inCdf.col("Period Expenses")])]), [["CDF", -250_000]], "a chosen currency converts, at the expense's saved rate — it hides nothing");
      const check = applyCurrencySettlementDirection(0, 100, "both", 2500);
      assert.ok(near(check.cdf, 250_000));
    });
  });

  test("repeated approval and two simultaneous approvals: exactly one wins; the branch balance moves once and cash never moves", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ amount: 250_000 });
      await setStatus(e.id, "draft", "submitted");
      assert.deepEqual((await Promise.all([setStatus(e.id, "submitted", "approved"), setStatus(e.id, "submitted", "approved")])).sort(), [0, 1]);
      assert.equal(await setStatus(e.id, "submitted", "approved"), 0);
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 1_250_000));
      assert.deepEqual(await cash(), cashBefore);
      assert.equal((await getCashLedger({ branchId })).filter((r) => r.type === "Company Expense").length, 0);
      assert.equal((await stmt(branchId, "CDF")).rows.length, 1);
    });
  });

  test("rejected, cancelled and reversed (unapproved) expenses: no balance change and no statement row — the reversal removes the branch effect exactly once, and cash is never touched at any step", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const rej = await record({ amount: 10_000 }); await setStatus(rej.id, "draft", "submitted"); await setStatus(rej.id, "submitted", "rejected");
      const can = await record({ amount: 20_000 }); await setStatus(can.id, "draft", "cancelled");
      const rev = await record({ amount: 250_000 }); await setStatus(rev.id, "draft", "submitted"); await setStatus(rev.id, "submitted", "approved");
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 1_250_000));
      assert.deepEqual(await cash(), cashBefore, "approving did not move cash");
      assert.equal(await setStatus(rev.id, "approved", "submitted"), 1, "unapprove"); assert.equal(await setStatus(rev.id, "approved", "submitted"), 0, "a repeated reversal does nothing");
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      assert.deepEqual(await cash(), cashBefore);
      assert.equal((await stmt(branchId, "CDF")).rows.length, 0);
      assert.equal((await getCashLedger({ branchId })).filter((r) => r.type === "Company Expense").length, 0);
      const { t: table, col } = await reportRows(branchId);
      assert.equal(table.rows.length, 0, "submitted / rejected / cancelled expenses are in no category balance"); assert.equal(table.totals![col("Ending Balance")], "—");
      assert.equal((await reportRows(branchId, { status: "pending" })).t.rows.length, 0); assert.equal((await reportRows(branchId, { status: "approved" })).t.rows.length, 0);
    });
  });

  test("a failed approval transaction rolls back the branch effect (and cash never moved)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ amount: 250_000 }); await setStatus(e.id, "draft", "submitted");
      await assert.rejects(prisma.$transaction(async (tx) => {
        await tx.companyExpense.updateMany({ where: { id: e.id, status: "submitted" }, data: { status: "approved" } });
        assert.ok(near((await getBranchGoodsBalanceOnly(branchId, tx)).balanceCdf, 1_250_000));
        throw new Error("simulated failure");
      }), /simulated failure/);
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 }); assert.deepEqual(await cash(), cashBefore);
    });
  });
});

describe("historical expenses keep their original accounting behaviour", () => {
  test("an approved expense saved BEFORE the branch-balance rule: still a cash outflow and still in the Expenses Report, but no branch balance, statement, pop-up or feed effect", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ amount: 250_000, affects: false, rate: null });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      assert.ok(near(cashBefore.cdf - (await cash()).cdf, 250_000), "cash outflow unchanged");
      assert.equal((await getCashLedger({ branchId })).filter((r) => r.type === "Company Expense").length, 1);
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      assert.equal((await stmt(branchId, "CDF")).rows.length, 0);
      assert.equal((await getBranchGoodsDetail(branchId))!.expenses.length, 0);
      assert.equal((await getBranchTransactionsFeed(branchId, 20)).filter((r) => r.kind === "Expense").length, 0);
      const { t: table, col } = await reportRows(branchId);
      assert.equal(table.rows.length, 1); assert.ok(near(Number(table.rows[0][col("Period Expenses")]), 250_000), "a General Expense adds"); assert.match(String(table.totals![col("Ending Balance")]), /^CDF 250,000$/);
    });
  });
});

describe("legitimate company cash transactions still count in Available Cash and Cash Flow", () => {
  test("an approved supplier payment and a HISTORICAL cash expense each reduce cash once and appear in the cash book once — while a branch expense beside them does not", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, date, record, setStatus }) => {
      const supplier = await prisma.supplier.create({ data: { name: `[test] xi-supplier ${Date.now()}` } });
      try {
        const cashBefore = await cash();
        await prisma.supplierPayment.create({ data: { supplierId: supplier.id, date, amountCdf: 5_000, amountUsd: 0, status: "approved", locked: true, referenceNumber: "[test] xi payment" } });
        const legacy = await record({ amount: 7_000, affects: false, rate: null }); await setStatus(legacy.id, "draft", "submitted"); await setStatus(legacy.id, "submitted", "approved");
        const branchExp = await record({ amount: 250_000 }); await setStatus(branchExp.id, "draft", "submitted"); await setStatus(branchExp.id, "submitted", "approved");
        const after = await cash();
        assert.ok(near(cashBefore.cdf - after.cdf, 12_000), "exactly the supplier payment + the historical expense left cash; the 250,000 branch expense did not");
        const win = await getCanonicalCashWindow();
        const book = await getCashLedger({ from: win.from ?? undefined, to: win.to });
        assert.equal(book.filter((r) => r.type === "Supplier Payment" && r.outCdf === 5_000).length >= 1, true);
        assert.equal(book.filter((r) => r.type === "Company Expense" && r.description.includes("[test] Rent") && r.outCdf === 7_000).length, 1, "the historical expense is in the cash book once");
        assert.equal(book.filter((r) => r.outCdf === 250_000 && r.description.includes("[test] Rent")).length, 0, "the branch expense is not");
        assert.ok(near(book[book.length - 1].balanceCdf, after.cdf), "the ledger's closing balance = Available Cash");
        assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 1_250_000), "and only the branch expense moved the branch balance");
      } finally {
        await prisma.supplierPayment.deleteMany({ where: { supplierId: supplier.id } });
        await prisma.supplier.delete({ where: { id: supplier.id } });
      }
    });
  });
});

describe("source: one source of truth per effect — no direct adjustment, no second formula", () => {
  test("no stored-balance write and no per-report expense formula: the approval writes only the status; reports read the canonical loaders", () => {
    const actions = read("app/actions.ts");
    const approve = actions.slice(actions.indexOf("export async function approveCompanyExpense"), actions.indexOf("export async function rejectCompanyExpense"));
    assert.doesNotMatch(approve.replace(/\/\/.*$/gm, ""), /branchGoodsOpeningBalance\.|branchCashGiven\.create|cashLedger|balanceCdf: \{/);
    assert.match(read("lib/metrics.ts"), /export async function getApprovedCompanyExpensesTotal/);
    // Cash exclusion lives in ONE place — the canonical cash ledger every cash figure reads.
    assert.match(read("lib/metrics.ts"), /where: \{ status: "approved", affectsBranchBalance: false, \.\.\.dateWhere/);
    assert.match(read("scripts/reconcile-cash-balance.ts"), /companyExpense\.findMany\(\{ where: \{ status: "approved", affectsBranchBalance: false, paidByBranchId: null \}/);
    const approveSrc = actions.slice(actions.indexOf("export async function approveCompanyExpense"), actions.indexOf("export async function rejectCompanyExpense"));
    assert.match(approveSrc, /affectsBranch \? \[\[LOCK\.BRANCH_GOODS_BALANCE, existing\.branchId!\]\] : paidBy \? \[\[LOCK\.BRANCH_GOODS_BALANCE, paidBy\]\] : \[\[LOCK\.AVAILABLE_CASH, "global"\]\]/, "a branch expense takes no cash lock");
    assert.match(approveSrc, /if \(!affectsBranch && !paidBy\) \{\s*const before = await getAvailableCash/, "cash is read only for a company-cash expense (never a branch expense or one paid with a branch's money)");
    assert.match(approveSrc, /\(no cash effect\)/);
    const reports = read("lib/reports.ts");
    const table = reports.slice(reports.indexOf("async function companyExpenseTable"), reports.indexOf("async function buildExpenseBalanceSection"));
    assert.match(table, /const section = await buildExpenseBalanceSection\(filters\);/, "the report IS the category-balance table");
    assert.doesNotMatch(table, /convertOneWay|applyCurrencySettlementDirection|exchangeRate \*|\/ e\.exchangeRate/, "the report never converts one currency into the other");
    assert.doesNotMatch(table.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"), /TOTAL \(APPROVED\)|Total \(approved\)|companyExpense\.findMany/, "no per-expense transaction table and no TOTAL (APPROVED) any more");
  });
  test("delete of an approved expense records the branch balance movement as well as cash (both fold live from the approved row)", () => {
    const actions = read("app/actions.ts");
    const del = actions.slice(actions.indexOf("export async function deleteCompanyExpense"), actions.indexOf("export async function getBranchGoodsBalanceForExpenseForm"));
    assert.match(del, /branchBefore/); assert.match(del, /branch Outstanding CDF/);
  });
});
