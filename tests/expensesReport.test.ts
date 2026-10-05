// /finance/expenses/report — 2026-10-02 "Add a complete Expenses Report", redesigned 2026-10-05
// into an accounting statement (BBF → approved expenses with a running balance → Current bal).
// Pinned: the statement layout (and that the KPI dashboard is gone), the controls, the running
// balance walking from the canonical opening balance to the canonical ending balance
// (getExpenseCategoryBalances), CDF/USD kept as separate statements, branch scoping on the server,
// the permission gates, the exports, and that generating the report changes nothing.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getExpenseReportRows, getExpenseStatement, buildExpenseStatement, expenseStatementDescription, expenseTypeOf, resolveSubjectBranch, type ExpenseReportFilters, type ExpenseStatementFilters } from "../lib/expensesReport";
import { getExpenseCategoryBalances, type CompanyExpenseListRow } from "../lib/expenses";
import { expenseStatementExport } from "../components/expenses/ExpensesReportView";
import { getBranchGoodsBalanceOnly, getAvailableCash, getCashLedger } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { parseBusinessDate } from "../lib/businessDate";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const row = (o: Partial<CompanyExpenseListRow>): CompanyExpenseListRow => ({
  id: "x", seq: 1, date: "2026-09-01", categoryName: "Rent", description: "", vendorName: "", branchId: null, branchName: null, currency: "CDF", amount: 0,
  paymentMethod: "Cash", status: "approved", createdByName: "u", affectsBranchBalance: false, balanceEffect: "increase", exchangeRate: null, notes: "", ...o,
});
const FILES = ["lib/expensesReport.ts", "components/expenses/ExpensesReportView.tsx", "app/(app)/finance/expenses/report/page.tsx"];

describe("1. statement (pure) — BBF, running balance, current balance; one statement per currency", () => {
  test("lines run in date order from the opening balance; each balance is the previous one plus that expense; Current bal is the canonical ending balance", () => {
    const rows = [
      row({ id: "c", seq: 3, date: "2026-10-10", description: "Transport", amount: 500 }),
      row({ id: "a", seq: 1, date: "2026-10-02", description: "Hamali", amount: 3_000 }),
      row({ id: "b", seq: 2, date: "2026-10-04", description: "", affectsBranchBalance: true, branchName: "Luilu 1", amount: 1_000 }),
    ];
    const [s, ...rest] = buildExpenseStatement(rows, [{ currency: "CDF", openingBalance: 20_000, endingBalance: 24_500 }], "CDF");
    assert.equal(rest.length, 0);
    assert.equal(s.currency, "CDF"); assert.equal(s.broughtForward, 20_000);
    assert.deepEqual(s.lines.map((l) => [l.date, l.description, l.expense, l.balance]), [
      ["2026-10-02", "Hamali", 3_000, 23_000], ["2026-10-04", "Settlement (Luilu 1)", 1_000, 24_000], ["2026-10-10", "Transport", 500, 24_500],
    ]);
    assert.equal(s.currentBalance, 24_500); assert.equal(s.lines.at(-1)!.balance, s.currentBalance);
    assert.equal(expenseTypeOf(rows[2]), "settlement");
  });
  test("the reference statement: BBF 20,000 · Hamali +3,000 → 23,000 · Settlement −1,000 → 22,000 · Transport −500 → 21,500 · Current bal 21,500", () => {
    const rows = [
      row({ id: "a", seq: 1, date: "2026-10-02", description: "Hamali", amount: 3_000, balanceEffect: "increase", currency: "USD" }),
      row({ id: "b", seq: 2, date: "2026-10-04", description: "", affectsBranchBalance: true, branchName: "Luilu 1", amount: 1_000, balanceEffect: "decrease", currency: "USD" }),
      row({ id: "c", seq: 3, date: "2026-10-10", description: "Transport", amount: 500, balanceEffect: "decrease", currency: "USD" }),
    ];
    const [s] = buildExpenseStatement(rows, [{ currency: "USD", openingBalance: 20_000, endingBalance: 21_500 }], "USD");
    assert.equal(s.broughtForward, 20_000);
    assert.deepEqual(s.lines.map((l) => [l.date, l.description, l.expense, l.balance]), [
      ["2026-10-02", "Hamali", 3_000, 23_000], ["2026-10-04", "Settlement (Luilu 1)", 1_000, 22_000], ["2026-10-10", "Transport", 500, 21_500],
    ], "the Expense column is the amount as recorded; the Balance follows each line's direction");
    assert.equal(s.lines.at(-1)!.balance, s.currentBalance); assert.equal(s.currentBalance, 21_500);
    assert.ok(s.lines.every((l) => l.expense > 0), "amounts are never negated for display");
    const exp = expenseStatementExport([s], "2026-10-01"), pdf = expenseStatementExport([s], "2026-10-01", true);
    assert.deepEqual(exp.rows.map((r) => [r[2], r[3]]), [["", 20_000], [3_000, 23_000], [1_000, 22_000], [500, 21_500], ["", 21_500]]);
    assert.deepEqual(pdf.rows.map((r) => r[3]), ["20,000.00", "23,000.00", "22,000.00", "21,500.00", "21,500.00 USD"]);
  });
  test("a record without a direction (every expense saved before the field existed) is an increase", async () => {
    const { expenseBalanceEffect } = await import("../lib/expenses");
    assert.equal(expenseBalanceEffect({ amount: 500 }), 500); assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: null }), 500);
    assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: "increase" }), 500); assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: "decrease" }), -500);
    assert.equal(expenseBalanceEffect({ amount: 500, balanceEffect: "anything-else" }), 500, "an unknown value never subtracts");
    const sql = read("database/prisma/migrations/20261006090000_company_expense_balance_effect/migration.sql");
    assert.match(sql, /ALTER TABLE "CompanyExpense" ADD COLUMN "balanceEffect" TEXT NOT NULL DEFAULT 'increase';/);
    assert.doesNotMatch(sql.split("\n").filter((l) => !l.startsWith("--")).join("\n"), /DROP|DELETE|UPDATE|TRUNCATE/i, "additive only — no existing row is rewritten");
  });
  test("description = the stored description; a settlement without one reads Settlement (<branch>); otherwise the category name — nothing invented", () => {
    assert.equal(expenseStatementDescription(row({ description: "  Hamali " })), "Hamali");
    assert.equal(expenseStatementDescription(row({ affectsBranchBalance: true, branchName: "Luilu 1" })), "Settlement (Luilu 1)");
    assert.equal(expenseStatementDescription(row({ categoryName: "Fuel" })), "Fuel");
  });
  test("CDF and USD are two statements with their own BBF and balance — never one figure; several opening rows of one currency add up; a negative opening stays negative", () => {
    const rows = [row({ id: "a", currency: "CDF", amount: 100 }), row({ id: "b", currency: "USD", amount: 40 })];
    const bal = [{ currency: "CDF" as const, openingBalance: -50, endingBalance: 50 }, { currency: "CDF" as const, openingBalance: 10, endingBalance: 10 }, { currency: "USD" as const, openingBalance: 5, endingBalance: 45 }];
    const both = buildExpenseStatement(rows, bal);
    assert.deepEqual(both.map((s) => [s.currency, s.broughtForward, s.lines.map((l) => l.balance), s.currentBalance]), [["CDF", -40, [60], 60], ["USD", 5, [45], 45]]);
    assert.deepEqual(buildExpenseStatement(rows, bal, "USD").map((s) => s.currency), ["USD"]);
    assert.deepEqual(buildExpenseStatement([rows[0]], [bal[0]]).map((s) => s.currency), ["CDF"], "a currency with no opening and no expense gets no section");
    assert.deepEqual(buildExpenseStatement([], []), [{ currency: "CDF", broughtForward: 0, lines: [], currentBalance: 0 }], "an empty report is one empty CDF statement");
    assert.deepEqual(buildExpenseStatement([], [], "USD").map((s) => [s.currency, s.currentBalance]), [["USD", 0]]);
  });
  test("no exchange rate, no sign tricks, no second balance formula anywhere in the report reader, view or page", () => {
    for (const f of FILES) {
      const src = code(f);
      assert.doesNotMatch(src, /getCurrentExchangeRate|convertOneWay|applyCurrencySettlement|exchangeRate|fxRate|\* *rate\b|\/ *rate\b|Math\.abs/i, `${f}: no conversion, no Math.abs`);
      assert.doesNotMatch(src, /lib\/metrics|getCashLedger|getAvailableCash|getBranchGoodsBalance|statementBuilders|prisma\.\w+\.(create|update|upsert|delete)/, `${f}: reads no cash/branch-balance reader, writes nothing`);
    }
    const lib = code("lib/expensesReport.ts");
    // Both ends of the statement are the ONE canonical fold, evaluated at two moments (2026-10-06).
    assert.match(lib, /const rows = await getExpenseCategoryBalances\(parseBusinessDate\(START_OF_RECORDS\), untilExclusive, scope\);/);
    assert.match(lib, /out\.set\(r\.currency, \(out\.get\(r\.currency\) \?\? 0\) \+ r\.endingBalance\)/, "the canonical ending balance, summed per currency only");
    assert.match(lib, /balanceAsOf\(parseBusinessDate\(f\.from\), scope\),\s*balanceAsOf\(dayAfter\(f\.to\), scope\),/, "BBF = balance before the first day; Current bal = balance at the end of the last day");
    assert.match(lib, /const approved = periodRows\.filter\(\(r\) => r\.status === "approved"\);/, "only approved expenses are statement lines");
    assert.doesNotMatch(lib, /-=|\* *-1|-r\.amount|- *r\.amount/, "no sign is decided in the report reader");
    assert.match(lib, /running \+= expenseBalanceEffect\(r\);/, "each line moves the balance by the expense's own direction, read through the one canonical helper");
    const fold = code("lib/expenses.ts");
    assert.match(fold, /return e\.balanceEffect === "decrease" \? -e\.amount : e\.amount;/, "the ONE place a direction becomes a sign");
    assert.match(fold, /const effect = expenseBalanceEffect\(e\);\s*if \(existing\) \{ existing\.periodActivity \+= effect; existing\.endingBalance \+= effect; continue; \}/, "the canonical fold applies the same helper");
    assert.equal((fold.match(/balanceEffect === "decrease" \? -/g) ?? []).length, 1);
  });
});

describe("2. page — statement layout, controls, permissions, exports (source)", () => {
  const page = code("app/(app)/finance/expenses/report/page.tsx");
  const view = code("components/expenses/ExpensesReportView.tsx");
  const css = read("app/globals.css");
  const paper = code("components/shared/StatementPaper.tsx");
  test("the paper: Expense report, expense category, Date, optional Branch, the four columns per currency, BBF line, Current bal", () => {
    assert.match(view, /<StatementPaper\s+companyName=\{companyName\} title="Expense report"/);
    assert.match(view, /meta=\{\[\{ label: "Expense category", value: categoryName \}, \{ label: "Date", value: dateLabel \}, \{ label: "Currency", value: currencyLabel \}\]\}/);
    assert.match(view, /amountLabel="Expense" runningLabel="Balance" closingLabel="Current bal"/);
    assert.match(view, /opening: \{ date: from, label: "BBF", running: s\.broughtForward \}/, "BBF = the canonical opening balance");
    assert.match(view, /amount: l\.expense, running: l\.balance \}\)\),\s*closing: s\.currentBalance,/, "a relabelling of the computed statement — no arithmetic in the view");
    assert.match(paper, /<h2 className="exr-title">\{title\}<\/h2>/);
    assert.match(paper, /<div key=\{m\.label\} className="exr-meta-row"><dt>\{m\.label\}<\/dt><dd>\{m\.value\}<\/dd><\/div>/);
    assert.match(paper, /<th>Date<\/th><th>Description<\/th><th className="num">\{amountLabel\} \(\{s\.currency\}\)<\/th><th className="num">\{runningLabel\} \(\{s\.currency\}\)<\/th>/);
    assert.match(paper, /<tr className="exr-bbf"><td>\{fmtDate\(s\.opening\.date\)\}<\/td><td>\{s\.opening\.label\}<\/td><td className="num">—<\/td>/, "the opening line is a balance line — its Expense cell is a dash, never an amount");
    assert.match(paper, /<div className="exr-current"><span>\{closingLabel\}<\/span><b>\{statementClosing\(s\)\}<\/b><\/div>/);
    assert.match(paper, /`\$\{fmt\(s\.closing, 2\)\} \$\{s\.currency === "USD" \? "USD" : "FC"\}`/, "21,500.00 FC / 450.00 USD");
    assert.doesNotMatch(paper, /prisma|lib\/(expenses|expensesReport|metrics|db)|\+=|reduce\(|Math\.abs/i, "the shared paper is presentation only — it reads and computes nothing");
    assert.match(page, /filters\.categoryId \? .* : "All categories"/);
    assert.match(css, /\.exr-current\{[^}]*border-top:1\.5px solid var\(--text\);border-bottom:4px double var\(--text\)/, "single rule above, double rule below");
    assert.match(css, /\.exr-meta\{[^}]*border-bottom:1\.5px solid var\(--text\)/, "the header separator is a CSS border");
  });
  test("the KPI dashboard is gone: no summary cards, badges, type chips, row actions or analytics note", () => {
    for (const src of [view, page, paper]) assert.doesNotMatch(src, /SummaryCard|StatusBadge|kpi-val|mini-stats|exr-summary|icon-btn|Total Expense Settlement|Total General Expense|Total Recorded Expenses|Total CDF Amount|Total USD Amount/);
    assert.doesNotMatch(css, /\.exr-summary|\.exr-card-note|\.exr-type-/);
  });
  test("one compact control bar: Branch, Expense Category, Date, Currency as URL parameters of a GET form; View Report; title, subtitle, breadcrumb and Back to Expenses", () => {
    assert.match(page, /<form method="get" id="exr-form" className="exr-fields"/);
    for (const n of ['name="categoryId"', 'name="from"', 'name="currency"']) assert.ok(page.includes(n), n);
    // 2026-10-06: NO branch control — the company statement is category → date → currency.
    assert.doesNotMatch(page, /name="branchId"|exr-branch|>Branch<\/label>|All branches|sp\.branchId|branchName|prisma\.branch\./, "no branch selector, no branch parameter, no branch in the header");
    assert.doesNotMatch(view, /branchName|label: "Branch"/, "the paper has no Branch row");
    assert.deepEqual([...page.matchAll(/<label className="field-label" htmlFor="exr-(\w+)">/g)].map((m) => m[1]), ["category", "from", "currency"], "the controls, in order: Expense Category, Date, Currency");
    for (const n of ['name="type"', 'name="status"', 'name="q"']) assert.ok(!page.includes(n), `${n} is not a statement control`);
    for (const l of [">Expense Category</label>", ">Date</label>", ">Currency</label>"]) assert.ok(page.includes(l), l);
    assert.match(page, /<button type="submit" form="exr-form" className="btn btn-primary">.*View Report<\/button>/);
    assert.match(page, /title="Expenses Report"/); assert.match(page, /subtitle="View and print a simple expense statement"/);
    assert.match(page, /<Link href="\/finance\/expenses" className="btn">← Back to Expenses<\/Link>/);
    assert.match(page, /<Link href="\/finance">Finance<\/Link>.*<Link href="\/finance\/expenses">Expenses<\/Link>.*Expenses Report/);
    assert.match(page, /isValidBusinessDate\(sp\.from\)/); assert.match(page, /const today = todayInZone\(tz\);/, "business timezone, never the browser's");
    assert.match(code("app/(app)/finance/expenses/page.tsx"), /<Link href="\/finance\/expenses\/report" className="btn btn-primary">.*Expenses Report/);
  });
  test("server-side authorization: expense-management:view to open, :export for the toolbar, branch access bounds the statement and the branch picker", () => {
    assert.match(page, /checkPageAccess\("expense-management", "view"\)/); assert.match(page, /if \(!allowed\) return <AccessDenied/);
    assert.match(page, /hasPermission\(user\.id, "expense-management", "export"\)/);
    assert.match(page, /const restrict = access\.allBranches \? undefined : access\.branchIds;/);
    assert.match(page, /getExpenseStatementWithNotes\(filters, restrict\)/);
    assert.match(page, /getBranchAccess\(user\.id, user\.roleRef\?\.key\)/, "a branch-restricted user's statement is still bounded by their own branch access — on the server, with nothing to pick");
    assert.match(page, /const filename = `expenses-report-\$\{filters\.from\}-\$\{filters\.to\}`;/);
    assert.match(page, /\{canExport && <>\s*<ExportToolbar filename=\{filename\} title="Expense report" columns=\{pdf\.columns\} rows=\{pdf\.rows\} formats=\{\["print", "pdf"\]\} pdfLayout=\{pdfLayout\} \/>\s*<ExportToolbar filename=\{filename\} title="Expense report" columns=\{exp\.columns\} rows=\{exp\.rows\} formats=\{\["excel", "csv"\]\} pdfLayout=\{pdfLayout\} \/>/, "Print / PDF / Excel / CSV, all behind :export");
    assert.match(read("app/api/export/route.ts"), /getCurrentUser\(/, "the export route is session-gated");
    assert.deepEqual([resolveSubjectBranch("b", ["a"]), resolveSubjectBranch("a", ["a"]), resolveSubjectBranch("b"), resolveSubjectBranch(undefined, ["a"])], [undefined, "a", "b", undefined]);
  });
  test("print: everything but the paper is .no-print, the company name is print-only above the title", () => {
    assert.match(page, /<div className="no-print">\s*<nav className="exr-crumbs"/); assert.match(page, /<div className="card exr-bar no-print">/);
    assert.match(paper, /<div className="exr-company print-only">\{companyName\}<\/div>\s*<h2 className="exr-title">/);
    assert.match(page, /companyName=\{settings\.companyName\}/);
    assert.match(css, /@media print\{\s*\.exr-paper\{border:none!important/);
    assert.match(css, /\.sidebar,\.topbar,\.head-actions,\.export-toolbar,\.rank-filter-bar,\.bulk-actions-bar,\.mobile-bottom-nav,\s*\.btn,\.icon-btn,button\{display:none!important\}/, "the app-wide print rule hides the chrome — including the mobile tab bar, which a narrow printed page would otherwise show");
  });
  test("exports carry the statement: BBF, the lines, Current bal — one currency = Date/Description/Expense/Balance, two = the two statements with a Currency column", () => {
    const cdf = { currency: "CDF" as const, broughtForward: 20_000, lines: [{ id: "a", date: "2026-10-02", description: "Hamali", expense: 3_000, balance: 23_000 }], currentBalance: 23_000 };
    const usd = { currency: "USD" as const, broughtForward: 0, lines: [{ id: "b", date: "2026-10-03", description: "Fuel", expense: 12.5, balance: 12.5 }], currentBalance: 12.5 };
    const one = expenseStatementExport([cdf], "2026-10-01");
    assert.deepEqual(one.columns, ["Date", "Description", "Expense (CDF)", "Balance (CDF)"]);
    assert.deepEqual(one.rows, [["01 Oct 2026", "BBF", "", 20_000], ["02 Oct 2026", "Hamali", 3_000, 23_000], ["", "Current bal", "", 23_000]]);
    assert.deepEqual(one.columnAlign, ["left", "left", "right", "right"]);
    assert.deepEqual(expenseStatementExport([cdf], "2026-10-01", true).rows, [["01 Oct 2026", "BBF", "", "20,000"], ["02 Oct 2026", "Hamali", "3,000", "23,000"], ["", "Current bal", "", "23,000.00 FC"]], "the PDF shows the figures as the paper does");
    assert.deepEqual(expenseStatementExport([usd], "2026-10-01", true).rows.at(-1), ["", "Current bal", "", "12.50 USD"]);
    const two = expenseStatementExport([cdf, usd], "2026-10-01");
    assert.deepEqual(two.columns, ["Date", "Description", "Currency", "Expense", "Balance"]);
    assert.deepEqual(two.rows.map((r) => [r[1], r[2], r[4]]), [["BBF", "CDF", 20_000], ["Hamali", "CDF", 23_000], ["Current bal", "CDF", 23_000], ["BBF", "USD", 0], ["Fuel", "USD", 12.5], ["Current bal", "USD", 12.5]]);
  });
});

// ---- real database ------------------------------------------------------------------------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] exr ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let fx: { a: string; b: string; cat: string; cat2: string; ids: string[]; obs: string[] } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const a = await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } });
  const b = await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } });
  const cat = await prisma.expenseCategory.create({ data: { name: `${tag} Fuel` } });
  const cat2 = await prisma.expenseCategory.create({ data: { name: `${tag} Rent` } });
  const mk = (d: Partial<Parameters<typeof prisma.companyExpense.create>[0]["data"]>) => prisma.companyExpense.create({ data: { date: parseBusinessDate("2026-09-10"), categoryId: cat.id, description: `${tag} x`, currency: "CDF", amount: 1, ...d } as never });
  const rows = await Promise.all([
    mk({ branchId: a.id, affectsBranchBalance: true, status: "approved", amount: 100_000, exchangeRate: 2800, description: `${tag} settle A` }),
    mk({ branchId: a.id, affectsBranchBalance: true, status: "submitted", amount: 5_000, exchangeRate: 2800 }),
    mk({ branchId: b.id, affectsBranchBalance: true, status: "approved", amount: 40, currency: "USD", exchangeRate: 2800, categoryId: cat2.id, description: `${tag} settle B` }),
    mk({ branchId: null, affectsBranchBalance: false, status: "approved", amount: 20_000, date: parseBusinessDate("2026-09-20"), description: `${tag} general HO` }),
    mk({ branchId: null, affectsBranchBalance: false, status: "rejected", amount: 99, currency: "USD", categoryId: cat2.id }),
    mk({ branchId: null, affectsBranchBalance: false, status: "approved", amount: 777, date: parseBusinessDate("2026-10-01") }),
  ]);
  const ob = (d: { branchId: string | null; currency: string; amount: number }) => prisma.expenseOpeningBalance.create({ data: { categoryId: cat.id, effectiveDate: parseBusinessDate("2026-01-01"), ...d } });
  const obs = await Promise.all([ob({ branchId: a.id, currency: "CDF", amount: 20_000 }), ob({ branchId: null, currency: "CDF", amount: 7_000 }), ob({ branchId: a.id, currency: "USD", amount: 15 })]);
  fx = { a: a.id, b: b.id, cat: cat.id, cat2: cat2.id, ids: rows.map((r) => r.id), obs: obs.map((o) => o.id) };
});
after(async () => {
  if (fx) {
    await prisma.companyExpense.deleteMany({ where: { id: { in: fx.ids } } });
    await prisma.expenseOpeningBalance.deleteMany({ where: { id: { in: fx.obs } } });
    await prisma.expenseCategory.deleteMany({ where: { id: { in: [fx.cat, fx.cat2] } } });
    await prisma.branch.deleteMany({ where: { id: { in: [fx.a, fx.b] } } });
  }
  await prisma.$disconnect();
});
const base: ExpenseReportFilters = { from: "2026-09-01", to: "2026-09-30", type: "all" };
const mine = async (f: Partial<ExpenseReportFilters>, restrict?: string[]) =>
  (await getExpenseReportRows({ ...base, ...f }, restrict)).filter((r) => r.description.startsWith(tag) || r.categoryName.startsWith(tag));

describe("3. filters and branch scoping (real database)", () => {
  test("date range is inclusive on both ends; type / branch / category / currency / status / search each narrow the one list; combined view lists each record once", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const all = await mine({});
    assert.equal(all.length, 5, "September only — the 1 Oct row is out"); assert.equal(new Set(all.map((r) => r.id)).size, 5, "no duplicates in the combined view");
    assert.equal((await mine({ to: "2026-10-01" })).length, 6, "to is inclusive");
    assert.equal((await mine({ from: "2026-09-20" })).length, 1);
    assert.deepEqual((await mine({ type: "settlement" })).map((r) => r.affectsBranchBalance), [true, true, true]);
    assert.deepEqual((await mine({ type: "general" })).map((r) => r.affectsBranchBalance), [false, false]);
    assert.deepEqual((await mine({ branchId: fx.b })).map((r) => r.amount), [40]);
    assert.equal((await mine({ categoryId: fx.cat2 })).length, 2);
    assert.deepEqual((await mine({ currency: "USD" })).map((r) => r.amount).sort(), [40, 99]);
    assert.deepEqual((await mine({ status: "approved" })).map((r) => r.amount).sort((x, y) => x - y), [40, 20_000, 100_000]);
    assert.deepEqual((await mine({ q: "settle b" })).map((r) => r.amount), [40], "search is case-insensitive over description");
  });
  test("a branch-restricted caller sees only their branches — never Head Office rows — and a foreign branchId in the URL does not widen that", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const onlyA = await mine({}, [fx.a]);
    assert.deepEqual(onlyA.map((r) => r.branchId), [fx.a, fx.a]);
    assert.deepEqual((await mine({ branchId: fx.b }, [fx.a])).map((r) => r.branchId), [fx.a, fx.a], "the foreign subject branch is ignored");
    assert.deepEqual((await mine({ branchId: fx.b }, [fx.a, fx.b])).map((r) => r.branchId), [fx.b], "an authorized subject branch narrows");
  });
});

describe("3b. statement over real rows — approved only, canonical opening and ending balance, per currency, per branch access", () => {
  const sf: ExpenseStatementFilters = { from: "2026-09-01", to: "2026-09-30" };
  test("category statement: BBF = the category's opening balances, lines = its approved September expenses in date order, last balance = Current bal = getExpenseCategoryBalances' ending balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [cdf, ...rest] = await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF" });
    assert.equal(rest.length, 0);
    assert.equal(cdf.broughtForward, 27_000, "20,000 (branch A) + 7,000 (Head Office)");
    assert.deepEqual(cdf.lines.map((l) => [l.date, l.expense, l.balance]), [["2026-09-10", 100_000, 127_000], ["2026-09-20", 20_000, 147_000]], "the submitted 5,000 is not a line; the 1 Oct row is out of the period");
    assert.equal(cdf.currentBalance, 147_000); assert.equal(cdf.lines.at(-1)!.balance, cdf.currentBalance);
    const canonical = (await getExpenseCategoryBalances(parseBusinessDate("2026-09-01"), parseBusinessDate("2026-10-01"), { categoryId: fx.cat })).filter((b) => b.currency === "CDF");
    assert.equal(cdf.currentBalance, canonical.reduce((a, b) => a + b.endingBalance, 0), "the same figure the Reports Center prints");
    assert.equal(cdf.lines[0].description, `${tag} settle A`);
    const later = await getExpenseStatement({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual(later[0].lines.map((l) => l.expense), [20_000, 777], "Date narrows the lines; to is inclusive");
  });
  test("mixed currencies stay two statements; the Currency control keeps one; a rejected USD record never appears", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const both = await getExpenseStatement({ ...sf, categoryId: fx.cat });
    assert.deepEqual(both.map((s) => [s.currency, s.broughtForward, s.currentBalance]), [["CDF", 27_000, 147_000], ["USD", 15, 15]]);
    const usd = await getExpenseStatement({ ...sf, categoryId: fx.cat2, currency: "USD" });
    assert.deepEqual(usd.map((s) => [s.currency, s.lines.map((l) => l.expense), s.currentBalance]), [["USD", [40], 40]], "approved 40 only — the rejected 99 is out");
    assert.equal(usd[0].lines[0].description, `${tag} settle B`);
  });
  test("branch filter and branch access: a restricted caller's statement holds only their branches (no Head Office opening or expense), and a foreign branch id changes nothing", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const mineOnly = await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF" }, [fx.a]);
    assert.deepEqual(mineOnly.map((s) => [s.broughtForward, s.lines.map((l) => l.expense), s.currentBalance]), [[20_000, [100_000], 120_000]]);
    assert.deepEqual(await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF", branchId: fx.b }, [fx.a]), mineOnly, "the foreign subject branch is ignored");
    const picked = await getExpenseStatement({ ...sf, categoryId: fx.cat, currency: "CDF", branchId: fx.a });
    assert.deepEqual(picked.map((s) => [s.broughtForward, s.currentBalance]), [[20_000, 120_000]]);
    assert.deepEqual((await getExpenseStatement({ ...sf, categoryId: fx.cat2, branchId: fx.b }, [fx.a, fx.b])).map((s) => [s.currency, s.currentBalance]), [["USD", 40]]);
  });
});

describe("3c. accounting statement workflow — a true balance brought forward, every line, one dataset for every output (real database)", () => {
  // Fixture (category "Fuel"): opening 20,000 (branch A) + 7,000 (Head Office) CDF, 15 USD (branch A).
  // Approved: 10 Sep 100,000 (A, settlement) · 20 Sep 20,000 (HO, general) · 1 Oct 777 (HO). Submitted: 10 Sep 5,000.
  test("a statement that starts later carries the earlier approved expenses in BBF — nothing is silently left out of the balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [s] = await getExpenseStatement({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat, currency: "CDF" });
    assert.equal(s.broughtForward, 127_000, "27,000 opening + the 100,000 approved on 10 Sep (the submitted 5,000 never counts)");
    assert.deepEqual(s.lines.map((l) => [l.date, l.expense, l.balance]), [["2026-09-20", 20_000, 147_000], ["2026-10-01", 777, 147_777]], "every applicable row, oldest first, balance after each");
    assert.equal(s.currentBalance, 147_777); assert.equal(s.lines.at(-1)!.balance, s.currentBalance, "Current bal = the last running balance");
    // The same figure the canonical reader gives for "everything up to the end of the statement".
    const canonical = (await getExpenseCategoryBalances(parseBusinessDate("1970-01-01"), parseBusinessDate("2026-10-02"), { categoryId: fx.cat })).filter((b) => b.currency === "CDF").reduce((a, b) => a + b.endingBalance, 0);
    assert.equal(s.currentBalance, canonical);
    // Wherever the statement starts, it ends on the same balance: BBF absorbs what the lines no longer show.
    for (const from of ["2026-01-01", "2026-09-10", "2026-09-11", "2026-09-21", "2026-10-01"]) {
      const [x] = await getExpenseStatement({ from, to: "2026-10-01", categoryId: fx.cat, currency: "CDF" });
      assert.equal(x.currentBalance, 147_777, from); assert.equal(x.broughtForward + x.lines.reduce((a, l) => a + l.expense, 0), 147_777, `${from}: BBF + lines = Current bal`);
      assert.equal(new Set(x.lines.map((l) => l.id)).size, x.lines.length, "no duplicate rows");
    }
  });
  test("with no applicable rows in the period the BBF-only statement is correct — and it is the brought-forward balance, not the bare opening", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [s] = await getExpenseStatement({ from: "2026-10-02", to: "2026-10-05", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual([s.broughtForward, s.lines.length, s.currentBalance], [147_777, 0, 147_777]);
    const [usd] = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", categoryId: fx.cat, currency: "USD" });
    assert.deepEqual([usd.broughtForward, usd.lines.length, usd.currentBalance], [15, 0, 15], "the category has a USD opening and no USD expense: BBF = Current bal is the truth, not a lost row");
  });
  test("…and the report says what it left out and why: not approved, or hidden by the Currency control", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const { getExpenseStatementWithNotes } = await import("../lib/expensesReport");
    const cdf = await getExpenseStatementWithNotes({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat, currency: "CDF" });
    assert.deepEqual(cdf.exclusions, { notApproved: [{ status: "submitted", count: 1 }], otherCurrency: null });
    const usd = await getExpenseStatementWithNotes({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat, currency: "USD" });
    assert.deepEqual(usd.exclusions, { notApproved: [], otherCurrency: { currency: "CDF", count: 2 } }, "two approved CDF expenses exist — the USD statement shows only BBF because of the Currency control");
    assert.equal(usd.sections[0].lines.length, 0);
    const both = await getExpenseStatementWithNotes({ from: "2026-09-01", to: "2026-09-30", categoryId: fx.cat });
    assert.equal(both.exclusions.otherCurrency, null); assert.deepEqual(both.sections.map((x) => [x.currency, x.lines.length]), [["CDF", 2], ["USD", 0]]);
    const view = code("components/expenses/ExpensesReportView.tsx");
    assert.match(view, /Recorded in this period but not listed: \{parts\.join\(" · "\)\}\./); assert.match(view, /only approved expenses move the balance/);
    assert.match(view, /<p className="exr-note no-print" role="note">/, "guidance on screen, not part of the printed document");
  });
  test("unrelated categories never enter a selected category's statement; All categories is the same statement over every category", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const [fuel] = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", categoryId: fx.cat, currency: "USD" });
    assert.equal(fuel.lines.length, 0, "the 40 USD approved under the other category is not here");
    const [rent] = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", categoryId: fx.cat2, currency: "USD" });
    assert.deepEqual(rent.lines.map((l) => l.expense), [40]); assert.deepEqual([rent.broughtForward, rent.currentBalance], [0, 40]);
    // All categories, restricted to this fixture's own branch so other data in the database cannot interfere.
    const all = await getExpenseStatement({ from: "2026-09-01", to: "2026-10-01", branchId: fx.a });
    assert.deepEqual(all.map((x) => [x.currency, x.broughtForward, x.lines.map((l) => l.expense), x.currentBalance]), [["CDF", 20_000, [100_000], 120_000], ["USD", 15, [], 15]]);
  });
  test("screen, Print, PDF, Excel and CSV are one dataset: same rows, same order, same closing balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const sections = await getExpenseStatement({ from: "2026-09-20", to: "2026-10-01", categoryId: fx.cat });
    const cdf = sections[0];
    const plain = expenseStatementExport([cdf], "2026-09-20"), pdf = expenseStatementExport([cdf], "2026-09-20", true);
    assert.deepEqual(plain.rows, [["20 Sep 2026", "BBF", "", 127_000], ["20 Sep 2026", cdf.lines[0].description, 20_000, 147_000], ["01 Oct 2026", cdf.lines[1].description, 777, 147_777], ["", "Current bal", "", 147_777]], "Excel / CSV");
    assert.deepEqual(pdf.rows.map((r) => r[3]), ["127,000", "147,000", "147,777", "147,777.00 FC"], "PDF: the same figures, formatted as on the paper");
    assert.deepEqual(pdf.rows.map((r) => [r[0], r[1]]), plain.rows.map((r) => [r[0], r[1]]), "same rows in the same order");
    assert.equal(plain.rows[0][2], "", "BBF is a balance line, never an expense amount");
    const page = code("app/(app)/finance/expenses/report/page.tsx");
    assert.match(page, /const exp = expenseStatementExport\(sections, filters\.from\), pdf = expenseStatementExport\(sections, filters\.from, true\);/, "the exports are built from the sections on screen");
    assert.match(page, /<ExpensesReportView sections=\{sections\} exclusions=\{exclusions\}/, "…and so is the paper that Print uses");
    const two = expenseStatementExport(sections, "2026-09-20");
    assert.deepEqual(two.rows.filter((r) => r[1] === "Current bal").map((r) => [r[2], r[4]]), [["CDF", 147_777], ["USD", 15]], "two currencies stay two closing balances");
  });
});

describe("3d. a Decrease expense (real database): the canonical balance, the Reports Center figure and the statement all go down by it; cash and branch balance ignore the direction", () => {
  test("recording the same approved general expense as Decrease instead of Increase changes only the category balance", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const cat = await prisma.expenseCategory.create({ data: { name: `${tag} Operating` } });
    const ob = await prisma.expenseOpeningBalance.create({ data: { categoryId: cat.id, currency: "CDF", amount: 20_000, effectiveDate: parseBusinessDate("2026-09-01") } });
    const mk = (date: string, description: string, amount: number, o: object = {}) => prisma.companyExpense.create({ data: { date: parseBusinessDate(date), categoryId: cat.id, description, currency: "CDF", amount, status: "approved", ...o } as never });
    try {
      const cashBefore = JSON.stringify(await getAvailableCash()), branchBefore = JSON.stringify(await getBranchGoodsBalanceOnly(fx.a));
      const hamali = await mk("2026-09-02", `${tag} Hamali`, 3_000);
      const settle = await mk("2026-09-04", "", 1_000, { balanceEffect: "decrease", affectsBranchBalance: true, branchId: fx.a, exchangeRate: 2800 });
      const transport = await mk("2026-09-10", `${tag} Transport`, 500, { balanceEffect: "decrease" });
      const [s] = await getExpenseStatement({ from: "2026-09-01", to: "2026-09-30", categoryId: cat.id, currency: "CDF" });
      assert.equal(s.broughtForward, 20_000);
      assert.deepEqual(s.lines.map((l) => [l.date, l.expense, l.balance]), [["2026-09-02", 3_000, 23_000], ["2026-09-04", 1_000, 22_000], ["2026-09-10", 500, 21_500]]);
      assert.equal(s.currentBalance, 21_500); assert.equal(s.lines.at(-1)!.balance, s.currentBalance);
      // The canonical reader — what the Reports Center prints — agrees: 20,000 + 3,000 − 1,000 − 500.
      const canonical = await getExpenseCategoryBalances(parseBusinessDate("2026-09-01"), parseBusinessDate("2026-10-01"), { categoryId: cat.id });
      assert.equal(canonical.reduce((a, b) => a + b.periodActivity, 0), 1_500); assert.equal(canonical.reduce((a, b) => a + b.endingBalance, 0), 21_500);
      // A later start carries the decreases in BBF too.
      const [later] = await getExpenseStatement({ from: "2026-09-05", to: "2026-09-30", categoryId: cat.id, currency: "CDF" });
      assert.deepEqual([later.broughtForward, later.lines.map((l) => l.balance), later.currentBalance], [22_000, [21_500], 21_500]);
      // Direction is the category balance only: the two general expenses are still cash OUTflows of their full
      // amount, and the settlement still RAISES branch A's balance — exactly as if they were Increase.
      const cashAfter = await getAvailableCash(), cash0 = JSON.parse(cashBefore) as { cdf: number; usd: number };
      assert.equal(cashAfter.cdf, cash0.cdf - 3_000 - 500, "Hamali and Transport both left cash, whatever their direction");
      const b0 = JSON.parse(branchBefore) as { balanceCdf: number }, b1 = await getBranchGoodsBalanceOnly(fx.a);
      assert.equal(b1.balanceCdf, b0.balanceCdf + 1_000, "the settlement increased the branch's outstanding balance by its amount");
      await prisma.companyExpense.deleteMany({ where: { id: { in: [hamali.id, settle.id, transport.id] } } });
      assert.equal(JSON.stringify(await getAvailableCash()), cashBefore);
    } finally {
      await prisma.companyExpense.deleteMany({ where: { categoryId: cat.id } });
      await prisma.expenseOpeningBalance.deleteMany({ where: { id: ob.id } });
      await prisma.expenseCategory.deleteMany({ where: { id: cat.id } });
    }
  });
});

describe("4. accounting isolation — generating the report changes nothing", () => {
  test("branch balance, available cash, cash ledger and branch statement are identical before and after; the rows themselves are untouched", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const from = parseBusinessDate("2026-01-01"), to = parseBusinessDate("2027-01-01");
    const snap = async () => JSON.stringify({
      a: await getBranchGoodsBalanceOnly(fx!.a), b: await getBranchGoodsBalanceOnly(fx!.b), cash: await getAvailableCash(),
      ledger: (await getCashLedger({})).map((r) => [r.date, r.type, r.inCdf, r.outCdf, r.inUsd, r.outUsd, r.balanceCdf, r.balanceUsd]),
      st: await getBranchStatement({ branchId: fx!.a, from, to }),
      rows: await prisma.companyExpense.findMany({ where: { id: { in: fx!.ids } }, orderBy: { seq: "asc" } }),
      obs: await prisma.expenseOpeningBalance.findMany({ where: { id: { in: fx!.obs } }, orderBy: { id: "asc" } }),
    }, (k, v) => (/generatedAt/i.test(k) ? undefined : v));
    const before = await snap();
    for (const f of [{}, { type: "settlement" }, { type: "general" }, { status: "approved" }, { currency: "USD" }] as Partial<ExpenseReportFilters>[]) await mine(f);
    for (const f of [{ categoryId: fx.cat }, { categoryId: fx.cat, currency: "USD" as const }, { branchId: fx.a }]) await getExpenseStatement({ from: "2026-09-01", to: "2026-09-30", ...f });
    assert.equal(await snap(), before);
    // The two expense types' own rules, proven on the readers themselves: the approved settlement is in
    // the branch balance (not cash); the approved general expense is a cash-ledger outflow.
    const bal = await getBranchGoodsBalanceOnly(fx.a);
    assert.ok(bal.balanceCdf >= 100_000, "approved settlement increased branch A's outstanding balance");
    const ledger = (await getCashLedger({ from: parseBusinessDate("2026-09-01"), to: parseBusinessDate("2026-10-01") })).filter((r) => r.type === "Company Expense");
    assert.equal(ledger.some((r) => r.outCdf === 100_000 && /Fuel/.test(JSON.stringify(r))), false, "the settlement is NOT in the cash ledger");
    assert.ok(ledger.some((r) => r.outCdf === 20_000 && new RegExp(tag.replace(/[[\]]/g, "\\$&")).test(JSON.stringify(r))), "the approved general expense IS in the cash ledger");
  });
});
