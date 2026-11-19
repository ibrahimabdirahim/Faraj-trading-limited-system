// Dashboard Available Cash ⇄ Cash Flow date-window parity — the permanent invariant
// (2026-09-25 "Enforce Dashboard Available Cash / Cash Flow date parity").
//
// Whenever two screens claim to show the CURRENT cash position they must resolve the same
// canonical window (getCanonicalCashWindow) and read the same canonical ledger (getCashLedger →
// getCashAtHand), so CDF and USD match exactly — never by copying one screen's value into the
// other. Custom periods stay independent and are labelled as such. Section A runs the invariant
// on the real local test database ([test]-prefixed rows, removed in `finally`); section B pins,
// by source, the screens a test cannot render; section C is the permanent regression for the
// September 2026 bug (opening 10 Sep, today 24 Sep, worksheet defaulted to 11 Sep → 24 Sep).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCashAtHand, getAvailableCash, getCanonicalCashWindow, getCashLedger, getOpeningCashBalance, startOfToday, addDays } from "../lib/metrics";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { getManagementSummary } from "../lib/managementSummary";
import { getReportTable, parseReportFilters } from "../lib/reports";
import { describeCashWindow, CASH_POSITION_LABEL } from "../lib/cashWindow";
import { CASH_REPORT_CURRENT_LABEL, CASH_REPORT_CUSTOM_LABEL } from "../lib/cashReportLabels";
import { fmtDateInput, fmtDate, parseBusinessDate } from "../lib/format";
import { getConfiguredTimezone, DEFAULT_TIMEZONE } from "../lib/timezone";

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
type Pair = { cdf: number; usd: number };
const closingOf = (rows: { balanceCdf: number; balanceUsd: number }[]): Pair => ({ cdf: rows[rows.length - 1]?.balanceCdf ?? 0, usd: rows[rows.length - 1]?.balanceUsd ?? 0 });
const reportClosing = (t: { totals?: (string | number)[] }): Pair => ({ cdf: Number(t.totals![7]), usd: Number(t.totals![6]) });

// ---- The two screens' window resolution, exactly as their pages do it -----------------------
// Dashboard: app/(app)/dashboard/page.tsx → describeCashWindow(await getCanonicalCashWindow()).
async function resolveDashboardCashWindow() { return describeCashWindow(await getCanonicalCashWindow()); }
// Cash Flow: app/(app)/reports/page.tsx → the same call; the worksheet's Generate then sends the
// picker strings to getCashFlowChartDataAction (empty from = no lower bound, to exclusive +1).
async function resolveCashFlowCashWindow() { return describeCashWindow(await getCanonicalCashWindow()); }
const cashFlowLedger = (fromInput: string, toInput: string) => getCashLedger({ from: fromInput ? parseBusinessDate(fromInput) : undefined, to: addDays(parseBusinessDate(toInput), 1) });
const cashFlowExport = (fromInput: string, toInput: string) => getReportTable("cash", parseReportFilters(new URLSearchParams({ from: fromInput, to: toInput })));

// =============================================================================================
describe("A. the invariant on the real database", () => {
  test("1. Dashboard current cash window === Cash Flow current cash window (bounds, picker strings and label)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [d, c] = await Promise.all([resolveDashboardCashWindow(), resolveCashFlowCashWindow()]);
    assert.deepEqual(d, c);
    const w = await getCanonicalCashWindow();
    assert.equal(c.toInput, fmtDateInput(addDays(w.to, -1)));
    assert.equal(c.fromInput, w.from ? fmtDateInput(w.from) : "");
    assert.equal(c.label, w.from ? `${fmtDate(c.fromInput)} – ${fmtDate(c.toInput)}` : `through ${fmtDate(c.toInput)}`);
  });

  test("2/3/4/5. Dashboard CDF & USD === Cash Flow CDF & USD === getCashAtHand === getCashLedger(canonical).closing — every current-cash consumer", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [atHand, available, overview, summary, window] = await Promise.all([getCashAtHand(), getAvailableCash(), getDashboardOverview(), getManagementSummary(), resolveCashFlowCashWindow()]);
    const canonical: Pair = { cdf: atHand.cdf, usd: atHand.usd };
    const ledger = await getCashLedger({ from: atHand.window.from ?? undefined, to: atHand.window.to });
    const worksheet = await cashFlowLedger(window.fromInput, window.toInput);
    const [exported, viewFull] = await Promise.all([cashFlowExport(window.fromInput, window.toInput), getReportTable("cash", {})]);
    // Dashboard Available Cash card (getAvailableCash), Financial Position "Cash" (getDashboardOverview),
    // General Report "Cash" (getManagementSummary)
    assert.deepEqual({ cdf: available.cdf, usd: available.usd }, canonical, "Dashboard Available Cash");
    assert.deepEqual(overview.cash, canonical, "Financial Position → Cash");
    assert.deepEqual(summary.cash, canonical, "General Report → Cash");
    // Cash Flow worksheet on open, after Generate, its exports, and the Dashboard's View Full Cash Flow
    assert.deepEqual(closingOf(ledger), canonical, "getCashLedger(canonical).closing");
    assert.deepEqual(closingOf(worksheet), canonical, "Cash Flow worksheet closing");
    assert.deepEqual(reportClosing(exported), canonical, "Cash Flow Print/PDF/Excel/CSV closing");
    assert.deepEqual(reportClosing(viewFull), canonical, "Dashboard → View Full Cash Flow closing");
    assert.equal(canonical.cdf === canonical.cdf && Object.is(canonical.cdf, closingOf(worksheet).cdf), true, "exact equality, no tolerance");
    assert.ok(exported.subtitle.startsWith(CASH_REPORT_CURRENT_LABEL) && viewFull.subtitle.startsWith(CASH_REPORT_CURRENT_LABEL));
  });

  test("6/7/8/9. Opening Cash Balance exactly once; pre-opening not re-counted; future excluded; exclusive upper bound — identically on both screens", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const window = await getCanonicalCashWindow();
    const opening = await getOpeningCashBalance();
    if (!window.from || !opening) return t.skip("needs an effective Opening Cash Balance in the test database");
    const supplier = await prisma.supplier.create({ data: { name: `[test] parity ${uniq()}` } });
    try {
      const view = await resolveCashFlowCashWindow();
      const base = await getCashAtHand();
      const baseRows = await cashFlowLedger(view.fromInput, view.toInput);
      assert.equal(baseRows.filter((r) => r.type === "Opening Balance").length, 1, "the opening row appears exactly once");
      assert.equal(baseRows[0].type, "Opening Balance", "and it is the first row the running balance starts from");
      assert.equal(baseRows[0].inCdf, opening.amountCdf); assert.equal(baseRows[0].inUsd, opening.amountUsd);
      const mk = (date: Date, usd: number) => prisma.supplierPayment.create({ data: { supplierId: supplier.id, date, amountUsd: usd, amountCdf: 0, status: "approved", referenceNumber: `[test] ${fmtDateInput(date)}` } });
      await mk(addDays(window.from, -10), 1_000); // before the opening: already inside the opening figure
      await mk(window.to, 250);                    // tomorrow (the exclusive bound itself): not yet
      await mk(addDays(window.to, 40), 75);        // further future: not yet
      await mk(addDays(window.to, -1), 40);        // today: counts
      const [dash, rows, exported] = await Promise.all([getAvailableCash(), cashFlowLedger(view.fromInput, view.toInput), cashFlowExport(view.fromInput, view.toInput)]);
      assert.deepEqual({ cdf: dash.cdf, usd: dash.usd }, { cdf: base.cdf, usd: base.usd - 40 }, "Dashboard moved by today's payment only");
      assert.deepEqual(closingOf(rows), { cdf: dash.cdf, usd: dash.usd }, "Cash Flow moved identically");
      assert.deepEqual(reportClosing(exported), { cdf: dash.cdf, usd: dash.usd }, "export moved identically");
      assert.equal(rows.length, baseRows.length + 1);
      assert.equal(rows.filter((r) => r.type === "Opening Balance").length, 1, "still exactly one opening row");
    } finally {
      await prisma.supplierPayment.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("10. Africa/Lubumbashi business date: the window ends at tomorrow's business date in the configured zone; both screens show today's business date", async (t) => {
    assert.equal(DEFAULT_TIMEZONE, "Africa/Lubumbashi");
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tz = await getConfiguredTimezone();
    const window = await getCanonicalCashWindow();
    assert.equal(window.to.getTime(), addDays(startOfToday(tz), 1).getTime());
    const [d, c] = await Promise.all([resolveDashboardCashWindow(), resolveCashFlowCashWindow()]);
    assert.equal(d.toInput, fmtDateInput(startOfToday(tz))); assert.equal(c.toInput, d.toInput);
  });

  test("11. a custom Cash Flow period stays independent: its own rows, its own closing, labelled 'Custom period', Dashboard untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const window = await getCanonicalCashWindow();
    const to = addDays(window.to, -4), from = addDays(to, -2);
    const fromS = fmtDateInput(from), toS = fmtDateInput(to);
    const [before, rows, exported] = await Promise.all([getCashAtHand(), cashFlowLedger(fromS, toS), cashFlowExport(fromS, toS)]);
    for (const r of rows) assert.ok(r.date >= from && r.date < addDays(to, 1));
    assert.deepEqual(reportClosing(exported), closingOf(rows));
    assert.ok(exported.subtitle.startsWith(CASH_REPORT_CUSTOM_LABEL), exported.subtitle);
    const after = await getCashAtHand();
    assert.deepEqual({ cdf: after.cdf, usd: after.usd }, { cdf: before.cdf, usd: before.usd }, "viewing a custom period changes nothing");
  });

  test("14. no database mutation: resolving every current-cash screen and export is read-only", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const snapshot = async () => ({
      reports: await prisma.dailyReport.aggregate({ _count: { _all: true }, _sum: { cashCdf: true, cashUsd: true } }),
      supplierPayments: await prisma.supplierPayment.aggregate({ _count: { _all: true }, _sum: { amountCdf: true, amountUsd: true } }),
      branchPayments: await prisma.branchPayment.count(), companyExpenses: await prisma.companyExpense.count(),
      conversions: await prisma.currencyConversion.count(), declarerPayments: await prisma.declarerPayment.count(),
      customerPayments: await prisma.customerPayment.count(), transportPayments: await prisma.transportPayment.count(),
      cashGiven: await prisma.branchCashGiven.count(), opening: await getOpeningCashBalance(),
    });
    const before = await snapshot();
    const view = await resolveCashFlowCashWindow();
    await Promise.all([getCashAtHand(), getAvailableCash(), getDashboardOverview(), getManagementSummary(), cashFlowLedger(view.fromInput, view.toInput), cashFlowExport(view.fromInput, view.toInput), getReportTable("cash", {})]);
    assert.deepEqual(await snapshot(), before);
    for (const f of ["lib/cashWindow.ts", "lib/cashReportLabels.ts", "app/(app)/dashboard/page.tsx", "app/(app)/reports/page.tsx", "components/dashboard/DashboardCashFlowPanel.tsx", "components/reports/CashFlowPanel.tsx"]) {
      assert.doesNotMatch(codeOnly(read(f)), /prisma\.\w+\.(create|update|delete|upsert|createMany|updateMany|deleteMany)|\$executeRaw/);
    }
  });
});

// =============================================================================================
describe("B. every current-cash screen resolves the same window and the same source (by source)", () => {
  test("Dashboard: Available Cash card, Financial Position, Cash Flow panel — canonical window, one shared label, no rolling default", () => {
    const page = codeOnly(read("app/(app)/dashboard/page.tsx"));
    assert.match(page, /const cashWindow = describeCashWindow\(await getCanonicalCashWindow\(\)\);/);
    assert.match(page, /cashWindowLabel=\{cashWindow\.label\}/);
    assert.match(page, /<DashboardCashFlowPanel tz=\{tz\} currentFrom=\{cashWindow\.fromInput\} currentTo=\{cashWindow\.toInput\} currentLabel=\{cashWindow\.label\} \/>/);
    assert.match(page, /getAvailableCash\(overallCash\)/, "the card's figure is the canonical calculation");
    const section = codeOnly(read("components/dashboard/DashboardFilteredSection.tsx"));
    assert.match(section, /caption=\{availableCash\.cdf === null \? undefined : `\$\{CASH_POSITION_LABEL\} \$\{cashWindowLabel\}`\}/);
    assert.match(codeOnly(read("components/dashboard/DualCurrencyStat.tsx")), /\{caption && <div className="kpi-second"><span className="sm">\{caption\}<\/span><\/div>\}/);
    const panel = codeOnly(read("components/dashboard/DashboardCashFlowPanel.tsx"));
    assert.match(panel, /useState<Window>\("current"\)/, "Current (canonical) is the default, not 7 days");
    assert.match(panel, /win === "current" \? currentFrom : /); assert.match(panel, /win === "current" \? currentTo : todayInZone\(tz\)/);
    assert.match(panel, /isCurrent \? CASH_POSITION_LABEL : "Period Closing \(not Available Cash\)"/);
    assert.doesNotMatch(panel, /"Running Balance"/, "a rolling period's closing figure is never presented as a running cash balance");
    // 2026-11-17: the Financial Position (USD) cash row is the General Report's historical valuation of the same canonical ledger (getCashHistorical), built in lib/financialPosition.ts
    assert.match(codeOnly(read("lib/dashboardOverview.ts")), /cash: \{ usd: cashHist\.generalReportUsd/); assert.match(codeOnly(read("components/dashboard/FinancialPositionPanel.tsx")), /overview\.financialPosition/);
    assert.match(codeOnly(read("lib/dashboardOverview.ts")), /getAvailableCash\(overallCash\)/);
  });
  test("Cash Flow worksheet, Finance page and the General Report share the same window/label and the same source", () => {
    const reports = codeOnly(read("app/(app)/reports/page.tsx"));
    assert.match(reports, /const cashWindow = await getCanonicalCashWindow\(\);/);
    assert.match(reports, /const cashWindowView = describeCashWindow\(cashWindow\);/);
    assert.match(reports, /cashFlowCurrentLabel=\{cashWindowView\.label\}/);
    const worksheet = codeOnly(read("components/reports/CashFlowPanel.tsx"));
    assert.match(worksheet, /\{CASH_POSITION_LABEL\} <b>\{currentLabel\}<\/b>/, "the worksheet prints the Dashboard's exact label");
    const finance = codeOnly(read("app/(app)/finance/page.tsx"));
    assert.match(finance, /describeCashWindow\(await getCanonicalCashWindow\(\)\)/);
    assert.match(finance, /\{CASH_POSITION_LABEL\} \{cashWindow\.label\}/);
    assert.match(finance, /getAvailableCash\(overallCash\)/);
    assert.match(codeOnly(read("lib/managementSummary.ts")), /getAvailableCash\(overallCash\)/, "General Report cash = canonical");
    // one label constant, one description function — no screen formats its own window
    for (const f of ["app/(app)/dashboard/page.tsx", "app/(app)/reports/page.tsx", "app/(app)/finance/page.tsx"]) {
      assert.doesNotMatch(codeOnly(read(f)), /fmtDateInput\(addDays\(cashWindow|fmtDate\(cashWindow\.from/, `${f} must not hand-format the window`);
    }
  });
  test("12. Dashboard → Cash Flow navigation opens the canonical current mode (no dates in the link, empty filters auto-generate)", () => {
    for (const f of ["lib/financialPosition.ts", "components/dashboard/DashboardCashFlowPanel.tsx", "components/reports/ManagementDashboard.tsx"]) {
      const links = [...codeOnly(read(f)).matchAll(/"(\/reports\/operations\?slug=cash[^"]*)"/g)].map((m) => m[1]);
      assert.ok(links.length > 0, f);
      for (const l of links) assert.equal(l, "/reports/operations?slug=cash&auto=1");
    }
    const ws = codeOnly(read("components/reports/ReportWorkspaceClient.tsx"));
    assert.match(ws, /useState<ReportFilterState>\(\{ \.\.\.EMPTY_FILTERS, from: initialFrom \?\? "", to: initialTo \?\? "" \}\)/);
    assert.match(ws, /if \(!autoGenerate \|\| autoFired\.current\) return;\s*autoFired\.current = true;\s*handleGenerate\(/);
    const cashTable = codeOnly(read("lib/reports.ts"));
    assert.match(cashTable, /if \(defaulted && !filters\.branchId && !filters\.supplierId\) \{[\s\S]{0,400}from = window\.from \?\? undefined;\s*to = window\.to;/, "no filters → the canonical window");
  });
  test("13. exports use the resolved range: the worksheet sends its generated from/to to Print/PDF/Excel/CSV, parsed by the one shared parseReportFilters", () => {
    const worksheet = codeOnly(read("components/reports/CashFlowPanel.tsx"));
    assert.match(worksheet, /const filters: ReportFilterState = \{ \.\.\.EMPTY_FILTERS, from: shown\.from, to: shown\.to \};/);
    assert.match(worksheet, /printReportUrl\("cash", \{ filters \}\)/);
    assert.equal((worksheet.match(/downloadReport\(\{ slug: "cash", kind: "(pdf|excel|csv)", filters,/g) ?? []).length, 3);
    assert.match(codeOnly(read("lib/reports.ts")), /to: toStr \? addDays\(parseBusinessDate\(toStr\), 1\) : undefined/);
  });
  test("no rolling cash-position default anywhere; rolling/preset windows exist only as explicit user selections", () => {
    const appFiles = ["app/(app)/dashboard/page.tsx", "app/(app)/reports/page.tsx", "app/(app)/finance/page.tsx", "lib/metrics.ts", "lib/reports.ts", "lib/dashboardOverview.ts", "lib/managementSummary.ts"];
    for (const f of appFiles) assert.doesNotMatch(codeOnly(read(f)), /addDays\([^)]*,\s*-(7|13|14|30)\)/, `${f}: no rolling window`);
    const panel = codeOnly(read("components/dashboard/DashboardCashFlowPanel.tsx"));
    assert.match(panel, /\(\["current", 7, 30, 90, "ytd"\] as Window\[\]\)/, "7/30/90/YTD remain as explicit choices");
    assert.match(panel, /win === "ytd" \? "Year to date \(custom period\)" : `Last \$\{win\} days \(custom period\)`/);
    const metrics = codeOnly(read("lib/metrics.ts"));
    const slice = (name: string) => { const i = metrics.indexOf(`export async function ${name}(`); return metrics.slice(i, metrics.indexOf("\n}\n", i)); };
    for (const fn of ["getCanonicalCashWindow", "getCashAtHand", "getAvailableCash", "getCashLedger"]) assert.doesNotMatch(slice(fn), /Math\.abs\(|Math\.round\(/, `${fn}: no abs/rounding`);
    assert.doesNotMatch(codeOnly(read("lib/cashWindow.ts")), /Math\.abs\(/);
    assert.doesNotMatch(codeOnly(read("lib/cashWindow.ts")), /toISOString|getTimezoneOffset|\+ ?2 ?\* ?60|- ?2 ?\* ?60/);
  });
});

// =============================================================================================
describe("C. REGRESSION (permanent) — September 2026: opening 10 Sep, today 24 Sep, worksheet defaulted to 11 Sep → 24 Sep", () => {
  // Same fixed-Date technique tests/dateTime.test.ts established.
  function withFixedNow<T>(instant: Date, fn: () => T): T {
    const OriginalDate = global.Date;
    class FixedDate extends OriginalDate {
      constructor(...args: [] | [value: number | string]) { if (args.length === 0) super(instant.getTime()); else super(args[0] as string); }
      static override now() { return instant.getTime(); }
    }
    global.Date = FixedDate as DateConstructor;
    try { return fn(); } finally { global.Date = OriginalDate; }
  }
  test("the old rolling 14-day default started AFTER the opening date and so dropped the Opening Balance row; the canonical window starts ON it", () => {
    const opening = { effectiveDate: parseBusinessDate("2026-09-10"), amountCdf: 5_465_000, amountUsd: -24_665 };
    const instant = new Date("2026-09-24T10:00:00.000Z"); // 12:00 in Africa/Lubumbashi
    const { today, oldFrom, canonicalFrom, to } = withFixedNow(instant, () => {
      const today = startOfToday("Africa/Lubumbashi");
      // the removed default: addDays(businessToday, -13) … addDays(businessToday, 1)
      const oldFrom = addDays(today, -13);
      // getCanonicalCashWindow: from = opening.effectiveDate (once effective), to = tomorrow
      const canonicalFrom = opening.effectiveDate <= today ? opening.effectiveDate : null;
      return { today, oldFrom, canonicalFrom, to: addDays(today, 1) };
    });
    assert.equal(fmtDateInput(today), "2026-09-24");
    assert.equal(fmtDateInput(oldFrom), "2026-09-11", "the old default began the day AFTER the opening");
    assert.equal(fmtDateInput(canonicalFrom!), "2026-09-10", "the canonical window begins ON the opening date");
    assert.equal(fmtDateInput(to), "2026-09-25", "exclusive end = tomorrow");
    // getCashLedger's own opening-row rule (unchanged): the row is included only when
    // `opening.effectiveDate >= filters.from && opening.effectiveDate < filters.to`.
    const includesOpening = (from: Date) => opening.effectiveDate >= from && opening.effectiveDate < to;
    assert.equal(includesOpening(oldFrom), false, "old default: opening row silently excluded");
    assert.equal(includesOpening(canonicalFrom!), true, "canonical: opening row included");
    // The production screenshot gap was exactly the opening amounts.
    const dashboard = { cdf: -88_952_250, usd: 552_490 };
    const oldWorksheet = { cdf: dashboard.cdf - opening.amountCdf, usd: dashboard.usd - opening.amountUsd };
    assert.deepEqual(oldWorksheet, { cdf: -94_417_250, usd: 577_155 }, "the screenshot figures = Dashboard minus the opening balance");
    assert.deepEqual(describeCashWindow({ from: canonicalFrom, to }), { fromInput: "2026-09-10", toInput: "2026-09-24", label: "10 Sep 2026 – 24 Sep 2026", openingEffective: true });
    assert.equal(`${CASH_POSITION_LABEL} ${describeCashWindow({ from: canonicalFrom, to }).label}`, "Cash Position 10 Sep 2026 – 24 Sep 2026");
  });
  test("on the real database: a window that starts one day after the opening differs from the Dashboard by exactly the opening row (+ anything dated that day); the canonical window does not", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const window = await getCanonicalCashWindow();
    if (!window.from) return t.skip("needs an effective Opening Cash Balance in the test database");
    const dashboard = await getCashAtHand();
    const canonicalRows = await getCashLedger({ from: window.from, to: window.to });
    const dayAfter = parseBusinessDate(fmtDateInput(addDays(window.from, 1)));
    const rollingRows = await getCashLedger({ from: dayAfter, to: window.to });
    assert.deepEqual(closingOf(canonicalRows), { cdf: dashboard.cdf, usd: dashboard.usd }, "canonical window = Dashboard");
    // everything the rolling window silently drops: the rows dated before its start (the opening row among them)
    const dropped = canonicalRows.filter((r) => r.date < dayAfter);
    assert.ok(dropped.some((r) => r.type === "Opening Balance"), "the opening row is among the dropped rows");
    assert.equal(rollingRows.some((r) => r.type === "Opening Balance"), false);
    const droppedNet = dropped.reduce((a, r) => ({ cdf: a.cdf + r.inCdf - r.outCdf, usd: a.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });
    assert.deepEqual(closingOf(rollingRows), { cdf: dashboard.cdf - droppedNet.cdf, usd: dashboard.usd - droppedNet.usd }, "the rolling window's closing = Dashboard minus what it dropped");
    if (droppedNet.cdf !== 0 || droppedNet.usd !== 0) assert.notDeepEqual(closingOf(rollingRows), { cdf: dashboard.cdf, usd: dashboard.usd }, "and therefore disagrees with the Dashboard");
    // the pages no longer resolve such a window
    for (const f of ["app/(app)/reports/page.tsx", "app/(app)/dashboard/page.tsx"]) assert.doesNotMatch(codeOnly(read(f)), /-13\)|-14\)/);
  });
});
