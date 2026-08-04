import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { prisma } from "./db";
import { getCurrentUser, destroySession, isDatabaseConnectionError } from "./session";
import { MODULES, ACTIONS, roleDefaultMap, emptyPermissionMap, type Module, type Action, type RoleKey, type PermissionMap } from "./permissionTypes";

export * from "./permissionTypes";

// Merges a role default with sparse per-user overrides (override always wins) — the pure part
// of getEffectivePermissions, extracted so a page listing many users (e.g. /users) can batch-fetch
// every user's roleRef+permissions in one query and compute each one's map in memory, instead of
// firing this same lookup once per user.
export function mergeEffectivePermissions(roleKey: RoleKey | undefined, overrides: { module: string; action: string; allowed: boolean }[]): PermissionMap {
  const map = roleKey ? roleDefaultMap(roleKey) : emptyPermissionMap();
  for (const p of overrides) {
    if (MODULES.includes(p.module as Module) && ACTIONS.includes(p.action as Action)) {
      map[p.module as Module][p.action as Action] = p.allowed;
    }
  }
  return map;
}

// Merges the role default with sparse per-user overrides (override always wins). Cached per-request.
// Only the 3 columns this actually reads are selected — not the full User/Role rows (which
// includes passwordHash and every other unrelated column) — since the result here is just a
// derived boolean map, never the raw records.
export const getEffectivePermissions = cache(async (userId: string): Promise<PermissionMap> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { roleRef: { select: { key: true } }, permissions: { select: { module: true, action: true, allowed: true } } },
  });
  return mergeEffectivePermissions(user?.roleRef?.key as RoleKey | undefined, user?.permissions ?? []);
});

export async function hasPermission(userId: string, module: Module, action: Action): Promise<boolean> {
  const map = await getEffectivePermissions(userId);
  return map[module][action];
}

// If the database itself is unreachable, there's nothing left to check — sign the user out
// (best-effort; see destroySession) and send them to the one page that's always safe to land
// on, instead of letting a raw Prisma error surface all the way to the caller as a crash.
// Anything else (including Next's own redirect()/notFound() signals, which work by throwing)
// is rethrown unchanged.
async function recoverOrRethrow(err: unknown): Promise<never> {
  if (isDatabaseConnectionError(err)) {
    await destroySession();
    redirect("/login");
  }
  throw err;
}

// Drop-in replacement for the old requireUser(): redirects to /login if not authenticated
// (getCurrentUser() already returns null for a locked/inactive account — see lib/session.ts —
// so that's covered without re-checking here), or throws if the effective permission is
// missing (a normal, expected rejection — not a reason to sign the user out). Returns the User
// on success.
export async function requirePermission(module: Module, action: Action) {
  try {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    const allowed = await hasPermission(user.id, module, action);
    if (!allowed) throw new Error("You do not have permission to do this.");
    return user;
  } catch (err) {
    return recoverOrRethrow(err);
  }
}

// For server component pages (not server actions) — redirects to /login if not authenticated
// (including a locked/deactivated account, per getCurrentUser()), otherwise returns the
// effective permission for the given module/action so the page can render its own Access
// Denied state instead of throwing into Next's generic error boundary.
export async function checkPageAccess(module: Module, action: Action = "view") {
  try {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    const allowed = await hasPermission(user.id, module, action);
    return { user, allowed };
  } catch (err) {
    return recoverOrRethrow(err);
  }
}
