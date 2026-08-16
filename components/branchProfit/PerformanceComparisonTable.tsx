"use client";
import { useEffect, useRef, useState } from "react";
import { fmt, money } from "@/lib/format";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import ExportToolbar from "@/components/shared/ExportToolbar";

type SortKey = "cash" | "profit" | "expenses" | "score";

function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// CDF and USD are never blended into one figure elsewhere in this app (no stored exchange
// rate) — Monthly Profit ranks by CDF amount first, USD only as a tiebreak for branches with no
// CDF entry, same convention as TopBranchesTable/getMonthlyProfitKpis. Branches with no entry
// this period sink to the bottom, not to the top as "0".
function profitSortValue(r: BranchMonthlyPerformanceRow): [number, number] {
  if (!r.monthlyProfit) return [-Infinity, -Infinity];
  return r.monthlyProfit.currency === "USD" ? [0, r.monthlyProfit.amount] : [r.monthlyProfit.amount, 0];
}

// Total Profit = the branch's submitted Monthly Profit plus its Opening Balance, matched by
// currency (a CDF profit entry adds Opening Balance CDF; a USD entry adds Opening Balance USD —
// never mixed, same rule as everywhere else money is handled in this app). Null whenever no
// Monthly Profit has been submitted for this branch/period — there's nothing to add the opening
// balance to, so this deliberately doesn't fall back to showing the opening balance alone as if
// it were profit.
function totalProfit(r: BranchMonthlyPerformanceRow): { amount: number; currency: "CDF" | "USD" } | null {
  if (!r.monthlyProfit) return null;
  const currency = r.monthlyProfit.currency as "CDF" | "USD";
  const opening = currency === "USD" ? r.openingBalanceUsd : r.openingBalanceCdf;
  return { amount: r.monthlyProfit.amount + opening, currency };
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
  const exportColumns = ["#", "Branch", "Opening Balance CDF", "Opening Balance USD", "Cash CDF", "Cash USD", "Expenses CDF", "Expenses USD", "Closing Balance CDF", "Closing Balance USD", "Received", "Distributed", "Monthly Profit", "Total Profit (Monthly Profit + Opening Balance)", "Performance Score", "Trend %"];
  const exportRows = ranked.map((r, i) => {
    const total = totalProfit(r);
    return [i + 1, r.branchName, r.openingBalanceCdf, r.openingBalanceUsd, r.cashCdf, r.cashUsd, r.expenseCdf, r.expenseUsd, r.openingBalanceCdf + r.cashCdf - r.expenseCdf, r.openingBalanceUsd + r.cashUsd - r.expenseUsd, r.productsReceivedQty, r.productsDistributedQty, r.monthlyProfit ? money(r.monthlyProfit.amount, r.monthlyProfit.currency as "CDF" | "USD") : "—", total ? money(total.amount, total.currency) : "—", r.performanceScore, r.trendPct.toFixed(1)];
  });

  // CDF and USD sums are kept separate throughout, same rule as every per-branch cell above —
  // a branch reporting Monthly Profit in USD never gets folded into another branch's CDF total.
  const sum = (f: (r: BranchMonthlyPerformanceRow) => number) => ranked.reduce((a, r) => a + f(r), 0);
  const totalsRow = {
    openingCdf: sum((r) => r.openingBalanceCdf), openingUsd: sum((r) => r.openingBalanceUsd),
    cashCdf: sum((r) => r.cashCdf), cashUsd: sum((r) => r.cashUsd),
    expenseCdf: sum((r) => r.expenseCdf), expenseUsd: sum((r) => r.expenseUsd),
    received: sum((r) => r.productsReceivedQty), distributed: sum((r) => r.productsDistributedQty),
    submittedCdf: sum((r) => r.monthlyProfit?.currency === "CDF" ? r.monthlyProfit.amount : 0),
    submittedUsd: sum((r) => r.monthlyProfit?.currency === "USD" ? r.monthlyProfit.amount : 0),
    totalProfitCdf: sum((r) => { const t = totalProfit(r); return t?.currency === "CDF" ? t.amount : 0; }),
    totalProfitUsd: sum((r) => { const t = totalProfit(r); return t?.currency === "USD" ? t.amount : 0; }),
    avgScore: ranked.length ? Math.round(sum((r) => r.performanceScore) / ranked.length) : 0,
  };
  const closingCdfTotal = totalsRow.openingCdf + totalsRow.cashCdf - totalsRow.expenseCdf;
  const closingUsdTotal = totalsRow.openingUsd + totalsRow.cashUsd - totalsRow.expenseUsd;
  const mixedCurrency = (cdf: number, usd: number) => cdf === 0 && usd === 0 ? "—" : [cdf !== 0 ? `${cdf} CDF` : "", usd !== 0 ? `$${usd}` : ""].filter(Boolean).join(" · ");
  exportRows.push([
    "", "TOTAL", totalsRow.openingCdf, totalsRow.openingUsd, totalsRow.cashCdf, totalsRow.cashUsd, totalsRow.expenseCdf, totalsRow.expenseUsd,
    closingCdfTotal, closingUsdTotal, totalsRow.received, totalsRow.distributed,
    mixedCurrency(totalsRow.submittedCdf, totalsRow.submittedUsd), mixedCurrency(totalsRow.totalProfitCdf, totalsRow.totalProfitUsd),
    totalsRow.avgScore, "",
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
              <th>#</th><th>Branch</th><th>Opening CDF</th><th>Opening USD</th><th>Cash CDF</th><th>Cash USD</th><th>Expenses</th>
              <th>Closing CDF</th><th>Closing USD</th>
              <th>Received</th><th>Distributed</th><th>Monthly Profit</th><th>Total Profit</th><th>Perf.</th><th>Trend</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((r, i) => {
              const trendUp = r.trendPct >= 0;
              const total = totalProfit(r);
              return (
                <tr key={r.branchId}>
                  <td className="num">{i + 1}</td>
                  <td className="t-name">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 2, background: r.branchColor, display: "inline-block", flexShrink: 0 }} />
                      {r.branchName}
                    </span>
                  </td>
                  <td className="num">{fmt(r.openingBalanceCdf)}</td>
                  <td className="num">${fmt(r.openingBalanceUsd)}</td>
                  <td className="num">{fmt(r.cashCdf)}</td>
                  <td className="num">${fmt(r.cashUsd)}</td>
                  <td className="num">{fmt(r.expenseCdf)} CDF{r.expenseUsd > 0 ? ` · $${fmt(r.expenseUsd)}` : ""}</td>
                  <td className="num"><b>{fmt(r.openingBalanceCdf + r.cashCdf - r.expenseCdf)}</b></td>
                  <td className="num"><b>${fmt(r.openingBalanceUsd + r.cashUsd - r.expenseUsd)}</b></td>
                  <td className="num">{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</td>
                  <td className="num">{r.productsDistributedQty ? fmt(r.productsDistributedQty) : "—"}</td>
                  <td className="num">
                    <div style={{ lineHeight: 1.5 }}>
                      <div className="t-sub" style={{ fontSize: 10.5 }}>
                        Opening: {r.monthlyProfit
                          ? money(r.monthlyProfit.currency === "USD" ? r.openingBalanceUsd : r.openingBalanceCdf, r.monthlyProfit.currency as "CDF" | "USD")
                          : `${fmt(r.openingBalanceCdf)} CDF · $${fmt(r.openingBalanceUsd)}`}
                      </div>
                      <div>Submitted: {r.monthlyProfit ? <b>{money(r.monthlyProfit.amount, r.monthlyProfit.currency as "CDF" | "USD")}</b> : "—"}</div>
                    </div>
                  </td>
                  <td className="num">{total ? <b>{money(total.amount, total.currency)}</b> : "—"}</td>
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
              <td>Total — {ranked.length} branch{ranked.length === 1 ? "" : "es"}</td>
              <td className="num">{fmt(totalsRow.openingCdf)}</td>
              <td className="num">${fmt(totalsRow.openingUsd)}</td>
              <td className="num">{fmt(totalsRow.cashCdf)}</td>
              <td className="num">${fmt(totalsRow.cashUsd)}</td>
              <td className="num">{fmt(totalsRow.expenseCdf)} CDF{totalsRow.expenseUsd > 0 ? ` · $${fmt(totalsRow.expenseUsd)}` : ""}</td>
              <td className="num">{fmt(closingCdfTotal)}</td>
              <td className="num">${fmt(closingUsdTotal)}</td>
              <td className="num">{fmt(totalsRow.received)}</td>
              <td className="num">{fmt(totalsRow.distributed)}</td>
              <td className="num">
                {totalsRow.submittedCdf === 0 && totalsRow.submittedUsd === 0 ? "—" : (
                  <div style={{ lineHeight: 1.5 }}>
                    {totalsRow.submittedCdf !== 0 && <div>{fmt(totalsRow.submittedCdf)} CDF</div>}
                    {totalsRow.submittedUsd !== 0 && <div>${fmt(totalsRow.submittedUsd)}</div>}
                  </div>
                )}
              </td>
              <td className="num">
                {totalsRow.totalProfitCdf === 0 && totalsRow.totalProfitUsd === 0 ? "—" : (
                  <div style={{ lineHeight: 1.5 }}>
                    {totalsRow.totalProfitCdf !== 0 && <div>{fmt(totalsRow.totalProfitCdf)} CDF</div>}
                    {totalsRow.totalProfitUsd !== 0 && <div>${fmt(totalsRow.totalProfitUsd)}</div>}
                  </div>
                )}
              </td>
              <td className="num">{totalsRow.avgScore} <span className="t-sub">avg</span></td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div style={{ marginTop: 10, padding: "10px 12px", background: "var(--brand-soft)", borderRadius: 10, display: "flex", gap: 20, alignItems: "baseline", flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 650 }}>Total Profit — all branches, {MONTH_NAMES[month - 1]} {year}:</span>
        {totalsRow.totalProfitCdf === 0 && totalsRow.totalProfitUsd === 0 ? (
          <span className="t-sub">No Monthly Profit submitted yet this period.</span>
        ) : (
          <span style={{ fontSize: 15, fontWeight: 700 }}>
            {totalsRow.totalProfitCdf !== 0 && <>{fmt(totalsRow.totalProfitCdf)} CDF</>}
            {totalsRow.totalProfitCdf !== 0 && totalsRow.totalProfitUsd !== 0 && " · "}
            {totalsRow.totalProfitUsd !== 0 && <>${fmt(totalsRow.totalProfitUsd)}</>}
          </span>
        )}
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
        Opening Balance is each branch&apos;s carried-forward position as of the 1st of {MONTH_NAMES[month - 1]} {year} — not this month&apos;s activity. Set per branch via &quot;Branch Opening Balances&quot; above. Closing Balance = Opening + Cash Collected − Expenses for the selected month. Total Profit = the submitted Monthly Profit + Opening Balance (same currency) — blank until a Monthly Profit has been recorded for that branch/period.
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
