import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, canAccessBranch, branchIdWhere } from "@/lib/branchAccess";
import { getGoalDetailAction, getGoalActivityLogAction, getAssignableUsers } from "@/app/actions";
import { getTasksForGoal, type GoalTaskRow } from "@/lib/tasks";
import { getConfiguredTimezone } from "@/lib/timezone";
import GoalDetailView from "@/components/tasksGoals/GoalDetailView";
import AccessDenied from "@/components/shared/AccessDenied";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

// A direct URL to a goal must be denied the same way the list view already is — module
// permission ("goals:view") isn't enough on its own, since every role has it by default; the
// branch-access re-check below is what actually stops a restricted user from reaching a goal
// outside their branch by guessing/typing its id. getGoalDetailAction/getGoalActivityLogAction
// already re-run this exact check server-side (see app/actions.ts), so this page is never the
// only line of defense — it's the second, belt-and-suspenders check, same convention as every
// other detail page in this app.
export default async function GoalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, allowed } = await checkPageAccess("goals", "view");
  if (!allowed) return <AccessDenied module="Business Goals" />;

  const goal = await getGoalDetailAction(id);
  if (!goal) notFound();
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  if (goal.branchId && !canAccessBranch(access, goal.branchId)) return <AccessDenied module="Business Goals" />;

  const [canEdit, canDelete, canManage, canViewTasks, activity, users, branches, tz] = await Promise.all([
    hasPermission(user.id, "goals", "edit"),
    hasPermission(user.id, "goals", "delete"),
    hasPermission(user.id, "goals", "approve"),
    hasPermission(user.id, "tasks", "view"),
    getGoalActivityLogAction(id),
    getAssignableUsers(),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    getConfiguredTimezone(),
  ]);
  const relatedTasks: GoalTaskRow[] = canViewTasks ? await getTasksForGoal(id) : [];

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Goal Detail</div><div className="page-sub">Progress, history and management for this goal.</div></div>
      </div>
      <GoalDetailView goal={goal} activity={activity} relatedTasks={relatedTasks} canEdit={canEdit} canDelete={canDelete} canManage={canManage} users={users} branches={branches} tz={tz} />
    </>
  );
}
