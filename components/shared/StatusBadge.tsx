import { statusTone, type StatusTone } from "@/lib/statusBadge";

// The `<span className="status ...">` markup every table currently hand-writes identically
// (see app/globals.css's `.status`/`.status.<tone>` rules) — this component is just that
// markup. Pass `tone` directly for domain-specific vocab (CompanyExpense's richer 5-state
// draft/submitted/approved/rejected/cancelled lifecycle, say), or omit it to fall back to
// lib/statusBadge.ts's generic mapper for the common draft/pending/approved/rejected/cancelled/
// active/inactive statuses.
export default function StatusBadge({ status, label, tone }: { status: string; label?: string; tone?: StatusTone }) {
  const resolvedTone = tone ?? statusTone(status);
  return (
    <span className={`status ${resolvedTone}`}>
      <i />
      {label ?? status}
    </span>
  );
}
