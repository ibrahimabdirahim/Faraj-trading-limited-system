import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getTaskList, type TaskRow } from "@/lib/tasks";
import { getAssignableUsers, getManagementSuggestions } from "@/app/actions";
import TasksBoard from "@/components/tasksGoals/TasksBoard";
import ManagementSuggestions from "@/components/tasksGoals/ManagementSuggestions";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view } = await searchParams;
  const { user, allowed } = await checkPageAccess("tasks", "view");
  if (!allowed) return <AccessDenied module="Tasks & Reminders" />;
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey);

  const [canCreate, canComplete, access] = await Promise.all([
    hasPermission(user.id, "tasks", "create"),
    hasPermission(user.id, "tasks", "approve"),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);

  const [tasks, users, items, branches, suppliers] = await Promise.all([
    getTaskList(user.id, isAdminTier, access, {}),
    getAssignableUsers(),
    getManagementSuggestions(access),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Tasks &amp; Reminders</div><div className="page-sub">Manage daily actions, follow-ups and important business activities.</div></div>
      </div>
      {items.length > 0 && (
        <ManagementSuggestions items={items} canCreate={canCreate} users={users} branches={branches} suppliers={suppliers} />
      )}
      <TasksBoard
        rows={tasks as TaskRow[]}
        currentUserId={user.id}
        isAdminTier={isAdminTier}
        canCreate={canCreate}
        canComplete={canComplete}
        users={users}
        branches={branches}
        suppliers={suppliers}
        initialView={view}
      />
    </>
  );
}
