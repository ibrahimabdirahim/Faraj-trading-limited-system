"use client";
import { useEffect, useRef, useState } from "react";
import { fmt, todayInZone } from "@/lib/format";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import type { AppSettings } from "@/lib/settings";
import { MONTH_NAMES, buildBranchPerformanceReportModel, hasAdjustedFigure } from "@/lib/branchPerformanceReport";
import { StackedMoney, scoreColor } from "./StackedMoney";
import ExportToolbar from "@/components/shared/ExportToolbar";
import BranchPerformanceReportModal from "./BranchPerformanceReportModal";
import Icon from "@/components/shared/Icon";

// A management-chain cell (Opening Balance / Balance After, adjustments included). Whenever the
// recorded-only chain differs — i.e. some adjustment exists at or before this month — that
// figure is shown underneath, so the effect of adjustments on the running balance is never
// hidden. Both values come straight from the row (lib/metrics.ts), never recomputed here.
function ChainCell({ cdf, usd, recordedCdf, recordedUsd }: { cdf: number; usd: number; recordedCdf: number; recordedUsd: number }) {
  const differs = cdf !== recordedCdf || usd !== recordedUsd;
  return (
    <>
      <StackedMoney cdf={cdf} usd={usd} />
      {differs && <div className="t-sub" title="Running chain without any Profit Adjustment">recorded only: {fmt(recordedCdf)} CDF · ${fmt(recordedUsd)}</div>}
    </>
  );
}

type SortKey = "cash" | "profit" | "adjusted" | "expenses" | "score";

// CDF and USD are never blended into one figure elsewhere in this app (no stored exchange
// rate) — Monthly Profit ranks by CDF amount first, USD only as a tiebreak for branches with no
// CDF entry, same convention as TopBranchesTable. Branches with no entry this period sink to
// the bottom, not to the top as "0".
function profitSortValue(r: BranchMonthlyPerformanceRow): [number, number] {
  if (!r.monthlyProfit) return [-Infinity, -Infinity];
  return r.monthlyProfit.currency === "USD" ? [0, r.monthlyProfit.amount] : [r.monthlyProfit.amount, 0];
}

const SORTERS: Record<SortKey, (a: BranchMonthlyPerformanceRow, b: BranchMonthlyPerformanceRow) => number> = {
  cash: (a, b) => (b.cashCdf - a.cashCdf) || (b.cashUsd - a.cashUsd),
  profit: (a, b) => (profitSortValue(b)[0] - profitSortValue(a)[0]) || (profitSortValue(b)[1] - profitSortValue(a)[1]),
  adjusted: (a, b) => (b.adjustedProfitCdf - a.adjustedProfitCdf) || (b.adjustedProfitUsd - a.adjustedProfitUsd),
  expenses: (a, b) => (b.expenseCdf - a.expenseCdf) || (b.expenseUsd - a.expenseUsd),
  score: (a, b) => b.performanceScore - a.performanceScore,
};

const COLUMN_HEADERS: { key: SortKey; label: string }[] = [
  { key: "cash", label: "Cash Collected" },
  { key: "profit", label: "Recorded Profit" },
  { key: "adjusted", label: "Adjusted Profit" },
  { key: "expenses", label: "Expenses" },
  { key: "score", label: "Performance Score" },
];

// The "executive summary" table for the selected month — every active branch's real cash,
// expenses, products received/distributed, official Monthly Profit, and performance score/trend
// side by side. Deliberately its own table (not folded into the Dashboard's compact
// TopBranchesTable, which is viewport-constrained) since this page already has room and its own
// month/year context. Owns its own month/year picker, refetching via
// /api/monthly-performance-data on change.
export default function PerformanceComparisonTable({ initialMonth, initialYear, initialRows, canExport, settings, tz }: {
  initialMonth: number; initialYear: number; initialRows: BranchMonthlyPerformanceRow[]; canExport?: boolean; settings: AppSettings; tz: string;
}) {
  const [month, setMonth] = useState(initialMonth);
  const [year, setYear] = useState(initialYear);
  const [rows, setRows] = useState(initialRows);
  const [loading, setLoading] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>("score");
  // The "Generate Report" preview is a deliberately separate snapshot from the live `rows` state
  // above — clicking Generate re-fetches from the same permission/branch-access-checked
  // /api/monthly-performance-data endpoint the on-screen table itself uses (never trusts
  // already-in-memory client state as the "generated" figures), so the report is guaranteed
  // fresh and correctly scoped at the moment it's generated, and stays stable afterward even if
  // the on-screen table's own month/year selection changes while the report is still open.
  const [report, setReport] = useState<{ rows: BranchMonthlyPerformanceRow[]; month: number; year: number; generatedAt: Date } | null>(null);
  const [generating, setGenerating] = useState(false);

  async function generateReport() {
    setGenerating(true);
    try {
      const res = await fetch(`/api/monthly-performance-data?month=${month}&year=${year}`);
      if (res.ok) setReport({ rows: (await res.json()).rows, month, year, generatedAt: new Date() });
    } finally {
      setGenerating(false);
    }
  }

  async function load(m: number, y: number) {
    setLoading(true);
    try {
      const res = await fetch(`/api/monthly-performance-data?month=${m}&year=${y}`);
      if (res.ok) setRows((await res.json()).rows);
    } finally {
      setLoading(false);
    }
  }
  function onMonthChange(m: number) { setMonth(m); load(m, year); }
  function onYearChange(y: number) { setYear(y); load(month, y); }
  const years = Array.from({ length: 6 }, (_, i) => Number(todayInZone(tz).slice(0, 4)) - 4 + i);

  // Without this, editing/deleting a Monthly Profit entry elsewhere on this same page (via
  // ProfitEntryForm/ProfitTable, both of which call router.refresh()) leaves this table's
  // numbers stale — router.refresh() re-renders the Server Component parent with a fresh
  // `initialRows`, but this component's own `rows` state (seeded once on mount) never picks
  // it up. Re-fetching the CURRENTLY selected month/year (not resetting to initialRows/
  // initialMonth/initialYear) keeps the user's own month/year picker intact; the mounted ref
  // skips the redundant fetch on first render, since initialRows is already fresh then.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    load(month, year);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRows]);

  const ranked = [...rows].sort(SORTERS[sortBy]);

  // Single shared builder (lib/branchPerformanceReport.ts) — the same function the "Generate
  // Report" preview and its own PDF/Excel export use, so this table's own export and the
  // generated report can never silently diverge in column shape, totals math, or formatting.
  const reportModel = buildBranchPerformanceReportModel(ranked, month, year);
  const { totals, exportColumns, exportRows, pdfLayout } = reportModel;

  return (
    <div className="card" style={{ padding: 12, opacity: loading ? 0.6 : 1, transition: "opacity .15s" }}>
      <div className="card-head" style={{ padding: 0, marginBottom: 6 }}>
        <div><h3 style={{ fontSize: 14 }}>Branch Performance Comparison</h3><div className="sub">{MONTH_NAMES[month - 1]} {year}</div></div>
        <div style={{ display: "flex", gap: 8, marginLeft: "auto", alignItems: "center" }}>
          <select className="field" style={{ width: "auto" }} value={month} onChange={(e) => onMonthChange(Number(e.target.value))}>
            {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
          <select className="field" style={{ width: "auto" }} value={year} onChange={(e) => onYearChange(Number(e.target.value))}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          {ranked.length > 0 && (
            <button type="button" className="btn" disabled={generating} onClick={generateReport}>
              <Icon name="file" size={14} className="ico" />{generating ? "Generating…" : "Generate Report"}
            </button>
          )}
          {canExport && ranked.length > 0 && <ExportToolbar filename="branch-performance" title={reportModel.title} columns={exportColumns} rows={exportRows} pdfLayout={pdfLayout} />}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="empty" style={{ padding: "24px 0" }}>No active branches yet.</div>
      ) : (
      <>
      <div className="table-wrap">
        <table className="dash-table">
          <thead>
            <tr>
              <th>#</th><th>Branch</th><th>Opening Balance</th><th>Recorded Profit/Loss</th><th>Adjustment</th><th>Adjusted Profit/Loss</th><th>Balance After</th>
              <th>Cash CDF</th><th>Cash USD</th><th>Expenses</th>
              <th>Received</th><th>Perf.</th><th>Trend</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((r, i) => {
              const trendUp = r.trendPct >= 0;
              const monthlyCdf = r.monthlyProfit?.currency === "CDF" ? r.monthlyProfit.amount : 0;
              const monthlyUsd = r.monthlyProfit?.currency === "USD" ? r.monthlyProfit.amount : 0;
              return (
                <tr key={r.branchId}>
                  <td className="num">{i + 1}</td>
                  <td className="t-name">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 2, background: r.branchColor, display: "inline-block", flexShrink: 0 }} />
                      {r.branchName}
                    </span>
                  </td>
                  <td className="num"><ChainCell cdf={r.adjustedOpeningCdf} usd={r.adjustedOpeningUsd} recordedCdf={r.monthlyProfitOpeningCdf} recordedUsd={r.monthlyProfitOpeningUsd} /></td>
                  <td className="num">{r.monthlyProfit ? <StackedMoney cdf={monthlyCdf} usd={monthlyUsd} signed /> : <span className="t-sub">Not submitted</span>}</td>
                  <td className="num">
                    {r.adjustmentCount > 0
                      ? <><StackedMoney cdf={r.adjustmentCdf} usd={r.adjustmentUsd} signed />{r.adjustmentCount > 1 && <span className="t-sub" style={{ color: "var(--warn)" }}>{r.adjustmentCount} adjustments</span>}</>
                      : <span className="t-sub">—</span>}
                  </td>
                  <td className="num">
                    {hasAdjustedFigure(r, "CDF") || hasAdjustedFigure(r, "USD")
                      ? <StackedMoney cdf={r.adjustedProfitCdf} usd={r.adjustedProfitUsd} signed />
                      : <span className="t-sub">Not submitted</span>}
                  </td>
                  <td className="num"><ChainCell cdf={r.adjustedBalanceCdf} usd={r.adjustedBalanceUsd} recordedCdf={r.totalBalanceCdf} recordedUsd={r.totalBalanceUsd} /></td>
                  <td className="num">{fmt(r.cashCdf)}</td>
                  <td className="num">${fmt(r.cashUsd)}</td>
                  <td className="num">{fmt(r.expenseCdf)} CDF{r.expenseUsd > 0 ? ` · $${fmt(r.expenseUsd)}` : ""}</td>
                  <td className="num">{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</td>
                  <td className="num"><b style={{ color: scoreColor(r.performanceScore) }}>{r.performanceScore}</b></td>
                  <td className="num" style={{ color: trendUp ? "var(--good)" : "var(--crit)" }}>
                    {trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(0)}%
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="report-totals-row">
            <tr>
              <td></td>
              <td>ALL BRANCHES TOTAL — {ranked.length} branch{ranked.length === 1 ? "" : "es"}</td>
              <td></td>
              <td className="num"><StackedMoney cdf={totals.monthlyCdf} usd={totals.monthlyUsd} signed /></td>
              <td className="num"><StackedMoney cdf={totals.adjustmentCdf} usd={totals.adjustmentUsd} signed /></td>
              <td className="num"><StackedMoney cdf={totals.adjustedCdf} usd={totals.adjustedUsd} signed /></td>
              <td className="num"><StackedMoney cdf={totals.adjustedBalanceCdf} usd={totals.adjustedBalanceUsd} /></td>
              <td className="num">{fmt(totals.cashCdf)}</td>
              <td className="num">${fmt(totals.cashUsd)}</td>
              <td className="num">{fmt(totals.expenseCdf)} CDF{totals.expenseUsd > 0 ? ` · $${fmt(totals.expenseUsd)}` : ""}</td>
              <td className="num">{fmt(totals.received)}</td>
              <td className="num">{totals.avgScore} <span className="t-sub">avg</span></td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
        <span className="t-sub" style={{ alignSelf: "center", marginRight: 4 }}>Sort by:</span>
        {COLUMN_HEADERS.map((c) => (
          <button
            key={c.key}
            className={`rank-filter-btn ${sortBy === c.key ? "active" : ""}`}
            onClick={() => setSortBy(c.key)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div style={{ marginTop: 8, fontSize: 10.5, color: "var(--muted)" }}>
        Recorded Profit/Loss is the official figure each branch reported; Adjustment is the net management Profit Adjustment for this month (a deduction is negative); Adjusted Profit/Loss = Recorded + Adjustment — both are always shown, the recorded figure is never replaced. Opening Balance is this branch&apos;s running management chain — for the first reporting month it&apos;s the configured Branch Opening Balance (set via &quot;Branch Opening Balances&quot; above); every month after that, it&apos;s the previous month&apos;s own Balance After. Balance After = Opening Balance + this month&apos;s Adjusted Profit/Loss. A loss or deduction reduces it, a profit or addition increases it, and it&apos;s allowed to go negative. Where a figure differs from the recorded-only chain, that chain is shown underneath. Profit Adjustments are management reporting only — Daily Report cash, Available Cash, branch goods balances and every other ledger are never affected.
      </div>
      {ranked.some((r) => r.performanceScore > 0) && (
        <div style={{ marginTop: 8, fontSize: 10.5, color: "var(--muted)" }}>
          Performance Score reflects report timeliness and relative cash collected — colored{" "}
          <b style={{ color: scoreColor(90) }}>green</b> (strong) through <b style={{ color: scoreColor(0) }}>red</b> (needs attention).
        </div>
      )}
      </>
      )}
      {report && (
        <BranchPerformanceReportModal
          rows={report.rows} month={report.month} year={report.year} generatedAt={report.generatedAt}
          settings={settings} canExport={canExport} tz={tz}
          onClose={() => setReport(null)}
          onRegenerate={generateReport}
        />
      )}
    </div>
  );
}
