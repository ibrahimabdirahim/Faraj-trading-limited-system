"use client";
import { useMemo, useState } from "react";
import { compact, fmt, fmtDateInput, MASKED_AMOUNT } from "@/lib/format";
import type { BranchComparisonRow, DateRangePreset } from "@/lib/metrics";
import BranchDetailDrawer from "./BranchDetailDrawer";

// revenueCdf/revenueUsd come back null (never the real number) when the viewer lacks
// finance:view — see maskRevenue in lib/metrics.ts, applied server-side before this ever reaches
// the client, both on the initial load and on every /api/branch-comparison refetch.
type Row = Omit<BranchComparisonRow, "revenueCdf" | "revenueUsd"> & { revenueCdf: number | null; revenueUsd: number | null; pctDiffVsTop: number };

const PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
];

const SORTS: { key: "revenueCdf" | "performanceScore" | "reportsSubmitted"; label: string }[] = [
  { key: "revenueCdf", label: "Cash Collected" },
  { key: "performanceScore", label: "Performance Score" },
  { key: "reportsSubmitted", label: "Reports Submitted" },
];

const MEDAL = ["🥇", "🥈", "🥉"];

function scoreColor(score: number): string {
  if (score >= 85) return "var(--good)";
  if (score >= 65) return "var(--info)";
  if (score >= 40) return "var(--warn)";
  return "var(--crit)";
}

const today = () => fmtDateInput(new Date());

export default function BranchRankingPanel({ initialRows, initialLabel, canViewBranchDetail, canViewFinance }: { initialRows: Row[]; initialLabel: string; canViewBranchDetail: boolean; canViewFinance: boolean }) {
  // "Cash Collected" sort is only offered when the viewer can actually see the cash figures it
  // sorts by — revenueCdf comes back null (masked) otherwise, which can't be sorted numerically.
  const sorts = canViewFinance ? SORTS : SORTS.filter((s) => s.key !== "revenueCdf");
  // Defaults to "This Week" — never "Today" — so the comparison never silently narrows to a
  // single day unless the user explicitly asks for it.
  const [preset, setPreset] = useState<DateRangePreset>("week");
  const [customMode, setCustomMode] = useState<"single" | "range" | null>(null);
  const [customFrom, setCustomFrom] = useState(today());
  const [customTo, setCustomTo] = useState(today());
  const [sortKey, setSortKey] = useState<(typeof SORTS)[number]["key"]>("performanceScore");
  const [openId, setOpenId] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>(initialRows);
  const [label, setLabel] = useState(initialLabel);
  const [loading, setLoading] = useState(false);

  async function load(p: DateRangePreset, from?: string, to?: string) {
    setLoading(true);
    const qs = new URLSearchParams({ preset: p, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    try {
      const res = await fetch(`/api/branch-comparison?${qs}`);
      if (res.ok) {
        const body = await res.json() as { rows: Row[]; label: string };
        setRows(body.rows);
        setLabel(body.label);
      }
    } finally {
      setLoading(false);
    }
  }

  function selectPreset(p: DateRangePreset) {
    setPreset(p);
    setCustomMode(null);
    load(p);
  }

  function selectCustomSingle() {
    setPreset("custom");
    setCustomMode("single");
    load("custom", customFrom, customFrom);
  }

  function selectCustomRange() {
    setPreset("custom");
    setCustomMode("range");
    load("custom", customFrom, customTo);
  }

  function onCustomFromChange(v: string) {
    setCustomFrom(v);
    if (customMode === "single") load("custom", v, v);
    else if (customMode === "range" && v <= customTo) load("custom", v, customTo);
  }

  function onCustomToChange(v: string) {
    setCustomTo(v);
    if (customMode === "range" && customFrom <= v) load("custom", customFrom, v);
  }

  const sorted = useMemo(() => [...rows].sort((a, b) => (b[sortKey] ?? 0) - (a[sortKey] ?? 0)), [rows, sortKey]);

  return (
    <>
      <div className="card" style={{ padding: 18 }}>
        <div className="card-head" style={{ padding: 0, marginBottom: 14 }}>
          <div><h3>Branch Comparison</h3><div className="sub">{label}{canViewBranchDetail ? " — click a branch for full detail" : ""}</div></div>
          <select className="field" style={{ width: "auto" }} value={sortKey} onChange={(e) => setSortKey(e.target.value as (typeof SORTS)[number]["key"])}>
            {sorts.map((s) => <option key={s.key} value={s.key}>Sort by {s.label}</option>)}
          </select>
        </div>

        <div className="rank-filter-bar">
          {PRESETS.map((p) => (
            <button key={p.key} className={`rank-filter-btn ${preset === p.key && !customMode ? "active" : ""}`} onClick={() => selectPreset(p.key)}>{p.label}</button>
          ))}
          <button className={`rank-filter-btn ${customMode === "single" ? "active" : ""}`} onClick={selectCustomSingle}>Custom Date</button>
          <button className={`rank-filter-btn ${customMode === "range" ? "active" : ""}`} onClick={selectCustomRange}>Custom Date Range</button>

          {customMode === "single" && (
            <div className="rank-filter-dates">
              <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={today()} onChange={(e) => onCustomFromChange(e.target.value)} />
            </div>
          )}
          {customMode === "range" && (
            <div className="rank-filter-dates">
              <input type="date" className="field" style={{ width: "auto" }} value={customFrom} max={customTo} onChange={(e) => onCustomFromChange(e.target.value)} />
              <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
              <input type="date" className="field" style={{ width: "auto" }} value={customTo} min={customFrom} max={today()} onChange={(e) => onCustomToChange(e.target.value)} />
            </div>
          )}
        </div>

        {sorted.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: 13, padding: "16px 0" }}>No active branches yet.</div>
        ) : (
          <div className={`rank-list ${loading ? "loading" : ""}`}>
            {sorted.map((r, i) => {
              const color = scoreColor(r.performanceScore);
              const topClass = i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : "";
              const diffLabel = i === 0 ? "Leading" : `${r.pctDiffVsTop.toFixed(0)}% vs #1`;
              return (
                <button
                  className={`rank-row ${topClass}`} key={r.id}
                  onClick={() => { if (canViewBranchDetail) setOpenId(r.id); }}
                  style={canViewBranchDetail ? undefined : { cursor: "default" }}
                >
                  <span className={`rank-badge ${topClass}`}>{i < 3 ? MEDAL[i] : i + 1}</span>

                  <span className="rank-row-name">
                    <b>{r.name}</b>
                    <span>{r.manager || "No manager"} · {r.reportsSubmitted} report{r.reportsSubmitted === 1 ? "" : "s"} submitted</span>
                  </span>

                  <span className="rank-row-metric m1">
                    <span className="rank-row-metric-label">Cash Collected (USD)</span>
                    <span className="rank-row-metric-value">{r.revenueUsd === null ? MASKED_AMOUNT : `$${fmt(r.revenueUsd)}`}</span>
                  </span>

                  <span className="rank-row-metric m2">
                    <span className="rank-row-metric-label">Cash Collected (CDF)</span>
                    <span className="rank-row-metric-value">{r.revenueCdf === null ? MASKED_AMOUNT : `${compact(r.revenueCdf)} CDF`}</span>
                  </span>

                  <span className="rank-row-metric m3">
                    <span className="rank-row-metric-label">Products Received</span>
                    <span className="rank-row-metric-value">{r.productsReceivedQty ? fmt(r.productsReceivedQty) : "—"}</span>
                  </span>

                  <span className="rank-row-score">
                    <span className="rank-row-score-top"><span>Score</span><b style={{ color }}>{r.performanceScore}/100</b></span>
                    <span className="rank-row-progress"><i style={{ width: `${Math.max(2, r.progressPct)}%`, background: color }} /></span>
                    <span className={`rank-row-diff ${i === 0 ? "lead" : "behind"}`}>{diffLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {canViewBranchDetail && (
        <BranchDetailDrawer branchId={openId} branchName={rows.find((r) => r.id === openId)?.name ?? ""} onClose={() => setOpenId(null)} />
      )}
    </>
  );
}
