"use client";
import { useState } from "react";
import { compact, fmt, money, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow } from "@/lib/metrics";
import BranchDetailDrawer from "./BranchDetailDrawer";

type Row = Omit<BranchComparisonRow, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null };

function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// CDF and USD are never blended into one figure elsewhere in this app (no stored exchange
// rate) — ranked by CDF amount first, USD only as a tiebreak for branches with no CDF entry,
// same convention as getCompanyExpenseBreakdown's category ranking in lib/expenses.ts. Branches
// with no entry this period (monthlyProfit: null) sink to the bottom, not to the top as "0".
function profitSortValue(r: Row): [number, number] {
  if (!r.monthlyProfit) return [-Infinity, -Infinity];
  return r.monthlyProfit.currency === "USD" ? [0, r.monthlyProfit.amount] : [r.monthlyProfit.amount, 0];
}

// Real ranking table (Rank / Branch / Cash Collected / Products Received / Performance % /
// Trend / Monthly Profit) — "Products Received" rather than "sold": this app has no units-sold
// tracking at the branch level (Daily Reports record cash collected only), so
// productsReceivedQty (already computed in getBranchComparison) is the closest real number, not
// a fabricated one. Monthly Profit is the OFFICIAL, manually-entered figure (see
// MonthlyBranchProfit) — only populated when the dashboard's filter resolves to a single
// calendar month; "—" otherwise or when a branch hasn't reported yet.
export default function TopBranchesTable({ rows, label, canViewBranchDetail }: { rows: Row[]; label: string; canViewBranchDetail: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<"performance" | "profit">("performance");
  const hasAnyProfit = rows.some((r) => r.monthlyProfit);
  const ranked = [...rows].sort((a, b) => (
    sortBy === "profit"
      ? (profitSortValue(b)[0] - profitSortValue(a)[0]) || (profitSortValue(b)[1] - profitSortValue(a)[1])
      : b.performanceScore - a.performanceScore
  ));

  return (
    <>
      {/* Deliberately NOT height:"100%" on desktop — with more real branches than the old fixed
          ~220px budget assumed, forcing this card to exactly fill that budget silently squeezed
          it down to a couple of visible rows behind a scrollbar easy to miss (a nested scroll
          trap). On desktop (app/globals.css's `.dash-branches-section .dash-panel-scroll` override)
          this card now renders at its own natural height — every row visible — and .content's
          own single outer scroll handles the case where that makes the whole Dashboard taller
          than the viewport. `.dash-panel-scroll` is kept in the className below (unchanged) since
          the ≤1080px mobile/tablet layout still relies on it for its own, deliberately-preserved
          fixed-height-with-internal-scroll behavior. */}
      <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column" }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 6, flex: "none" }}>
          <div><h3 style={{ fontSize: 13 }}>Top Performing Branches</h3><div className="sub" style={{ fontSize: 10.5 }}>{label}</div></div>
        </div>

        {ranked.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: 12, padding: "10px 0" }}>No active branches yet.</div>
        ) : (
          <div className="dash-panel-scroll table-wrap">
            {/* branch-table-desktop, not the shared .dash-table class alone — .dash-table is also
                used by SupplierPaymentSummaryWidget/PerformanceComparisonTable, which have no
                mobile card-list fallback; this extra class scopes the ≤768px hide to only THIS
                table, never those. */}
            <table className="dash-table branch-table-desktop">
              <thead>
                <tr>
                  <th>#</th><th>Branch</th><th>Cash</th><th>Received</th>
                  <th style={{ cursor: "pointer" }} title="Click to rank by performance score" onClick={() => setSortBy("performance")}>
                    Perf.{sortBy === "performance" && " ▾"}
                  </th>
                  <th>Trend</th>
                  {hasAnyProfit && (
                    <th style={{ cursor: "pointer" }} title="Click to rank by Monthly Profit" onClick={() => setSortBy("profit")}>
                      Monthly Profit{sortBy === "profit" && " ▾"}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {ranked.map((r, i) => {
                  const color = scoreColor(r.performanceScore);
                  const trendUp = r.trendPct >= 0;
                  return (
                    <tr
                      key={r.id}
                      style={canViewBranchDetail ? { cursor: "pointer" } : undefined}
                      onClick={() => { if (canViewBranchDetail) setOpenId(r.id); }}
                    >
                      <td className="num">{i + 1}</td>
                      <td className="t-name">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <span style={{ width: 7, height: 7, borderRadius: 2, background: r.color, display: "inline-block", flexShrink: 0 }} />
                          {r.name}
                        </span>
                      </td>
                      <td className="num">{r.revenueCdf === null ? MASKED_AMOUNT : compact(r.revenueCdf)}</td>
                      <td className="num">{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</td>
                      <td className="num"><b style={{ color }}>{r.performanceScore}</b></td>
                      <td className="num" style={{ color: trendUp ? "var(--good)" : "var(--crit)" }}>
                        {trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(0)}%
                      </td>
                      {hasAnyProfit && (
                        <td className="num">{r.monthlyProfit ? money(r.monthlyProfit.amount, r.monthlyProfit.currency as "CDF" | "USD") : "—"}</td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Mobile-only compact card list — same `ranked` array as the table above, zero extra
                fetch, just a second, narrower-screen-friendly presentation of the same rows (see
                .mobile-branch-list in globals.css, table hidden / list shown only ≤768px). A plain
                table forces horizontal scrolling on a phone; this reflows the same 4 key facts
                (rank, cash, performance, trend) into one readable row per branch instead. */}
            <div className="mobile-branch-list">
              {ranked.map((r, i) => {
                const color = scoreColor(r.performanceScore);
                const trendUp = r.trendPct >= 0;
                return (
                  <button
                    key={r.id} className="mbl-row"
                    disabled={!canViewBranchDetail}
                    onClick={() => { if (canViewBranchDetail) setOpenId(r.id); }}
                  >
                    <div className="mbl-row-top">
                      <span className="mbl-rank">{i + 1}</span>
                      <span className="mbl-dot" style={{ background: r.color }} />
                      <span className="mbl-name">{r.name}</span>
                      <span className="mbl-perf" style={{ color }}>{r.performanceScore}</span>
                    </div>
                    <div className="mbl-row-bottom">
                      <span>Cash: {r.revenueCdf === null ? MASKED_AMOUNT : compact(r.revenueCdf)}</span>
                      <span style={{ color: trendUp ? "var(--good)" : "var(--crit)" }}>{trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(0)}%</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {canViewBranchDetail && (
        <BranchDetailDrawer branchId={openId} branchName={rows.find((r) => r.id === openId)?.name ?? ""} onClose={() => setOpenId(null)} />
      )}
    </>
  );
}
