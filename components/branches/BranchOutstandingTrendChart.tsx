"use client";
import { useState } from "react";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { compact, fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

type Range = "today" | "week" | "month";
const RANGE_LABEL: Record<Range, string> = { today: "Today", week: "This Week", month: "This Month" };

// All 3 series are computed server-side up front (see getBranchGoodsOutstandingTrend in
// lib/metrics.ts) — switching the toggle here is a pure client-side swap between them, no
// extra round-trip, no separate calculation invented for this chart.
function buildPoints(range: Range, series: { today: number[]; week: number[]; month: number[] }) {
  const values = series[range];
  if (range === "today") return [{ label: "Yesterday", v: values[0] }, { label: "Now", v: values[1] }];
  const days = values.length;
  return values.map((v, i) => ({ label: `D${days - i}`, v }));
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { payload: { label: string; v: number } }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      {/* p.v now uses the POSITIVE-means-owed convention (see foldBranchGoodsBalance in
          lib/metrics.ts) — flag positive (owed) as the noteworthy state. */}
      <div style={{ fontWeight: 700, color: p.v > 0 ? "var(--crit)" : "var(--text)" }}>{fmt(p.v)} CDF</div>
    </div>
  );
}

export default function BranchOutstandingTrendChart({ series }: { series: { today: number[]; week: number[]; month: number[] } }) {
  const [range, setRange] = useState<Range>("week");
  const points = buildPoints(range, series);
  const latest = points[points.length - 1]?.v ?? 0;

  return (
    <div className="report-chart-card compact">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div className="report-section-title" style={{ margin: 0 }}><Icon name="chart" size={13} />Outstanding Balance Trend</div>
        <div style={{ display: "flex", gap: 2 }}>
          {(["today", "week", "month"] as Range[]).map((r) => (
            <button key={r} className={`rank-filter-btn ${range === r ? "active" : ""}`} style={{ padding: "3px 9px", fontSize: 10.5 }} onClick={() => setRange(r)}>{RANGE_LABEL[r]}</button>
          ))}
        </div>
      </div>
      <div style={{ fontSize: 15, fontWeight: 700, color: latest > 0 ? "var(--crit)" : "var(--text)", margin: "6px 0 2px" }} className="num">
        {fmt(latest)} <span style={{ fontSize: 10.5, fontWeight: 600, color: "var(--muted)" }}>CDF</span>
      </div>
      <div style={{ flex: 1, minHeight: 0, marginTop: 4 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={points} margin={{ top: 2, right: 6, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="ov-trend-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.28} />
                <stop offset="100%" stopColor="var(--brand)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 9.5, fill: "var(--muted)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} interval={points.length > 10 ? Math.floor(points.length / 5) : 0} />
            <YAxis tick={{ fontSize: 9.5, fill: "var(--muted)" }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} width={56} />
            <Tooltip content={<ChartTooltip />} cursor={{ stroke: "var(--brand)", strokeWidth: 1 }} />
            {/* stepAfter, not monotone — the balance only ever moves on a discrete approval
                event (a dispatch/payment), it never drifts continuously, so a smoothed curve
                would visually invent a gradual change that never happened. Real dots (not just
                activeDot) mark every point — with only a handful of points, and the most recent
                (today's real balance) always the rightmost one, a step's final riser can be a
                near-invisible sliver right at the chart's edge without one. */}
            <Area type="stepAfter" dataKey="v" stroke="var(--brand)" strokeWidth={2} fill="url(#ov-trend-fill)" dot={{ r: 2.5, fill: "var(--brand)", strokeWidth: 0 }} activeDot={{ r: 4 }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
