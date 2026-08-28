"use client";
import { useState } from "react";
import type { DashboardTaskSummary } from "@/lib/tasks";
import TasksRemindersPanel from "./TasksRemindersPanel";
import TasksDrawer from "./TasksDrawer";

// Owns the drawer's open/closed state and renders both halves of the Dashboard's Tasks &
// Reminders experience together: the always-visible compact preview (this file's own
// TasksRemindersPanel) and the right-side drawer it opens (TasksDrawer). Lives in the
// Dashboard's dedicated right-side column (see app/(app)/page.tsx's TasksRemindersSection) —
// deliberately its own top-level column, not nested inside DashboardFilteredSection's KPI/chart
// flow, so it actually renders in the top-right of the page rather than partway down it.
export default function TasksRemindersColumn({ summary, masked }: { summary: DashboardTaskSummary; masked: boolean }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <>
      <TasksRemindersPanel summary={summary} masked={masked} onOpen={() => setDrawerOpen(true)} />
      {!masked && <TasksDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />}
    </>
  );
}
