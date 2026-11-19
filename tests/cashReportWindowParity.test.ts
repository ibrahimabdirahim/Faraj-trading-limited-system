// Cash Report / Dashboard date-window parity (2026-09-25).
//
// Production evidence: reconcile-cash-balance.ts proved RAW = getCashAtHand (Dashboard) = getCashLedger
// closing (Cash Report) over the canonical window — yet the on-screen "Faraj Cash Flow" worksheet
// showed CDF −94,417,250 / USD 577,155 against the Dashboard's −88,952,250 / 552,490. The gap is
// exactly the Opening Cash Balance (CDF 5,465,000 / USD −24,665): the worksheet opened on "the last
// 14 days", a window that no longer contained the Opening Cash Balance's effective date, and a
// windowed ledger starts at 0 and only carries the opening row when that date is inside the range.
// The fix makes the worksheet open on THE canonical cash window and label any other range as a
// custom period. These tests pin that, end to end, against the real local test database (rows are
// [test]-prefixed and removed in `finally`) plus source inspection where a browser would be needed.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCashAtHand, getAvailableCash, getCanonicalCashWindow, getCashLedger, getOpeningCashBalance, startOfToday, addDays } from "../lib/metrics";
import { getReportTable, parseReportFilters } from "../lib/reports";
import { reconcileCash } from "../scripts/reconcile-cash-balance";
import { fmtDateInput, parseBusinessDate } from "../lib/format";
import { getConfiguredTimezone, DEFAULT_TIMEZONE } from "../lib/timezone";
import { CASH_REPORT_CURRENT_LABEL, CASH_REPORT_CUSTOM_LABEL, CASH_REPORT_CUSTOM_NOTE } from "../lib/cashReportLabels";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const codeOnly = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
// The Cash Report's own totals row: [label, "", inUsd, inCdf, outUsd, outCdf, balanceUsd, balanceCdf].
const closing = (t: { totals?: (string | number)[] }) => ({ usd: Number(t.totals![6]), cdf: Number(t.totals![7]) });
// What the worksheet's Print/PDF/Excel/CSV send: its picker's own from/to strings, parsed by the
// one shared parseReportFilters (to becomes exclusive +1 day there).
const panelFilters = (from: string, to: string) => parseReportFilters(new URLSearchParams({ from, to }));
// What app/(app)/reports/page.tsx now derives for the worksheet's picker from the canonical window.
async function panelInitial() {
  const w = await getCanonicalCashWindow();
  return { from: w.from ? fmtDateInput(w.from) : "", to: fmtDateInput(addDays(w.to, -1)), window: w };
}
// The worksheet's own row source (getCashFlowChartDataAction) — its exact ledger call, minus the
// session check a test cannot satisfy: empty from = no lower bound, to made exclusive.
const panelLedger = (from: string, to: string) => getCashLedger({ from: from ? parseBusinessDate(from) : undefined, to: addDays(parseBusinessDate(to), 1) });
const lastBalance = (rows: { balanceCdf: number; balanceUsd: number }[]) => ({ cdf: rows[rows.length - 1]?.balanceCdf ?? 0, usd: rows[rows.length - 1]?.balanceUsd ?? 0 });

// =============================================================================================
describe("1. Dashboard and the Cash Report open on the SAME canonical cash window", () => {
  test("the reports page seeds the Faraj Cash Flow worksheet from getCanonicalCashWindow — no 'last 14 days', no hand-rolled window", () => {
    const page = codeOnly(read("app/(app)/reports/page.tsx"));
    assert.match(page, /const cashWindow = await getCanonicalCashWindow\(\);/);
    assert.match(page, /getCashLedger\(\{ from: cashWindow\.from \?\? undefined, to: cashWindow\.to \}\)/, "the exact ledger call getCashAtHand makes");
    assert.match(page, /const cashWindowView = describeCashWindow\(cashWindow\);/, "one shared description of the window (lib/cashWindow.ts)");
    assert.match(page, /cashFlowInitialFrom = cashWindowView\.fromInput;\s*const cashFlowInitialTo = cashWindowView\.toInput;/);
    assert.match(codeOnly(read("lib/cashWindow.ts")), /const lastDay = new Date\(window\.to\.getTime\(\) - DAY_MS\);[\s\S]*const toInput = fmtDateInput\(lastDay\);/, "exclusive end shown as the inclusive business date");
    assert.doesNotMatch(page, /addDays\(businessToday, -13\)|-13\)|14 days/);
    assert.doesNotMatch(page, /new Date\(\)\.toISOString|toISOString\(\)\.slice/);
    assert.doesNotMatch(page, /2026-09-2\d/, "no hard-coded date");
    // the Dashboard's own Available Cash is getCashAtHand (via getAvailableCash) — the same window
    const metrics = codeOnly(read("lib/metrics.ts"));
    assert.match(metrics, /export async function getCashAtHand\(\)[\s\S]*const window = await getCanonicalCashWindow\(\);\s*const ledger = await getCashLedger\(\{ from: window\.from \?\? undefined, to: window\.to \}\);/);
    assert.match(codeOnly(read("lib/dashboardOverview.ts")), /getAvailableCash\(/);
  });

  test("2/3. current Cash Report closing balance = getCashAtHand = getAvailableCash (Dashboard) = RAW, on the real database", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [dashboard, available, { from, to, window }] = await Promise.all([getCashAtHand(), getAvailableCash(), panelInitial()]);
    // the worksheet's initial rows (server render) and its Generate for the same picker values
    const initialRows = await getCashLedger({ from: window.from ?? undefined, to: window.to });
    const regenerated = await panelLedger(from, to);
    assert.deepEqual(lastBalance(initialRows), { cdf: dashboard.cdf, usd: dashboard.usd }, "worksheet on open = Dashboard");
    assert.deepEqual(lastBalance(regenerated), { cdf: dashboard.cdf, usd: dashboard.usd }, "worksheet after Generate on the same range = Dashboard");
    assert.deepEqual(regenerated, initialRows, "identical rows, not just an identical closing figure");
    assert.deepEqual({ cdf: available.cdf, usd: available.usd }, { cdf: dashboard.cdf, usd: dashboard.usd });
    // the "cash" report with NO filters (Dashboard → View Full Cash Flow) and WITH the worksheet's
    // own picker values (its Print/PDF/Excel/CSV) both close at the same figure
    const [noFilter, exported] = await Promise.all([getReportTable("cash", {}), getReportTable("cash", panelFilters(from, to))]);
    assert.deepEqual(closing(noFilter), { cdf: dashboard.cdf, usd: dashboard.usd });
    assert.deepEqual(closing(exported), { cdf: dashboard.cdf, usd: dashboard.usd });
    assert.equal(exported.rows.length, initialRows.length);
    assert.ok(exported.subtitle.startsWith(CASH_REPORT_CURRENT_LABEL), `export says which mode it is: ${exported.subtitle}`);
    assert.ok(noFilter.subtitle.startsWith(CASH_REPORT_CURRENT_LABEL));
    // RAW (independent arithmetic over the raw rows) = Dashboard = Cash Report
    const r = await reconcileCash();
    assert.deepEqual(r.mismatches, []);
    assert.deepEqual([r.raw.cdf, r.raw.usd], [dashboard.cdf, dashboard.usd]);
    assert.deepEqual([r.ledger.cdf, r.ledger.usd], [dashboard.cdf, dashboard.usd]);
  });
});

// =============================================================================================
describe("4/5/8. window edges — before the Opening Cash Balance, after today, exclusive end", () => {
  test("a pre-opening transaction is not counted again, a future one is not counted yet, 'today' counts and 'tomorrow' does not — Dashboard and worksheet agree on every one", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const window = await getCanonicalCashWindow();
    const opening = await getOpeningCashBalance();
    if (!window.from || !opening) return t.skip("needs an effective Opening Cash Balance in the test database");
    const supplier = await prisma.supplier.create({ data: { name: `[test] cash-window ${uniq()}` } });
    try {
      const base = await getCashAtHand();
      const { from, to } = await panelInitial();
      const baseRows = await panelLedger(from, to);
      const today = addDays(window.to, -1), tomorrow = window.to, beforeOpening = addDays(window.from, -7);
      const mk = (date: Date, usd: number) => prisma.supplierPayment.create({ data: { supplierId: supplier.id, date, amountUsd: usd, amountCdf: 0, status: "approved", referenceNumber: `[test] ${fmtDateInput(date)}` } });
      await mk(beforeOpening, 1_000); // already inside the opening figure
      await mk(tomorrow, 250);        // future: has not moved cash
      await mk(today, 40);            // today: counts
      const [dashboard, rows, report] = await Promise.all([getCashAtHand(), panelLedger(from, to), getReportTable("cash", panelFilters(from, to))]);
      assert.deepEqual({ cdf: dashboard.cdf, usd: dashboard.usd }, { cdf: base.cdf, usd: base.usd - 40 }, "only today's payment moved cash");
      assert.deepEqual(lastBalance(rows), { cdf: dashboard.cdf, usd: dashboard.usd }, "worksheet = Dashboard");
      assert.deepEqual(closing(report), { cdf: dashboard.cdf, usd: dashboard.usd }, "export = Dashboard");
      assert.equal(rows.length, baseRows.length + 1, "exactly one new ledger row (today's), none for the pre-opening or future rows");
      assert.equal(rows.filter((r) => r.description.includes(supplier.name)).length, 1);
      // the exclusive end: parseReportFilters makes the picker's inclusive 'to' exclusive (+1), the action does the same
      assert.equal(panelFilters(from, to).to!.getTime(), window.to.getTime());
      assert.match(codeOnly(read("app/actions.ts")), /export async function getCashFlowChartDataAction\(from: string, to: string\)[\s\S]*const fromDate = from \? parseBusinessDate\(from\) : undefined;\s*const toExclusive = addDays\(parseBusinessDate\(to\), 1\);/);
      // the reconciliation names the two out-of-window rows and still balances
      const r = await reconcileCash();
      assert.deepEqual(r.mismatches, []);
      const mine = r.outsideWindow.filter((o) => o.ref.includes(supplier.name));
      assert.equal(mine.length, 2);
      assert.ok(mine.some((o) => o.why.includes("before the Opening Cash Balance")) && mine.some((o) => o.why.includes("future")));
      // ...and a CUSTOM range that deliberately reaches back before the opening DOES list the
      // pre-opening row (it is a transaction listing for that period), clearly labelled as custom
      const custom = await getReportTable("cash", panelFilters(fmtDateInput(addDays(beforeOpening, -1)), fmtDateInput(addDays(window.from, -1))));
      assert.ok(custom.rows.some((row) => String(row[1]).includes(supplier.name)));
      assert.ok(custom.subtitle.startsWith(CASH_REPORT_CUSTOM_LABEL) && custom.subtitle.includes(CASH_REPORT_CUSTOM_NOTE), custom.subtitle);
      assert.ok(!custom.rows.some((row) => String(row[1]) === "Opening Cash Balance"), "the opening row belongs only to a range containing its date");
    } finally {
      await prisma.supplierPayment.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});

// =============================================================================================
describe("6. custom / historical ranges still work and are labelled as such", () => {
  test("a custom range returns exactly that range's rows, its closing figure is that period's own, and the document says 'Custom period'", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const { window } = await panelInitial();
    const to = addDays(window.to, -3), from = addDays(to, -2); // a 3-day slice ending 3 days ago
    const fromS = fmtDateInput(from), toS = fmtDateInput(to);
    const [rows, report] = await Promise.all([panelLedger(fromS, toS), getReportTable("cash", panelFilters(fromS, toS))]);
    for (const r of rows) assert.ok(r.date >= from && r.date < addDays(to, 1), `row ${fmtDateInput(r.date)} inside ${fromS}..${toS}`);
    assert.equal(report.rows.length, rows.length);
    assert.deepEqual(closing(report), lastBalance(rows));
    assert.ok(report.subtitle.startsWith(CASH_REPORT_CUSTOM_LABEL), report.subtitle);
    assert.ok(report.subtitle.includes(CASH_REPORT_CUSTOM_NOTE));
    assert.ok(!report.subtitle.includes(CASH_REPORT_CURRENT_LABEL));
    // 2026-10-29: a period OPENS with everything before its start — the "Opening Balance (Balance Brought Forward)" row — so closing = opening + the period's net
    const net = rows.reduce((a, r) => ({ cdf: a.cdf + r.inCdf - r.outCdf, usd: a.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });
    const carry = rows[0]?.description === "Opening Balance (Balance Brought Forward)" ? { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd } : { cdf: 0, usd: 0 };
    assert.deepEqual(lastBalance(rows), { cdf: carry.cdf + net.cdf, usd: carry.usd + net.usd });
  });
  test("a branch- or supplier-scoped cash book keeps its own (non-canonical) default and label", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await prisma.branch.findFirst({ where: { type: "branch", active: true }, select: { id: true } });
    if (!branch) return t.skip("no branch");
    const scoped = await getReportTable("cash", { branchId: branch.id });
    assert.ok(!scoped.subtitle.startsWith(CASH_REPORT_CURRENT_LABEL), scoped.subtitle);
  });
});

// =============================================================================================
describe("7. business timezone", () => {
  test("Africa/Lubumbashi is the default, the window's end is tomorrow's business date in the configured zone, and the worksheet never reads the browser's clock", async (t) => {
    assert.equal(DEFAULT_TIMEZONE, "Africa/Lubumbashi");
    const panel = codeOnly(read("components/reports/CashFlowPanel.tsx"));
    assert.doesNotMatch(panel, /new Date\(|toISOString|todayInZone|localDateOffset|Date\.now/, "the worksheet's default window comes from the server (canonical), never from the browser");
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tz = await getConfiguredTimezone();
    const window = await getCanonicalCashWindow();
    assert.equal(window.to.getTime(), addDays(startOfToday(tz), 1).getTime());
    const { to } = await panelInitial();
    assert.equal(to, fmtDateInput(startOfToday(tz)), "the picker's To is today's business date");
  });
});

// =============================================================================================
describe("9. Dashboard → Cash Report navigation never changes the date", () => {
  test("every Dashboard link to the Cash Report carries no from/to and auto-generates with the empty filter set → cashTable's canonical default", () => {
    for (const f of ["lib/financialPosition.ts", "components/dashboard/DashboardCashFlowPanel.tsx"]) { // the Financial Position panel's links live in lib/financialPosition.ts since the USD-only rebuild (2026-11-17)
      const src = codeOnly(read(f));
      const links = [...src.matchAll(/(?:href[=:]|cash:)\s*"([^"]*slug=cash[^"]*)"/g)].map((m) => m[1]);
      assert.ok(links.length > 0, `${f} links to the cash report`);
      for (const l of links) { assert.equal(l, "/reports/operations?slug=cash&auto=1"); assert.doesNotMatch(l, /[?&](from|to)=/); }
    }
    const ws = codeOnly(read("components/reports/ReportWorkspaceClient.tsx"));
    assert.match(ws, /useState<ReportFilterState>\(\{ \.\.\.EMPTY_FILTERS, from: initialFrom \?\? "", to: initialTo \?\? "" \}\)/);
    assert.match(ws, /if \(!autoGenerate \|\| autoFired\.current\) return;\s*autoFired\.current = true;\s*handleGenerate\(/);
    assert.match(codeOnly(read("components/reports/ReportToolbar.tsx")), /EMPTY_FILTERS: ReportFilterState = \{ from: "", to: ""/);
    // the reports page's own General Report period (?from&to) is NOT applied to the cash worksheet
    const page = codeOnly(read("app/(app)/reports/page.tsx"));
    assert.doesNotMatch(page, /getCashLedger\(\{[^}]*range/);
  });
});

// =============================================================================================
describe("10/11/12. Print, PDF, Excel, CSV use the range on screen", () => {
  test("all four buttons send the generated range (not an edited-but-not-generated picker), through the one shared parseReportFilters", () => {
    const panel = codeOnly(read("components/reports/CashFlowPanel.tsx"));
    assert.match(panel, /const filters: ReportFilterState = \{ \.\.\.EMPTY_FILTERS, from: shown\.from, to: shown\.to \};/);
    assert.match(panel, /setShown\(\{ from: f, to: t \}\);/, "the shown range only changes when rows are actually generated for it");
    assert.match(panel, /printReportUrl\("cash", \{ filters \}\)/);
    for (const kind of ["pdf", "excel", "csv"]) assert.match(panel, new RegExp(`downloadReport\\(\\{ slug: "cash", kind: "${kind}", filters,`));
    assert.equal((panel.match(/downloadReport\(/g) ?? []).length, 3);
    const reports = codeOnly(read("lib/reports.ts"));
    assert.match(reports, /to: toStr \? addDays\(parseBusinessDate\(toStr\), 1\) : undefined/, "the exported 'to' is exclusive, like the action");
    // the mode label is decided the same way on screen and on the document
    assert.match(panel, /const isCurrent = shown\.from === initialFrom && shown\.to === initialTo;/);
    assert.match(reports, /const isCanonical = !filters\.branchId && !filters\.supplierId && sameDay\(to, window\.to\) && sameDay\(from, window\.from\);/);
    assert.match(panel, /CASH_REPORT_CURRENT_LABEL/); assert.match(panel, /CASH_REPORT_CUSTOM_LABEL/); assert.match(panel, /CASH_REPORT_CUSTOM_NOTE/);
    assert.match(reports, /CASH_REPORT_CURRENT_LABEL\} — Cash Window/);
    assert.match(panel, /\{CASH_POSITION_LABEL\} <b>\{currentLabel\}<\/b>/);
    assert.match(panel, /isCurrent \? "Cash at Hand" :/, "a custom period's footer is never called Cash at Hand");
    assert.match(panel, /resetToCurrent/, "one click back to the canonical window");
  });
});

// =============================================================================================
describe("13/14. no cash transaction is duplicated, deleted or modified", () => {
  test("ledger rows over the canonical window = one row per in-window raw transaction (+ the opening row); generating reports writes nothing", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const snapshot = async () => ({
      reports: await prisma.dailyReport.aggregate({ _count: { _all: true }, _sum: { cashCdf: true, cashUsd: true } }),
      supplierPayments: await prisma.supplierPayment.aggregate({ _count: { _all: true }, _sum: { amountCdf: true, amountUsd: true } }),
      branchPayments: await prisma.branchPayment.aggregate({ _count: { _all: true }, _sum: { amountCdf: true, amountUsd: true } }),
      companyExpenses: await prisma.companyExpense.aggregate({ _count: { _all: true }, _sum: { amount: true } }),
      conversions: await prisma.currencyConversion.count(),
      declarerPayments: await prisma.declarerPayment.count(),
      customerPayments: await prisma.customerPayment.count(),
      transportPayments: await prisma.transportPayment.count(),
      cashGiven: await prisma.branchCashGiven.count(),
      opening: await getOpeningCashBalance(),
    });
    const before = await snapshot();
    const { from, to } = await panelInitial();
    const [rows, r] = await Promise.all([panelLedger(from, to), reconcileCash()]);
    await Promise.all([getReportTable("cash", {}), getReportTable("cash", panelFilters(from, to)), getCashAtHand()]);
    assert.deepEqual(await snapshot(), before, "read-only everywhere");
    const rawRows = Object.values(r.byType).reduce((a, tpe) => a + tpe.rows, 0) + (r.opening.counted ? 1 : 0);
    assert.equal(rows.length, rawRows, "one ledger row per counted raw transaction, none twice");
    assert.equal(rows.filter((x) => x.type === "Opening Balance").length, r.opening.counted ? 1 : 0, "the opening balance appears exactly once");
    for (const f of ["app/(app)/reports/page.tsx", "components/reports/CashFlowPanel.tsx", "lib/cashReportLabels.ts"]) {
      assert.doesNotMatch(codeOnly(read(f)), /prisma\.\w+\.(create|update|delete|upsert)/);
    }
    assert.doesNotMatch(codeOnly(read("components/reports/CashFlowPanel.tsx")), /Math\.abs\([^)]*balance[^)]*\)\s*[-+]|balanceCdf\s*[-+]=|balanceUsd\s*[-+]=/, "no re-derived balances");
  });
});
