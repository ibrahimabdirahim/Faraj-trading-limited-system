import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getTaskDetailAction, getTaskActivityLogAction, getAssignableUsers } from "@/app/actions";
import { getConfiguredTimezone } from "@/lib/timezone";
import TaskDetailView from "@/components/tasksGoals/TaskDetailView";
import AccessDenied from "@/components/shared/AccessDenied";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

// getTaskDetailAction already fully re-checks visibility itself (non-admin must be assignee or
// creator; branch access re-checked if the task has a branchId) and returns null — not an
// error — on denial, so `if (!task) notFound()` alone is functionally sufficient. No extra
// explicit re-check is added here (unlike goals/[id]/page.tsx, whose own belt-and-suspenders
// re-check is a stylistic convention, not something this page's denial semantics need).
export default async function TaskDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, allowed } = await checkPageAccess("tasks", "view");
  if (!allowed) return <AccessDenied module="Tasks & Reminders" />;

  const task = await getTaskDetailAction(id);
  if (!task) notFound();

  const [canEdit, canDelete, canComplete, activity, users, access, tz] = await Promise.all([
    hasPermission(user.id, "tasks", "edit"),
    hasPermission(user.id, "tasks", "delete"),
    hasPermission(user.id, "tasks", "approve"),
    getTaskActivityLogAction(id),
    getAssignableUsers(),
    getBranchAccess(user.id, user.roleRef?.key),
    getConfiguredTimezone(),
  ]);
  const [branches, suppliers] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Task Detail</div><div className="page-sub">Activity, comments, and management for this task.</div></div>
      </div>
      <TaskDetailView task={task} activity={activity} canEdit={canEdit} canDelete={canDelete} canComplete={canComplete} users={users} branches={branches} suppliers={suppliers} tz={tz} />
    </>
  );
}
