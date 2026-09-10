"use client";
import { useState } from "react";
import { PieChart, Pie, Cell, Tooltip } from "recharts";
import { ResponsiveContainer } from "recharts";
import { fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

// Green/teal family, all drawn from EXISTING tokens (never new hex values) — --chart-3 and
// --chart-6 are already-validated categorical chart slots that happen to be green; --brand is
// this app's own teal-green identity color. app/globals.css's own comment on --chart-1..8 notes
// --brand/--good are normally "reserved for status meaning, not chart series" — this is a
// deliberate, explicit exception for this one widget (the Faraj OS brand color was specifically
// requested for Expense Breakdown), not a silent departure from that convention elsewhere.
const SLOT_COLORS = ["var(--chart-3)", "var(--brand)", "var(--chart-6)"];
const OTHER_COLOR = "var(--muted)";

type CategoryRow = { categoryName: string; cdf: number; usd: number };
type Slice = { name: string; value: number; color: string; pct: number };
type Currency = "CDF" | "USD";

// Top-3-by-spend + "Other" — same shape for both currencies; which 3 categories land in the top
// slots can differ between CDF and USD (a category with real USD spend might be tiny in CDF and
// vice versa), which is exactly why this is recomputed per currency rather than sharing one
// pre-ranked list.
function buildSlices(byCategory: CategoryRow[], currency: Currency, total: number): Slice[] {
  const amountOf = (c: CategoryRow) => (currency === "USD" ? c.usd : c.cdf);
  const ranked = [...byCategory].sort((a, b) => amountOf(b) - amountOf(a));
  const top = ranked.slice(0, 3);
  const rest = ranked.slice(3);
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0);
  const slices: Slice[] = top.map((c, i) => {
    const value = amountOf(c);
    return { name: c.categoryName, value, color: SLOT_COLORS[i], pct: pct(value) };
  });
  const otherTotal = rest.reduce((a, c) => a + amountOf(c), 0);
  if (otherTotal > 0) slices.push({ name: "Other", value: otherTotal, color: OTHER_COLOR, pct: pct(otherTotal) });
  return slices.filter((s) => s.value > 0);
}

function moneyText(v: number, currency: Currency): string {
  return currency === "USD" ? `$${fmt(v, 2)}` : `${fmt(v)}`;
}

function ChartTooltip({ active, payload, currency }: { active?: boolean; payload?: { name: string; value: number; payload: Slice }[]; currency: Currency }) {
  if (!active || !payload?.length) return null;
  const p = payload[0];
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5, color: "var(--muted)", marginBottom: 1 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: p.payload.color, display: "inline-block" }} />
        {p.name}
      </div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{moneyText(p.value, currency)} {currency}</div>
    </div>
  );
}

// CDF and USD are never summed or converted into one number anywhere in this app (no stored
// exchange rate to do it honestly with) — this widget shows exactly one currency's real
// transactions at a time, switched by an explicit [CDF][USD] toggle. Previously this auto-picked
// "whichever currency has the bigger raw total," which sounds reasonable but silently broke in
// practice: CDF amounts are routinely in the millions while USD amounts are in the hundreds, so
// CDF's raw number wins that comparison almost every time even when real USD expenses exist —
// they were never actually hidden by the DATA (byCategory already carries both cdf and usd per
// category, straight from getCompanyExpenseBreakdown, unchanged), only by this chart's own
// currency-selection logic. An explicit, user-controlled toggle can't have that failure mode.
export default function ExpenseBreakdownChart({ byCategory, totalCdf, totalUsd, masked }: { byCategory: CategoryRow[] | null; totalCdf: number; totalUsd: number; masked: boolean }) {
  const [currency, setCurrency] = useState<Currency>("CDF");

  if (masked) {
    return (
      <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4 }}>
        <Icon name="lock" size={20} stroke={1.5} style={{ color: "var(--muted)" }} />
        <div style={{ fontSize: 11, color: "var(--muted)" }}>No permission to view expense figures.</div>
      </div>
    );
  }

  const bothEmpty = totalCdf === 0 && totalUsd === 0;
  const total = currency === "USD" ? totalUsd : totalCdf;
  const slices = buildSlices(byCategory ?? [], currency, total);

  return (
    <div className="report-chart-card compact">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
        <div className="report-section-title" style={{ margin: 0 }}><Icon name="coins" size={13} />Expense Breakdown</div>
        <div className="exp-currency-toggle">
          <button type="button" className={currency === "CDF" ? "active" : ""} onClick={() => setCurrency("CDF")}>CDF</button>
          <button type="button" className={currency === "USD" ? "active" : ""} onClick={() => setCurrency("USD")}>USD</button>
        </div>
      </div>

      {bothEmpty ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No approved expenses in this period.</div>
      ) : slices.length === 0 ? (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3 }}>
          <div style={{ fontSize: 15, fontWeight: 750, color: "var(--text)" }}>{moneyText(0, currency)} {currency}</div>
          <div style={{ color: "var(--muted)", fontSize: 11.5 }}>No {currency} expenses this period.</div>
        </div>
      ) : (
        // Vertical layout — donut centered above a full-width legend list — not side-by-side:
        // this card is the narrowest of the Dashboard's 3-across chart row (~200px), and a
        // side-by-side donut+legend squeezed the legend down to nothing, clipping category names
        // entirely. Stacking gives the legend the card's full width to work with.
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ position: "relative", height: 76, flexShrink: 0, alignSelf: "center", width: 76 }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                <Tooltip content={<ChartTooltip currency={currency} />} />
                <Pie data={slices} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="95%" paddingAngle={2} strokeWidth={1.5} stroke="var(--surface)">
                  {slices.map((s) => <Cell key={s.name} fill={s.color} />)}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
              <div style={{ fontSize: 11.5, fontWeight: 800, color: "var(--text)", lineHeight: 1.1 }}>{moneyText(total, currency)}</div>
              <div style={{ fontSize: 7.5, fontWeight: 650, color: "var(--muted)", letterSpacing: ".03em" }}>{currency}</div>
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 3 }}>
            {slices.map((s) => (
              <div key={s.name} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10 }}>
                <span style={{ width: 7, height: 7, borderRadius: 2, background: s.color, flexShrink: 0 }} />
                <span style={{ color: "var(--text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{s.name}</span>
                <span style={{ color: "var(--text)", fontWeight: 650, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{moneyText(s.value, currency)}</span>
                <span style={{ color: "var(--muted)", fontWeight: 650, width: 26, textAlign: "right", flexShrink: 0 }}>{s.pct}%</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
