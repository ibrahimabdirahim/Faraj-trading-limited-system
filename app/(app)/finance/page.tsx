import Link from "next/link";
import { prisma } from "@/lib/db";
import { startOfToday, addDays, getOpeningCashBalance, getOverallCashCollected, getAvailableCash, getCurrencyConversionHistory, getCanonicalCashWindow } from "@/lib/metrics";
import { getCurrentExchangeRate, getExchangeRateHistory } from "@/lib/currencySettlement";
import { getExpenseManagementDashboardSummary } from "@/lib/expenses";
import { checkPageAccess, canManageOpeningBalance, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere } from "@/lib/branchAccess";
import { compact, fmt, fmtDate, fmtDateInput } from "@/lib/format";
import { describeCashWindow, CASH_POSITION_LABEL } from "@/lib/cashWindow";
import { getConfiguredTimezone } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";
import { AreaChart } from "@/components/shared/ChartPrimitives";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import SummaryCard from "@/components/shared/SummaryCard";
import ExportToolbar from "@/components/shared/ExportToolbar";
import NegativeBalanceBadge from "@/components/shared/NegativeBalanceBadge";
import OpeningBalanceForm from "@/components/finance/OpeningBalanceForm";
import AddConvertedUsdForm from "@/components/finance/AddConvertedUsdForm";
import CurrencyConversionHistory from "@/components/finance/CurrencyConversionHistory";
import ExchangeRatePanel from "@/components/finance/ExchangeRatePanel";

export const dynamic = "force-dynamic";

// The opening balance (and anything it feeds into) can legitimately be negative — an
// outstanding liability rather than cash on hand — so every figure derived from it is colored
// by its own sign: green when the company is cash-positive, red when it's in the red.
function signColor(n: number): string {
  return n < 0 ? "var(--crit)" : "var(--good)";
}

const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "Sep 2026" from a UTC-midnight-anchored business date, via plain UTC getters — never
// .toLocaleDateString() (resolves the calendar month in whatever timezone the executing process
// happens to be in, which could disagree with the UTC-anchored value's own intended month right
// at a boundary).
function monthYearAbbr(d: Date): string {
  return `${MONTH_ABBR[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export default async function FinancePage() {
  const { user, allowed } = await checkPageAccess("finance", "view");
  if (!allowed) return <AccessDenied module="Finance" />;
  const canManageOpening = canManageOpeningBalance(user.roleRef?.key);
  // Five permission checks + branch access, none depending on another (hasPermission() is
  // React cache()-memoized per userId, so these were never 5 separate DB round-trips, but
  // batching them still removes 5 unnecessary sequential await-ticks — 2026-09-16 "Live
  // Interaction & Performance Optimization"). Every DailyReport-based figure on this page (the
  // week's Profit & Loss chart, Month vs Previous, the Cash/Expenses/Profit "today" cards) must
  // only ever reflect this user's own authorized branch(es) — same rule as every other
  // branch-scoped surface. Opening Cash Balance / Available Cash / company expenses stay
  // company-wide, deliberately unrestricted (same scope decision as the Dashboard — see
  // lib/branchAccess.ts's own design notes).
  const [canAddConversion, canEditConversion, canDeleteConversion, canApproveConversion, canExport, access, tz] = await Promise.all([
    hasPermission(user.id, "finance", "create"),
    hasPermission(user.id, "finance", "edit"),
    hasPermission(user.id, "finance", "delete"),
    hasPermission(user.id, "finance", "approve"),
    hasPermission(user.id, "finance", "export"),
    getBranchAccess(user.id, user.roleRef?.key),
    getConfiguredTimezone(),
  ]);

  const today = startOfToday(tz);

  // last 7 days / this month / previous month are three independent DailyReport queries (no
  // query depends on another's result) — batched into one Promise.all instead of three
  // sequential round-trips (2026-09-16 "Live Interaction & Performance Optimization"), same
  // data/filters as before, just fetched concurrently. `today` is UTC-midnight-anchored (business
  // date, per startOfToday(tz)) — UTC getters here, never local ones, to avoid re-interpreting it
  // through the server's own ambient timezone.
  const weekStart = addDays(today, -6);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const prevMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const [weekReports, thisMonth, prevMonth] = await Promise.all([
    prisma.dailyReport.findMany({ where: { status: "approved", date: { gte: weekStart, lt: addDays(today, 1) }, deletedAt: null, ...branchWhere(access) }, include: { expenses: true } }),
    prisma.dailyReport.findMany({ where: { status: "approved", date: { gte: monthStart }, deletedAt: null, ...branchWhere(access) }, include: { expenses: true } }),
    prisma.dailyReport.findMany({ where: { status: "approved", date: { gte: prevMonthStart, lt: monthStart }, deletedAt: null, ...branchWhere(access) }, include: { expenses: true } }),
  ]);
  const weekReportsByDay = new Map<number, typeof weekReports>();
  for (const r of weekReports) {
    const key = r.date.getTime();
    const list = weekReportsByDay.get(key);
    if (list) list.push(r); else weekReportsByDay.set(key, [r]);
  }
  const days: { label: string; rev: number; exp: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    const reps = weekReportsByDay.get(d.getTime()) ?? [];
    const rev = reps.reduce((a, r) => a + r.cashCdf, 0);
    const exp = reps.reduce((a, r) => a + r.expenses.filter((e) => e.currency === "CDF").reduce((s, e) => s + e.amount, 0), 0);
    // WEEKDAY_ABBR[d.getUTCDay()], never .toLocaleDateString() (resolves the weekday in whatever
    // timezone the executing process happens to be in — `d` is UTC-midnight-anchored, so that
    // could disagree with its own intended weekday right at a boundary, the same class of bug
    // this whole file's fix removes).
    days.push({ label: WEEKDAY_ABBR[d.getUTCDay()], rev, exp });
  }
  const todayRev = days[6].rev, todayExp = days[6].exp;

  // month vs previous (by report date) — thisMonth/prevMonth already fetched above, in parallel
  // with weekReports.
  const sum = (reps: typeof thisMonth) => ({ rev: reps.reduce((a, r) => a + r.cashCdf, 0), exp: reps.reduce((a, r) => a + r.expenses.filter((e) => e.currency === "CDF").reduce((s, e) => s + e.amount, 0), 0) });
  const tm = sum(thisMonth), pm = sum(prevMonth);
  const growth = (c: number, p: number) => (p ? ((c - p) / p) * 100 : c > 0 ? 100 : 0);

  // No "Net profit" row (2026-09-22 "Branch Expenses must be reporting-only") — Branch Expenses
  // (tm.exp/pm.exp, from the Daily Report's own Expense step) are reporting-only and never
  // subtracted from cash collected, so a net figure here would just restate "Cash collected"
  // under a misleading label. "Branch expenses reported" is shown purely for context.
  const rows: [string, string, number][] = [
    ["Cash collected", compact(tm.rev), growth(tm.rev, pm.rev)],
    ["Branch expenses reported", compact(tm.exp), growth(tm.exp, pm.exp)],
  ];

  // Opening Cash Balance + the Available Cash figures it feeds into (see lib/metrics.ts —
  // never counted toward Cash Collected Today / Total Cash Collected / Daily Reports above).
  const [opening, overallCash, conversions, expenseSummary, currentRate, rateHistory] = await withPerf("navigation:finance", () => Promise.all([
    getOpeningCashBalance(), getOverallCashCollected(), getCurrencyConversionHistory(), getExpenseManagementDashboardSummary(),
    getCurrentExchangeRate(), getExchangeRateHistory(),
  ]));
  const availableCash = await getAvailableCash(overallCash);
  // The window Available Cash is counted over — the same canonical window, same label, as the
  // Dashboard card and the Faraj Cash Flow worksheet (lib/cashWindow.ts).
  const cashWindow = describeCashWindow(await getCanonicalCashWindow());

  // No "Net Profit" column (2026-09-22 "Branch Expenses must be reporting-only") — see the
  // `rows`/mini-stats comment above for why that figure would just restate Cash Collected.
  const exportColumns = ["Day", "Cash Collected (CDF)", "Branch Expenses Reported (CDF)"];
  const exportRows = days.map((d) => [d.label, d.rev, d.exp]);

  return (
    <>
      <PageHeader
        title="Finance"
        subtitle="Cash collection · profit & loss · daily, weekly and monthly summaries"
        actions={<>
          <Link href="/finance/expenses" className="btn"><Icon name="coins" className="ico" size={15} />Expenses</Link>
          {canExport && <ExportToolbar filename="finance-summary" title="Finance — Weekly Cash & Branch Expenses" columns={exportColumns} rows={exportRows} />}
        </>}
      />

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 14 }}>
          <div><h3>Opening Cash Balance</h3><div className="sub">One company-wide starting cash position — feeds Available Cash only</div></div>
          <div style={{ display: "flex", gap: 8 }}>
            {canAddConversion && <AddConvertedUsdForm tz={tz} />}
            {canManageOpening && (
              <OpeningBalanceForm existing={opening ? { id: opening.id, amountUsd: opening.amountUsd, amountCdf: opening.amountCdf, effectiveDate: fmtDateInput(opening.effectiveDate), notes: opening.notes } : null} tz={tz} />
            )}
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 14 }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Opening Balance</div>
            <div className="num" style={{ fontSize: 18, fontWeight: 700, marginTop: 4, color: opening ? signColor(opening.amountCdf) : undefined }}>{opening ? `${fmt(opening.amountCdf)} CDF` : "—"}</div>
            <div className="num" style={{ fontSize: 13, fontWeight: 600, color: opening ? signColor(opening.amountUsd) : "var(--muted)" }}>{opening ? `$${fmt(opening.amountUsd, 2)}` : "Not set"}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Available Cash (CDF)</div>
            <div className="num" style={{ fontSize: 18, fontWeight: 700, marginTop: 4, color: signColor(availableCash.cdf) }}>
              {fmt(availableCash.cdf)} CDF{availableCash.cdf < 0 && <NegativeBalanceBadge />}
            </div>
            <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{CASH_POSITION_LABEL} {cashWindow.label}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Available Cash (USD)</div>
            <div className="num" style={{ fontSize: 18, fontWeight: 700, marginTop: 4, color: signColor(availableCash.usd) }}>
              ${fmt(availableCash.usd, 2)}{availableCash.usd < 0 && <NegativeBalanceBadge />}
            </div>
          </div>
          {opening && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Effective Date</div>
              <div style={{ fontSize: 14, marginTop: 4 }}>{fmtDate(opening.effectiveDate)}</div>
              {opening.notes && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{opening.notes}</div>}
            </div>
          )}
        </div>
        {!opening && !canManageOpening && (
          <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 10 }}>No opening balance has been set yet. Ask an Administrator to set one.</div>
        )}
        {(availableCash.cdf < 0 || availableCash.usd < 0) && (
          <div className="notice" style={{ background: "var(--crit-soft)", borderColor: "var(--crit)", marginTop: 14, marginBottom: 0, alignItems: "flex-start" }}>
            <Icon name="alert" className="ico" size={18} style={{ color: "var(--crit)" }} />
            <div>
              <div style={{ fontWeight: 650, color: "var(--crit)" }}>Cash balance is negative.</div>
              <div style={{ marginTop: 2 }}>Increase collections. Reduce expenses. Review pending payments.</div>
            </div>
          </div>
        )}
      </div>

      <div className="grid mini-stats">
        <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Cash today" compact={false}>
          <div className="kpi-val">{compact(todayRev)}<span className="unit">CDF · {access.allBranches ? "all branches" : "your branch(es)"}</span></div>
        </SummaryCard>
        {/* Reporting-only (2026-09-22 "Branch Expenses must be reporting-only") — never subtracted
            from Cash today; no "Net profit today" card, since with nothing left to subtract it
            would just restate Cash today under a different label. */}
        <SummaryCard icon={<Icon name="alert" size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Branch expenses reported today" compact={false}>
          <div className="kpi-val">{compact(todayExp)}<span className="unit">CDF · reporting only</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="chart" size={15} />} iconBg="var(--surface-2)" iconColor="var(--cdf)" label="This month" compact={false}>
          <div className="kpi-val">{compact(tm.rev)}<span className="unit">CDF · {thisMonth.length} report(s)</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Company expenses (month)" compact={false}>
          <div className="kpi-val">{compact(expenseSummary.monthCdf)}<span className="unit">CDF · {expenseSummary.pendingApprovalCount > 0 ? `${expenseSummary.pendingApprovalCount} awaiting approval` : "nothing pending"}</span></div>
        </SummaryCard>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.6fr 1fr", gap: 16 }}>
        <div className="card">
          <div className="card-head"><div><h3>Cash collected vs branch expenses reported — this week</h3><div className="sub">Two independent series, CDF — branch expenses are reporting-only, never netted against cash</div></div></div>
          <div className="chart-wrap"><AreaChart series={[{ data: days.map((d) => d.rev), color: "var(--good)" }, { data: days.map((d) => d.exp), color: "var(--warn)" }]} labels={days.map((d) => d.label)} /></div>
          <div className="legend"><span><i style={{ background: "var(--good)" }} />Cash collected</span><span><i style={{ background: "var(--warn)" }} />Branch expenses reported</span></div>
        </div>
        <div className="card">
          <div className="card-head"><div><h3>Month vs previous</h3><div className="sub">{monthYearAbbr(today)} vs {monthYearAbbr(prevMonthStart)}</div></div></div>
          <div style={{ padding: "6px 18px 18px" }}>
            {rows.map((r) => (
              <div key={r[0]} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 0", borderTop: "1px solid var(--border)" }}>
                <div style={{ fontSize: 13, color: "var(--text-2)" }}>{r[0]}</div>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}><b className="num" style={{ fontSize: 14 }}>{r[1]}</b><span className={`num ${r[2] >= 0 ? "up" : "down"}`} style={{ fontWeight: 660, fontSize: 12.5 }}>{r[2] >= 0 ? "▲" : "▼"} {Math.abs(r[2]).toFixed(1)}%</span></div>
              </div>
            ))}
            <div style={{ fontSize: 12, color: "var(--muted)", paddingTop: 12 }}>USD figures are tracked separately per report and never auto-converted.</div>
          </div>
        </div>
      </div>

      <div style={{ marginTop: 16 }}>
        <CurrencyConversionHistory rows={conversions} canEdit={canEditConversion} canDelete={canDeleteConversion} canApprove={canApproveConversion} tz={tz} />
      </div>

      <ExchangeRatePanel current={currentRate} history={rateHistory} canEdit={canAddConversion} tz={tz} />
    </>
  );
}
