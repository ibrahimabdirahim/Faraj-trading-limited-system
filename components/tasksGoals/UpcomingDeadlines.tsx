"use client";
import Link from "next/link";
import { GOAL_CATEGORY_META } from "./goalCategoryMeta";
import { normalizeGoalCategory, daysUntil, isGoalOverdue, type GoalRow } from "@/lib/goalTypes";

// Nearest-deadline-first list of still-open goals, computed from the same already branch-scoped
// goal list GoalsBoard fetched (no new query) — same convention as GoalDonutSummary.
export default function UpcomingDeadlines({ goals, tz }: { goals: GoalRow[]; tz: string }) {
  const upcoming = [...goals]
    .filter((g) => g.status !== "achieved" && g.status !== "closed")
    .sort((a, b) => a.targetDate.getTime() - b.targetDate.getTime())
    .slice(0, 8);

  return (
    <div className="report-chart-card">
      <div className="report-section-title">Upcoming Deadlines</div>
      {upcoming.length === 0 ? (
        <div style={{ color: "var(--muted)", fontSize: 12, padding: "20px 0", textAlign: "center" }}>Nothing on the horizon.</div>
      ) : (
        <div>
          {upcoming.map((g) => {
            const meta = GOAL_CATEGORY_META[normalizeGoalCategory(g.category)];
            const days = daysUntil(g.targetDate, tz);
            const overdue = isGoalOverdue(g, tz);
            const CatIcon = meta.icon;
            return (
              <Link key={g.id} href={`/tasks-goals/goals/${g.id}`} className="goal-deadline-row">
                <span className="goal-deadline-ico" style={{ background: meta.softColor, color: meta.color }}><CatIcon size={13} /></span>
                <span className="goal-deadline-name">{g.name}</span>
                <span className="goal-deadline-days" style={{ color: overdue ? "var(--crit)" : days <= 7 ? "var(--warn)" : "var(--muted)" }}>
                  {overdue ? `${Math.abs(days)}d overdue` : days === 0 ? "Due today" : `${days}d left`}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
