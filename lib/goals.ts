import "server-only";
import { prisma } from "./db";
import { goalProgressPct, type GoalRow } from "./goalTypes";
import { getSupplierPaymentSummary, getActiveBranchCount, orphanedBranchPaymentsByBranch } from "./metrics";

export * from "./goalTypes";

const GOAL_SELECT = {
  id: true, name: true, description: true, category: true, scope: true,
  branchId: true, branch: { select: { name: true } },
  responsibleId: true, responsible: { select: { name: true } },
  startDate: true, targetDate: true, targetValue: true, currentValue: true, currency: true, autoTracked: true,
  status: true, notes: true, createdById: true, createdBy: { select: { name: true } },
  achievedAt: true, closedAt: true, version: true, createdAt: true, updatedAt: true,
} as const;

function toGoalRow(g: {
  id: string; name: string; description: string; category: string; scope: string;
  branchId: string | null; branch: { name: string } | null;
  responsibleId: string | null; responsible: { name: string } | null;
  startDate: Date; targetDate: Date; targetValue: number; currentValue: number; currency: string | null; autoTracked: boolean;
  status: string; notes: string; createdById: string | null; createdBy: { name: string } | null;
  achievedAt: Date | null; closedAt: Date | null; version: number; createdAt: Date; updatedAt: Date;
}): GoalRow {
  return {
    id: g.id, name: g.name, description: g.description, category: g.category, scope: g.scope,
    branchId: g.branchId, branchName: g.branch?.name ?? null,
    responsibleId: g.responsibleId, responsibleName: g.responsible?.name ?? null,
    startDate: g.startDate, targetDate: g.targetDate, targetValue: g.targetValue, currentValue: g.currentValue, currency: g.currency, autoTracked: g.autoTracked,
    status: g.status, notes: g.notes, createdById: g.createdById, createdByName: g.createdBy?.name ?? null,
    achievedAt: g.achievedAt, closedAt: g.closedAt, version: g.version, createdAt: g.createdAt, updatedAt: g.updatedAt,
    progressPct: goalProgressPct(g.targetValue, g.currentValue),
  };
}

export type GoalFilters = { view?: "all" | "active" | "achieved" | "at-risk"; branchId?: string; category?: string };

export async function getGoalList(branchIdsAllowed: string[] | null, filters: GoalFilters): Promise<GoalRow[]> {
  const where: Record<string, unknown> = {};
  // branchIdsAllowed === null means "sees every goal" (allBranches); otherwise a goal is visible
  // if it's company-scoped (branchId: null) or scoped to one of the caller's assigned branches.
  if (branchIdsAllowed !== null) where.OR = [{ branchId: null }, { branchId: { in: branchIdsAllowed } }];
  if (filters.view === "active") where.status = { in: ["not_started", "in_progress", "on_track", "at_risk"] };
  else if (filters.view === "achieved") where.status = "achieved";
  else if (filters.view === "at-risk") where.status = "at_risk";
  if (filters.branchId) where.branchId = filters.branchId;
  if (filters.category) where.category = filters.category;

  const rows = await prisma.goal.findMany({ where, select: GOAL_SELECT, orderBy: { targetDate: "asc" } });
  return rows.map(toGoalRow);
}

export async function getGoalDetail(id: string): Promise<GoalRow | null> {
  const g = await prisma.goal.findUnique({ where: { id }, select: GOAL_SELECT });
  return g ? toGoalRow(g) : null;
}

// The one "smart" auto-tracking this build supports (see the schema comment on Goal.autoTracked)
// — pulls the real, already-canonical cash-collected figure for the goal's own [startDate,
// targetDate) window, scoped to its branch if it has one. Never invents a new aggregation: the
// approved-Daily-Report half is the exact query getCashCollectedInRange (lib/metrics.ts) runs,
// and the orphaned-Branch-Payment half reuses that same function's own helper
// (orphanedBranchPaymentsByBranch) rather than silently omitting it — a goal whose only cash in
// its window came from an unlinked, approved Branch Payment must count that cash exactly like
// every other cash-collected figure in the app does.
export async function getLiveCashCollected(goal: { scope: string; branchId: string | null; startDate: Date; targetDate: Date }): Promise<{ cashCdf: number; cashUsd: number }> {
  const branchIds = goal.scope === "branch" && goal.branchId ? [goal.branchId] : undefined;
  const range = { from: goal.startDate, to: goal.targetDate };
  const [agg, orphaned] = await Promise.all([
    prisma.dailyReport.aggregate({
      where: { status: "approved", deletedAt: null, date: { gte: goal.startDate, lt: goal.targetDate }, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
      _sum: { cashCdf: true, cashUsd: true },
    }),
    orphanedBranchPaymentsByBranch(branchIds, range),
  ]);
  let orphanedCdf = 0, orphanedUsd = 0;
  for (const v of orphaned.values()) { orphanedCdf += v.cdf; orphanedUsd += v.usd; }
  return { cashCdf: (agg._sum.cashCdf ?? 0) + orphanedCdf, cashUsd: (agg._sum.cashUsd ?? 0) + orphanedUsd };
}

// --- Goal activity log — the goal's own user-facing timeline (Activity History / Performance
// sections on the detail page). Distinct from AuditLog (the company-wide security trail, written
// separately by audit()/auditChange() in app/actions.ts — never replaced by this): AuditLog has
// no generic entity-id field, so it can't answer "everything that happened to THIS goal";
// GoalActivityLog exists specifically to answer that. Every Goal mutation action calls
// logGoalActivity() alongside its existing audit() call.
export type GoalActivityKind =
  | "created" | "baseline_captured" | "progress_updated" | "synced_from_live_data"
  | "status_changed" | "achieved" | "closed";

export async function logGoalActivity(input: {
  goalId: string; userId: string | null; kind: GoalActivityKind;
  previousValue?: number | null; newValue?: number | null; note?: string;
}): Promise<void> {
  await prisma.goalActivityLog.create({
    data: {
      goalId: input.goalId, userId: input.userId, kind: input.kind,
      previousValue: input.previousValue ?? null, newValue: input.newValue ?? null, note: input.note ?? "",
    },
  });
}

export type GoalActivityRow = {
  id: string; kind: string; previousValue: number | null; newValue: number | null;
  note: string; userName: string | null; createdAt: Date;
};

export async function getGoalActivityLog(goalId: string): Promise<GoalActivityRow[]> {
  const rows = await prisma.goalActivityLog.findMany({
    where: { goalId }, orderBy: { createdAt: "asc" },
    select: { id: true, kind: true, previousValue: true, newValue: true, note: true, createdAt: true, user: { select: { name: true } } },
  });
  return rows.map((r) => ({ id: r.id, kind: r.kind, previousValue: r.previousValue, newValue: r.newValue, note: r.note, userName: r.user?.name ?? null, createdAt: r.createdAt }));
}

// The starting snapshot for an auto-trackable goal (a live balance/count captured once, at
// creation, via a "baseline_captured" entry) — this is what later syncs compare against to
// compute "amount reduced"/"branches opened", since the live canonical figures below are
// point-in-time balances/counts, not running deltas. Returns null for a goal that never had one
// captured (a non-auto-trackable category, or a goal created before this feature existed) —
// callers must treat that as "no baseline, don't fabricate a percentage."
async function getGoalBaseline(goalId: string): Promise<number | null> {
  const row = await prisma.goalActivityLog.findFirst({ where: { goalId, kind: "baseline_captured" }, orderBy: { createdAt: "asc" }, select: { newValue: true } });
  return row?.newValue ?? null;
}

// Called once, right after a Debt Reduction or Branch Expansion goal is created, to capture its
// starting point. A no-op for every other category (they stay Manual Tracking).
export async function captureGoalBaselineIfApplicable(goalId: string, userId: string, category: string, currency: string | null): Promise<void> {
  if (category === "debt-reduction") {
    const summary = await getSupplierPaymentSummary();
    const value = currency === "USD" ? summary.totalOutstandingUsd : summary.totalOutstandingCdf;
    await logGoalActivity({ goalId, userId, kind: "baseline_captured", newValue: value, note: "Starting supplier balance captured at goal creation." });
  } else if (category === "branch-expansion") {
    const count = await getActiveBranchCount();
    await logGoalActivity({ goalId, userId, kind: "baseline_captured", newValue: count, note: "Starting active-branch count captured at goal creation." });
  }
}

// Debt Reduction auto-tracking — getSupplierPaymentSummary() (lib/metrics.ts) is a live,
// company-wide outstanding *balance*, not "amount reduced" — that delta only exists relative to
// the baseline captured at goal creation. Company-wide only: supplier balances aren't branch-
// scoped in this schema, matching how a Debt Reduction goal is expected to always be
// scope="company".
export async function getDebtReductionProgress(goalId: string, currency: "CDF" | "USD"): Promise<{ reducedBy: number; liveBalance: number; baseline: number | null }> {
  // Independent of each other — run in parallel.
  const [summary, baseline] = await Promise.all([getSupplierPaymentSummary(), getGoalBaseline(goalId)]);
  const liveBalance = currency === "USD" ? summary.totalOutstandingUsd : summary.totalOutstandingCdf;
  return { reducedBy: baseline === null ? 0 : Math.max(0, baseline - liveBalance), liveBalance, baseline };
}

// Branch Expansion auto-tracking — getActiveBranchCount() (lib/metrics.ts, already used
// elsewhere) compared against the count captured at goal creation. Simpler than debt reduction:
// a branch count only ever needs a delta, never a currency/direction distinction.
export async function getBranchExpansionProgress(goalId: string): Promise<{ opened: number; liveCount: number; baseline: number | null }> {
  // Independent of each other — run in parallel.
  const [liveCount, baseline] = await Promise.all([getActiveBranchCount(), getGoalBaseline(goalId)]);
  return { opened: baseline === null ? 0 : Math.max(0, liveCount - baseline), liveCount, baseline };
}
