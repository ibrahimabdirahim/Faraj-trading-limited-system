import { fmtDate } from "@/lib/format";
import type { DashboardTaskSummary } from "@/lib/tasks";

// Dashboard-only compact PREVIEW — grouped by urgency with a real count per group (see
// lib/tasks.ts's getDashboardTaskPanel: overdueCount/dueTodayCount/upcomingCount are computed
// from the caller's FULL authorized task list, never just the few rows shown here), so a group
// can legitimately show "7" while listing only its first couple of titles. Deliberately no
// Business Goals here or anywhere else on the Dashboard — see the Goal model's own schema
// comment for why that line is never crossed.
//
// Clicking anything here (the header, a task preview, "View All Tasks") opens the full right-side
// drawer via `onOpen` — this component never navigates to /tasks-goals/tasks itself; that page
// still exists and still works on its own, this is just a different entry point into the same
// data (see TasksDrawer.tsx, which lazy-fetches the full list only once actually opened).
const GROUPS: { key: "overdue" | "dueToday" | "upcoming"; label: string; dotClass: string }[] = [
  { key: "overdue", label: "Overdue", dotClass: "tp-dot-crit" },
  { key: "dueToday", label: "Due Today", dotClass: "tp-dot-warn" },
  { key: "upcoming", label: "Upcoming", dotClass: "tp-dot-info" },
];

function dueLabel(t: DashboardTaskSummary["rows"][number]): string {
  if (t.overdue) return t.dueDate ? `Due ${fmtDate(t.dueDate)}` : "Overdue";
  if (t.dueToday) return "Due today";
  if (!t.dueDate) return t.reminderDate ? `Reminder ${fmtDate(t.reminderDate)}` : "No due date";
  return `Due ${fmtDate(t.dueDate)}`;
}

export default function TasksRemindersPanel({ summary, masked, onOpen }: { summary: DashboardTaskSummary; masked: boolean; onOpen: () => void }) {
  if (masked) {
    return (
      <div className="report-chart-card compact tp-card" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4 }}>
        <span className="tp-lock" aria-hidden>🔒</span>
        <div style={{ fontSize: 11, color: "var(--muted)" }}>No permission to view tasks.</div>
      </div>
    );
  }

  const counts = { overdue: summary.overdueCount, dueToday: summary.dueTodayCount, upcoming: summary.upcomingCount };
  const rowsByGroup = {
    overdue: summary.rows.filter((r) => r.overdue),
    dueToday: summary.rows.filter((r) => r.dueToday),
    upcoming: summary.rows.filter((r) => !r.overdue && !r.dueToday),
  };
  const isEmpty = counts.overdue === 0 && counts.dueToday === 0 && counts.upcoming === 0;

  return (
    <div className="report-chart-card compact tp-card">
      <button className="tp-header" onClick={onOpen} aria-label="Open Tasks & Reminders">
        <span className="tp-header-title"><span aria-hidden>✦</span> Tasks &amp; Reminders</span>
        <span className="tp-header-arrow" aria-hidden>↗</span>
      </button>

      {isEmpty ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 12 }}>Nothing needs attention right now.</div>
      ) : (
        <div className="tp-groups">
          {GROUPS.map((g) => {
            const rows = rowsByGroup[g.key].slice(0, 2);
            if (counts[g.key] === 0) return null;
            return (
              <div key={g.key} className="tp-group">
                <div className="tp-group-head">
                  <span className={`tp-dot ${g.dotClass}`} aria-hidden />
                  <span className="tp-group-label">{g.label}</span>
                  <span className="tp-group-count">{counts[g.key]}</span>
                </div>
                {rows.map((t) => (
                  <button key={t.id} className="tp-item" onClick={onOpen}>
                    <span className="tp-item-title">{t.title}</span>
                    <span className="tp-item-due">{dueLabel(t)}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <button className="btn tp-view-all" onClick={onOpen}>View All Tasks</button>
    </div>
  );
}
