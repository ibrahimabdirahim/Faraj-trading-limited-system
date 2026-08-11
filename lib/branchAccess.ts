// The single enforcement primitive for branch-level row security — a second, independent
// dimension layered on top of lib/permissions.ts's module/action RBAC, not a replacement for
// it. A user can have permission to VIEW the daily-reports module (RBAC) while still being
// restricted to only THEIR branch's reports (this file). Reuses the existing data model
// exactly as-is (User.allBranches, the UserBranch join table) — no second branch-permission
// system invented.
import { prisma } from "./db";
import { ADMIN_TIER_ROLE_KEYS, type RoleKey } from "./permissionTypes";

export type BranchAccess = { allBranches: true } | { allBranches: false; branchIds: string[] };

// Admin-tier roles and any user explicitly flagged allBranches get unrestricted access;
// everyone else is limited to their UserBranch assignments — zero rows means zero branch
// access (fails closed, matches "a user can have... no branch assignment" in the spec).
export async function getBranchAccess(userId: string, roleKey: string | null | undefined): Promise<BranchAccess> {
  if (roleKey && ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey)) return { allBranches: true };
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { allBranches: true, branches: { select: { branchId: true } } },
  });
  if (user?.allBranches) return { allBranches: true };
  return { allBranches: false, branchIds: user?.branches.map((b) => b.branchId) ?? [] };
}

// Prisma `where`-fragment form — {} (no-op) when unrestricted, else an `IN` filter. Spread
// this into any branch-scoped query's `where` clause — for records with a `branchId` foreign
// key (DailyReport, GoodsReceipt, etc.), NOT for the Branch model itself (see branchIdWhere).
export function branchWhere(access: BranchAccess): Record<string, unknown> {
  return access.allBranches ? {} : { branchId: { in: access.branchIds } };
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

// Non-null only for a genuinely single-specific-branch user (not allBranches, not zero, not
// multiple) — the case a create form should auto-select and lock the branch field for.
export async function getSingleAssignedBranch(userId: string, roleKey: string | null | undefined): Promise<{ id: string; name: string } | null> {
  const access = await getBranchAccess(userId, roleKey);
  if (access.allBranches || access.branchIds.length !== 1) return null;
  return prisma.branch.findUnique({ where: { id: access.branchIds[0] }, select: { id: true, name: true } });
}
