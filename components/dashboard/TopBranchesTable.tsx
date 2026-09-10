"use client";
import { useState } from "react";
import { compact, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow } from "@/lib/metrics";
import BranchDetailDrawer from "./BranchDetailDrawer";

type Row = Omit<BranchComparisonRow, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null };

function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

// Compact ranking table — Rank / Branch / Cash CDF / Cash USD / Performance % / Trend only.
// Previously also carried Products Received and Monthly Profit columns (plus a click-to-resort
// toggle between Performance and Monthly Profit); dropped both to keep the card narrow and
// scannable — Performance is the one ranking criterion every branch always has, unlike Monthly
// Profit (only populated for a single-calendar-month filter, "—" otherwise) or Received (a
// secondary operational figure, not core to "who's performing best").
const DEFAULT_VISIBLE = 5;

export default function TopBranchesTable({ rows, label, canViewBranchDetail }: { rows: Row[]; label: string; canViewBranchDetail: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const ranked = [...rows].sort((a, b) => b.performanceScore - a.performanceScore);
  // Display-only slice — the ranking itself (`ranked`, above) always covers every branch;
  // this just limits how many of those already-ranked rows are shown at once, same data either way.
  const visible = showAll ? ranked : ranked.slice(0, DEFAULT_VISIBLE);
  const hasMore = ranked.length > DEFAULT_VISIBLE;

  return (
    <>
      {/* Deliberately NOT height:"100%" on desktop — capped to DEFAULT_VISIBLE rows (with a
          "View All" toggle for the rest) keeps this card's natural content height small and
          predictable regardless of how many branches exist, instead of the old
          show-every-row-always approach, which made the whole Dashboard grow arbitrarily tall
          (and, with enough branches, pushed the footer far below the fold) as more branches were
          added. `.dash-panel-scroll` is kept in the className below (unchanged) since the
          ≤1080px mobile/tablet layout still relies on it for its own, deliberately-preserved
          fixed-height-with-internal-scroll behavior. */}
      <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column" }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 6, flex: "none" }}>
          <div><h3 style={{ fontSize: 13 }}>Top Performing Branches</h3><div className="sub" style={{ fontSize: 10.5 }}>{label}</div></div>
          {hasMore && (
            <button type="button" className="mini-btn" style={{ marginLeft: "auto" }} onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show Top 5" : `View All (${ranked.length})`}
            </button>
          )}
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
                  <th>#</th><th>Branch</th><th>Cash CDF</th><th>Cash USD</th><th>Perf.</th><th>Trend</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r, i) => {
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
                      <td className="num">{r.revenueUsd === null ? MASKED_AMOUNT : `$${compact(r.revenueUsd)}`}</td>
                      <td className="num"><b style={{ color }}>{r.performanceScore}</b></td>
                      <td className="num" style={{ color: trendUp ? "var(--good)" : "var(--crit)" }}>
                        {trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(0)}%
                      </td>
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
              {visible.map((r, i) => {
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
