import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getGoalList } from "@/lib/goals";
import { getAssignableUsers } from "@/app/actions";
import GoalsBoard from "@/components/tasksGoals/GoalsBoard";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Business Goals live ONLY here — never on the main Dashboard (no goal cards, progress widgets,
// or KPIs are imported from lib/goals.ts anywhere under components/dashboard/). This is the one
// and only place a Goal is ever rendered.
export default async function GoalsPage() {
  const { user, allowed } = await checkPageAccess("goals", "view");
  if (!allowed) return <AccessDenied module="Business Goals" />;

  // Edit/delete/approve permissions are no longer needed here — those actions moved to the
  // real goal detail page ([id]/page.tsx), which re-derives them itself for the one goal being
  // viewed rather than trusting a value computed for the whole list.
  const [canCreate, access, tz] = await Promise.all([
    hasPermission(user.id, "goals", "create"),
    getBranchAccess(user.id, user.roleRef?.key),
    getConfiguredTimezone(),
  ]);

  const [goals, users, branches] = await Promise.all([
    getGoalList(access.allBranches ? null : access.branchIds, {}),
    getAssignableUsers(),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Business Goals</div><div className="page-sub">Plan, monitor and manage company objectives.</div></div>
      </div>
      <GoalsBoard goals={goals} users={users} branches={branches} canCreate={canCreate} tz={tz} />
    </>
  );
}
