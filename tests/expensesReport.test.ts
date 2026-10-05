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
  paymentMethod: "Cash", status: "approved", createdByName: "u", affectsBranchBalance: false, exchangeRate: null, notes: "", ...o,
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
    assert.match(lib, /getExpenseCategoryBalances\(parseBusinessDate\(f\.from\), dayAfter\(f\.to\)/, "both ends of the statement come from the canonical fold");
    assert.match(lib, /getExpenseReportRows\(\{ \.\.\.f, type: "all", status: "approved" \}, restrictToBranchIds\)/, "only approved expenses are statement lines");
  });
});

describe("2. page — statement layout, controls, permissions, exports (source)", () => {
  const page = code("app/(app)/finance/expenses/report/page.tsx");
  const view = code("components/expenses/ExpensesReportView.tsx");
  const css = read("app/globals.css");
  const paper = code("components/shared/StatementPaper.tsx");
  test("the paper: Expense report, expense category, Date, optional Branch, the four columns per currency, BBF line, Current bal", () => {
    assert.match(view, /<StatementPaper\s+companyName=\{companyName\} title="Expense report"/);
    assert.match(view, /meta=\{\[\{ label: "expense category", value: categoryName \}, \{ label: "Date", value: dateLabel \}, \.\.\.\(branchName \? \[\{ label: "Branch", value: branchName \}\] : \[\]\)\]\}/);
    assert.match(view, /amountLabel="Expense" runningLabel="Balance" closingLabel="Current bal"/);
    assert.match(view, /opening: \{ date: from, label: "BBF", running: s\.broughtForward \}/, "BBF = the canonical opening balance");
    assert.match(view, /amount: l\.expense, running: l\.balance \}\)\),\s*closing: s\.currentBalance,/, "a relabelling of the computed statement — no arithmetic in the view");
    assert.match(paper, /<h2 className="exr-title">\{title\}<\/h2>/);
    assert.match(paper, /<div key=\{m\.label\} className="exr-meta-row"><dt>\{m\.label\}<\/dt><dd>\{m\.value\}<\/dd><\/div>/);
    assert.match(paper, /<th>Date<\/th><th>Description<\/th><th className="num">\{amountLabel\} \(\{s\.currency\}\)<\/th><th className="num">\{runningLabel\} \(\{s\.currency\}\)<\/th>/);
    assert.match(paper, /<tr className="exr-bbf"><td>\{fmtDate\(s\.opening\.date\)\}<\/td><td>\{s\.opening\.label\}<\/td><td className="num"><\/td>/, "the opening line is a balance line — its Expense cell is empty");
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
    for (const n of ['name="branchId"', 'name="categoryId"', 'name="from"', 'name="currency"']) assert.ok(page.includes(n), n);
    for (const n of ['name="type"', 'name="status"', 'name="q"']) assert.ok(!page.includes(n), `${n} is not a statement control`);
    for (const l of [">Branch</label>", ">Expense Category</label>", ">Date</label>", ">Currency</label>"]) assert.ok(page.includes(l), l);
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
    assert.match(page, /branchId: resolveSubjectBranch\(sp\.branchId \|\| undefined, restrict\)/);
    assert.match(page, /getExpenseStatement\(filters, restrict\)/);
    assert.match(page, /prisma\.branch\.findMany\(\{ where: \{ type: "branch", \.\.\.branchIdWhere\(access\) \}/);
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
