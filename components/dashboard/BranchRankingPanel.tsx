"use client";
import { useMemo, useState } from "react";
import { compact, fmt } from "@/lib/format";
import type { OverallBranchRow } from "@/lib/metrics";
import BranchDetailDrawer from "./BranchDetailDrawer";

const SORTS: { key: "totalCashCdf" | "overallScore" | "reportsSubmitted"; label: string }[] = [
  { key: "totalCashCdf", label: "Total Cash Collected" },
  { key: "overallScore", label: "Overall Performance" },
  { key: "reportsSubmitted", label: "Reports Submitted" },
];

const MEDAL = ["🥇", "🥈", "🥉"];

// Four-tier read on the overall score — Excellent/Good/Average/Needs Improvement — rather
// than a plain pass/fail scale, since this ranks all-time performance across every branch.
function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

export default function BranchRankingPanel({ rows }: { rows: OverallBranchRow[] }) {
  const [sortKey, setSortKey] = useState<(typeof SORTS)[number]["key"]>("overallScore");
  const [openId, setOpenId] = useState<string | null>(null);

  const sorted = useMemo(() => [...rows].sort((a, b) => b[sortKey] - a[sortKey]), [rows, sortKey]);

  return (
    <>
      <div className="card" style={{ padding: 18 }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 14 }}>
          <div><h3>Branch Ranking</h3><div className="sub">All-time performance — click a branch for full detail</div></div>
          <select className="field" style={{ width: "auto" }} value={sortKey} onChange={(e) => setSortKey(e.target.value as (typeof SORTS)[number]["key"])}>
            {SORTS.map((s) => <option key={s.key} value={s.key}>Sort by {s.label}</option>)}
          </select>
        </div>

        {sorted.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: 13, padding: "16px 0" }}>No active branches yet.</div>
        ) : (
          <div className="rank-grid">
            {sorted.map((r, i) => {
              const color = scoreColor(r.overallScore);
              return (
                <button className="rank-card" key={r.id} onClick={() => setOpenId(r.id)}>
                  <div className="rank-card-top">
                    <span className={`rank-badge ${i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : ""}`}>{i < 3 ? MEDAL[i] : r.rank}</span>
                    <span className="rank-card-name">{r.name}</span>
                  </div>
                  <div className="rank-card-metric">
                    <span className="rank-card-label">Overall Revenue</span>
                    <span className="rank-card-value">{compact(r.totalCashCdf)} CDF</span>
                  </div>
                  <div className="rank-card-metric">
                    <span className="rank-card-label">Cash Collected</span>
                    <span className="rank-card-value cash">{compact(r.totalCashCdf)} CDF <i>·</i> ${fmt(r.totalCashUsd)}</span>
                  </div>
                  <div className="rank-card-metric">
                    <span className="rank-card-label">Today&apos;s Collection</span>
                    <span className="rank-card-value today">{compact(r.todayCdf)} CDF{r.todayUsd ? <> <i>·</i> ${fmt(r.todayUsd)}</> : null}</span>
                  </div>
                  <div className="rank-card-foot">
                    <span>Overall Score</span>
                    <b style={{ color }}>{r.overallScore}/100</b>
                  </div>
                  <div className="rank-card-progress"><i style={{ width: `${Math.max(2, r.overallScore)}%`, background: color }} /></div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <BranchDetailDrawer branchId={openId} branchName={rows.find((r) => r.id === openId)?.name ?? ""} onClose={() => setOpenId(null)} />
    </>
  );
}
