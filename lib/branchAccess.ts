// The single enforcement primitive for branch-level row security — a second, independent
// dimension layered on top of lib/permissions.ts's module/action RBAC, not a replacement for
// it. A user can have permission to VIEW the daily-reports module (RBAC) while still being
// restricted to only THEIR branch's reports (this file). Reuses the existing data model
// exactly as-is (User.allBranches, the UserBranch join table) — no second branch-permission
// system invented.
import { cache } from "react";
import { prisma } from "./db";
import { ADMIN_TIER_ROLE_KEYS, type RoleKey } from "./permissionTypes";

export type BranchAccess = { allBranches: true } | { allBranches: false; branchIds: string[] };

// Admin-tier roles and any user explicitly flagged allBranches get unrestricted access;
// everyone else is limited to their UserBranch assignments — zero rows means zero branch
// access (fails closed, matches "a user can have... no branch assignment" in the spec).
// Memoized per-request (React's cache(), same pattern as getCurrentUser in lib/session.ts) —
// the layout, the page, and any server action on the same request all call this for the same
// user/role, and without memoization every one of those re-ran the UserBranch join query from
// scratch (the admin-tier fast path already short-circuits before any query, so this only
// matters for restricted, non-admin-tier users — exactly the population this file exists for).
export const getBranchAccess = cache(async (userId: string, roleKey: string | null | undefined): Promise<BranchAccess> => {
  if (roleKey && ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey)) return { allBranches: true };
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { allBranches: true, branches: { select: { branchId: true } } },
  });
  if (user?.allBranches) return { allBranches: true };
  return { allBranches: false, branchIds: user?.branches.map((b) => b.branchId) ?? [] };
});

// Prisma `where`-fragment form — {} (no-op) when unrestricted, else an `IN` filter. Spread
// this into any branch-scoped query's `where` clause — for records with a `branchId` foreign
// key (DailyReport, GoodsReceipt, etc.), NOT for the Branch model itself (see branchIdWhere).
export function branchWhere(access: BranchAccess): Record<string, unknown> {
  return access.allBranches ? {} : { branchId: { in: access.branchIds } };
}

// For a model whose branchId became OPTIONAL (Supplier Goods Settlement, 2026-09-27): a branchless
// row is a supplier/company record, visible to anyone with the module permission, while a
// historical row recorded under a branch keeps branchWhere's own scoping. Never used for a model
// where a null branch means "company-wide, admin-tier only" (CompanyExpense) — that rule is
// canAccessBranch's, unchanged.
export function branchOrBranchlessWhere(access: BranchAccess): Record<string, unknown> {
  return access.allBranches ? {} : { OR: [{ branchId: { in: access.branchIds } }, { branchId: null }] };
}

// Same as branchWhere, but for querying the Branch model directly — its own primary key is
// `id`, not `branchId`. Using branchWhere() against prisma.branch.findMany would ask Prisma
// to filter on a field that doesn't exist on that model.
export function branchIdWhere(access: BranchAccess): Record<string, unknown> {
  return access.allBranches ? {} : { id: { in: access.branchIds } };
}

// A null/undefined branchId ("company-wide" record) only passes for allBranches users — a
// branch-restricted user never sees/owns a company-wide record.
export function canAccessBranch(access: BranchAccess, branchId: string | null | undefined): boolean {
  if (access.allBranches) return true;
  if (!branchId) return false;
  return access.branchIds.includes(branchId);
}

// The write-path guard for Server Actions. Returns null when authorized, or a ready-to-return
// {ok:false,error} object — deliberately NOT a throw: this file's callers all use the
// established `return {ok:false, error}` convention (a thrown Error's message isn't
// guaranteed to reach the client — see every action's isNextRedirectError/isStaleActionError/
// generic-fallback catch pattern on the form side). Call before creating/updating/approving a
// branch-owned record with the record's (existing or requested) branchId. Never trusts a
// client-supplied branchId on its own; always re-derives the caller's real access server-side.
export async function checkBranchAccess(userId: string, roleKey: string | null | undefined, branchId: string | null | undefined): Promise<{ ok: false; error: string } | null> {
  const access = await getBranchAccess(userId, roleKey);
  if (canAccessBranch(access, branchId)) return null;
  return { ok: false, error: "You are not assigned to this branch." };
}

// Same as checkBranchAccess, but skips the check entirely for a warehouse target — warehouses
// are the shared central resource every branch draws from, never "another branch's data" (see
// this file's own header comment), so they stay unrestricted for anyone with the relevant
// module permission. This exact "only a regular branch target is checked" rule was previously
// hand-copied at every goods-receipt/valuation/branch-notes call site that accepts either kind
// of Branch row — centralized here so a future call site can't forget it. Takes the
// already-fetched branch (id + type) rather than a bare id, since every call site already has
// it in hand and re-fetching would be a wasted query.
export async function checkRegularBranchAccess(userId: string, roleKey: string | null | undefined, branch: { id: string; type: string } | null | undefined): Promise<{ ok: false; error: string } | null> {
  if (!branch || branch.type !== "branch") return null;
  return checkBranchAccess(userId, roleKey, branch.id);
}

// Non-null only for a genuinely single-specific-branch user (not allBranches, not zero, not
// multiple) — the case a create form should auto-select and lock the branch field for.
export async function getSingleAssignedBranch(userId: string, roleKey: string | null | undefined): Promise<{ id: string; name: string } | null> {
  const access = await getBranchAccess(userId, roleKey);
  if (access.allBranches || access.branchIds.length !== 1) return null;
  return prisma.branch.findUnique({ where: { id: access.branchIds[0] }, select: { id: true, name: true } });
}
