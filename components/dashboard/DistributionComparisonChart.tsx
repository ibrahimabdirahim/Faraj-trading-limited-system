"use client";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { compact, fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

const GRID = "var(--border)";
const AXIS = "var(--muted)";
const DISTRIBUTED = "var(--chart-1)";
const RECEIVED = "var(--chart-2)";

type Row = { branchId: string; branchName: string; distributedQty: number; receivedQty: number };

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

export default function DistributionComparisonChart({ rows }: { rows: Row[] }) {
  if (rows.length === 0) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No distributions in this period.</div>;
  }
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="transfer" size={13} />Distributed vs Received</div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 2, right: 6, left: -22, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="branchName" tickFormatter={shortName} tick={{ fontSize: 9.5, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} interval={0} height={16} />
            <YAxis tick={{ fontSize: 9.5, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} width={30} />
            <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--surface-2)" }} />
            <Legend wrapperStyle={{ fontSize: 10, color: "var(--muted)" }} iconType="plainline" iconSize={10} height={16} />
            <Bar dataKey="distributedQty" name="Distributed" fill={DISTRIBUTED} radius={[3, 3, 0, 0]} maxBarSize={16} />
            <Bar dataKey="receivedQty" name="Received" fill={RECEIVED} radius={[3, 3, 0, 0]} maxBarSize={16} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
