// Pure constants/types/pure-functions for Goals — no "server-only", no Prisma import, so this
// file is safe to import from client components (e.g. GoalsBoard's status labels). Anything
// that touches the database lives in lib/goals.ts instead. Mirrors lib/taskTypes.ts's split.
// Icon/color metadata lives separately in components/tasksGoals/goalCategoryMeta.ts (this file
// stays React-free, matching every other file in this pure/impure split throughout the app).

// The 10 categories offered when creating or editing a goal going forward.
export type GoalCategory =
  | "cash-collection" | "branch-expansion" | "debt-reduction" | "revenue-growth"
  | "inventory-improvement" | "supplier-management" | "team-performance"
  | "distribution-growth" | "operational-improvement" | "custom";

// Category values a goal created before this redesign might still carry. Never written by new
// code, but must keep rendering correctly rather than falling back to a blank/broken display.
// "financial", "sales", and "branch-performance" don't map 1:1 onto any new category (e.g.
// branch-performance meant "hit this branch's target", not "open a new branch" like the new
// branch-expansion) — reclassifying them would be a guess, so they stay their own recognized,
// not-selectable legacy entries. "inventory" and "operational" (the other two old values) are
// straightforward renames and are normalized away entirely — see normalizeGoalCategory below.
export type LegacyGoalCategory = "financial" | "sales" | "branch-performance";

export type GoalStatus = "not_started" | "in_progress" | "on_track" | "at_risk" | "achieved" | "closed";
export type GoalScope = "company" | "branch";

// A goal's stored `category` is a plain string (no DB enum) — this normalizes any value read
// back from an existing row to whichever key GOAL_CATEGORY_LABELS/goalCategoryMeta.ts actually
// index by. Never mutates the database; purely a read-time lookup key.
export function normalizeGoalCategory(raw: string): GoalCategory | LegacyGoalCategory {
  if (raw === "inventory") return "inventory-improvement";
  if (raw === "operational") return "operational-improvement";
  return raw as GoalCategory | LegacyGoalCategory;
}

export const GOAL_CATEGORY_LABELS: Record<GoalCategory | LegacyGoalCategory, string> = {
  "cash-collection": "Cash Collection",
  "branch-expansion": "Branch Expansion",
  "debt-reduction": "Debt Reduction",
  "revenue-growth": "Revenue Growth",
  "inventory-improvement": "Inventory Improvement",
  "supplier-management": "Supplier Management",
  "team-performance": "Team Performance",
  "distribution-growth": "Distribution Growth",
  "operational-improvement": "Operational Improvement",
  custom: "Custom Goal",
  // Legacy — recognized so an existing goal always renders correctly; never offered as a choice
  // when creating or editing a goal.
  financial: "Financial (legacy)",
  sales: "Sales (legacy)",
  "branch-performance": "Branch Performance (legacy)",
};
export const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  not_started: "Not Started", in_progress: "In Progress", on_track: "On Track", at_risk: "At Risk", achieved: "Achieved", closed: "Closed",
};

export type GoalRow = {
  id: string; name: string; description: string; category: string; scope: string;
  branchId: string | null; branchName: string | null;
  responsibleId: string | null; responsibleName: string | null;
  startDate: Date; targetDate: Date; targetValue: number; currentValue: number; currency: string | null; autoTracked: boolean;
  status: string; notes: string; createdById: string | null; createdByName: string | null;
  achievedAt: Date | null; closedAt: Date | null; version: number; createdAt: Date; updatedAt: Date;
  progressPct: number;
};

// Never stored — always derived from targetValue/currentValue at read time, same reasoning as
// Task's isTaskOverdue: a stored percentage would silently drift the moment currentValue changes
// through any path (manual update or "sync from live data") without this figure being
// recomputed alongside it.
export function goalProgressPct(targetValue: number, currentValue: number): number {
  if (targetValue <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((currentValue / targetValue) * 100)));
}

// Local midnight helpers — deliberately re-declared here rather than imported from a server
// module, exactly matching lib/taskTypes.ts's own isTaskOverdue/isTaskDueToday precedent (these
// two lines are cheaper to duplicate than pulling a Prisma-adjacent module into the client bundle
// just for this file).
function dayStart(d: Date): Date { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function startOfToday(): Date { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }

// Never stored — derived live from targetDate/status, same convention as Task's isTaskOverdue. A
// goal that's already been achieved or closed is never "overdue" no matter how far past its
// targetDate it is; a goal due exactly today is not yet overdue, only once the day has fully passed.
export function isGoalOverdue(goal: { targetDate: Date; status: string }): boolean {
  if (goal.status === "achieved" || goal.status === "closed") return false;
  return dayStart(goal.targetDate).getTime() < startOfToday().getTime();
}

// Whole days between today and a goal's targetDate — negative once overdue. Used by the
// Upcoming Deadlines panel; day-granular to match isGoalOverdue's own boundary exactly.
export function daysUntil(targetDate: Date): number {
  return Math.round((dayStart(targetDate).getTime() - startOfToday().getTime()) / 86400000);
}
