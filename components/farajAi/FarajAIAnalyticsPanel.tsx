"use client";
import { useEffect, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import SummaryCard from "@/components/shared/SummaryCard";
import EmptyState from "@/components/shared/EmptyState";
import { fmt, compact } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { useDateRangeFilter } from "@/lib/useUrlFilters";
import { getFarajAIAnalyticsAction } from "@/app/aiActions";
import type { FarajAIAnalytics, FarajAIAnalyticsPreset } from "@/lib/aiAnalytics";

const PRESETS: { value: FarajAIAnalyticsPreset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "last7", label: "Last 7 Days" },
  { value: "last30", label: "Last 30 Days" },
  { value: "thisMonth", label: "This Month" },
  { value: "allTime", label: "All Time" },
  { value: "custom", label: "Custom" },
];

const GRID = "var(--border)";
const AXIS = "var(--muted)";

// Response time is logged in whole milliseconds (AiUsageLog.responseMs) — shown in seconds once
// it's large enough that milliseconds stop being a readable unit, matching fmtQty/compact's own
// "switch representation once the raw number stops being readable" convention elsewhere in this
// app. Never fabricated: null in, "—" out.
function fmtResponseTime(ms: number | null): string {
  if (ms == null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${fmt(ms)}ms`;
}

function fmtPct(v: number | null): string {
  return v == null ? "—" : `${v.toFixed(1)}%`;
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { dataKey: string; value: number; color: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 3 }}>{label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} style={{ display: "flex", gap: 8, justifyContent: "space-between" }}>
          <span style={{ color: p.color, fontWeight: 600 }}>{p.dataKey === "successful" ? "Successful" : "Failed"}</span>
          <span style={{ fontWeight: 700 }}>{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export default function FarajAIAnalyticsPanel({ tz }: { tz: string }) {
  const { preset, customFrom, customTo, onChange } = useDateRangeFilter<FarajAIAnalyticsPreset>("last7", tz);
  const [data, setData] = useState<FarajAIAnalytics | null>(null);
  const [periodLabel, setPeriodLabel] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Loading only ever transitions true -> false inside this effect's own async continuation
  // (never synchronously in the effect body itself, which react-hooks' set-state-in-effect rule
  // correctly flags as a cascading-render risk) — the true transition happens directly in the
  // filter change handlers below (selectPreset/selectCustomDate), a real event handler, which is
  // always a safe place to call setState. This mirrors every other "fetch on open/selection
  // change" effect already in this codebase (e.g. RecordBranchPaymentForm's own balance-fetch
  // effect), none of which set loading state synchronously inside the effect either.
  useEffect(() => {
    // No "custom range missing its dates" guard needed here — useDateRangeFilter's own
    // customFrom/customTo always default to today's date when absent from the URL, so both are
    // guaranteed non-empty; resolveFarajAIAnalyticsRange treats "custom" + two valid dates as a
    // real (if possibly single-day) range in every case.
    let cancelled = false;
    getFarajAIAnalyticsAction({ preset, customFrom, customTo })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) { setData(res.data); setPeriodLabel(res.label); setError(null); }
        else setError(res.error);
      })
      .catch(() => { if (!cancelled) setError("Could not load Faraj AI analytics. Please try again."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [preset, customFrom, customTo]);

  function selectPreset(p: FarajAIAnalyticsPreset) {
    setLoading(true);
    setError(null);
    onChange(p, customFrom, customTo);
  }
  function selectCustomDate(from: string, to: string) {
    setLoading(true);
    setError(null);
    onChange("custom", from, to);
  }

  return (
    <>
      <div className="card" style={{ padding: 14, marginBottom: 16, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {PRESETS.map((p) => (
          <button
            key={p.value} type="button" className={`btn ${preset === p.value ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }}
            onClick={() => selectPreset(p.value)}
          >
            {p.label}
          </button>
        ))}
        {preset === "custom" && (
          <>
            <input type="date" className="field" style={{ width: "auto" }} value={customFrom} onChange={(e) => selectCustomDate(e.target.value, customTo)} aria-label="Start date" />
            <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
            <input type="date" className="field" style={{ width: "auto" }} value={customTo} onChange={(e) => selectCustomDate(customFrom, e.target.value)} aria-label="End date" />
          </>
        )}
        {/* Shows "Updating…" during a filter-change refetch even while the previous period's data
            is still visible below (never discarded mid-fetch, to avoid a jarring flash) — so a
            slow refresh is always visibly acknowledged, not just silently pending. */}
        {loading ? (
          <div style={{ marginLeft: "auto", fontSize: 12, color: "var(--muted)" }}>Updating…</div>
        ) : periodLabel && (
          <div style={{ marginLeft: "auto", fontSize: 12, color: "var(--muted)" }}>{periodLabel}</div>
        )}
      </div>

      {error && (
        <div className="notice" style={{ background: "var(--crit-soft)", borderColor: "var(--crit)", marginBottom: 16 }}>
          <Icon name="alert" className="ico" size={18} style={{ color: "var(--crit)" }} />
          <div>{error}</div>
        </div>
      )}

      {loading && !data && (
        <div style={{ color: "var(--muted)", fontSize: 13, padding: "40px 0", textAlign: "center" }}>Loading Faraj AI analytics…</div>
      )}

      {!loading && !error && data && data.totalRequests === 0 && (
        <EmptyState icon="spark" title="No Faraj AI activity for this period" description="Try a wider date range, or check back once Faraj AI has been used." />
      )}

      {data && data.totalRequests > 0 && (
        <>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", marginBottom: 16 }}>
            <SummaryCard icon={<Icon name="chart" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total Requests">
              <div className="kpi-val">{fmt(data.totalRequests)}<span className="unit">AI calls</span></div>
            </SummaryCard>
            <SummaryCard icon={<Icon name="checkCircle" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Success Rate">
              <div className="kpi-val">{fmtPct(data.successRate)}<span className="unit">{fmt(data.successfulRequests)} succeeded</span></div>
            </SummaryCard>
            <SummaryCard icon={<Icon name="x" size={15} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Failed Requests">
              <div className="kpi-val">{fmt(data.failedRequests)}<span className="unit">{fmtPct(data.failureRate)} failure rate</span></div>
            </SummaryCard>
            <SummaryCard icon={<Icon name="history" size={15} />} iconBg="var(--info-soft)" iconColor="var(--info)" label="Avg Response Time">
              <div className="kpi-val">{fmtResponseTime(data.averageResponseMs)}<span className="unit">{data.responseTimeSampleCount ? `${fmt(data.responseTimeSampleCount)} timed` : "no data"}</span></div>
            </SummaryCard>
            <SummaryCard icon={<Icon name="spark" size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Local Handling">
              <div className="kpi-val">{fmtPct(data.localHandlingRate)}<span className="unit">no API call needed</span></div>
            </SummaryCard>
            <SummaryCard icon={<Icon name="file" size={15} />} iconBg="var(--surface-2)" iconColor="var(--cdf)" label="Tokens">
              {data.tokenSampleCount > 0 ? (
                // Each side shown independently — a field with no logged data ever shows "—", not
                // a fabricated 0 (see totalInputTokens/totalOutputTokens's own type comment: the
                // two are genuinely independent, not guaranteed to both be present together).
                <div className="kpi-val" style={{ fontSize: 15 }}>
                  {data.totalInputTokens != null || data.totalOutputTokens != null ? compact((data.totalInputTokens ?? 0) + (data.totalOutputTokens ?? 0)) : "—"}
                  <span className="unit">{data.totalInputTokens != null ? compact(data.totalInputTokens) : "—"} in · {data.totalOutputTokens != null ? compact(data.totalOutputTokens) : "—"} out</span>
                </div>
              ) : (
                <div className="kpi-val" style={{ fontSize: 15, color: "var(--muted)" }}>—<span className="unit">no token data logged</span></div>
              )}
            </SummaryCard>
          </div>

          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <div className="report-section-title" style={{ marginBottom: 10 }}><Icon name="chart" size={13} />AI Activity Trend</div>
            {data.trend.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 12.5, padding: "20px 0", textAlign: "center" }}>No activity to chart in this period.</div>
            ) : (
              <div style={{ height: 220 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.trend} margin={{ top: 8, right: 8, left: -22, bottom: 0 }} barCategoryGap="20%">
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: AXIS }} axisLine={false} tickLine={false} width={34} allowDecimals={false} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--surface-2)" }} />
                    <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v) => (v === "successful" ? "Successful" : "Failed")} />
                    {/* Status color, not identity color — success/failure is a state, reusing the
                        same good/crit tokens StatusBadge and every other status surface in this
                        app already use. Stacked (not side-by-side): total request volume is the
                        sum, so the stack height alone already shows it — no separate "total" bar
                        needed. */}
                    <Bar dataKey="successful" stackId="requests" fill="var(--good)" radius={[0, 0, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="failed" stackId="requests" fill="var(--crit)" radius={[3, 3, 0, 0]} maxBarSize={28} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <div className="report-section-title" style={{ marginBottom: 10 }}><Icon name="bars" size={13} />Intent Performance</div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Intent</th><th>Requests</th><th>% of Total</th><th>Successful</th><th>Failed</th><th>Success Rate</th></tr></thead>
                <tbody>
                  {data.intentBreakdown.map((i) => (
                    <tr key={i.intent}>
                      <td className="t-name" style={{ fontFamily: "var(--mono)", fontSize: 12 }}>{i.intent}</td>
                      <td className="num">{fmt(i.count)}</td>
                      <td className="num">{i.pct.toFixed(1)}%</td>
                      <td className="num" style={{ color: "var(--good)" }}>{fmt(i.successCount)}</td>
                      <td className="num" style={{ color: i.failureCount > 0 ? "var(--crit)" : undefined }}>{fmt(i.failureCount)}</td>
                      <td className="num">{fmtPct(i.successRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card" style={{ padding: 16, marginBottom: 16 }}>
            <div className="report-section-title" style={{ marginBottom: 10 }}><Icon name="history" size={13} />Response Performance</div>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
              <div className="review-line"><span className="rl">Average</span><span className="rv num">{fmtResponseTime(data.averageResponseMs)}</span></div>
              <div className="review-line"><span className="rl">Fastest</span><span className="rv num">{fmtResponseTime(data.fastestResponseMs)}</span></div>
              <div className="review-line"><span className="rl">Slowest</span><span className="rv num">{fmtResponseTime(data.slowestResponseMs)}</span></div>
              <div className="review-line"><span className="rl">P95</span><span className="rv num">{fmtResponseTime(data.p95ResponseMs)}</span></div>
            </div>
          </div>

          <div className="card" style={{ padding: 16 }}>
            <div className="report-section-title" style={{ marginBottom: 10 }}><Icon name="history" size={13} />Recent AI Activity</div>
            {data.recentActivity.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 12.5, padding: "12px 0", textAlign: "center" }}>No recent activity in this period.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Date/Time</th><th>Intent</th><th>Status</th><th>Response Time</th><th>Tokens</th><th>Local/API</th></tr></thead>
                  <tbody>
                    {data.recentActivity.map((r) => (
                      <tr key={r.id}>
                        <td className="t-sub">{formatLocalDate(r.createdAt, tz)} {formatLocalTime(r.createdAt, tz, { withZone: true })}</td>
                        <td style={{ fontFamily: "var(--mono)", fontSize: 12 }}>{r.intent}</td>
                        <td><StatusBadge status={r.ok ? "Success" : "Failed"} tone={r.ok ? "approved" : "blocked"} /></td>
                        <td className="num">{fmtResponseTime(r.responseMs)}</td>
                        <td className="num">{r.inputTokens != null && r.outputTokens != null ? `${fmt(r.inputTokens)} / ${fmt(r.outputTokens)}` : "—"}</td>
                        <td className="t-sub">{r.usedLocalOnly ? "Local" : "API"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
