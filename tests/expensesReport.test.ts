// 2026-10-02 "Add a complete Expenses Report" — /finance/expenses/report.
// One list (getCompanyExpenses, the Expenses page's own loader) → summary cards + table + exports.
// Pinned: the filters, the per-type / per-currency separation (never a blended total), branch
// scoping on the server, the permission gates, and that generating the report reads nothing from
// and changes nothing in the cash / balance readers.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { summarizeExpenseReport, getExpenseReportRows, sumByCurrency, expenseTypeOf, type ExpenseReportFilters } from "../lib/expensesReport";
import type { CompanyExpenseListRow } from "../lib/expenses";
import { getBranchGoodsBalanceOnly, getAvailableCash, getCashLedger } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { parseBusinessDate } from "../lib/businessDate";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const row = (o: Partial<CompanyExpenseListRow>): CompanyExpenseListRow => ({
  id: "x", seq: 1, date: "2026-09-01", categoryName: "Rent", description: "", vendorName: "", branchId: null, branchName: null, currency: "CDF", amount: 0,
  paymentMethod: "Cash", status: "approved", createdByName: "u", affectsBranchBalance: false, exchangeRate: null, notes: "", ...o,
});

describe("1. summary (pure) — per type, per currency, approved vs recorded; nothing blended", () => {
  test("approved settlement / approved general / recorded, each split CDF | USD; pending, rejected, cancelled and draft count only as recorded", () => {
    const rows = [
      row({ affectsBranchBalance: true, currency: "CDF", amount: 100_000, status: "approved" }),
      row({ affectsBranchBalance: true, currency: "USD", amount: 40, status: "approved" }),
      row({ affectsBranchBalance: true, currency: "CDF", amount: 5_000, status: "submitted" }),
      row({ affectsBranchBalance: false, currency: "CDF", amount: 20_000, status: "approved" }),
      row({ affectsBranchBalance: false, currency: "USD", amount: 15, status: "approved" }),
      row({ affectsBranchBalance: false, currency: "USD", amount: 99, status: "rejected" }),
      row({ affectsBranchBalance: false, currency: "CDF", amount: 1_000, status: "cancelled" }),
      row({ affectsBranchBalance: false, currency: "CDF", amount: 700, status: "draft" }),
    ];
    const s = summarizeExpenseReport(rows);
    assert.deepEqual(s.settlementApproved, { cdf: 100_000, usd: 40, count: 2 });
    assert.deepEqual(s.generalApproved, { cdf: 20_000, usd: 15, count: 2 });
    assert.deepEqual(s.recorded, { cdf: 126_700, usd: 154, count: 8 });
    assert.equal(s.recordedCdfCount, 5); assert.equal(s.recordedUsdCount, 3);
    assert.equal(expenseTypeOf(rows[0]), "settlement"); assert.equal(expenseTypeOf(rows[3]), "general");
    assert.deepEqual(sumByCurrency([]), { cdf: 0, usd: 0, count: 0 });
  });
  test("no exchange rate anywhere in the report reader or view — CDF and USD never meet", () => {
    for (const f of ["lib/expensesReport.ts", "components/expenses/ExpensesReportView.tsx", "app/(app)/finance/expenses/report/page.tsx"]) {
      const src = code(f);
      assert.doesNotMatch(src, /getCurrentExchangeRate|convertOneWay|applyCurrencySettlement|\* *(exchange)?rate\b|\/ *(exchange)?rate\b|\.cdf \+ [^\n]*\.usd\b|\.usd \+ [^\n]*\.cdf\b/i, `${f}: no conversion`);
      assert.doesNotMatch(src, /lib\/metrics|getCashLedger|getAvailableCash|getBranchGoodsBalance|statementBuilders|prisma\.companyExpense\.(create|update|delete)/, `${f}: reads no financial reader, writes nothing`);
    }
    assert.match(code("components/expenses/ExpensesReportView.tsx"), /no exchange rate is applied/);
  });
});

describe("2. page — filters, period, permissions, exports (source)", () => {
  const page = code("app/(app)/finance/expenses/report/page.tsx");
  test("every filter is a URL parameter of a GET form: From/To, Expense Type (all/settlement/general), Branch, Category, Currency, Status, search; the period is shown", () => {
    assert.match(page, /<form method="get" className="card exr-filters no-print"/);
    for (const n of ['name="from"', 'name="to"', 'name="type"', 'name="branchId"', 'name="categoryId"', 'name="currency"', 'name="status"', 'name="q"']) assert.ok(page.includes(n), n);
    assert.match(page, /<option value="all">All Expenses<\/option><option value="settlement">Expense Settlement<\/option><option value="general">General Expense<\/option>/);
    assert.match(page, /const periodLabel = `\$\{fmtDate\(filters\.from\)\} – \$\{fmtDate\(filters\.to\)\}`;/);
    assert.match(page, /subtitle=\{`View and analyse Expense Settlement and General Expense records · \$\{periodLabel\}`\}/);
    assert.match(page, /isValidBusinessDate\(sp\.from\)/); assert.match(page, /EXPENSE_REPORT_STATUSES as readonly string\[\]\)\.includes\(sp\.status/, "status whitelisted");
  });
  test("server-side authorization: expense-management:view to open, :export for the toolbar, branch access bounds the query and the branch picker", () => {
    assert.match(page, /checkPageAccess\("expense-management", "view"\)/); assert.match(page, /if \(!allowed\) return <AccessDenied/);
    assert.match(page, /hasPermission\(user\.id, "expense-management", "export"\)/);
    assert.match(page, /getExpenseReportRows\(filters, access\.allBranches \? undefined : access\.branchIds\)/);
    assert.match(page, /prisma\.branch\.findMany\(\{ where: \{ type: "branch", \.\.\.branchIdWhere\(access\) \}/);
    const view = code("components/expenses/ExpensesReportView.tsx");
    assert.match(view, /\{canExport && rows\.length > 0 && <div[^>]*><ExportToolbar filename=\{`expenses-report-\$\{filters\.from\}-\$\{filters\.to\}`\} title="Expenses Report" columns=\{columns\} rows=\{exportRows\}/, "CSV / Excel / PDF / Print over the rows on screen");
    assert.doesNotMatch(view, /formats=/, "all four formats");
    assert.match(read("app/api/export/route.ts"), /getCurrentUser\(/, "the export route is session-gated");
  });
  test("the report is reached from the Expenses page header; the table lists Reference, Date, Type, Category, Branch, Description, Amount, Currency, Status, Recorded By; exports add Vendor, Rate, Method, Notes", () => {
    assert.match(code("app/(app)/finance/expenses/page.tsx"), /<Link href="\/finance\/expenses\/report" className="btn btn-primary">.*Expenses Report/);
    const view = code("components/expenses/ExpensesReportView.tsx");
    assert.match(view, /<th>Reference<\/th><th>Date<\/th><th>Expense Type<\/th><th>Category<\/th><th>Branch<\/th><th>Description<\/th><th className="num">Amount<\/th><th>Currency<\/th><th>Status<\/th><th>Recorded By<\/th>/);
    assert.match(view, /const columns = \["Reference", "Date", "Expense Type", "Category", "Branch", "Description", "Vendor", "Amount", "Currency", "Exchange Rate", "Payment Method", "Status", "Recorded By", "Notes"\];/);
    for (const label of ["Total Expense Settlement", "Total General Expense", "Total Recorded Expenses", "Total CDF Amount", "Total USD Amount"]) assert.match(view, new RegExp(`label="${label}"`), label);
    assert.match(view, /Approved only · increases the branch&apos;s outstanding balance, no cash effect/);
    assert.match(view, /Approved only · deducted from Available Cash, shown in Cash Flow/);
  });
});

// ---- real database ------------------------------------------------------------------------------
let dbAvailable = false, skipReason = "database not reachable";
const tag = `[test] exr ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let fx: { a: string; b: string; cat: string; cat2: string; ids: string[] } | null = null;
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
  fx = { a: a.id, b: b.id, cat: cat.id, cat2: cat2.id, ids: rows.map((r) => r.id) };
});
after(async () => {
  if (fx) {
    await prisma.companyExpense.deleteMany({ where: { id: { in: fx.ids } } });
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
    const s = summarizeExpenseReport(all);
    assert.deepEqual(s.settlementApproved, { cdf: 100_000, usd: 40, count: 2 }); assert.deepEqual(s.generalApproved, { cdf: 20_000, usd: 0, count: 1 });
    assert.deepEqual(s.recorded, { cdf: 125_000, usd: 139, count: 5 });
  });
  test("a branch-restricted caller sees only their branches — never Head Office rows — and a foreign branchId in the URL does not widen that", async (t) => {
    if (!dbAvailable || !fx) return t.skip(skipReason);
    const onlyA = await mine({}, [fx.a]);
    assert.deepEqual(onlyA.map((r) => r.branchId), [fx.a, fx.a]);
    assert.deepEqual((await mine({ branchId: fx.b }, [fx.a])).map((r) => r.branchId), [fx.a, fx.a], "the foreign subject branch is ignored");
    assert.deepEqual((await mine({ branchId: fx.b }, [fx.a, fx.b])).map((r) => r.branchId), [fx.b], "an authorized subject branch narrows");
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
    }, (k, v) => (/generatedAt/i.test(k) ? undefined : v));
    const before = await snap();
    for (const f of [{}, { type: "settlement" }, { type: "general" }, { status: "approved" }, { currency: "USD" }] as Partial<ExpenseReportFilters>[]) { const rows = await mine(f); summarizeExpenseReport(rows); }
    assert.equal(await snap(), before);
    // The rules the cards restate, proven on the readers themselves: the approved settlement is in
    // the branch balance (not cash); the approved general expense is a cash-ledger outflow.
    const bal = await getBranchGoodsBalanceOnly(fx.a);
    assert.ok(bal.balanceCdf >= 100_000, "approved settlement increased branch A's outstanding balance");
    const ledger = (await getCashLedger({ from: parseBusinessDate("2026-09-01"), to: parseBusinessDate("2026-10-01") })).filter((r) => r.type === "Company Expense");
    assert.equal(ledger.some((r) => r.outCdf === 100_000 && /Fuel/.test(JSON.stringify(r))), false, "the settlement is NOT in the cash ledger");
    assert.ok(ledger.some((r) => r.outCdf === 20_000 && new RegExp(tag.replace(/[[\]]/g, "\\$&")).test(JSON.stringify(r))), "the approved general expense IS in the cash ledger");
  });
});
