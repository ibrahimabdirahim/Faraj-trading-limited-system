import { timeAgo } from "@/lib/format";
import { PRESENCE_LABEL, type Presence } from "@/lib/usageConfig";

const DOT: Record<Presence, string> = { online: "#16A34A", recent: "#D97706", offline: "#9CA3AF" };

// Online status (is the person here now) — separate from the account's Active/Inactive status (may they sign in).
export function PresenceBadge({ presence }: { presence: Presence }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap", fontSize: 12.5 }}>
      <i aria-hidden style={{ width: 8, height: 8, borderRadius: 99, background: DOT[presence], flex: "none" }} />{PRESENCE_LABEL[presence]}
    </span>
  );
}

export function activityText(at: Date | string | null): string {
  if (!at) return "No activity recorded";
  const text = timeAgo(at);
  return text === "just now" ? "Just now" : text === "1 day ago" ? "Yesterday" : text;
}
