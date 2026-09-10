"use client";
import { BarChart, Bar, LabelList, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { compact, fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";

const GRID = "var(--border)";
const AXIS = "var(--muted)";

type Row = { branchId: string; branchName: string; color: string; revenueCdf: number | null };

// First word only (e.g. "Kinshasa Central" -> "Kinshasa") — the compact one-viewport chart row
// has no vertical room for angled multi-word labels; the full name is still in the tooltip.
function shortName(name: string): string {
  return name.split(" ")[0];
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { payload: Row }[] }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ color: "var(--muted)", marginBottom: 1 }}>{row.branchName}</div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{fmt(row.revenueCdf ?? 0)} CDF</div>
    </div>
  );
}

export default function BranchCashChart({ rows, masked }: { rows: Row[]; masked: boolean }) {
  if (masked) {
    return (
      <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4 }}>
        <Icon name="lock" size={20} stroke={1.5} style={{ color: "var(--muted)" }} />
        <div style={{ fontSize: 11, color: "var(--muted)" }}>No permission to view cash figures.</div>
      </div>
    );
  }
  if (rows.length === 0) {
    return <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No branch activity in this period.</div>;
  }
  return (
    <div className="report-chart-card compact">
      {/* Explicitly labeled CDF — this chart has only ever plotted revenueCdf (Cash Collected
          USD is shown separately in the "Overall Cash Collected" KPI card above), so the title
          says so rather than leaving it ambiguous whether the bars might be a blended figure.
          "(CDF)" is nested inside the SAME text span as the title, not a separate flex-item
          sibling — .report-section-title is display:flex, and this card's own narrow column
          wraps "Branch Cash Collection" onto two lines; a sibling flex item never joins that
          wrap, it just floats vertically centered beside the whole wrapped block instead of
          reading as part of the title. Nested inline text wraps together, in the normal place. */}
      <div className="report-section-title">
        <Icon name="chart" size={13} />
        <span>Branch Cash Collection <span style={{ fontWeight: 500, color: "var(--muted)" }}>(CDF)</span></span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 16, right: 6, left: -22, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid stroke={GRID} vertical={false} />
            {/* Angled, not horizontal — same technique ReportCharts.tsx already uses for the same
                "many categories, not enough width" problem. shortName alone isn't enough once
                branch count grows past what a compact chart's width can space horizontally
                (labels start colliding); the angle buys real per-label width without shrinking
                the font. Full name is still only ever in the tooltip below — this is a display
                shortening, never a rename. height=56, not ReportCharts' 46: a steeper angle
                needs MORE vertical room per character, not less (vertical extent scales with
                sin(angle) — at -35° that's ~1.85x -18°'s), so copying ReportCharts' own height
                verbatim would clip the longest real label ("TEST-DashDate", the leftover test
                branch — see the Dashboard QA report) right at its bottom edge. */}
            <XAxis dataKey="branchName" tickFormatter={shortName} tick={{ fontSize: 9.5, fill: AXIS }} axisLine={{ stroke: GRID }} tickLine={false} interval={0} angle={-35} textAnchor="end" height={56} />
            <YAxis tick={{ fontSize: 9.5, fill: AXIS }} axisLine={false} tickLine={false} tickFormatter={(v) => compact(v)} width={34} />
            <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--surface-2)" }} />
            {/* Every bar is the same metric (cash collected), not a distinct category, so one
                consistent brand green communicates "positive collection" across every branch —
                not the per-branch identity color (row.color) used elsewhere in the app. No
                target/quota data exists for branches, so bars are never colored by performance. */}
            <Bar dataKey="revenueCdf" radius={[3, 3, 0, 0]} maxBarSize={34} fill="var(--faraj-green)">
              {/* Direct value label above each bar — text token color (never the bar's own
                  green), so the exact amount is visible at a glance without hovering; the
                  Tooltip above still gives the precise figure + branch name on hover. Blank for
                  a zero-value bar so an empty period doesn't sprout a floating "0". */}
              <LabelList
                dataKey="revenueCdf"
                position="top"
                offset={6}
                formatter={(v) => (typeof v === "number" && v > 0 ? compact(v) : "")}
                style={{ fontSize: 9.5, fill: "var(--text-2)", fontWeight: 600 }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
