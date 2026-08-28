import { timeAgo } from "@/lib/format";
import type { TaskActivityRow } from "@/lib/tasks";

const KIND_LABEL: Record<string, string> = {
  created: "Task created", updated: "Task updated", assigned: "Reassigned", status_changed: "Status changed",
  reminder_sent: "Reminder sent", completed: "Task completed", cancelled: "Task cancelled", reopened: "Task reopened",
};
const KIND_COLOR: Record<string, string> = {
  created: "var(--cdf)", updated: "var(--info)", assigned: "var(--brand)", status_changed: "var(--warn)",
  comment: "var(--info)", reminder_sent: "var(--gold)", completed: "var(--good)", cancelled: "var(--muted)", reopened: "var(--warn)",
};

// Mirrors GoalActivityTimeline.tsx's .feed/.feed-item/.feed-dot/.feed-txt/.feed-time reuse
// exactly, with one difference: a "comment" entry has no Goals precedent — its `note` IS the
// user's actual comment text, rendered prominently rather than the generic system-label format
// used for every other kind.
export default function TaskActivityTimeline({ rows }: { rows: TaskActivityRow[] }) {
  if (rows.length === 0) {
    return <p style={{ fontSize: 12.5, color: "var(--muted)" }}>No activity recorded yet.</p>;
  }
  return (
    <div className="feed">
      {rows.map((r) => (
        <div className="feed-item" key={r.id}>
          <div className="feed-dot" style={{ background: KIND_COLOR[r.kind] ?? "var(--brand)", boxShadow: "none" }} />
          <div>
            <div className="feed-txt">
              {r.kind === "comment" ? (
                <>💬 <b>{r.userName ?? "Someone"}</b>: {r.note}</>
              ) : (
                <><b>{KIND_LABEL[r.kind] ?? r.kind}</b>{r.note ? ` · ${r.note}` : ""}{r.userName ? ` · by ${r.userName}` : ""}</>
              )}
            </div>
            <div className="feed-time">{timeAgo(r.createdAt)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
