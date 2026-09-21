"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import NegativeBalanceBadge from "@/components/shared/NegativeBalanceBadge";
import { fmt, fmtDate } from "@/lib/format";
import BranchGoodsDetailModal from "@/components/branches/accounts/BranchGoodsDetailModal";

export type BranchOverviewRow = {
  id: string; name: string; color: string; manager: string; rank: number;
  cashCdf: number; cashUsd: number;
  balanceCdf: number; balanceUsd: number;
  lastReport: Date | null;
  trendPct: number;
  riskLevel: "High" | "Medium" | "Low";
};

const RISK_TONE = { High: "blocked", Medium: "pending", Low: "approved" } as const;

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  rank: (r: BranchOverviewRow) => r.rank, name: (r: BranchOverviewRow) => r.name, cash: (r: BranchOverviewRow) => r.cashCdf,
  balanceCdf: (r: BranchOverviewRow) => r.balanceCdf, balanceUsd: (r: BranchOverviewRow) => r.balanceUsd,
  lastReport: (r: BranchOverviewRow) => (r.lastReport ? new Date(r.lastReport).getTime() : null),
  performance: (r: BranchOverviewRow) => r.trendPct,
  // Risk is an ordinal level, so it sorts Low < Medium < High rather than alphabetically.
  risk: (r: BranchOverviewRow) => ({ Low: 1, Medium: 2, High: 3 })[r.riskLevel],
};

export default function BranchPerformanceOverviewTable({ rows, canViewDetail }: { rows: BranchOverviewRow[]; canViewDetail: boolean }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const [viewing, setViewing] = useState<string | null>(null);

  return (
    <div className="card" style={{ padding: 0 }}>
      <div className="card-head" style={{ padding: "14px 16px 10px" }}>
        <div><h3 style={{ fontSize: 14 }}>Branch Performance Overview</h3></div>
        <Link href="/branches/accounts" className="btn" style={{ padding: "5px 11px", fontSize: 12 }}>View All Branches →</Link>
      </div>
      <div className="table-wrap">
        {/* Hidden on mobile (.branch-ov-table, app/globals.css) in favor of the card list below
            (§13) — same rows, same real Prisma-sourced fields, never a squeezed desktop table. */}
        <table className="ov-perf-table branch-ov-table">
          <thead>
            <tr>
              {h("Rank", "rank")}
              {h("Branch", "name")}
              {h("Today&apos;s Cash", "cash")}
              {h("Outstanding CDF", "balanceCdf")}
              {h("Outstanding USD", "balanceUsd")}
              {h("Last Report", "lastReport")}
              {h("Performance", "performance")}
              {h("Risk", "risk")}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const trendUp = r.trendPct >= 0;
              return (
                <tr key={r.id}>
                  <td className="num t-sub">{r.rank}</td>
                  <td className="t-name">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 2, background: r.color, display: "inline-block", flexShrink: 0 }} />
                      {r.name}
                    </span>
                  </td>
                  <td className="num">{r.cashCdf ? fmt(r.cashCdf) : "—"}</td>
                  <td className="num" style={{ fontWeight: 700, color: r.balanceCdf < 0 ? "var(--crit)" : "var(--text)" }}>
                    {fmt(r.balanceCdf)}{r.balanceCdf < 0 && <NegativeBalanceBadge />}
                  </td>
                  <td className="num" style={{ fontWeight: 700, color: r.balanceUsd < 0 ? "var(--crit)" : "var(--text)" }}>
                    {r.balanceUsd ? `$${fmt(r.balanceUsd, 2)}` : "—"}{r.balanceUsd < 0 && <NegativeBalanceBadge />}
                  </td>
                  <td className="t-sub">{r.lastReport ? fmtDate(r.lastReport) : "—"}</td>
                  <td className="num" style={{ color: trendUp ? "var(--good)" : "var(--crit)", fontWeight: 650 }}>
                    {trendUp ? "▲" : "▼"} {Math.abs(r.trendPct).toFixed(1)}%
                  </td>
                  <td><StatusBadge status={r.riskLevel} tone={RISK_TONE[r.riskLevel]} label={r.riskLevel} /></td>
                  <td>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      {canViewDetail && <button className="icon-btn" title="View" aria-label="View" onClick={() => setViewing(r.id)}><Icon name="eye" size={14} /></button>}
                      <Link href="/monthly-branch-profit" className="icon-btn" title="Performance" aria-label="Performance"><Icon name="chart" size={14} /></Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {/* Mobile card list (§13, .branch-ov-mobile-list hidden ≥769px) — getBranchMetrics()
          (lib/metrics.ts) only ever returns active:true branches (see that function's own
          `where` clause), so every row here genuinely is an active branch — "Active" is never a
          fabricated label. cashCdf/cashUsd are the SAME dual-currency "Today's Cash" figures the
          desktop table's own "Today's Cash" column reads (that column only shows cashCdf; USD is
          real, already-computed data BranchMetric carries too, just not previously surfaced).
          Tappable, same as the desktop row's own "View" icon-button — opens the identical
          BranchGoodsDetailModal. */}
      <div className="branch-ov-mobile-list">
        {rows.map((r) => (
          <button
            key={r.id} type="button" className="bov-card"
            onClick={() => canViewDetail && setViewing(r.id)}
            style={canViewDetail ? undefined : { cursor: "default" }}
          >
            <div className="bov-card-top">
              <span className="bov-card-name">
                <span style={{ width: 7, height: 7, borderRadius: 2, background: r.color, display: "inline-block", flexShrink: 0 }} />
                {r.name}
              </span>
              <StatusBadge status="Active" tone="approved" label="Active" />
            </div>
            {r.manager && <div className="bov-card-sub">{r.manager}</div>}
            <div className="bov-card-cash">
              <div>
                <div className="bov-card-cash-label">Cash (CDF)</div>
                <div className="bov-card-cash-val">{r.cashCdf ? fmt(r.cashCdf) : "—"}</div>
              </div>
              <div>
                <div className="bov-card-cash-label">Cash (USD)</div>
                <div className="bov-card-cash-val">{r.cashUsd ? `$${fmt(r.cashUsd, 2)}` : "—"}</div>
              </div>
            </div>
          </button>
        ))}
      </div>
      {viewing && <BranchGoodsDetailModal branchId={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
