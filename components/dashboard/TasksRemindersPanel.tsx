import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate } from "@/lib/format";
import { taskUrgencyRank, type TaskRow } from "@/lib/taskTypes";

// Dashboard-only compact view — see lib/tasks.ts's getDashboardTaskPanel for the exact
// scope/urgency ordering (already capped to 5 items, already the right subset for this user).
// Deliberately no Business Goals here or anywhere else on the Dashboard — see the Goal model's
// own schema comment for why that line is never crossed.
function urgencyColor(t: { dueDate: Date | null; status: string; priority: string }): string {
  const rank = taskUrgencyRank(t);
  if (rank <= 1) return "var(--crit)";
  if (rank === 2) return "var(--warn)";
  if (rank === 3) return "#D4A017";
  return "var(--info)";
}

function dueLabel(t: TaskRow): string {
  if (t.overdue) return "Overdue";
  if (t.dueToday) return "Due Today";
  if (!t.dueDate) return t.reminderDate ? `Reminder ${fmtDate(t.reminderDate)}` : "No due date";
  return `Due ${fmtDate(t.dueDate)}`;
}

export default function TasksRemindersPanel({ tasks, masked }: { tasks: TaskRow[]; masked: boolean }) {
  if (masked) {
    return (
      <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4 }}>
        <Icon name="lock" size={20} stroke={1.5} style={{ color: "var(--muted)" }} />
        <div style={{ fontSize: 11, color: "var(--muted)" }}>No permission to view tasks.</div>
      </div>
    );
  }
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="spark" size={13} />Tasks &amp; Reminders</div>
      {tasks.length === 0 ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 12 }}>Nothing needs attention right now.</div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
          {tasks.map((t) => (
            <Link key={t.id} href="/tasks-goals/tasks" style={{ display: "flex", gap: 8, alignItems: "flex-start", textDecoration: "none", color: "inherit" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: urgencyColor(t), marginTop: 4, flex: "none" }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>
                  {t.amount != null ? `${fmt(t.amount)} ${t.currency} · ` : ""}{dueLabel(t)}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
      <Link href="/tasks-goals/tasks" className="btn" style={{ marginTop: 10, justifyContent: "center", flex: "none" }}>View All Tasks</Link>
    </div>
  );
}
