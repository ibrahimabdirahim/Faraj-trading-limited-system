import "server-only";
import { prisma } from "./db";
import { addDays, startOfToday as metricsStartOfToday } from "./metrics";
import { getConfiguredTimezone, addMonthsInZone } from "./timezone";
import { parseBusinessDate, endOfBusinessDate } from "./format";
import type { BranchAccess } from "./branchAccess";
import { branchWhere } from "./branchAccess";
import { isTaskOverdue, isTaskDueToday, taskUrgencyRank, type TaskRow } from "./taskTypes";

export * from "./taskTypes";

function compareTasks(a: { dueDate: Date | null; status: string; priority: string }, b: typeof a, tz: string): number {
  const rankDiff = taskUrgencyRank(a, tz) - taskUrgencyRank(b, tz);
  if (rankDiff !== 0) return rankDiff;
  const aTime = a.dueDate?.getTime() ?? Infinity;
  const bTime = b.dueDate?.getTime() ?? Infinity;
  return aTime - bTime;
}

const TASK_LIST_SELECT = {
  id: true, title: true, description: true, category: true, priority: true, status: true,
  dueDate: true, dueTime: true, reminderDate: true, reminderTime: true,
  reminderRepeat: true, reminderRepeatDays: true,
  amount: true, currency: true,
  branchId: true, branch: { select: { name: true } },
  supplierId: true, supplier: { select: { name: true } },
  linkedRecordType: true, linkedRecordId: true, linkedRecordLabel: true,
  assignedToId: true, assignedTo: { select: { name: true } },
  createdById: true, createdBy: { select: { name: true } },
  goalId: true, goal: { select: { name: true } },
  version: true, createdAt: true, updatedAt: true,
} as const;

function toTaskRow(t: {
  id: string; title: string; description: string; category: string; priority: string; status: string;
  dueDate: Date | null; dueTime: string; reminderDate: Date | null; reminderTime: string;
  reminderRepeat: string; reminderRepeatDays: number | null;
  amount: number | null; currency: string | null;
  branchId: string | null; branch: { name: string } | null;
  supplierId: string | null; supplier: { name: string } | null;
  linkedRecordType: string | null; linkedRecordId: string | null; linkedRecordLabel: string;
  assignedToId: string | null; assignedTo: { name: string } | null;
  createdById: string | null; createdBy: { name: string } | null;
  goalId: string | null; goal: { name: string } | null; version: number; createdAt: Date; updatedAt: Date;
}, tz: string): TaskRow {
  return {
    id: t.id, title: t.title, description: t.description, category: t.category, priority: t.priority, status: t.status,
    dueDate: t.dueDate, dueTime: t.dueTime, reminderDate: t.reminderDate, reminderTime: t.reminderTime,
    reminderRepeat: t.reminderRepeat, reminderRepeatDays: t.reminderRepeatDays,
    amount: t.amount, currency: t.currency,
    branchId: t.branchId, branchName: t.branch?.name ?? null,
    supplierId: t.supplierId, supplierName: t.supplier?.name ?? null,
    linkedRecordType: t.linkedRecordType, linkedRecordId: t.linkedRecordId, linkedRecordLabel: t.linkedRecordLabel,
    assignedToId: t.assignedToId, assignedToName: t.assignedTo?.name ?? null,
    createdById: t.createdById, createdByName: t.createdBy?.name ?? null,
    goalId: t.goalId, goalName: t.goal?.name ?? null, version: t.version, createdAt: t.createdAt, updatedAt: t.updatedAt,
    overdue: isTaskOverdue(t, tz), dueToday: isTaskDueToday(t, tz),
  };
}

// Admin-tier callers see every open task across the business (branch-restricted); everyone else
// sees only what's assigned to them — mirrors "Normal users should only see tasks assigned to
// them unless they have additional permissions" (server-enforced here, not just hidden UI).
//
// Returns the TRUE overdue/due-today/upcoming counts (across every matching task, not just the
// capped preview) alongside the capped `rows` — both come from the same single query, computed
// from the full result before it's sliced, so the Dashboard's compact panel can show an accurate
// "Overdue 7" badge even though it only lists the first couple of titles under it.
export type DashboardTaskSummary = { overdueCount: number; dueTodayCount: number; upcomingCount: number; rows: TaskRow[] };
export async function getDashboardTaskPanel(userId: string, isAdminTier: boolean, access: BranchAccess, limit = 5): Promise<DashboardTaskSummary> {
  const tz = await getConfiguredTimezone();
  const rows = await prisma.task.findMany({
    where: {
      status: { in: ["todo", "in_progress"] },
      ...(isAdminTier ? branchWhere(access) : { assignedToId: userId }),
    },
    select: TASK_LIST_SELECT,
  });
  const mapped = rows.map((r) => toTaskRow(r, tz));
  mapped.sort((a, b) => compareTasks(a, b, tz));
  return {
    overdueCount: mapped.filter((t) => t.overdue).length,
    dueTodayCount: mapped.filter((t) => t.dueToday).length,
    upcomingCount: mapped.filter((t) => !t.overdue && !t.dueToday).length,
    rows: mapped.slice(0, limit),
  };
}

export type MyTaskSummary = { overdue: number; dueToday: number; upcoming: number; completed: number };
export async function getMyTaskSummary(userId: string): Promise<MyTaskSummary> {
  const tz = await getConfiguredTimezone();
  const rows = await prisma.task.findMany({
    where: { assignedToId: userId },
    select: { status: true, dueDate: true },
  });
  let overdue = 0, dueToday = 0, upcoming = 0, completed = 0;
  for (const r of rows) {
    if (r.status === "completed") { completed++; continue; }
    if (r.status === "cancelled") continue;
    if (isTaskOverdue(r, tz)) overdue++;
    else if (isTaskDueToday(r, tz)) dueToday++;
    else upcoming++;
  }
  return { overdue, dueToday, upcoming, completed };
}

export type TaskFilters = {
  view?: "all" | "mine" | "assigned-by-me" | "overdue" | "due-today" | "upcoming" | "completed" | "cancelled";
  q?: string; priority?: string; category?: string; assignedToId?: string; branchId?: string;
  from?: string; to?: string;
};

export async function getTaskList(userId: string, isAdminTier: boolean, access: BranchAccess, filters: TaskFilters): Promise<TaskRow[]> {
  const where: Record<string, unknown> = isAdminTier ? { ...branchWhere(access) } : { assignedToId: userId };
  if (filters.view === "mine") where.assignedToId = userId;
  else if (filters.view === "assigned-by-me") { where.createdById = userId; delete where.assignedToId; }
  else if (filters.view === "completed") where.status = "completed";
  else if (filters.view === "cancelled") where.status = "cancelled";
  else if (filters.view === "overdue" || filters.view === "due-today" || filters.view === "upcoming") {
    where.status = { in: ["todo", "in_progress"] };
  }
  if (filters.priority) where.priority = filters.priority;
  if (filters.category) where.category = filters.category;
  if (filters.assignedToId) where.assignedToId = filters.assignedToId;
  if (filters.branchId) where.branchId = filters.branchId;
  // Task.dueDate is a pure calendar business date (time-of-day, when set, is tracked separately
  // in the free-text dueTime field — see the schema's own comment) — parseBusinessDate/
  // endOfBusinessDate (lib/format.ts), UTC-anchored and deterministic, same as every other
  // business-date filter in this app.
  if (filters.from) where.dueDate = { ...(where.dueDate as object ?? {}), gte: parseBusinessDate(filters.from) };
  if (filters.to) where.dueDate = { ...(where.dueDate as object ?? {}), lte: endOfBusinessDate(filters.to) };
  if (filters.q) {
    where.OR = [
      { title: { contains: filters.q, mode: "insensitive" } },
      { description: { contains: filters.q, mode: "insensitive" } },
    ];
  }

  // Deterministic order before the cap — without it, which 500 rows a query beyond the cap
  // returns is arbitrary and can change between calls, silently hiding different tasks each
  // time. Ordered to match compareTasks' own priority (soonest due date first, nulls last) so
  // if a filter genuinely matches more than 500 tasks, the ones truncated are the least urgent.
  const tz = await getConfiguredTimezone();
  const rows = await prisma.task.findMany({
    where, select: TASK_LIST_SELECT,
    orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
    take: 500,
  });
  let mapped = rows.map((r) => toTaskRow(r, tz));
  if (filters.view === "overdue") mapped = mapped.filter((t) => t.overdue);
  else if (filters.view === "due-today") mapped = mapped.filter((t) => t.dueToday);
  else if (filters.view === "upcoming") mapped = mapped.filter((t) => !t.overdue && !t.dueToday);
  mapped.sort((a, b) => compareTasks(a, b, tz));
  return mapped;
}

export async function getTaskDetail(id: string): Promise<TaskRow | null> {
  const t = await prisma.task.findUnique({ where: { id }, select: TASK_LIST_SELECT });
  return t ? toTaskRow(t, await getConfiguredTimezone()) : null;
}

// The one-time notification sweep — called opportunistically on every authenticated page load
// (app/(app)/layout.tsx), not from a cron job (this app has no background job runner). Cheap at
// this app's scale (a handful of open tasks at most) and safe to run redundantly: each task's
// own reminderNotifiedAt/dueTodayNotifiedAt guards against ever notifying twice for the same
// task, mirroring how the rest of the app prevents duplicates at the source-record level rather
// than in the notification table itself (see lib/notifications.ts).
export async function findDueTaskNotifications(): Promise<{ id: string; title: string; assignedToId: string | null; kind: "reminder" | "due-today" }[]> {
  const today = metricsStartOfToday(await getConfiguredTimezone());
  const now = new Date();
  const [dueReminders, dueToday] = await Promise.all([
    prisma.task.findMany({
      where: { reminderDate: { lte: now }, reminderNotifiedAt: null, status: { in: ["todo", "in_progress"] } },
      select: { id: true, title: true, assignedToId: true },
    }),
    prisma.task.findMany({
      where: { dueDate: { gte: today, lt: addDays(today, 1) }, dueTodayNotifiedAt: null, status: { in: ["todo", "in_progress"] } },
      select: { id: true, title: true, assignedToId: true },
    }),
  ]);
  return [
    ...dueReminders.map((t) => ({ ...t, kind: "reminder" as const })),
    ...dueToday.map((t) => ({ ...t, kind: "due-today" as const })),
  ];
}

// --- Task activity log — the task's own user-facing timeline AND comment thread in one
// kind-discriminated table (a "comment" entry's `note` IS the user's actual comment text; every
// other kind is a system-generated one-liner). Distinct from AuditLog (no generic entity-id field
// to query "everything that happened to THIS task" from) — mirrors lib/goals.ts's
// logGoalActivity/getGoalActivityLog exactly, minus previousValue/newValue since a Task has no
// numeric progress concept to track. Every Task mutation action calls logTaskActivity() alongside
// its existing audit()/auditChange() call — never replacing it.
export type TaskActivityKind =
  | "created" | "updated" | "assigned" | "status_changed" | "comment" | "reminder_sent" | "completed" | "cancelled" | "reopened";

export async function logTaskActivity(input: { taskId: string; userId: string | null; kind: TaskActivityKind; note?: string }): Promise<void> {
  await prisma.taskActivityLog.create({
    data: { taskId: input.taskId, userId: input.userId, kind: input.kind, note: input.note ?? "" },
  });
}

export type TaskActivityRow = { id: string; kind: string; note: string; userName: string | null; createdAt: Date };

export async function getTaskActivityLog(taskId: string): Promise<TaskActivityRow[]> {
  const rows = await prisma.taskActivityLog.findMany({
    where: { taskId }, orderBy: { createdAt: "asc" },
    select: { id: true, kind: true, note: true, createdAt: true, user: { select: { name: true } } },
  });
  return rows.map((r) => ({ id: r.id, kind: r.kind, note: r.note, userName: r.user?.name ?? null, createdAt: r.createdAt }));
}

// Feeds the Goal detail page's "Related Tasks" section — a plain filter on the already-existing
// Task.goalId column, not a new relation. Deliberately unscoped by branch/assignee here: a goal's
// related-tasks list is shown on the goal detail page, which has already re-checked the caller's
// access to that GOAL by the time this runs (see app/(app)/tasks-goals/goals/[id]/page.tsx) — a
// task tied to a goal the caller is authorized to view is fair to list alongside it.
export type GoalTaskRow = { id: string; title: string; status: string; priority: string; assignedToName: string | null; dueDate: Date | null; overdue: boolean };
export async function getTasksForGoal(goalId: string): Promise<GoalTaskRow[]> {
  const tz = await getConfiguredTimezone();
  const rows = await prisma.task.findMany({
    where: { goalId },
    select: { id: true, title: true, status: true, priority: true, dueDate: true, assignedTo: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    id: r.id, title: r.title, status: r.status, priority: r.priority, dueDate: r.dueDate,
    assignedToName: r.assignedTo?.name ?? null, overdue: isTaskOverdue(r, tz),
  }));
}

// Advances a repeating reminder to its next occurrence — called by checkTaskNotifications
// (app/actions.ts) right after a reminder fires, never speculatively. Repeats the REMINDER only;
// never spawns a new Task row. "custom" repeats every `days` days (falls back to "never"/no
// advance if reminderRepeatDays wasn't actually set, since there's no sane interval to apply).
export function computeNextReminderDate(current: Date, repeat: string, days: number | null, tz: string): Date | null {
  // addDays (lib/metrics.ts) — a fixed ms offset, immune to the local-setter corruption a raw
  // `d.setDate(d.getDate()+n)` risks under a non-UTC ambient server timezone (see addDays' own
  // header comment). "monthly" genuinely needs calendar-month arithmetic (months aren't a fixed
  // number of days) — done on the civil date in the business timezone (addMonthsInZone), never
  // with setMonth on the server's own clock: 1 Mar 01:00 CAT is 28 Feb 23:00 UTC, and a UTC
  // setMonth turned it into 29 Mar instead of 1 Apr.
  if (repeat === "daily") return addDays(current, 1);
  if (repeat === "weekly") return addDays(current, 7);
  if (repeat === "monthly") return addMonthsInZone(current, 1, tz);
  if (repeat === "custom" && days && days > 0) return addDays(current, days);
  return null;
}
