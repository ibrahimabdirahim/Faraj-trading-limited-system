"use client";
import { useState } from "react";
import type { DashboardTaskSummary } from "@/lib/tasks";
import type { SmartAlertsResult } from "@/lib/smartAlerts";
import TasksRemindersPanel from "./TasksRemindersPanel";
import TasksDrawer from "./TasksDrawer";

// Owns the drawer's open/closed state and renders both halves of the Dashboard's Smart Alerts &
// Tasks experience together: the always-visible compact preview (this file's own
// TasksRemindersPanel — automatic alerts + a manual task preview) and the right-side drawer it
// opens (TasksDrawer, manual task/reminder management, unchanged). Lives in the Dashboard's
// dedicated right-side column (see app/(app)/page.tsx's TasksRemindersSection) — deliberately its
// own top-level column, not nested inside DashboardFilteredSection's KPI/chart flow, so it
// actually renders in the top-right of the page rather than partway down it.
export default function TasksRemindersColumn({ summary, masked, smartAlerts, tz }: {
  summary: DashboardTaskSummary; masked: boolean; smartAlerts: SmartAlertsResult; tz: string;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <>
      <TasksRemindersPanel summary={summary} masked={masked} smartAlerts={smartAlerts} tz={tz} onOpen={() => setDrawerOpen(true)} />
      {!masked && <TasksDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} tz={tz} />}
    </>
  );
}
