"use client";
import { useEffect, useRef, useState } from "react";
import { fmt } from "@/lib/format";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import ExportToolbar from "@/components/shared/ExportToolbar";

type SortKey = "cash" | "profit" | "expenses" | "score";

function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// Shared cell shape for Opening Balance / Monthly Profit/Loss / Balance After — CDF and USD
// stacked in one cell (never blended into a single number), negative shown in red exactly like
// every other money figure in this app. `signed` prefixes a "+" on a non-negative amount, for
// the two columns that are explicitly a delta (Monthly Profit/Loss) rather than a balance.
function StackedMoney({ cdf, usd, signed = false }: { cdf: number; usd: number; signed?: boolean }) {
  const prefix = (n: number) => (signed && n >= 0 ? "+" : "");
  return (
    <div style={{ lineHeight: 1.5 }}>
      <div style={{ color: cdf < 0 ? "var(--crit)" : undefined }}><b>{prefix(cdf)}{fmt(cdf)} CDF</b></div>
      <div style={{ color: usd < 0 ? "var(--crit)" : undefined }}><b>{prefix(usd)}${fmt(usd)}</b></div>
    </div>
  );
}

// CDF and USD are never blended into one figure elsewhere in this app (no stored exchange
// rate) — Monthly Profit ranks by CDF amount first, USD only as a tiebreak for branches with no
// CDF entry, same convention as TopBranchesTable/getMonthlyProfitKpis. Branches with no entry
// this period sink to the bottom, not to the top as "0".
function profitSortValue(r: BranchMonthlyPerformanceRow): [number, number] {
  if (!r.monthlyProfit) return [-Infinity, -Infinity];
  return r.monthlyProfit.currency === "USD" ? [0, r.monthlyProfit.amount] : [r.monthlyProfit.amount, 0];
}

const SORTERS: Record<SortKey, (a: BranchMonthlyPerformanceRow, b: BranchMonthlyPerformanceRow) => number> = {
  cash: (a, b) => (b.cashCdf - a.cashCdf) || (b.cashUsd - a.cashUsd),
  profit: (a, b) => (profitSortValue(b)[0] - profitSortValue(a)[0]) || (profitSortValue(b)[1] - profitSortValue(a)[1]),
  expenses: (a, b) => (b.expenseCdf - a.expenseCdf) || (b.expenseUsd - a.expenseUsd),
  score: (a, b) => b.performanceScore - a.performanceScore,
};

const COLUMN_HEADERS: { key: SortKey; label: string }[] = [
  { key: "cash", label: "Cash Collected" },
  { key: "profit", label: "Monthly Profit" },
  { key: "expenses", label: "Expenses" },
  { key: "score", label: "Performance Score" },
];

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// The "executive summary" table for the selected month — every active branch's real cash,
// expenses, products received/distributed, official Monthly Profit, and performance score/trend
// side by side. Deliberately its own table (not folded into the Dashboard's compact
// TopBranchesTable, which is viewport-constrained) since this page already has room and its own
// month/year context. Owns its own month/year picker (refetching via /api/monthly-performance-data
// on change) — same self-contained pattern as the Dashboard's MonthlyProfitSection.
export default function PerformanceComparisonTable({ initialMonth, initialYear, initialRows, canExport }: {
  initialMonth: number; initialYear: number; initialRows: BranchMonthlyPerformanceRow[]; canExport?: boolean;
}) {
  const [month, setMonth] = useState(initialMonth);
  const [year, setYear] = useState(initialYear);
  const [rows, setRows] = useState(initialRows);
  const [loading, setLoading] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>("score");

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
  const years = Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 4 + i);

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
  const exportColumns = ["#", "Branch", "Opening Balance CDF", "Opening Balance USD", "Monthly Profit/Loss CDF", "Monthly Profit/Loss USD", "Balance After CDF", "Balance After USD", "Cash CDF", "Cash USD", "Expenses CDF", "Expenses USD", "Cash Closing Balance CDF", "Cash Closing Balance USD", "Received", "Distributed", "Performance Score", "Trend %"];
  const exportRows = ranked.map((r, i) => [
    // Opening Balance CDF/USD here is the Monthly Profit/Loss running chain
    // (monthlyProfitOpeningCdf/Usd — see getBranchOpeningPositionForMonthlyProfit), matching
    // what the on-screen Opening Balance column shows. Cash Closing Balance below is a
    // separate, cash-based figure and deliberately still uses openingBalanceCdf/Usd (Daily
    // Report cash-derived) — unchanged from before this fix.
    i + 1, r.branchName, r.monthlyProfitOpeningCdf, r.monthlyProfitOpeningUsd,
    r.monthlyProfit?.currency === "CDF" ? r.monthlyProfit.amount : 0, r.monthlyProfit?.currency === "USD" ? r.monthlyProfit.amount : 0,
    r.totalBalanceCdf, r.totalBalanceUsd,
    r.cashCdf, r.cashUsd, r.expenseCdf, r.expenseUsd,
    r.openingBalanceCdf + r.cashCdf - r.expenseCdf, r.openingBalanceUsd + r.cashUsd - r.expenseUsd,
    r.productsReceivedQty, r.productsDistributedQty,
    r.performanceScore, r.trendPct.toFixed(1),
  ]);

  // "All Branches Total" — every numeric column summed straight down its own column, CDF and
  // USD always kept separate (same rule as every per-branch cell above; nothing here converts
  // or blends the two). `ranked` is already exactly the branch set this viewer is authorized
  // for (see getBranchMonthlyPerformance's branchIds scoping, threaded from this page's own
  // branch access — restricted users never receive another branch's row to begin with, so
  // summing "every row currently in the table" is already "every visible/authorized branch").
  // A branch's negative Opening/Monthly/Closing figure is added as-is, same as any positive
  // one — reduce() never special-cases sign, so a loss correctly pulls the total down.
  //
  // openingCdf/Usd (cash-based, Daily-Report-derived) is kept ONLY to feed cashClosingCdf/Usd
  // below — the Cash Closing Balance column's own, separate, unchanged figure.
  // monthlyProfitOpeningCdf/Usd is the Branch Performance running-balance chain's own Opening
  // Balance total, shown in the Opening Balance column — never fed by Daily Report cash.
  const totals = {
    openingCdf: ranked.reduce((a, r) => a + r.openingBalanceCdf, 0),
    openingUsd: ranked.reduce((a, r) => a + r.openingBalanceUsd, 0),
    monthlyProfitOpeningCdf: ranked.reduce((a, r) => a + r.monthlyProfitOpeningCdf, 0),
    monthlyProfitOpeningUsd: ranked.reduce((a, r) => a + r.monthlyProfitOpeningUsd, 0),
    cashCdf: ranked.reduce((a, r) => a + r.cashCdf, 0),
    cashUsd: ranked.reduce((a, r) => a + r.cashUsd, 0),
    expenseCdf: ranked.reduce((a, r) => a + r.expenseCdf, 0),
    expenseUsd: ranked.reduce((a, r) => a + r.expenseUsd, 0),
    received: ranked.reduce((a, r) => a + r.productsReceivedQty, 0),
    distributed: ranked.reduce((a, r) => a + r.productsDistributedQty, 0),
    monthlyCdf: ranked.reduce((a, r) => a + (r.monthlyProfit?.currency === "CDF" ? r.monthlyProfit.amount : 0), 0),
    monthlyUsd: ranked.reduce((a, r) => a + (r.monthlyProfit?.currency === "USD" ? r.monthlyProfit.amount : 0), 0),
    totalBalanceCdf: ranked.reduce((a, r) => a + r.totalBalanceCdf, 0),
    totalBalanceUsd: ranked.reduce((a, r) => a + r.totalBalanceUsd, 0),
    avgScore: ranked.length ? Math.round(ranked.reduce((a, r) => a + r.performanceScore, 0) / ranked.length) : 0,
  };
  const cashClosingCdf = totals.openingCdf + totals.cashCdf - totals.expenseCdf;
  const cashClosingUsd = totals.openingUsd + totals.cashUsd - totals.expenseUsd;
  exportRows.push([
    "", "ALL BRANCHES TOTAL", totals.monthlyProfitOpeningCdf, totals.monthlyProfitOpeningUsd,
    totals.monthlyCdf, totals.monthlyUsd, totals.totalBalanceCdf, totals.totalBalanceUsd,
    totals.cashCdf, totals.cashUsd, totals.expenseCdf, totals.expenseUsd,
    cashClosingCdf, cashClosingUsd, totals.received, totals.distributed,
    totals.avgScore, "",
  ]);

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
          {canExport && ranked.length > 0 && <ExportToolbar filename="branch-performance" title={`Branch Performance — ${MONTH_NAMES[month - 1]} ${year}`} columns={exportColumns} rows={exportRows} />}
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
              <th>#</th><th>Branch</th><th>Opening Balance</th><th>Monthly Profit/Loss</th><th>Balance After</th>
              <th>Cash CDF</th><th>Cash USD</th><th>Expenses</th>
              <th>Cash Closing CDF</th><th>Cash Closing USD</th>
              <th>Received</th><th>Distributed</th><th>Perf.</th><th>Trend</th>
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
                  <td className="num"><StackedMoney cdf={r.monthlyProfitOpeningCdf} usd={r.monthlyProfitOpeningUsd} /></td>
                  <td className="num">{r.monthlyProfit ? <StackedMoney cdf={monthlyCdf} usd={monthlyUsd} signed /> : <span className="t-sub">Not submitted</span>}</td>
                  <td className="num"><StackedMoney cdf={r.totalBalanceCdf} usd={r.totalBalanceUsd} /></td>
                  <td className="num">{fmt(r.cashCdf)}</td>
                  <td className="num">${fmt(r.cashUsd)}</td>
                  <td className="num">{fmt(r.expenseCdf)} CDF{r.expenseUsd > 0 ? ` · $${fmt(r.expenseUsd)}` : ""}</td>
                  <td className="num"><b>{fmt(r.openingBalanceCdf + r.cashCdf - r.expenseCdf)}</b></td>
                  <td className="num"><b>${fmt(r.openingBalanceUsd + r.cashUsd - r.expenseUsd)}</b></td>
                  <td className="num">{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</td>
                  <td className="num">{r.productsDistributedQty ? fmt(r.productsDistributedQty) : "—"}</td>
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
              <td className="num"><StackedMoney cdf={totals.monthlyProfitOpeningCdf} usd={totals.monthlyProfitOpeningUsd} /></td>
              <td className="num"><StackedMoney cdf={totals.monthlyCdf} usd={totals.monthlyUsd} signed /></td>
              <td className="num"><StackedMoney cdf={totals.totalBalanceCdf} usd={totals.totalBalanceUsd} /></td>
              <td className="num">{fmt(totals.cashCdf)}</td>
              <td className="num">${fmt(totals.cashUsd)}</td>
              <td className="num">{fmt(totals.expenseCdf)} CDF{totals.expenseUsd > 0 ? ` · $${fmt(totals.expenseUsd)}` : ""}</td>
              <td className="num" style={{ color: cashClosingCdf < 0 ? "var(--crit)" : undefined }}>{fmt(cashClosingCdf)}</td>
              <td className="num" style={{ color: cashClosingUsd < 0 ? "var(--crit)" : undefined }}>${fmt(cashClosingUsd)}</td>
              <td className="num">{fmt(totals.received)}</td>
              <td className="num">{fmt(totals.distributed)}</td>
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
        Opening Balance is this branch&apos;s running Monthly Profit/Loss chain — for the first reporting month it&apos;s the configured Branch Opening Balance (set via &quot;Branch Opening Balances&quot; above); every month after that, it&apos;s the previous month&apos;s own Balance After. Balance After = Opening Balance + this month&apos;s Monthly Profit/Loss. A loss reduces it, a profit increases it; consecutive losses keep reducing it, and it&apos;s allowed to go negative. Daily Report cash activity never affects this chain. Cash Closing Balance (a separate, cash-only figure, unrelated to Monthly Profit/Loss) = Opening + Cash Collected − Expenses for the selected month.
      </div>
      {ranked.some((r) => r.performanceScore > 0) && (
        <div style={{ marginTop: 8, fontSize: 10.5, color: "var(--muted)" }}>
          Performance Score reflects report timeliness and relative cash collected — colored{" "}
          <b style={{ color: scoreColor(90) }}>green</b> (strong) through <b style={{ color: scoreColor(0) }}>red</b> (needs attention).
        </div>
      )}
      </>
      )}
    </div>
  );
}
