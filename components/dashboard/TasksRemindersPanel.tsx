import { fmtDate, fmt } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import type { DashboardTaskSummary } from "@/lib/tasks";
import type { SmartAlertsResult } from "@/lib/smartAlerts";

// Dashboard-only compact PREVIEW — two clearly separate sections: AUTOMATIC ALERTS (computed
// server-side by lib/smartAlerts.ts from existing canonical data — never a second calculation)
// above MANUAL TASKS (grouped by urgency with a real count per group — see lib/tasks.ts's
// getDashboardTaskPanel: overdueCount/dueTodayCount/upcomingCount are computed from the caller's
// FULL authorized task list, never just the few rows shown here, so a group can legitimately show
// "7" while listing only its first couple of titles). Deliberately no Business Goals here or
// anywhere else on the Dashboard — see the Goal model's own schema comment for why that line is
// never crossed.
//
// Clicking a manual-task row (or "View All Tasks") opens the full right-side drawer via `onOpen`
// — unchanged from before. Each automatic alert is instead a plain link straight to the existing
// page that owns that data (Daily Reports / Expenses / Suppliers / Branches) — see
// lib/smartAlerts.ts's own SmartAlert.href per alert, never a new page.
const GROUPS: { key: "overdue" | "dueToday" | "upcoming"; label: string; dotClass: string }[] = [
  { key: "overdue", label: "Overdue", dotClass: "tp-dot-crit" },
  { key: "dueToday", label: "Due Today", dotClass: "tp-dot-warn" },
  { key: "upcoming", label: "Upcoming", dotClass: "tp-dot-info" },
];

const MAX_VISIBLE_ALERTS = 4;

// Same "sign before symbol" convention DualCurrencyStat/Available Cash already use for a
// negative USD figure — plain `$${fmt(usd)}` would render a negative value as "$-380,000"
// (fmt() itself places the minus sign correctly; concatenating "$" in front of that doesn't).
function usdText(usd: number): string {
  return usd < 0 ? `-$${fmt(Math.abs(usd))}` : `$${fmt(usd)}`;
}

function dueLabel(t: DashboardTaskSummary["rows"][number], tz: string): string {
  if (t.overdue) return t.dueDate ? `Due ${fmtDate(t.dueDate)}` : "Overdue";
  if (t.dueToday) return "Due today";
  if (!t.dueDate) return t.reminderDate ? `Reminder ${formatLocalDate(t.reminderDate, tz)}` : "No due date";
  return `Due ${fmtDate(t.dueDate)}`;
}

export default function TasksRemindersPanel({ summary, masked, smartAlerts, onOpen, tz }: {
  tz: string;
  summary: DashboardTaskSummary; masked: boolean; smartAlerts: SmartAlertsResult; onOpen: () => void;
}) {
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
  const hasManualTasks = counts.overdue > 0 || counts.dueToday > 0 || counts.upcoming > 0;
  const { alerts, okMessages } = smartAlerts;
  const visibleAlerts = alerts.slice(0, MAX_VISIBLE_ALERTS);
  const hiddenAlertCount = alerts.length - visibleAlerts.length;
  const isFullyEmpty = alerts.length === 0 && !hasManualTasks;

  return (
    <div className="report-chart-card compact tp-card">
      <button className="tp-header" onClick={onOpen} aria-label="Open Smart Alerts & Tasks">
        <span className="tp-header-title"><span aria-hidden>🔔</span> Smart Alerts &amp; Tasks</span>
        <span className="tp-header-arrow" aria-hidden>↗</span>
      </button>

      {isFullyEmpty ? (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", gap: 2, padding: "6px 0" }}>
          <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--good)" }}>🟢 All systems look good</div>
          <div style={{ fontSize: 11, color: "var(--muted)" }}>Nothing needs attention right now.</div>
        </div>
      ) : (
        <div className="tp-groups">
          {alerts.length > 0 ? (
            <div className="sa-section">
              <div className="sa-section-label">Automatic Alerts</div>
              {visibleAlerts.map((a) => (
                <a key={a.key} href={a.href} className={`sa-alert sa-alert-${a.severity}`}>
                  <div className="sa-alert-head">
                    <span aria-hidden>{a.icon}</span>
                    <span className="sa-alert-title">{a.title}</span>
                  </div>
                  <div className="sa-alert-detail">{a.detail}</div>
                  {(a.cdf != null || a.usd != null) && (
                    <div className="sa-alert-amounts">
                      {a.cdf != null && <span>CDF: {fmt(a.cdf)}</span>}
                      {a.usd != null && <span>USD: {usdText(a.usd)}</span>}
                    </div>
                  )}
                  <span className="sa-alert-link">{a.linkLabel} →</span>
                </a>
              ))}
              {hiddenAlertCount > 0 && (
                <button type="button" className="sa-alert-more" onClick={onOpen}>View all alerts →</button>
              )}
            </div>
          ) : (
            <div className="sa-section">
              <div className="sa-ok">
                <span aria-hidden>🟢</span>
                <span>{okMessages[0] ?? "No urgent items require attention."}</span>
              </div>
            </div>
          )}

          {hasManualTasks && (
            <div className="sa-section">
              <div className="sa-section-label">Manual Tasks</div>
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
                        <span className="tp-item-due">{dueLabel(t, tz)}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <button className="btn tp-view-all" onClick={onOpen}>View All Tasks</button>
    </div>
  );
}
