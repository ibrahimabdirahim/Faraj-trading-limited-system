import { fmt, timeAgo } from "@/lib/format";
import type { GoalActivityRow } from "@/lib/goals";

const KIND_LABEL: Record<string, string> = {
  created: "Goal created", baseline_captured: "Starting point captured", progress_updated: "Progress updated",
  synced_from_live_data: "Synced from live data", status_changed: "Status changed", achieved: "Goal achieved", closed: "Goal closed",
};
const KIND_COLOR: Record<string, string> = {
  created: "var(--cdf)", baseline_captured: "var(--cdf)", progress_updated: "var(--info)",
  synced_from_live_data: "var(--brand)", status_changed: "var(--warn)", achieved: "var(--good)", closed: "var(--muted)",
};
const VALUE_KINDS = new Set(["progress_updated", "synced_from_live_data", "baseline_captured"]);

// The goal's own user-facing timeline — mirrors UserDetailModal's .feed-item/.feed-dot/.feed-txt/
// .feed-time activity list exactly, rather than inventing a parallel look. Distinct from the
// company-wide AuditLog (which has no per-entity id to query "everything that happened to THIS
// goal" from) — see GoalActivityLog's schema comment.
export default function GoalActivityTimeline({ rows, currency }: { rows: GoalActivityRow[]; currency: string | null }) {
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
              <b>{KIND_LABEL[r.kind] ?? r.kind}</b>
              {VALUE_KINDS.has(r.kind) && r.newValue != null
                ? ` — ${r.previousValue != null ? `${fmt(r.previousValue)}${currency ? ` ${currency}` : ""} → ` : ""}${fmt(r.newValue)}${currency ? ` ${currency}` : ""}`
                : ""}
              {r.note ? ` · ${r.note}` : ""}
              {r.userName ? ` · by ${r.userName}` : ""}
            </div>
            <div className="feed-time">{timeAgo(r.createdAt)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
