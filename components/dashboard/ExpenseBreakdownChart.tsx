"use client";
import { PieChart, Pie, Cell, Tooltip, Legend } from "recharts";
import { ResponsiveContainer } from "recharts";
import { fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

// Validated 3-hue categorical set (see app/globals.css's --chart-1/2/3) — the first 3 slots of
// the dataviz skill's default palette are the ones proven to clear every CVD/contrast gate under
// an *all-pairs* comparison (a pie has no "adjacent only" ordering — any two slices sit next to
// each other visually), so slices are capped at the top 3 categories by spend; everything else
// folds into a single muted "Other" slice rather than adding a 4th+ hue that can't be validated.
const SLOT_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"];
const OTHER_COLOR = "var(--muted)";

type CategoryRow = { categoryName: string; cdf: number; usd: number };
type Slice = { name: string; value: number; color: string };

// CDF and USD are never summed into one number elsewhere in this app (no stored exchange rate
// to do it honestly with), and a pie's slice size is a single scalar, so this chart shows ONE
// currency at a time. Which one is chosen automatically — whichever has more total approved
// spend this period — rather than always assuming CDF: a business that runs mostly (or only) in
// USD would otherwise have every one of its real expenses silently vanish from this chart (CDF
// stuck at 0 for every category), which is exactly what happened before this was currency-aware.
// Ties go to CDF, matching this app's default/primary-currency convention everywhere else.
function pickChartCurrency(totalCdf: number, totalUsd: number): "CDF" | "USD" {
  return totalUsd > totalCdf ? "USD" : "CDF";
}

function buildSlices(byCategory: CategoryRow[], currency: "CDF" | "USD"): Slice[] {
  const amountOf = (c: CategoryRow) => (currency === "USD" ? c.usd : c.cdf);
  const top = byCategory.slice(0, 3);
  const rest = byCategory.slice(3);
  const slices: Slice[] = top.map((c, i) => ({ name: c.categoryName, value: amountOf(c), color: SLOT_COLORS[i] }));
  const otherTotal = rest.reduce((a, c) => a + amountOf(c), 0);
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

export default function ExpenseBreakdownChart({ byCategory, totalCdf, totalUsd, masked }: { byCategory: CategoryRow[] | null; totalCdf: number; totalUsd: number; masked: boolean }) {
  if (masked) {
    return (
      <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4 }}>
        <Icon name="lock" size={20} stroke={1.5} style={{ color: "var(--muted)" }} />
        <div style={{ fontSize: 11, color: "var(--muted)" }}>No permission to view expense figures.</div>
      </div>
    );
  }
  const currency = pickChartCurrency(totalCdf, totalUsd);
  const slices = buildSlices(byCategory ?? [], currency);
  if (slices.length === 0) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No approved expenses in this period.</div>;
  }
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="coins" size={13} />Expense Breakdown ({currency})</div>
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
