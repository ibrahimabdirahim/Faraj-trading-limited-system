// 2026-09-27 "Simplify the Finance → Expenses page" + "Complete Expenses page redesign".
//
// The page is ONE unified expense list: header (title, description, New Expense), the filters/export
// toolbar and the table. Removed: the General/Branch tabs, the four KPI cards, the pagination footer
// (count text, page-size selector, page indicator, prev/next), the four summary/chart panels beneath
// the table (with their components, loaders and CSS), and the Manage Categories / Expense Opening
// Balances buttons (the features, their routes and components remain). Kept unchanged: every filter,
// sorting, exports/print, the table's columns and row actions, authorization, and all accounting.
// There is no React test renderer in this project, so the UI is proven by source inspection; the
// "every record is shown" rule is proven by the absence of any slicing plus a real-data check that
// the page's loader returns every stored expense (there is no silent limit).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCompanyExpenses } from "../lib/expenses";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
// Prose is not markup: every comment form is removed before checking what a file renders or imports.
const code = (p: string) => read(p).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const exists = (p: string) => fs.existsSync(path.join(root, p));

let dbAvailable = false;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch { return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) dbAvailable = false;
});
after(async () => { await prisma.$disconnect(); });

describe("pagination is gone; every record is still shown", () => {
  const table = code("components/expenses/ExpensesTable.tsx");
  test("no record-count text, page-size selector, page indicator, prev/next buttons or page state remain", () => {
    assert.doesNotMatch(table, /Showing|expense\{|\/ page|Rows per page|Previous page|Next page|PAGE_SIZE|pageSize|setPage|pageCount|currentPage|pageRows|useState/);
    assert.doesNotMatch(table, /‹|›/);
  });
  test("the desktop table and the mobile card list both render EVERY filtered, sorted row — nothing is sliced or capped", () => {
    assert.equal((table.match(/\{sorted\.map\(\(r\) => \(/g) ?? []).length, 2, "table body + mobile cards");
    assert.doesNotMatch(table, /\.slice\(|\.splice\(|take:|limit/);
    assert.match(table, /TOTAL — ALL FILTERED RESULTS/);
  });
  test("the loader has no cap either: getCompanyExpenses takes no `take`, and the page passes its rows straight through", () => {
    const lib = code("lib/expenses.ts"), start = lib.indexOf("export async function getCompanyExpenses");
    assert.doesNotMatch(lib.slice(start, lib.indexOf("\nexport ", start + 10)), /take:/);
    assert.match(code("app/(app)/finance/expenses/page.tsx"), /rows=\{settlements\}/); assert.match(code("app/(app)/finance/expenses/page.tsx"), /rows=\{generalExpenses\}/);
  });
  test("real data: the loader returns exactly as many rows as are stored (no silent limit)", async (t) => {
    if (!dbAvailable) return t.skip("no local test database");
    const [stored, loaded] = await Promise.all([prisma.companyExpense.count(), getCompanyExpenses({})]);
    assert.equal(loaded.length, stored);
  });
});

describe("the four sections beneath the table are gone", () => {
  const page = code("app/(app)/finance/expenses/page.tsx");
  test("their components are deleted and nothing imports them", () => {
    assert.equal(exists("components/expenses/ExpenseSummaryPanel.tsx"), false);
    assert.equal(exists("components/expenses/ExpensePaymentTypeChart.tsx"), false);
    for (const dir of ["app", "components", "lib"]) {
      const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [path.join(d, e.name)] : []);
      for (const f of walk(dir)) assert.doesNotMatch(read(f).replace(/^\s*(\/\/|\*).*$/gm, ""), /ExpenseSummaryPanel|ExpensePaymentTypeChart|expenses-summary-grid/, f);
    }
  });
  test("the page no longer fetches, computes or renders their data", () => {
    assert.doesNotMatch(page, /Summary This Month|Top Categories|Expense Breakdown|By Payment Type|categoryBreakdown|paymentTypeBreakdown|getCompanyExpenseBreakdown|getCompanyExpensePaymentTypeBreakdown|resolveDateRange|monthStart|monthEnd/);
    assert.doesNotMatch(read("app/globals.css"), /expenses-summary-grid/);
  });
  test("shared code used elsewhere is intact: the Dashboard's ExpenseBreakdownChart and the lib loaders (Dashboard, AI context) still exist", () => {
    assert.ok(exists("components/dashboard/ExpenseBreakdownChart.tsx"));
    assert.match(code("lib/expenses.ts"), /export async function getCompanyExpenseBreakdown\(/);
    assert.match(code("lib/dashboardData.ts"), /getCompanyExpenseBreakdown\(from, to, restrict\)/);
  });
});

describe("one page, two sections: Expense Settlement | General Expense — header + tabs + per-tab filters and table, nothing else", () => {
  const page = code("app/(app)/finance/expenses/page.tsx");
  const table = code("components/expenses/ExpensesTable.tsx");
  test("exactly two tabs, no old General/Branch Expenses tabs, no KPI cards, no summary panels; a Manage Categories link in the header (2026-09-28, restored at the user's request); the General tab DOES carry its own company-wide-only Opening Balances button (2026-09-28)", () => {
    assert.match(page, /key: "settlement", label: "Expense Settlement"/); assert.match(page, /key: "general", label: "General Expense"/);
    assert.equal((page.match(/key: "/g) ?? []).length, 2);
    assert.doesNotMatch(page, /General Expenses|Branch Expenses|BranchExpensesTable|BranchExpenseMonthlySummary|getBranchExpenseRows|SummaryCard|kpi-grid|Total Expenses|Expenses Count|Average Expense|avgExpense|getExpenseManagementDashboardSummary/);
    assert.doesNotMatch(page, /ExpenseSummaryPanel/);
    // 2026-09-28: "Manage Categories" is back in the page header, at the user's explicit request —
    // the Categories page had become unreachable once any category existed (its only link lived in
    // a banner shown only when the list was empty).
    assert.match(page, /<Link href="\/finance\/expenses\/categories" className="btn"><Icon name="coins" className="ico" size=\{15\} \/>Manage Categories<\/Link>/);
    assert.match(page, /const generalOpeningBalances = openingBalances\.filter\(\(o\) => o\.branchId === null\);/, "company-wide only — never a branch-scoped opening balance");
    assert.match(page, /<ExpenseOpeningBalancesButton\s+rows=\{generalOpeningBalances\}/);
  });
  test("header: title + short description + Manage Categories link; each tab carries its OWN creation button (settlement for anyone who may create, general only for an all-branches user); each tab renders ONE table of its own type", () => {
    // 2026-10-02 "Expenses Report": the header carries Manage Categories AND the Expenses Report link.
    assert.match(page, /<PageHeader\s+title="Expenses" subtitle="Manage and track all company expenses in one place\."\s+actions=\{<>\s*<Link href="\/finance\/expenses\/categories"/);
    assert.match(page, /<Link href="\/finance\/expenses\/report" className="btn btn-primary">/);
    assert.match(page, /action: canCreate \? <NewExpenseForm type="settlement"/); assert.match(page, /action: canCreateGeneral \? \(/);
    assert.equal((page.match(/<ExpensesTable /g) ?? []).length, 2, "one table per tab");
    assert.match(page, /rows=\{settlements\} variant="settlement"/); assert.match(page, /rows=\{generalExpenses\} variant="general"/);
    assert.equal((page.match(/<[A-Z][A-Za-z]+ /g) ?? []).filter((x) => !["<PageHeader ", "<NewExpenseForm ", "<ExpensesTable ", "<PaymentsTypeSwitch", "<Link ", "<Icon ", "<AccessDenied ", "<ExpenseOpeningBalancesButton"].includes(x)).length, 0, "no other component on the page");
  });
  test("the list is ONE access-scoped loader (as before), split by the existing affectsBranchBalance column; the authorization/permission gates are unchanged", () => {
    assert.match(page, /getCompanyExpenses\(access\.allBranches \? \{\} : \{ branchIds: access\.branchIds \}\)/);
    assert.equal((page.match(/getCompanyExpenses\(/g) ?? []).length, 1);
    assert.match(page, /const settlements = rows\.filter\(\(r\) => r\.affectsBranchBalance\);/); assert.match(page, /const generalExpenses = rows\.filter\(\(r\) => !r\.affectsBranchBalance\);/);
    assert.match(page, /checkPageAccess\("expense-management", "view"\)/);
    for (const perm of ["create", "edit", "approve", "delete", "export"]) assert.ok(page.includes(`hasPermission(user.id, "expense-management", "${perm}")`), perm);
    assert.match(page, /prisma\.branch\.findMany\(\{ where: \{ type: "branch", active: true, \.\.\.branchIdWhere\(access\) \}/);
  });
  test("the underlying features still exist: the Categories page (and its sidebar link), the opening-balance component + action, the Daily-Report expense loaders and components", () => {
    assert.ok(exists("app/(app)/finance/expenses/categories/page.tsx"));
    assert.match(read("components/layout/Sidebar.tsx"), /finance\/expenses\/categories/);
    assert.ok(exists("components/expenses/ExpenseOpeningBalancesButton.tsx")); assert.match(read("app/actions.ts"), /export async function getExpenseOpeningBalances\(/);
    assert.ok(exists("components/expenses/BranchExpensesTable.tsx")); assert.match(code("lib/branchExpenses.ts"), /export async function getBranchExpenseRows\(/);
    assert.match(code("app/(app)/finance/page.tsx"), /getExpenseManagementDashboardSummary/, "the Finance page's own expense summary still uses it");
  });
  test("per tab: status filters, search, category/payment-type/date filters (branch filter on settlements only), separate URL keys, exports with the complete filtered set, mobile quick dates, row actions, per-variant columns", () => {
    for (const s of ['["", "draft", "submitted", "approved", "rejected", "cancelled"]', 'placeholder={general ? "Search general expenses…" : "Search expense settlements…"}', '{!general && <EntityFilter value={branch}', 'allLabel="All categories"', 'allLabel="All payment types"', 'aria-label="Start date"', 'aria-label="End date"', "<ExportToolbar", "exp-mobile-quickdate", "<ExpenseRowActions"]) assert.ok(table.includes(s), s);
    assert.match(table, /const GENERAL_FILTER_KEYS = \{ q: "gq", status: "gstatus", branch: "gbranch", category: "gcategory", method: "gmethod", from: "gfrom", to: "gto" \}/, "the two tabs never share a filter key");
    for (const col of ['"Reference"', '"Category"', '"Currency"', '"Payment Method"', '"Status"', '"Recorded By"']) assert.ok(table.includes(col), col);
    assert.match(table, /\{general \? h\("Description", "description"\) : h\("Branch", "branch"\)\}/);
    assert.match(table, /useSortableRows\(filtered, SORTERS, \{ key: "date", dir: "desc" \}\)/);
    assert.match(table, /const exportRows = sorted\.map\(/, "CSV/Excel/PDF/Print rows are the full filtered + sorted set, not a page");
    assert.match(table, /if \(from && r\.date < from\) return false;[\s\S]*if \(to && r\.date > to\) return false;/);
    assert.match(table, /TOTAL — ALL FILTERED RESULTS/); assert.doesNotMatch(table, /totalCdf \+ totalUsd/, "CDF and USD totals are never added together");
  });
  test("historical rows still display: a general expense's description on screen, vendor + branch in the export, 'Head Office' for a legacy branchless expense", () => {
    assert.match(table, /\{general \? <td className="t-sub">\{r\.description\}<\/td> : <td className="t-sub">\{r\.branchName \|\| "—"\}<\/td>\}/);
    assert.match(table, /r\.vendorName \|\| "—"/); assert.match(table, /r\.branchName \|\| "Head Office"/);
  });
  test("the accounting and approval workflow are untouched by this change: the expense actions still approve through the locked, status-gated transaction", () => {
    const actions = read("app/actions.ts");
    const approve = actions.slice(actions.indexOf("export async function approveCompanyExpense"), actions.indexOf("export async function rejectCompanyExpense"));
    assert.match(approve, /withAdvisoryLocks\(locks/); assert.match(approve, /updateMany\(\{ where: \{ id, status: "submitted" \}/);
    assert.match(code("components/expenses/ExpenseRowActions.tsx"), /approveCompanyExpense/);
  });
});
