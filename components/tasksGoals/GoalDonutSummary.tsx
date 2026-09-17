"use client";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import { isGoalOverdue, type GoalRow } from "@/lib/goalTypes";

type Slice = { name: string; value: number; color: string };

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { name: string; value: number; payload: Slice }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0];
  return (
    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 10px", boxShadow: "var(--shadow)", fontSize: 11.5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: p.payload.color, display: "inline-block" }} />
        {p.name}
      </div>
      <div style={{ fontWeight: 700, color: "var(--text)" }}>{p.value} goal{p.value === 1 ? "" : "s"}</div>
    </div>
  );
}

// Donut of the caller's already branch-scoped goals, excluding closed ones (a closed goal is no
// longer "in play", so it would only dilute the 3 slices requested: Active/Achieved/Overdue).
// Overdue reuses isGoalOverdue — never a stored status — same as the filter row and goal cards.
export default function GoalDonutSummary({ goals, tz }: { goals: GoalRow[]; tz: string }) {
  const relevant = goals.filter((g) => g.status !== "closed");
  const achieved = relevant.filter((g) => g.status === "achieved").length;
  const overdue = relevant.filter((g) => isGoalOverdue(g, tz)).length;
  const active = relevant.length - achieved - overdue;

  const slices: Slice[] = [
    { name: "Active", value: active, color: "var(--info)" },
    { name: "Achieved", value: achieved, color: "var(--good)" },
    { name: "Overdue", value: overdue, color: "var(--crit)" },
  ].filter((s) => s.value > 0);

  return (
    <div className="report-chart-card">
      <div className="report-section-title">Goal Progress Summary</div>
      {relevant.length === 0 ? (
        <div style={{ color: "var(--muted)", fontSize: 12, padding: "20px 0", textAlign: "center" }}>No active goals to summarize yet.</div>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          <div style={{ width: 140, height: 140, position: "relative", flex: "none" }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                <Tooltip content={<ChartTooltip />} />
                <Pie data={slices} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="90%" paddingAngle={2} strokeWidth={1.5} stroke="var(--surface)">
                  {slices.map((s) => <Cell key={s.name} fill={s.color} />)}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
              <div className="num" style={{ fontSize: 20, fontWeight: 800 }}>{relevant.length}</div>
              <div style={{ fontSize: 10, color: "var(--muted)" }}>Goals</div>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1, minWidth: 120 }}>
            {slices.map((s) => (
              <div key={s.name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                <span style={{ width: 9, height: 9, borderRadius: 3, background: s.color, flex: "none" }} />
                <span style={{ flex: 1, color: "var(--text-2)" }}>{s.name}</span>
                <span className="num" style={{ fontWeight: 700 }}>{s.value}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
