import Icon from "@/components/shared/Icon";
import { fmt } from "@/lib/format";
import type { Section, BranchManagerKpis, BranchManagerRank } from "@/lib/branchManagerDashboard";
import { WidgetError } from "./WidgetErrorBoundary";

function Kpi({ icon, tone, label, children }: { icon: string; tone: string; label: string; children: React.ReactNode }) {
  return (
    <div className={`card bm-kpi tone-${tone}`}>
      <div className="bm-kpi-ico"><Icon name={icon} size={20} /></div>
      <div className="bm-kpi-body">
        <div className="bm-kpi-label">{label}</div>
        {children}
      </div>
    </div>
  );
}

// KPI cards — every figure straight from the loader's canonical sources (see
// lib/branchManagerDashboard.ts). No section ever shows a fabricated 0: a failed section shows
// the Retry notice, a masked one (no finance:view) says so.
// `showCash` (2026-09-23 "final UI fix"): the Branch Manager DASHBOARD no longer shows the
// Available Cash card at all — Goods on Hand · Your Branch Rank only (.bm-kpi-row-2; the Last
// Daily Report card left with the Daily Reports feature, 2026-10-02). My Branch keeps it. The loader and the canonical cash chain are untouched;
// this is presentation only.
// The branch balance left this row on 2026-10-02 ("Branch Manager mobile UI redesign"): it is now
// BranchBalanceCards — the same `kpis.balanceCdf` / `kpis.balanceUsd`, as two separate cards.
export default function BranchKpiRow({ kpis, rank, showCash = true }: { kpis: Section<BranchManagerKpis>; rank: Section<BranchManagerRank>; showCash?: boolean }) {
  return (
    <div className={`bm-kpi-row${showCash ? "" : " bm-kpi-row-2"}`}>
      {kpis.ok ? (
        <>
          {showCash && (
            <Kpi icon="finance" tone="info" label="Available Cash">
              {kpis.data.availableCash ? (
                <>
                  <div className="bm-kpi-val num">{fmt(kpis.data.availableCash.cdf)} CDF</div>
                  <div className="bm-kpi-sub num">${fmt(kpis.data.availableCash.usd, 2)} USD</div>
                </>
              ) : (
                <div className="bm-kpi-sub">Requires Finance access</div>
              )}
            </Kpi>
          )}
          <Kpi icon="inventory" tone="warn" label="Goods on Hand">
            <div className="bm-kpi-val num">{fmt(kpis.data.goodsUnits)} items</div>
            <div className="bm-kpi-sub num">Est. value: {fmt(kpis.data.stockValueCdf)} CDF{kpis.data.stockValueUsd ? ` · $${fmt(kpis.data.stockValueUsd, 2)}` : ""}</div>
          </Kpi>
        </>
      ) : (
        <div className={showCash ? "bm-kpi-span2" : ""}><WidgetError /></div>
      )}
      {rank.ok ? (
        <Kpi icon="trophy" tone="gold" label="Your Branch Rank">
          {rank.data ? (
            <>
              <div className="bm-kpi-val num">#{rank.data.rank}</div>
              <div className="bm-kpi-sub">of {rank.data.total} Branches · {rank.data.period}</div>
            </>
          ) : (
            <div className="bm-kpi-sub">Rank unavailable</div>
          )}
        </Kpi>
      ) : <WidgetError />}
    </div>
  );
}
