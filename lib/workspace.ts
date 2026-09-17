// Data for the restricted-user "Workspace" screen (see components/workspace/Workspace.tsx) —
// shown instead of <AccessDenied> when a user lacks "dashboard:view". Deliberately its own,
// small, purpose-built queries — never imports/calls any of the real Dashboard's data
// functions (getBranchComparison, getAvailableCash, getOverallCashCollected,
// getWarehouseStockTotal, getSupplierPaymentSummary, getCompanyExpenseBreakdown, etc.), so
// there's no sensitive company-financial data on this
// code path to accidentally leak — it's structurally unreachable here, not just hidden in the UI.
import { prisma } from "./db";
import { getEffectivePermissions, type PermissionMap } from "./permissions";
import { getMissingReportsSummary, startOfToday, addDays } from "./metrics";
import { getConfiguredTimezone } from "./timezone";
import { getRecentNotifications, resolveAdminTierUserIds } from "./notifications";

export type WorkspaceTask = { label: string; href: string };

export type WorkspaceNotification = {
  id: string; type: string; title: string; body: string; href: string | null; createdAt: Date; readAt: Date | null;
};

export type WorkspaceActivity = { action: string; entity: string; detail: string; createdAt: Date };

export type WorkspaceData = {
  permissions: PermissionMap;
  allBranches: boolean;
  branchNames: string[];
  tasks: WorkspaceTask[];
  recentActivity: WorkspaceActivity[];
  notifications: WorkspaceNotification[];
  adminContactName: string | null;
};

export async function getWorkspaceData(userId: string): Promise<WorkspaceData> {
  const [permissions, userBranches, adminIds] = await Promise.all([
    getEffectivePermissions(userId),
    prisma.user.findUnique({
      where: { id: userId },
      select: { allBranches: true, branches: { select: { branch: { select: { id: true, name: true } } } } },
    }),
    resolveAdminTierUserIds(),
  ]);

  const allBranches = userBranches?.allBranches ?? false;
  const branches = userBranches?.branches.map((b) => b.branch) ?? [];
  const branchNames = branches.map((b) => b.name);

  // Each task type is gated by the exact permission needed to act on it — nothing here can
  // surface a task the user isn't already authorized to see/do, and every count is a bare
  // number (never an amount), matching the "no financial figures" requirement.
  const tasks: WorkspaceTask[] = [];

  if (permissions["daily-reports"].view && !allBranches && branches.length > 0) {
    const today = startOfToday(await getConfiguredTimezone());
    const tomorrow = addDays(today, 1);
    const summaries = await Promise.all(branches.map((b) => getMissingReportsSummary(today, tomorrow, b.id)));
    branches.forEach((b, i) => {
      const s = summaries[i];
      if (s.pendingCount + s.missingCount > 0) tasks.push({ label: `Complete today's report for ${b.name}`, href: "/reports-daily" });
    });
  }

  if (permissions["expense-management"].approve) {
    const n = await prisma.companyExpense.count({ where: { status: "submitted" } });
    if (n > 0) tasks.push({ label: `${n} expense${n > 1 ? "s" : ""} awaiting your approval`, href: "/finance/expenses" });
  }

  if (permissions["suppliers"].approve) {
    const n = await prisma.supplierPayment.count({ where: { status: "pending" } });
    if (n > 0) tasks.push({ label: `${n} supplier payment${n > 1 ? "s" : ""} awaiting your approval`, href: "/suppliers/payments" });
  }

  const [recentActivity, notifications, adminUsers] = await Promise.all([
    prisma.auditLog.findMany({
      where: { OR: [{ userId }, { targetUserId: userId }] },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { action: true, entity: true, detail: true, createdAt: true },
    }),
    getRecentNotifications(userId, 5),
    adminIds.length
      ? prisma.user.findMany({ where: { id: { in: adminIds }, active: true }, select: { name: true }, orderBy: { name: "asc" }, take: 1 })
      : Promise.resolve([]),
  ]);

  return {
    permissions, allBranches, branchNames, tasks, recentActivity, notifications,
    adminContactName: adminUsers[0]?.name ?? null,
  };
}
