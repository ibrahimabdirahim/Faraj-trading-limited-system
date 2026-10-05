"use client";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/shared/Icon";
import type { DashboardTaskSummary } from "@/lib/tasks";
import type { SmartAlertsResult } from "@/lib/smartAlerts";
import TasksRemindersPanel from "./TasksRemindersPanel";
import TasksDrawer from "./TasksDrawer";

const SEVERITY_COLOR: Record<"urgent" | "attention", string> = { urgent: "var(--crit)", attention: "var(--warn)" };
const MAX_BADGES = 4;

// Dashboard header redesign (2026-09-16) — the large, always-visible "Smart Alerts & Tasks" card
// is gone from the main content grid; this compact control (sized like the date-filter pills, see
// .smart-alerts-compact in app/globals.css) replaces it in the title row. Every real alert/task
// behind it is completely unchanged: `smartAlerts`/`summary`/`masked` are the exact same props
// TasksRemindersColumn already threaded into TasksRemindersPanel/TasksDrawer — this component
// only changes WHERE that content is shown (a popover anchored to this button instead of a
// permanent card) and adds small numeric badges (each alert's own real `count` field, never
// invented or hardcoded — see SmartAlert.count's own comment in lib/smartAlerts.ts). Clicking
// "View All Tasks" inside the popover still opens the exact same TasksDrawer as before.
export default function SmartAlertsCompactControl({ summary, masked, smartAlerts, tz }: {
  summary: DashboardTaskSummary; masked: boolean; smartAlerts: SmartAlertsResult; tz: string;
}) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setPopoverOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const badges = smartAlerts.alerts.slice(0, MAX_BADGES);
  const totalCount = smartAlerts.alerts.reduce((a, al) => a + al.count, 0);

  return (
    <div ref={boxRef} className="smart-alerts-compact-wrap">
      <button
        type="button"
        className="smart-alerts-compact"
        aria-haspopup="dialog"
        aria-expanded={popoverOpen}
        aria-label={`Smart Alerts & Tasks${totalCount > 0 ? `, ${totalCount} item${totalCount === 1 ? "" : "s"} need attention` : ""}`}
        onClick={() => setPopoverOpen((v) => !v)}
      >
        <span aria-hidden style={{ fontSize: 14 }}>🔔</span>
        <span className="smart-alerts-compact-label">Smart Alerts &amp; Tasks</span>
        {badges.length > 0 ? (
          badges.map((a) => (
            <span key={a.key} className="smart-alerts-compact-badge" style={{ background: SEVERITY_COLOR[a.severity] }}>{a.count}</span>
          ))
        ) : (
          <span className="smart-alerts-compact-badge" style={{ background: "var(--good)" }}>✓</span>
        )}
        <Icon name="chevronDown" size={13} className="smart-alerts-compact-chevron" />
      </button>

      {popoverOpen && (
        <div className="smart-alerts-popover" role="dialog" aria-label="Smart Alerts & Tasks">
          <TasksRemindersPanel summary={summary} masked={masked} smartAlerts={smartAlerts} tz={tz} onOpen={() => { setDrawerOpen(true); setPopoverOpen(false); }} />
        </div>
      )}

      {!masked && <TasksDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} tz={tz} />}
    </div>
  );
}
