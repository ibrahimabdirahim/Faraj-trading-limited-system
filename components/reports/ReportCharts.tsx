"use client";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { compact } from "@/lib/format";
import type { ChartSeries } from "@/lib/reportCharts";
import Icon from "@/components/shared/Icon";

// CSS custom properties work fine as literal SVG attribute values, so the chart follows the
// app's own light/dark theme without any separate color-detection logic.
const GRID = "var(--border)";
const AXIS = "var(--muted)";
const BRAND = "var(--brand)";

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { value: number }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 12px", boxShadow: "var(--shadow)", fontSize: 12.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 2 }}>{label}</div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{compact(payload[0].value)}</div>
    </div>
  );
}

function SingleChart({ series }: { series: ChartSeries }) {
  const title = series.kind === "trend" ? `${series.metricLabel} Trend` : `${series.metricLabel} — Top ${series.data.length}`;
  return (
    <div className="report-chart-card">
      <div className="report-section-title"><Icon name="chart" size={15} />{title}</div>
      <ResponsiveContainer width="100%" height={220}>
        {series.kind === "trend" ? (
          <LineChart data={series.data} margin={{ top: 4, right: 12, left: -18, bottom: 0 }}>
            <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} />
            <Tooltip content={<ChartTooltip />} />
            <Line type="monotone" dataKey="value" stroke={BRAND} strokeWidth={2.5} dot={{ r: 3, fill: BRAND }} activeDot={{ r: 5 }} />
          </LineChart>
        ) : (
          <BarChart data={series.data} margin={{ top: 4, right: 12, left: -18, bottom: 0 }}>
            <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} interval={0} angle={-18} textAnchor="end" height={46} />
            <YAxis tick={{ fontSize: 11, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} />
            <Tooltip content={<ChartTooltip />} />
            <Bar dataKey="value" fill={BRAND} radius={[6, 6, 0, 0]} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

export default function ReportCharts({ specs }: { specs: ChartSeries[] }) {
  if (!specs.length) return null;
  return (
    <div className="report-charts-grid">
      {specs.map((series, i) => <SingleChart key={i} series={series} />)}
    </div>
  );
}
