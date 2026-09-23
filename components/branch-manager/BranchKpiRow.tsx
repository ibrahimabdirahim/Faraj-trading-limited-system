import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import { fmt } from "@/lib/format";
import type { Section, BranchManagerKpis, BranchManagerRank, BranchManagerLatestReport } from "@/lib/branchManagerDashboard";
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
// Available Cash card at all — Outstanding Balance · Goods on Hand · Last Daily Report · Your
// Branch Rank only. My Branch keeps it. The loader and the canonical cash chain are untouched;
// this is presentation only.
export default function BranchKpiRow({ kpis, rank, latestReport, showCash = true }: { kpis: Section<BranchManagerKpis>; rank: Section<BranchManagerRank>; latestReport: Section<BranchManagerLatestReport>; showCash?: boolean }) {
  return (
    <div className={`bm-kpi-row${showCash ? "" : " bm-kpi-row-4"}`}>
      {kpis.ok ? (
        <>
          <Kpi icon="coins" tone="good" label="Outstanding Balance">
            <div className="bm-kpi-val num">{fmt(kpis.data.balanceCdf)} CDF</div>
            <div className="bm-kpi-sub num">${fmt(kpis.data.balanceUsd, 2)} USD</div>
          </Kpi>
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
        <div className={showCash ? "bm-kpi-span3" : "bm-kpi-span2"}><WidgetError /></div>
      )}
      {latestReport.ok ? (
        <Kpi icon="report" tone="purple" label="Last Daily Report">
          {latestReport.data ? (
            <>
              <div className="bm-kpi-val">{latestReport.data.date}</div>
              <div style={{ marginTop: 4 }}><StatusBadge status={latestReport.data.status} tone={latestReport.data.status === "approved" ? "approved" : "pending"} label={latestReport.data.status === "approved" ? "Approved" : "Submitted"} /></div>
            </>
          ) : (
            <div className="bm-kpi-sub">No report submitted · <Link href="/branch-manager/daily-reports">Create Daily Report →</Link></div>
          )}
        </Kpi>
      ) : <WidgetError />}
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
