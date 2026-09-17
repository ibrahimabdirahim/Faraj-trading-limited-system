// Pure constants/types/pure-functions for Tasks — no "server-only", no Prisma import, so this
// file is safe to import from client components (e.g. TasksBoard's filter labels). Anything
// that touches the database lives in lib/tasks.ts instead. Mirrors the same split already
// established for permissions (lib/permissionTypes.ts vs lib/permissions.ts).
import { todayInZone } from "./format";
import { parseBusinessDate } from "./businessDate";

// The 11 categories offered when creating or editing a task going forward. "business-goals" is a
// pure classification tag — independent of whether the task is actually linked to a specific
// Goal via `goalId` ("Related Business Goal"); a task can carry either, both, or neither.
export type TaskCategory =
  | "reports" | "finance" | "suppliers" | "inventory" | "branches"
  | "distribution" | "staff" | "operations" | "business-goals" | "general" | "custom-reminder";
export type TaskPriority = "high" | "medium" | "low";
export type TaskStatus = "todo" | "in_progress" | "completed" | "cancelled";
export type ReminderRepeat = "never" | "daily" | "weekly" | "monthly" | "custom";

// A task's stored `category` is a plain string (no DB enum) — this normalizes any value read back
// from an existing row (one of the 6 pre-redesign values) to whichever key
// TASK_CATEGORY_LABELS/taskCategoryMeta.ts actually index by. Never mutates the database, and
// unlike Goal's normalize (which has 3 stuck legacy values with no clean rename), every old Task
// category renames cleanly — there is no legacy-only bucket needed here.
export function normalizeTaskCategory(raw: string): TaskCategory {
  if (raw === "financial") return "finance";
  if (raw === "branch") return "branches";
  if (raw === "supplier") return "suppliers";
  if (raw === "management") return "operations";
  if (raw === "custom") return "general";
  return raw as TaskCategory;
}

export const TASK_CATEGORY_LABELS: Record<TaskCategory, string> = {
  reports: "Reports", finance: "Finance", suppliers: "Suppliers", inventory: "Inventory", branches: "Branches",
  distribution: "Distribution", staff: "Staff", operations: "Operations", "business-goals": "Business Goals",
  general: "General", "custom-reminder": "Custom Reminder",
};
export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = { high: "High", medium: "Medium", low: "Low" };
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = { todo: "To Do", in_progress: "In Progress", completed: "Completed", cancelled: "Cancelled" };
export const TASK_REMINDER_REPEAT_LABELS: Record<ReminderRepeat, string> = {
  never: "Never", daily: "Daily", weekly: "Weekly", monthly: "Monthly", custom: "Custom",
};

export type TaskRow = {
  id: string; title: string; description: string; category: string; priority: string; status: string;
  dueDate: Date | null; dueTime: string; reminderDate: Date | null; reminderTime: string;
  reminderRepeat: string; reminderRepeatDays: number | null;
  amount: number | null; currency: string | null;
  branchId: string | null; branchName: string | null;
  supplierId: string | null; supplierName: string | null;
  linkedRecordType: string | null; linkedRecordId: string | null; linkedRecordLabel: string;
  assignedToId: string | null; assignedToName: string | null;
  createdById: string | null; createdByName: string | null;
  goalId: string | null; goalName: string | null;
  version: number; createdAt: Date; updatedAt: Date;
  overdue: boolean; dueToday: boolean;
};

// task.dueDate is ALREADY a UTC-midnight-anchored business date (written via parseBusinessDate,
// lib/businessDate.ts) — UTC getters here, never local ones, which would re-interpret an
// already-correct instant through whichever ambient timezone happens to be running this code and
// can shift it by a day. todayInZone/parseBusinessDate (lib/format.ts, lib/businessDate.ts) are
// both zero-Prisma, client-safe, and already the canonical way every other part of this app
// resolves "today, as a business date, in the configured company timezone" — reused here rather
// than a third implementation of the same thing (2026-09-17 "Fix and Standardize All Date
// Handling"). `tz` is a required parameter (never defaulted or read from an ambient clock) so a
// caller — server or client — can never silently resolve "today" against the wrong timezone by
// forgetting to pass it.
function dayStart(d: Date): Date { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }
function startOfToday(tz: string): Date { return parseBusinessDate(todayInZone(tz)); }

// Overdue is never stored — see the schema comment on the Task model. "IF Due Date < Current
// Date AND Status != Completed AND Status != Cancelled" per spec — a task due TODAY is not yet
// overdue, only one whose due date has fully passed.
export function isTaskOverdue(task: { dueDate: Date | null; status: string }, tz: string): boolean {
  if (!task.dueDate) return false;
  if (task.status === "completed" || task.status === "cancelled") return false;
  return dayStart(task.dueDate).getTime() < startOfToday(tz).getTime();
}

export function isTaskDueToday(task: { dueDate: Date | null; status: string }, tz: string): boolean {
  if (!task.dueDate) return false;
  if (task.status === "completed" || task.status === "cancelled") return false;
  return dayStart(task.dueDate).getTime() === startOfToday(tz).getTime();
}

// The exact 5-bucket ordering the Dashboard panel and Tasks list use — see lib/tasks.ts's
// compareTasks for the fuller rationale. Lower rank sorts first.
export function taskUrgencyRank(task: { dueDate: Date | null; status: string; priority: string }, tz: string): number {
  if (isTaskOverdue(task, tz)) return 0;
  if (task.priority === "high") return 1;
  if (isTaskDueToday(task, tz)) return 2;
  if (task.priority === "medium") return 3;
  return 4;
}
