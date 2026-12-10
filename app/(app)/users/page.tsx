import { prisma } from "@/lib/db";
import { checkPageAccess, mergeEffectivePermissions, roleDefaultMap, hasPermission, type RoleKey } from "@/lib/permissions";
import UsersTable, { type UserRow } from "@/components/users/UsersTable";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getPresence } from "@/lib/usageAnalytics";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const { user: currentUser, allowed } = await checkPageAccess("user-management", "view");
  if (!allowed) return <AccessDenied module="User Management" />;
  // Two independent batches merged into one — neither depended on the other's result.
  const [canCreate, canEdit, canDelete, canExport, users, roles, branches, tz] = await Promise.all([
    hasPermission(currentUser.id, "user-management", "create"),
    hasPermission(currentUser.id, "user-management", "edit"),
    hasPermission(currentUser.id, "user-management", "delete"),
    hasPermission(currentUser.id, "user-management", "export"),
    prisma.user.findMany({
      orderBy: { createdAt: "asc" },
      include: { roleRef: true, branches: { include: { branch: true } }, permissions: { select: { module: true, action: true, allowed: true } } },
    }),
    prisma.role.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    getConfiguredTimezone(),
  ]);

  // Online status and activity are usage information: shown only to whoever may read the Audit Log.
  const canViewActivity = await hasPermission(currentUser.id, "audit-log", "view");
  const presence = canViewActivity ? await getPresence().catch(() => null) : null;

  // Each user's roleRef + permission overrides came back in the query above, so the effective
  // map is computed in memory here instead of firing one extra query per user (was M+1).
  const rows: UserRow[] = users.map((u) => ({
    id: u.id, name: u.name, email: u.email, username: u.username ?? "", active: u.active, locked: u.locked, lockReason: u.lockReason,
    roleId: u.roleId, roleKey: u.roleRef.key, roleName: u.roleRef.name,
    allBranches: u.allBranches, branchIds: u.branches.map((b) => b.branchId), branchNames: u.branches.map((b) => b.branch.name),
    createdAt: u.createdAt, lastLoginAt: u.lastLoginAt,
    presence: presence?.get(u.id)?.presence ?? null, lastActivityAt: presence?.get(u.id)?.lastActivityAt ?? null,
    effective: mergeEffectivePermissions(u.roleRef.key as RoleKey, u.permissions),
    roleDefaults: roleDefaultMap(u.roleRef.key as RoleKey),
  }));

  return (
    <UsersTable
      users={rows}
      roles={roles.map((r) => ({ id: r.id, key: r.key, name: r.name }))}
      branches={branches}
      currentUserId={currentUser.id}
      canCreate={canCreate}
      canEdit={canEdit}
      canDelete={canDelete}
      canExport={canExport}
      showActivity={!!presence}
      tz={tz}
    />
  );
}
