"use client";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { compact } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import type { ProfitTrendPeriod, ProfitTrendSeries } from "@/lib/branchProfit";

const GRID = "var(--border)";
const AXIS = "var(--muted)";
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { value: number; name: string; color: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 3 }}>{label}</div>
      {payload.map((p) => (
        <div key={p.name} style={{ display: "flex", alignItems: "center", gap: 5, color: p.color, fontWeight: 700 }}>
          <span style={{ width: 7, height: 7, borderRadius: 2, background: p.color, display: "inline-block" }} />
          {p.name}: {compact(p.value)}
        </div>
      ))}
    </div>
  );
}

// Line chart, one line per branch, across the trailing N months — the first LineChart used
// inside components/dashboard/ specifically (recharts LineChart is already established
// elsewhere in this app, see components/reports/ReportCharts.tsx), each line colored with the
// branch's own assigned color (same per-branch identity convention as BranchCashChart/
// TopBranchesTable use — not the capped 3-hue categorical palette, which is for concepts with
// no inherent color like expense categories). CDF amounts only, same reasoning as
// BranchProfitChart — a single value axis can't honestly mix two currencies.
export default function ProfitTrendChart({ periods, series }: { periods: ProfitTrendPeriod[]; series: ProfitTrendSeries[] }) {
  const hasAnyPoint = series.some((s) => s.points.some((p) => p.currency !== "USD"));
  if (!hasAnyPoint) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No CDF profit history yet.</div>;
  }

  const data = periods.map((period) => {
    const row: Record<string, number | string | null> = { label: `${MONTH_ABBR[period.month - 1]} '${String(period.year).slice(2)}` };
    for (const s of series) {
      const point = s.points.find((p) => p.month === period.month && p.year === period.year && p.currency !== "USD");
      row[s.branchId] = point ? point.amount : null;
    }
    return row;
  });

  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="chart" size={13} />Profit Trend</div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 2, right: 6, left: -22, bottom: 0 }}>
            <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 9.5, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} />
            <YAxis tick={{ fontSize: 9.5, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} width={34} />
            <Tooltip content={<ChartTooltip />} />
            <Legend wrapperStyle={{ fontSize: 10, color: "var(--text-2)" }} />
            {series.map((s) => (
              <Line key={s.branchId} type="monotone" dataKey={s.branchId} name={s.branchName} stroke={s.branchColor} strokeWidth={2} dot={{ r: 2.5, fill: s.branchColor }} connectNulls={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
