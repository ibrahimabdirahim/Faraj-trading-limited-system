import "server-only";
import { redirect } from "next/navigation";
import { checkPageAccess } from "./permissions";
import { getSingleAssignedBranch } from "./branchAccess";
import type { Module, Action } from "./permissionTypes";

export const BRANCH_MANAGER_ROLE_KEY = "branch_manager";
// lib/branchPriceLock.ts (plain module — no server-only import, so pure helpers and their tests can use
// it) carries the same key; this type-level check fails the build if the two literals ever diverge.
import { BRANCH_MANAGER_ROLE_KEY as PRICE_LOCK_ROLE_KEY } from "./branchPriceLock";
((same: typeof PRICE_LOCK_ROLE_KEY) => same)(BRANCH_MANAGER_ROLE_KEY);

// The ONE page guard every /branch-manager/* route runs (2026-09-23). In order:
//   1. authentication + the module permission the page needs — checkPageAccess, exactly like
//      every other page (unauthenticated → /os; unauthorized → `allowed: false`, caller renders
//      AccessDenied);
//   2. the Branch Manager role — any other role is sent to the existing Admin Dashboard, so the
//      admin experience never changes and these routes can't become a second admin surface;
//   3. the branch — the authenticated user's ONE assigned branch from UserBranch via
//      getSingleAssignedBranch (null when unassigned / multi-branch / all-branches), never a
//      URL, query-string, form or client-state id.
// Server actions those pages call keep their own requirePermission + checkBranchAccess guards —
// this helper only decides what a page renders, never what the server accepts.
export async function requireBranchManagerPage(module: Module, action: Action = "view") {
  const { user, allowed } = await checkPageAccess(module, action);
  if (user.roleRef?.key !== BRANCH_MANAGER_ROLE_KEY) redirect("/dashboard");
  const branch = allowed ? await getSingleAssignedBranch(user.id, user.roleRef?.key) : null;
  return { user, allowed, branch };
}
