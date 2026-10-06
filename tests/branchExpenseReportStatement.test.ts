// 2026-10-05 "Branch Manager Expense Report on the statement paper". The branch report now LOOKS
// like Finance → Expenses → Expenses Report (one shared presentational component), while its data
// stays entirely its own: BranchExpenseRecord + BranchExpenseCategory of the manager's
// server-resolved branch — never ExpenseCategory, never CompanyExpense, never a balance.
// Pinned: the shared design, the separate data, the running total (display only), branch and
// category isolation on the server, and that branch records move no financial figure.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { buildBranchExpenseStatement, getBranchExpenseRecords, getBranchExpenseCategories, sumBranchExpenseRecords, type BranchExpenseRecordRow } from "../lib/branchExpenseRecords";
import { getExpenseStatement } from "../lib/expensesReport";
import { getExpenseCategories, getExpenseCategoryBalances } from "../lib/expenses";
import { getBranchGoodsBalanceOnly, getAvailableCash } from "../lib/metrics";
import { parseBusinessDate } from "../lib/businessDate";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const rec = (o: Partial<BranchExpenseRecordRow>): BranchExpenseRecordRow => ({ id: "x", seq: 1, date: "2026-10-01", categoryId: "c", categoryName: "Fuel", amount: 0, currency: "CDF", notes: "", createdByName: "u", ...o });
const REPORT = "app/(app)/branch-manager/expense/report/page.tsx";

describe("1. branch statement (pure) — oldest first, running total per currency, display only", () => {
  test("lines are sorted by date then sequence; each Total is the previous one plus that record; the section total is the last running figure", () => {
    const rows = [rec({ id: "c", seq: 3, date: "2026-10-05", amount: 500, notes: "taxi" }), rec({ id: "a", seq: 1, date: "2026-10-02", amount: 3_000 }), rec({ id: "b", seq: 2, date: "2026-10-02", amount: 1_000, categoryName: "Meals", notes: " lunch " })];
    const [s, ...rest] = buildBranchExpenseStatement(rows);
    assert.equal(rest.length, 0); assert.equal(s.currency, "CDF");
    assert.deepEqual(s.lines.map((l) => [l.id, l.description, l.amount, l.running]), [["a", "Fuel", 3_000, 3_000], ["b", "Meals — lunch", 1_000, 4_000], ["c", "Fuel — taxi", 500, 4_500]]);
    assert.equal(s.total, 4_500); assert.equal(s.total, sumBranchExpenseRecords(rows).cdf, "the same figure as the existing display total");
    assert.deepEqual(buildBranchExpenseStatement(rows, { singleCategory: true })[0].lines.map((l) => l.description), ["Fuel", "lunch", "taxi"], "with one category chosen the line reads its notes");
  });
  test("CDF and USD are two statements, never one figure; the Currency control keeps one; an empty report is one empty CDF statement", () => {
    const rows = [rec({ id: "a", amount: 100 }), rec({ id: "b", amount: 12.5, currency: "USD" })];
    assert.deepEqual(buildBranchExpenseStatement(rows).map((s) => [s.currency, s.total]), [["CDF", 100], ["USD", 12.5]]);
    assert.deepEqual(buildBranchExpenseStatement(rows, { currency: "USD" }).map((s) => [s.currency, s.lines.length]), [["USD", 1]]);
    assert.deepEqual(buildBranchExpenseStatement([]), [{ currency: "CDF", lines: [], total: 0 }]);
    assert.deepEqual(buildBranchExpenseStatement([rows[0]], { currency: "USD" }), [{ currency: "USD", lines: [], total: 0 }]);
  });
});

describe("2. same design, separate data (source)", () => {
  const page = code(REPORT);
  test("the branch report renders the SAME paper, bar, breadcrumb and print rules as the company report", () => {
    const company = code("components/expenses/ExpensesReportView.tsx");
    for (const src of [page, company]) assert.match(src, /import StatementPaper[^\n]* from "@\/components\/shared\/StatementPaper";/);
    assert.match(page, /<StatementPaper\s+companyName=\{settings\.companyName\} title="Branch expense report"/);
    assert.match(page, /meta=\{\[\{ label: "Expense category", value: categoryName \}, \{ label: "Date", value: `\$\{fmtDate\(from\)\} – \$\{fmtDate\(to\)\}` \}, \{ label: "Branch", value: branch\.name \}\]\}/);
    assert.match(page, /<div className="no-print">\s*<nav className="exr-crumbs"/); assert.match(page, /<div className="card exr-bar no-print">/);
    assert.match(page, /<form method="get" id="bxr-form" className="exr-fields"/);
    assert.match(page, /<button type="submit" form="bxr-form" className="btn btn-primary">.*View Report<\/button>/);
    assert.match(page, /<Link href="\/branch-manager\/expense" className="btn">← Back to Expenses<\/Link>/);
    assert.match(code("app/(app)/branch-manager/expense/categories/page.tsx"), /<Link href="\/branch-manager\/expense" className="btn">← Back to Expenses<\/Link>/);
    for (const n of ['name="categoryId"', 'name="from"', 'name="to"', 'name="currency"']) assert.ok(page.includes(n), n);
  });
  test("but it is not a balance: no BBF, the running column is Total, the closing line is Total recorded, and the note says what it is not", () => {
    assert.match(page, /amountLabel="Expense" runningLabel="Total" closingLabel="Total recorded"/);
    assert.doesNotMatch(page, /BBF|opening|Balance|Current bal/, "no opening figure and no balance wording on a documentation record");
    assert.match(page, /Total recorded is the sum of the amounts listed — not cash spent, not a balance change\./);
    assert.match(page, /closing: s\.currency === "USD" \? totals\.usd : totals\.cdf/, "the closing figure is the existing display total");
    assert.match(page, /formats=\{\["print"\]\}/);
  });
  test("category source: only the branch's own categories — the page, its loader and the manager never touch the company-wide list or company expenses", () => {
    assert.match(page, /getBranchExpenseCategories\(branch\.id, \{ includeArchived: true \}\)/);
    assert.match(page, /categories\.some\(\(c\) => c\.id === sp\.categoryId\) \? sp\.categoryId : ""/);
    for (const f of [REPORT, "app/(app)/branch-manager/expense/page.tsx", "app/(app)/branch-manager/expense/categories/page.tsx", "components/branch-manager/BranchExpenseForm.tsx", "components/branch-manager/BranchCategoryManager.tsx"]) {
      assert.doesNotMatch(code(f), /getExpenseCategories|prisma\.expenseCategory|companyExpense|lib\/expenses"|lib\/expensesReport|ExpensesReportView|getExpenseStatement/i, `${f}: no company category / company expense source`);
    }
    const lib = code("lib/branchExpenseRecords.ts");
    assert.doesNotMatch(lib, /prisma\.expenseCategory|prisma\.companyExpense|lib\/expenses|lib\/metrics/, "the branch loader reads only branch tables");
    assert.match(lib, /prisma\.branchExpenseCategory\.findMany\(\{\s*where: \{ branchId, \.\.\.\(opts\?\.includeArchived \? \{\} : \{ status: "Active" \}\) \}/, "by branch, Active unless history is asked for");
    for (const f of ["lib/expensesReport.ts", "lib/expenses.ts", "components/expenses/ExpensesReportView.tsx", "app/(app)/finance/expenses/report/page.tsx", "components/shared/StatementPaper.tsx"]) {
      assert.doesNotMatch(code(f), /branchExpense/i, `${f}: the company report and the shared paper never read branch expense data`);
    }
  });
  test("the branch is the session's — no branch id is read from the URL, a form field or a hidden input", () => {
    for (const f of [REPORT, "app/(app)/branch-manager/expense/page.tsx", "app/(app)/branch-manager/expense/categories/page.tsx"]) {
      const p = code(f);
      assert.match(p, /requireBranchManagerPage\("expense-management", "view"\)/);
      assert.doesNotMatch(p, /sp\.branchId|name="branchId"|searchParams[^\n]*branchId/, `${f}: never a client branch id`);
    }
    assert.match(page, /getBranchExpenseRecords\(branch\.id, \{ from, to, categoryId: categoryId \|\| undefined \}\)/);
    assert.match(code("lib/branchManagerAccess.ts"), /getSingleAssignedBranch\(user\.id, user\.roleRef\?\.key\)/);
  });
});

// 2026-10-05 "Restyle the Branch Manager expense list and New Expense form" — presentation only.
describe("2b. list and form wear the Admin expense design; what they read and submit is unchanged (source)", () => {
  const form = code("components/branch-manager/BranchExpenseForm.tsx");
  const table = code("components/branch-manager/BranchExpenseTable.tsx");
  const list = code("app/(app)/branch-manager/expense/page.tsx");
  const css = read("app/globals.css");
  test("New Expense form: the transaction-form design every Branch form shares (2026-10-07) — the shared workspace shell, section cards, the same field classes", () => {
    // The shell (overlay / modal-ws / header title + subtitle + business-date chip / footer) comes from FormWorkspace.
    assert.match(form, /<FormWorkspace\s/); assert.match(form, /bodyClassName="txf"/); assert.match(form, /meta=\{<><Icon name="history" size=\{18\} \/>/);
    for (const cls of ['className="txf-section"', 'className="txf-section-head"', 'className="field-row txf-grid txf-grid-2"', 'className="field-row txf-amount"', 'className="cur-input"']) assert.ok(form.includes(cls), `branch form: ${cls}`);
    for (const h of ["<h4>Expense Information</h4>", "<h4>Amount</h4>", "<h4>Notes / Description</h4>"]) assert.ok(form.includes(h), h);
    assert.match(form, /<b>Business Date: \{date \? fmtDate\(date\) : "—"\}<\/b><span>\{tz\}<\/span>/);
    assert.match(form, /<label className="field-label" htmlFor="bxf-amount">Amount \(\{currency\}\)<\/label>/);
    assert.match(form, /\{error && <p role="alert" style=\{\{ color: "var\(--crit\)"/);
  });
  test("…and it still submits exactly the same thing: date, the branch's own category, amount, currency, notes — never a branch, a rate or a company action", () => {
    assert.match(form, /createBranchExpenseRecord\(\{ date, categoryId, amount: amountNum, currency, notes: notes \|\| undefined \}\)/);
    assert.match(form, /createBranchExpenseCategory\(\{ name \}\)/);
    assert.match(form, /if \(!date\) \{ setError\("Choose a date\."\); return; \}\s*if \(!categoryId\) \{ setError\("Choose an expense category\."\); return; \}\s*if \(!\(amountNum > 0\)\) \{ setError\("Amount must be greater than zero\."\); return; \}/, "the same three checks");
    assert.match(form, /max=\{todayInZone\(tz\)\}/);
    assert.doesNotMatch(form, /branchId|exchangeRate|paymentMethod|createCompanyExpense|ExpenseCategoryDialog|opening/i);
    assert.equal((form.match(/className="overlay/g) ?? []).length, 0, "the category panel is still inline — the one overlay is FormWorkspace's, the form renders none of its own");
    assert.equal((form.match(/<FormWorkspace\s/g) ?? []).length, 1);
  });
  test("list: breadcrumb, the same GET filter form (search / from / to / category) laid out as one compact row from 641px, Admin-style cells, a contained table", () => {
    assert.match(list, /<nav className="exr-crumbs" aria-label="Breadcrumb">\s*<Link href="\/branch-manager\/dashboard">Branch Manager<\/Link>/);
    assert.match(list, /<form method="get" className="card bm-filters bm-expense-filters" role="search">/);
    for (const n of ['name="q"', 'name="from"', 'name="to"', 'name="categoryId"']) assert.ok(list.includes(n), n);
    assert.match(css, /@media \(min-width:641px\)\{\s*\.bm-expense-filters\{align-items:flex-end\}\s*\.bm-expense-filters \.bm-filters-top\{width:auto;/);
    assert.match(table, /<td><span className="prod-cat">\{r\.categoryName\}<\/span><\/td>/, "category chip, as in the Admin table");
    assert.match(table, /<td className="num" style=\{\{ fontWeight: 600 \}\}>\{money\(r\.amount, r\.currency\)\}<\/td>/, "the stored amount in its own currency");
    assert.match(table, /<Link href=\{href\(r\)\} className="icon-btn" title="View expense" aria-label=/);
    assert.match(table, /className="card table-wrap bm-desktop-only"/, "any sideways scroll stays inside the card; phones get the card list");
    assert.match(code("app/(app)/branch-manager/expense/[id]/page.tsx"), /<Link href="\/branch-manager\/expense" className="btn">← Back to Expenses<\/Link>/);
  });
});

// ---- real database ------------------------------------------------------------------------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] bxs ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let fx: { a: string; b: string; catA: string; catB: string; company: string; companyExp: string } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  if ((await prisma.$queryRaw<{ c: string }[]>`SELECT table_name AS c FROM information_schema.tables WHERE table_name = 'BranchExpenseCategory'`).length !== 1) { skipReason = "migration 20261002150000_branch_expense_category is not applied"; return; }
  dbAvailable = true;
  const a = await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } });
  const b = await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } });
  // The SAME name in both branches and in the company list — three separate records.
  const name = `${tag} Transport`;
  const catA = await prisma.branchExpenseCategory.create({ data: { branchId: a.id, name, nameKey: name.toLowerCase() } });
  const catB = await prisma.branchExpenseCategory.create({ data: { branchId: b.id, name, nameKey: name.toLowerCase() } });
  const company = await prisma.expenseCategory.create({ data: { name } });
  const companyExp = await prisma.companyExpense.create({ data: { date: parseBusinessDate("2026-09-10"), categoryId: company.id, branchId: a.id, description: `${tag} company`, currency: "CDF", amount: 9_000, status: "approved" } });
  fx = { a: a.id, b: b.id, catA: catA.id, catB: catB.id, company: company.id, companyExp: companyExp.id };
});
after(async () => {
  if (fx) {
    await prisma.branchExpenseRecord.deleteMany({ where: { branchId: { in: [fx.a, fx.b] } } });
    await prisma.branchExpenseCategory.deleteMany({ where: { branchId: { in: [fx.a, fx.b] } } });
    await prisma.companyExpense.deleteMany({ where: { id: fx.companyExp } });
    await prisma.expenseCategory.deleteMany({ where: { id: fx.company } });
    await prisma.branch.deleteMany({ where: { id: { in: [fx.a, fx.b] } } });
  }
  await prisma.$disconnect();
});

describe("3. isolation on the server (real database)", () => {
  test("branch records move no financial figure, appear in no company report, and each branch sees only its own categories and records — even with another branch's category id", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const period = { from: "2026-09-01", to: "2026-09-30" };
    const financial = async () => JSON.stringify({
      cash: await getAvailableCash(), a: await getBranchGoodsBalanceOnly(fx!.a), b: await getBranchGoodsBalanceOnly(fx!.b),
      company: await getExpenseStatement(period), companyCat: await getExpenseStatement({ ...period, categoryId: fx!.company }),
      balances: await getExpenseCategoryBalances(parseBusinessDate("2026-09-01"), parseBusinessDate("2026-10-01"), { categoryId: fx!.company }),
    });
    const before = await financial();
    const mk = (branchId: string, branchCategoryId: string, d: { date: string; amount: number; currency?: string; notes?: string }) => prisma.branchExpenseRecord.create({ data: { branchId, branchCategoryId, categoryName: `${tag} Transport`, date: parseBusinessDate(d.date), amount: d.amount, currency: d.currency ?? "CDF", notes: d.notes ?? "" } });
    await mk(fx.a, fx.catA, { date: "2026-09-12", amount: 500, notes: "taxi" });
    await mk(fx.a, fx.catA, { date: "2026-09-05", amount: 3_000 });
    await mk(fx.a, fx.catA, { date: "2026-09-07", amount: 12.5, currency: "USD" });
    await mk(fx.b, fx.catB, { date: "2026-09-06", amount: 70_000 });
    assert.equal(await financial(), before, "Available Cash, both branch balances, the company statement and the category balances are unchanged");

    // Company side: the company statement for the same-named company category holds only the company expense.
    const companyStatement = await getExpenseStatement({ ...period, categoryId: fx.company });
    assert.deepEqual(companyStatement.map((s) => [s.currency, s.lines.map((l) => l.expense), s.currentBalance]), [["CDF", [9_000], 9_000]]);
    const companyCategoryIds = (await getExpenseCategories(true)).map((c) => c.id);
    assert.ok(!companyCategoryIds.includes(fx.catA) && !companyCategoryIds.includes(fx.catB), "branch categories are not in the company list");

    // Branch side: own categories and records only.
    assert.deepEqual((await getBranchExpenseCategories(fx.a)).map((c) => c.id), [fx.catA]);
    assert.deepEqual((await getBranchExpenseCategories(fx.b)).map((c) => c.id), [fx.catB]);
    const rowsA = await getBranchExpenseRecords(fx.a, period);
    assert.deepEqual(buildBranchExpenseStatement(rowsA).map((s) => [s.currency, s.lines.map((l) => [l.date, l.amount, l.running]), s.total]), [
      ["CDF", [["2026-09-05", 3_000, 3_000], ["2026-09-12", 500, 3_500]], 3_500], ["USD", [["2026-09-07", 12.5, 12.5]], 12.5],
    ], "branch A's statement: its own three records, no 9,000 company expense, no 70,000 from branch B");
    assert.deepEqual(await getBranchExpenseRecords(fx.a, { ...period, categoryId: fx.catB }), [], "another branch's category id returns nothing");
    assert.deepEqual(await getBranchExpenseRecords(fx.a, { ...period, categoryId: fx.company }), [], "a company category id returns nothing");
    assert.deepEqual((await getBranchExpenseRecords(fx.b, period)).map((r) => r.amount), [70_000]);

    // Renaming the company category leaves both branch categories and the saved record names alone.
    await prisma.expenseCategory.update({ where: { id: fx.company }, data: { name: `${tag} Renamed` } });
    assert.deepEqual((await getBranchExpenseCategories(fx.a)).map((c) => c.name), [`${tag} Transport`]);
    assert.deepEqual([...new Set((await getBranchExpenseRecords(fx.a, period)).map((r) => r.categoryName))], [`${tag} Transport`]);
  });
});
