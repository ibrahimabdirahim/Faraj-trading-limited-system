// 2026-09-27 "Separate Expense Settlement and General Expense".
//
// ONE model (CompanyExpense), TWO types told apart by the existing affectsBranchBalance column:
//   • Expense Settlement (true): charged to a branch — approval increases THAT branch's outstanding
//     balance, exactly once, and nothing else (no cash effect). Covered in depth by
//     tests/expenseIntegration.test.ts and tests/expenseBranchBalance.test.ts.
//   • General Expense (false, branchId null): paid by the company — approval deducts Available Cash in
//     its own currency and adds ONE row to the canonical cash ledger (Cash Flow); it never touches any
//     branch balance, statement or ledger. A historical expense already behaves exactly like this, so
//     nothing is reclassified.
// This file drives the General Expense rules against the real canonical readers on the local test
// database, checks both types side by side, and pins the server/UI wiring by source (no React renderer).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchGoodsDetail, getCashAtHand, getCashLedger, getCanonicalCashWindow, getApprovedCompanyExpensesTotal, startOfToday } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { buildLedger } from "../lib/branchGoodsLedger";
import { getReportTable } from "../lib/reports";
import { getCompanyExpenses } from "../lib/expenses";
import { getBranchTransactionsFeed } from "../lib/branchManagerDashboard";
import { getConfiguredTimezone } from "../lib/timezone";
import { companyExpenseNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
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

// One branch owing 1,000,000 FC, one category, one user. `record` writes what createCompanyExpense
// writes for each type (server-decided branchId / exchangeRate / affectsBranchBalance / description);
// `setStatus` is the status compare-and-swap approve / unapprove / reject all use.
async function withFixture(fn: (c: {
  branchId: string; date: Date;
  record: (i: { type: "settlement" | "general"; amount: number; currency?: "CDF" | "USD"; rate?: number | null; description?: string }) => Promise<{ id: string; seq: number }>;
  setStatus: (id: string, from: string, to: string) => Promise<number>;
}) => Promise<void>) {
  const tz = await getConfiguredTimezone();
  const date = startOfToday(tz);
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] ge ${tag}`, email: `ge-${tag}@example.invalid`, username: `ge${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const branch = await prisma.branch.create({ data: { name: `[test] ge-branch ${tag}`, type: "branch" } });
  const category = await prisma.expenseCategory.create({ data: { name: `[test] Office ${tag}` } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: 1_000_000, amountUsd: 0, convention: "business", effectiveDate: OPENING_DATE, createdById: user.id } });
  const ids: string[] = [];
  const record = async (i: { type: "settlement" | "general"; amount: number; currency?: "CDF" | "USD"; rate?: number | null; description?: string }) => {
    const settlement = i.type === "settlement";
    const e = await prisma.companyExpense.create({
      data: {
        date, categoryId: category.id, description: settlement ? category.name : (i.description ?? category.name), vendorName: "",
        branchId: settlement ? branch.id : null, currency: i.currency ?? "CDF", amount: i.amount, paymentMethod: "Cash", notes: "", createdById: user.id,
        exchangeRate: i.rate === undefined ? (settlement ? RATE : null) : i.rate, affectsBranchBalance: settlement,
      },
    });
    ids.push(e.id);
    return e;
  };
  const setStatus = async (id: string, from: string, to: string) => (await prisma.companyExpense.updateMany({ where: { id, status: from }, data: { status: to } })).count;
  try {
    await fn({ branchId: branch.id, date, record, setStatus });
  } finally {
    await prisma.companyExpense.deleteMany({ where: { id: { in: ids } } });
    await prisma.expenseCategory.delete({ where: { id: category.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
    await prisma.branch.delete({ where: { id: branch.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}
const cash = async () => { const c = await getCashAtHand(); return { cdf: c.cdf, usd: c.usd }; };
const book = async () => { const w = await getCanonicalCashWindow(); return getCashLedger({ from: w.from ?? undefined, to: w.to }); };
const mine = <T extends { description: string }>(rows: T[]) => rows.filter((r) => r.description.includes("[test] Office"));
const stmtClosing = async (branchId: string) => (await getBranchStatement({ branchId, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z") }))!.statements.find((x) => x.currency === "CDF")!;

describe("General Expense — company cash, never a branch", () => {
  test("a General Expense has no branch; a draft and a submitted one change nothing (Available Cash, cash book, branch balance)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ type: "general", amount: 7_000, description: "Stationery" });
      const row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } });
      assert.equal(row.branchId, null); assert.equal(row.affectsBranchBalance, false); assert.equal(row.description, "Stationery");
      assert.deepEqual(await cash(), cashBefore); assert.equal(mine(await book()).length, 0);
      await setStatus(e.id, "draft", "submitted");
      assert.deepEqual(await cash(), cashBefore); assert.equal(mine(await book()).length, 0);
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
    });
  });

  test("approval (CDF): Available Cash −7,000 FC and ONE cash-book row, in CDF only; no branch balance, statement, ledger or feed effect; listed in the Expenses Report as a General Expense and in the expense totals", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, date, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ type: "general", amount: 7_000 });
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      const after = await cash();
      assert.ok(near(cashBefore.cdf - after.cdf, 7_000)); assert.ok(near(cashBefore.usd - after.usd, 0));
      const rows = mine(await book());
      assert.equal(rows.length, 1); assert.equal(rows[0].type, "Company Expense"); assert.ok(near(rows[0].outCdf, 7_000)); assert.equal(rows[0].outUsd, 0); assert.equal(rows[0].inCdf, 0);
      const all = await book(); assert.ok(near(all[all.length - 1].balanceCdf, after.cdf), "ledger closing = Available Cash");
      // branch surfaces untouched
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      assert.equal((await stmtClosing(branchId)).rows.length, 0);
      const detail = (await getBranchGoodsDetail(branchId))!;
      assert.equal(detail.expenses.length, 0); assert.equal(buildLedger(detail, "CDF").filter((r) => r.type === "Expense").length, 0);
      assert.equal((await getBranchTransactionsFeed(branchId, 20)).filter((r) => r.kind === "Expense").length, 0);
      // reports / totals
      // 2026-10-30: the Expenses Report is the Expense Category Balances table — this fixture's own category carries the 7,000 as a Head Office CDF balance.
      const table = await getReportTable("company-expense", { from: date, to: new Date(date.getTime() + 86_400_000) });
      const col = (n: string) => table.columns.indexOf(n);
      const r = table.rows.find((x) => String(x[col("Category")]).startsWith("[test] Office") && x[col("Currency")] === "CDF")!;
      assert.ok(r); assert.equal(r[col("Branch")], "Head Office"); assert.ok(near(Number(r[col("Period Expenses")]), 7_000), "a General Expense adds"); assert.ok(near(Number(r[col("Ending Balance")]), 7_000));
      assert.ok((await getApprovedCompanyExpensesTotal()).cdf >= 7_000);
      const listed = (await getCompanyExpenses({})).find((x) => x.id === e.id)!;
      assert.equal(listed.affectsBranchBalance, false); assert.equal(listed.branchName, null);
    });
  });

  test("approval (USD): Available Cash −$100 only, the rate is informational (no CDF cash leaves); a settlement's stored rate still drives its branch balance", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const g = await record({ type: "general", amount: 100, currency: "USD", rate: 2500 });
      await setStatus(g.id, "draft", "submitted"); await setStatus(g.id, "submitted", "approved");
      const after = await cash();
      assert.ok(near(cashBefore.usd - after.usd, 100)); assert.ok(near(cashBefore.cdf - after.cdf, 0));
      const s = await record({ type: "settlement", amount: 100, currency: "USD", rate: 2500 });
      await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      const bal = await getBranchGoodsBalanceOnly(branchId);
      assert.ok(near(bal.balanceUsd, 100)); assert.ok(near(bal.balanceCdf, 1_000_000 + 100 * 2500), "the settlement converts at ITS stored rate");
      assert.deepEqual(await cash(), after, "the settlement moved no cash");
    });
  });

  test("repeated and simultaneous approval: exactly one wins; cash moves once, one cash-book row; unapproval restores cash exactly once; rejected/cancelled never count", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ type: "general", amount: 7_000 });
      await setStatus(e.id, "draft", "submitted");
      assert.deepEqual((await Promise.all([setStatus(e.id, "submitted", "approved"), setStatus(e.id, "submitted", "approved")])).sort(), [0, 1]);
      assert.equal(await setStatus(e.id, "submitted", "approved"), 0);
      assert.ok(near(cashBefore.cdf - (await cash()).cdf, 7_000)); assert.equal(mine(await book()).length, 1);
      assert.equal(await setStatus(e.id, "approved", "submitted"), 1); assert.equal(await setStatus(e.id, "approved", "submitted"), 0);
      assert.deepEqual(await cash(), cashBefore); assert.equal(mine(await book()).length, 0);
      const rej = await record({ type: "general", amount: 1_000 }); await setStatus(rej.id, "draft", "submitted"); await setStatus(rej.id, "submitted", "rejected");
      const can = await record({ type: "general", amount: 2_000 }); await setStatus(can.id, "draft", "cancelled");
      assert.deepEqual(await cash(), cashBefore);
    });
  });

  test("both types side by side: each affects only its own surface; company cash = the ledger's closing; the branch balance = the fold; the report labels each type", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, date, record, setStatus }) => {
      const cashBefore = await cash();
      // The report table is scoped by date, not by this fixture's own branch/category/user — so on a
      // shared database, other already-approved company expenses dated today (real records, not this
      // fixture's) are legitimately in the same window. Snapshot the total BEFORE this fixture's own
      // two records exist and assert the DELTA, the same before/after pattern used for cash above,
      // rather than an absolute total that only holds on an otherwise-empty database.
      const reportWindow = { from: date, to: new Date(date.getTime() + 86_400_000) };
      const ours = (t: Awaited<ReturnType<typeof getReportTable>>) => t.rows.filter((x) => String(x[t.columns.indexOf("Category")]).startsWith("[test] Office") && x[t.columns.indexOf("Currency")] === "CDF").reduce((a, x) => a + Number(x[t.columns.indexOf("Ending Balance")]), 0);
      const before = await getReportTable("company-expense", reportWindow);
      const totalBefore = ours(before);
      const g = await record({ type: "general", amount: 7_000 }); await setStatus(g.id, "draft", "submitted"); await setStatus(g.id, "submitted", "approved");
      const s = await record({ type: "settlement", amount: 250_000 }); await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      const after = await cash();
      assert.ok(near(cashBefore.cdf - after.cdf, 7_000), "only the general expense left cash");
      const all = await book(); assert.ok(near(all[all.length - 1].balanceCdf, after.cdf)); assert.equal(mine(all).length, 1);
      assert.ok(near((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, 1_250_000), "only the settlement moved the branch");
      const stmt = await stmtClosing(branchId);
      assert.equal(stmt.rows.length, 1); assert.equal(stmt.rows[0].reference, companyExpenseNumber(s.seq)); assert.ok(near(stmt.closingBalance, 1_250_000));
      const table = await getReportTable("company-expense", reportWindow);
      const col = (n: string) => table.columns.indexOf(n);
      // General +7,000 (adds) and the 250,000 Settlement (subtracts, the Reports' direction) each counted once in this fixture's category: 7,000 − 250,000
      assert.ok(near(ours(table) - totalBefore, 7_000 - 250_000), "the category balances count both approved expenses once each");
      assert.equal(table.rows.some((x) => x[col("Branch")] === "Head Office" && String(x[col("Category")]).startsWith("[test] Office")), true, "the General Expense is a Head Office balance row");
    });
  });

  test("historical: an old approved cash expense tagged to a branch (affectsBranchBalance false) stays a General Expense — cash outflow, no branch effect, listed under General with its branch kept", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ branchId, record, setStatus }) => {
      const cashBefore = await cash();
      const e = await record({ type: "general", amount: 3_000 });
      await prisma.companyExpense.update({ where: { id: e.id }, data: { branchId } }); // as such rows were saved before the split
      await setStatus(e.id, "draft", "submitted"); await setStatus(e.id, "submitted", "approved");
      assert.ok(near(cashBefore.cdf - (await cash()).cdf, 3_000));
      assert.deepEqual(await getBranchGoodsBalanceOnly(branchId), { balanceCdf: 1_000_000, balanceUsd: 0 });
      const listed = (await getCompanyExpenses({})).find((x) => x.id === e.id)!;
      assert.equal(listed.affectsBranchBalance, false, "listed under General Expense"); assert.ok(listed.branchName, "its branch is still recorded");
    });
  });
});

describe("source: the type is decided and enforced on the server; the UI splits the page and the form by type", () => {
  const actions = read("app/actions.ts");
  const validate = strip(actions.slice(actions.indexOf("async function validateCompanyExpenseInput"), actions.indexOf("export async function createCompanyExpense")));
  const create = strip(fnBody(actions, "createCompanyExpense")), update = strip(fnBody(actions, "updateCompanyExpense"));
  test("validation per type: settlement needs a branch (regular, accessible) and a valid rate; general gets branchId null, an optional valid rate and an optional description; affectsBranchBalance follows the type", () => {
    assert.match(validate, /if \(input\.type !== "settlement" && input\.type !== "general"\) return \{ error/);
    assert.match(validate, /if \(settlement && !input\.branchId\) return \{ error: "Select the branch this expense belongs to\." \}/);
    assert.match(validate, /if \(settlement && \(rateInput === null \|\| rateInput === 0\)\) return \{ error: "Enter the exchange rate/);
    assert.match(validate, /const rateInput = !settlement && rawRate === 0 \? null : rawRate;/);
    assert.match(validate, /affectsBranchBalance: settlement, branchId: settlement \? input\.branchId : null,/);
    assert.match(validate, /description: description \|\| category\.name,/); assert.match(validate, /EXPENSE_DESCRIPTION_MAX/);
  });
  test("create/update persist the server-decided fields; access is checked on the SERVER-decided branch (null = company-wide, admin-tier only); an existing record's type can never change", () => {
    // Access is authorized BEFORE validation runs (against the same branch validation would decide:
    // input.branchId for a settlement, null/company-wide for a general expense) — so an unauthorized
    // caller is rejected before deeper validation can reveal anything about a branch or record they
    // aren't cleared for. That is the only place the client's raw branchId is read; the actual data
    // written always goes through the server-validated v.branchId.
    assert.match(create, /const requestedBranchId = input\.type === "settlement" \? \(input\.branchId \|\| null\) : null;/);
    assert.match(create, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, requestedBranchId\)/); assert.match(create, /branchId: v\.branchId, currency/); assert.match(create, /description: v\.description, vendorName: ""/);
    assert.match(create, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, v\.branchId \?\? "company-wide"/);
    assert.doesNotMatch(create.slice(create.indexOf("const v = await validateCompanyExpenseInput")), /input\.branchId/, "once validated, only the server-decided v.branchId is trusted for data writes");
    assert.match(update, /if \(input\.type !== expenseTypeOf\(existing\)\) return \{ ok: false, error/);
    assert.match(update, /branchId: v\.branchId, currency/); assert.match(update, /exchangeRate: v\.exchangeRate, affectsBranchBalance: v\.affectsBranchBalance/);
    assert.match(create, /\(\$\{EXPENSE_TYPE_LABEL\[input\.type\]\}\)/, "the audit names the type");
  });
  test("approval/cash: unchanged — the cash ledger excludes settlements, so a general expense (false) is the only kind that reaches cash", () => {
    assert.match(read("lib/metrics.ts"), /where: \{ status: "approved", affectsBranchBalance: false, \.\.\.dateWhere/);
    const approve = strip(fnBody(actions, "approveCompanyExpense"));
    assert.match(approve, /affectsBranch \? \[\[LOCK\.BRANCH_GOODS_BALANCE, existing\.branchId!\]\] : paidBy \? \[\[LOCK\.BRANCH_GOODS_BALANCE, paidBy\]\] : \[\[LOCK\.AVAILABLE_CASH, "global"\]\]/);
  });
  test("the page: exactly two tabs (Expense Settlement | General Expense), one query split by type, a creation button per tab; no KPI cards, pagination or charts; a Manage Categories link in the header (2026-09-28, restored at the user's request); the General tab DOES carry its own company-wide-only Opening Balances button (2026-09-28)", () => {
    const page = strip(read("app/(app)/finance/expenses/page.tsx"));
    assert.match(page, /key: "settlement", label: "Expense Settlement"/); assert.match(page, /key: "general", label: "General Expense"/);
    assert.equal((page.match(/key: "/g) ?? []).length, 2, "exactly two tabs");
    assert.match(page, /const settlements = rows\.filter\(\(r\) => r\.affectsBranchBalance\);/); assert.match(page, /const generalExpenses = rows\.filter\(\(r\) => !r\.affectsBranchBalance\);/);
    assert.equal((page.match(/getCompanyExpenses\(/g) ?? []).length, 1, "one query");
    assert.match(page, /<NewExpenseForm type="settlement"/); assert.match(page, /<NewExpenseForm type="general"/);
    assert.match(page, /<ExpensesTable \{\.\.\.tableProps\} rows=\{settlements\} variant="settlement" \/>/); assert.match(page, /<ExpensesTable \{\.\.\.tableProps\} rows=\{generalExpenses\} variant="general" \/>/);
    assert.match(page, /canCreateGeneral = canCreate && access\.allBranches/);
    assert.doesNotMatch(page, /SummaryCard|kpi-grid|BranchExpensesTable|Total Expenses|Expenses Count|ExpenseSummaryPanel/);
    assert.match(page, /<Link href="\/finance\/expenses\/categories" className="btn"><Icon name="coins" className="ico" size=\{15\} \/>Manage Categories<\/Link>/);
    // 2026-09-28: the General tab's own Opening Balances button, company-wide only — filtered to
    // branchId===null rows, never touching a branch-scoped (Expense Settlement) opening balance.
    assert.match(page, /import ExpenseOpeningBalancesButton from "@\/components\/expenses\/ExpenseOpeningBalancesButton";/);
    assert.match(page, /const generalOpeningBalances = openingBalances\.filter\(\(o\) => o\.branchId === null\);/);
    assert.match(page, /<ExpenseOpeningBalancesButton\s+rows=\{generalOpeningBalances\} categories=\{categories\} branches=\{\[\]\} tz=\{tz\}/);
    assert.match(page, /title="General Expense Opening Balances" companyWideOnly/);
    // The button lives strictly inside the "general" tab's own block, never the "settlement" one —
    // sliced by tab boundary rather than a single unanchored regex (both tabs' source is on the
    // same page, so a naive whole-file match would span across them).
    const settlementBlock = page.slice(page.indexOf('key: "settlement"'), page.indexOf('key: "general"'));
    assert.doesNotMatch(settlementBlock, /ExpenseOpeningBalancesButton/, "the Expense Settlement tab never renders this button");
    assert.match(read("components/layout/Sidebar.tsx"), /href: "\/finance\/expenses"|\/finance\/expenses"/, "the one Expenses sidebar entry");
  });
  test("the table: per-variant columns, its own URL filter keys per tab, branch filter only for settlements, exports per variant, no pagination", () => {
    const t = strip(read("components/expenses/ExpensesTable.tsx"));
    assert.match(t, /\{general \? h\("Description", "description"\) : h\("Branch", "branch"\)\}/); assert.match(t, /h\("Currency", "currency"\)/);
    assert.match(t, /const GENERAL_FILTER_KEYS = \{ q: "gq", status: "gstatus"/); assert.match(t, /\{!general && <EntityFilter value=\{branch\}/);
    assert.match(t, /filename=\{general \? "general-expenses" : "expense-settlements"\}/);
    assert.doesNotMatch(t, /pageSize|Rows per page|Showing/);
  });
  test("the form: one component, `type` prop; settlement = branch + balance + Settlement Summary + required rate; general = optional description + Cash Impact, no branch, no balance, optional rate; the row actions pass the record's own type", () => {
    const f = strip(read("components/expenses/NewExpenseForm.tsx"));
    assert.match(f, /const general = type === "general";/);
    assert.match(f, /\{general \? \(\s*<div className="fg" style=\{\{ marginTop: 12 \}\}><label className="field-label" htmlFor="exp-description">Description \(optional\)<\/label>/);
    assert.match(f, /\{!general && f\.branchId && \(\s*<section className="ws-balance"/); assert.match(f, /\{!general && f\.branchId && amount > 0 && \(/); assert.match(f, /\{general && amount > 0 && \(/);
    assert.match(f, /<h4>Cash Impact<\/h4>/); assert.match(f, /Available Cash Impact \(\{currency\}\)/); assert.match(f, /None — a General Expense never affects a branch/);
    assert.match(f, /if \(!general && !f\.branchId\) return "Select the branch this expense belongs to\.";/); assert.match(f, /if \(!general && !\(rateVal > 0\)\) return "Enter the exchange rate/);
    assert.match(f, /type, date: f\.date, categoryId: f\.categoryId,\s*branchId: general \? "" : f\.branchId, currency, amount, exchangeRate: general \? \(rateVal > 0 \? rateVal : null\) : rateVal,/);
    assert.match(f, /if \(!open \|\| general \|\| !f\.branchId\) return;/, "no balance fetch for a general expense");
    assert.doesNotMatch(f, /Vendor|Head Office|Expense Scope|type="radio"/);
    assert.match(strip(read("components/expenses/ExpenseRowActions.tsx")), /type=\{row\.affectsBranchBalance \? "settlement" : "general"\}/);
  });
});
