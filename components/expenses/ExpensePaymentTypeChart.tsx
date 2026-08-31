"use client";
import { PieChart, Pie, Cell, Tooltip, Legend } from "recharts";
import { ResponsiveContainer } from "recharts";
import { fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

// Same validated 3-hue set and same "pick whichever currency has more spend" rule as
// components/dashboard/ExpenseBreakdownChart.tsx — this is that exact component's sibling, one
// grouping dimension over (paymentMethod instead of category), sharing its every design decision
// so the two donuts read as one visual language, not two different charts bolted together.
const SLOT_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"];
const OTHER_COLOR = "var(--muted)";

type PaymentTypeRow = { paymentMethod: string; cdf: number; usd: number };
type Slice = { name: string; value: number; color: string };

function pickChartCurrency(totalCdf: number, totalUsd: number): "CDF" | "USD" {
  return totalUsd > totalCdf ? "USD" : "CDF";
}

function buildSlices(byPaymentType: PaymentTypeRow[], currency: "CDF" | "USD"): Slice[] {
  const amountOf = (r: PaymentTypeRow) => (currency === "USD" ? r.usd : r.cdf);
  const top = byPaymentType.slice(0, 3);
  const rest = byPaymentType.slice(3);
  const slices: Slice[] = top.map((r, i) => ({ name: r.paymentMethod, value: amountOf(r), color: SLOT_COLORS[i] }));
  const otherTotal = rest.reduce((a, r) => a + amountOf(r), 0);
  if (otherTotal > 0) slices.push({ name: "Other", value: otherTotal, color: OTHER_COLOR });
  return slices.filter((s) => s.value > 0);
}

function ChartTooltip({ active, payload, currency }: { active?: boolean; payload?: { name: string; value: number; payload: Slice }[]; currency: "CDF" | "USD" }) {
  if (!active || !payload?.length) return null;
  const p = payload[0];
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, color: "var(--muted)", marginBottom: 1 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: p.payload.color, display: "inline-block" }} />
        {p.name}
      </div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{currency === "USD" ? `$${fmt(p.value, 2)}` : `${fmt(p.value)} CDF`}</div>
    </div>
  );
}

export default function ExpensePaymentTypeChart({ byPaymentType, totalCdf, totalUsd }: { byPaymentType: PaymentTypeRow[]; totalCdf: number; totalUsd: number }) {
  const currency = pickChartCurrency(totalCdf, totalUsd);
  const slices = buildSlices(byPaymentType, currency);
  if (slices.length === 0) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No approved expenses in this period.</div>;
  }
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="finance" size={13} />By Payment Type ({currency})</div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
            <Tooltip content={<ChartTooltip currency={currency} />} />
            <Legend layout="vertical" align="right" verticalAlign="middle" iconType="circle" iconSize={7} wrapperStyle={{ fontSize: 10, color: "var(--text-2)" }} />
            <Pie data={slices} dataKey="value" nameKey="name" outerRadius="80%" paddingAngle={2} strokeWidth={1.5} stroke="var(--surface)">
              {slices.map((s) => <Cell key={s.name} fill={s.color} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
