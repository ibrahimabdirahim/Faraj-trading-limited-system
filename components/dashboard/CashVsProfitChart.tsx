"use client";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { compact, fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

const GRID = "var(--border)";
const AXIS = "var(--muted)";
const CASH = "var(--chart-1)";
const PROFIT = "var(--chart-2)";

type Row = { branchId: string; branchName: string; cashCdf: number; monthlyProfitCdf: number | null };

function shortName(name: string): string {
  return name.split(" ")[0];
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { value: number; name: string; color: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 2 }}>{label}</div>
      {payload.map((p) => (
        <div key={p.name} style={{ display: "flex", alignItems: "center", gap: 5, fontWeight: 700, color: "var(--text)" }}>
          <span style={{ width: 7, height: 2, background: p.color, display: "inline-block" }} />
          {fmt(p.value)} <span style={{ fontWeight: 500, color: "var(--muted)" }}>{p.name}</span>
        </div>
      ))}
    </div>
  );
}

// Lets management compare operational performance (cash actually collected) with reported
// profitability (the official manual figure) side by side, per branch — CDF only, same reasoning
// as BranchProfitChart/ProfitTrendChart (a single value axis can't honestly mix currencies; a
// branch that reported profit in USD that month shows 0 for the Monthly Profit bar here, not a
// mixed figure).
export default function CashVsProfitChart({ rows }: { rows: Row[] }) {
  const chartable = rows.map((r) => ({ ...r, monthlyProfitCdf: r.monthlyProfitCdf ?? 0 }));
  if (chartable.every((r) => r.cashCdf === 0 && r.monthlyProfitCdf === 0)) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No CDF activity to compare this period.</div>;
  }
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="chart" size={13} />Cash Collection vs Monthly Profit</div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartable} margin={{ top: 2, right: 6, left: -22, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="branchName" tickFormatter={shortName} tick={{ fontSize: 9.5, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} interval={0} height={16} />
            <YAxis tick={{ fontSize: 9.5, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} width={30} />
            <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--surface-2)" }} />
            <Legend wrapperStyle={{ fontSize: 10, color: "var(--muted)" }} iconType="plainline" iconSize={10} height={16} />
            <Bar dataKey="cashCdf" name="Cash Collected (CDF)" fill={CASH} radius={[3, 3, 0, 0]} maxBarSize={16} />
            <Bar dataKey="monthlyProfitCdf" name="Monthly Profit (CDF)" fill={PROFIT} radius={[3, 3, 0, 0]} maxBarSize={16} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
