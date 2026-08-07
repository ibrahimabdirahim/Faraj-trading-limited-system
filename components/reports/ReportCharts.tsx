"use client";
import { BarChart, Bar, LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { compact } from "@/lib/format";
import type { ChartSeries, ChartPoint } from "@/lib/reportCharts";
import Icon from "@/components/shared/Icon";

// CSS custom properties work fine as literal SVG attribute values, so the chart follows the
// app's own light/dark theme without any separate color-detection logic.
const GRID = "var(--border)";
const AXIS = "var(--muted)";
const BRAND = "var(--brand)";

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { value: number; name?: string; color?: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 12px", boxShadow: "var(--shadow)", fontSize: 12.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 2 }}>{label}</div>
      {payload.map((p, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 5, fontWeight: 700, color: "var(--text)" }}>
          {p.color && <span style={{ width: 7, height: 7, borderRadius: 2, background: p.color, display: "inline-block" }} />}
          {compact(p.value)}{p.name ? <span style={{ fontWeight: 500, color: "var(--muted)" }}>{p.name}</span> : null}
        </div>
      ))}
    </div>
  );
}

function DonutTooltip({ active, payload, total }: { active?: boolean; payload?: { name: string; value: number; payload: ChartPoint }[]; total: number }) {
  if (!active || !payload?.length) return null;
  const p = payload[0];
  const pct = total > 0 ? (p.value / total) * 100 : 0;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 12px", boxShadow: "var(--shadow)", fontSize: 12.5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, color: "var(--muted)", marginBottom: 2 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: p.payload.color, display: "inline-block" }} />
        {p.name}
      </div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{compact(p.value)} <span style={{ fontWeight: 500, color: "var(--muted)" }}>({pct.toFixed(0)}%)</span></div>
    </div>
  );
}

function SingleChart({ series }: { series: ChartSeries }) {
  if (series.kind === "donut") {
    const total = series.data.reduce((a, d) => a + d.value, 0);
    return (
      <div className="report-chart-card">
        <div className="report-section-title"><Icon name="chart" size={15} />{series.metricLabel}</div>
        <ResponsiveContainer width="100%" height={220}>
          <PieChart margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
            <Tooltip content={<DonutTooltip total={total} />} />
            <Legend layout="vertical" align="right" verticalAlign="middle" iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11.5, color: "var(--text-2)" }} />
            <Pie data={series.data} dataKey="value" nameKey="name" outerRadius="80%" paddingAngle={2} strokeWidth={1.5} stroke="var(--surface)">
              {series.data.map((d, i) => <Cell key={i} fill={d.color ?? BRAND} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
    );
  }
  if (series.kind === "grouped") {
    const [labelA, labelB] = series.seriesLabels;
    const [colorA, colorB] = series.seriesColors;
    return (
      <div className="report-chart-card">
        <div className="report-section-title"><Icon name="chart" size={15} />{series.metricLabel}</div>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={series.data} margin={{ top: 4, right: 12, left: -18, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} interval={0} angle={-18} textAnchor="end" height={46} />
            <YAxis tick={{ fontSize: 11, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} />
            <Tooltip content={<ChartTooltip />} />
            <Legend wrapperStyle={{ fontSize: 11, color: "var(--muted)" }} iconType="plainline" iconSize={10} height={20} />
            <Bar dataKey="a" name={labelA} fill={colorA} radius={[6, 6, 0, 0]} />
            <Bar dataKey="b" name={labelB} fill={colorB} radius={[6, 6, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  }
  const title = series.kind === "trend" ? `${series.metricLabel} Trend` : `${series.metricLabel} — Top ${series.data.length}`;
  const colored = series.kind === "breakdown" && series.data.some((d) => d.color);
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
            <Bar dataKey="value" fill={BRAND} radius={[6, 6, 0, 0]}>
              {colored && series.data.map((d, i) => <Cell key={i} fill={d.color ?? BRAND} />)}
            </Bar>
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
