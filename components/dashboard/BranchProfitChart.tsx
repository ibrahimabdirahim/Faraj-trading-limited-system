"use client";
import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { compact, money } from "@/lib/format";
import Icon from "@/components/shared/Icon";

const GRID = "var(--border)";
const AXIS = "var(--muted)";

type Row = { branchId: string; branchName: string; branchColor: string; amount: number | null; currency: string | null };

function shortName(name: string): string {
  return name.split(" ")[0];
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { payload: Row }[] }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 1 }}>{row.branchName}</div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{row.amount != null && row.currency ? money(row.amount, row.currency as "CDF" | "USD") : "Not yet reported"}</div>
    </div>
  );
}

// Bar chart comparing every branch's official Monthly Profit for one selected period — clones
// BranchCashChart's exact pattern (per-branch Cell using the branch's own assigned color, same
// masked/empty-state shape). Plots CDF amounts only (a branch reporting in USD that month shows
// as unreported here) since a single bar axis can't honestly mix two currencies — matches how
// every other dashboard chart defaults to CDF-primary display.
export default function BranchProfitChart({ rows }: { rows: Row[] }) {
  const chartable = rows.map((r) => ({ ...r, amount: r.currency === "USD" ? null : r.amount }));
  if (chartable.every((r) => r.amount == null)) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No branches have reported CDF profit for this period yet.</div>;
  }
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="trendUp" size={13} />Monthly Branch Profit Comparison</div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartable} margin={{ top: 2, right: 6, left: -22, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="branchName" tickFormatter={shortName} tick={{ fontSize: 9.5, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} interval={0} height={16} />
            <YAxis tick={{ fontSize: 9.5, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} width={34} />
            <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--surface-2)" }} />
            <Bar dataKey="amount" radius={[3, 3, 0, 0]} maxBarSize={34}>
              {chartable.map((r) => <Cell key={r.branchId} fill={r.branchColor} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
