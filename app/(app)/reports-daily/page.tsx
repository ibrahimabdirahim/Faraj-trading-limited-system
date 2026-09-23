import { prisma } from "@/lib/db";
import { startOfToday } from "@/lib/metrics";
import { getConfiguredTimezone, formatLocalDateTime } from "@/lib/timezone";
import { getEffectivePermissions, checkPageAccess } from "@/lib/permissions";
import { canExportReports, canApproveDailyReports } from "@/lib/permissionTypes";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { DAILY_REPORT_INCLUDE, mapDailyReportRow } from "@/lib/dailyReports";
import DailyReportsTable from "@/components/daily-reports/DailyReportsTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function DailyReportsPage() {
  const { user, allowed } = await checkPageAccess("daily-reports", "view");
  if (!allowed) return <AccessDenied module="Daily Reports" />;

  const access = await getBranchAccess(user.id, user.roleRef?.key);

  const [reports, branches, permissions, trashedCount, tz] = await Promise.all([
    prisma.dailyReport.findMany({
      where: { deletedAt: null, ...branchWhere(access) },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      include: DAILY_REPORT_INCLUDE,
      take: 300,
    }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, manager: true } }),
    getEffectivePermissions(user.id),
    prisma.dailyReport.count({ where: { NOT: { deletedAt: null }, ...branchWhere(access) } }),
    getConfiguredTimezone(),
  ]);

  const today = startOfToday(tz);
  const branchCount = branches.length;
  const reportedToday = reports.filter((r) => r.date.getTime() === today.getTime()).length;
  const pendingToday = reports.filter((r) => r.date.getTime() === today.getTime() && r.status === "pending").length;
  const missing = branchCount - reportedToday;

  // approvedAtLabel is formatted here, server-side, in the configured business timezone — the
  // approval panel only ever displays it.
  const rows = reports.map((r) => ({ ...mapDailyReportRow(r), approvedAtLabel: r.approvedAt ? formatLocalDateTime(r.approvedAt, tz) : null, approvedAtMs: r.approvedAt ? r.approvedAt.getTime() : null }));

  return (
    <DailyReportsTable
      rows={rows}
      branches={branches}
      canCreate={permissions["daily-reports"].create}
      canEdit={permissions["daily-reports"].edit}
      canDelete={permissions["daily-reports"].delete}
      canExport={canExportReports(user.roleRef?.key)}
      canApprove={canApproveDailyReports(user.roleRef?.key, permissions["daily-reports"].approve)}
      missing={missing}
      pendingToday={pendingToday}
      trashedCount={trashedCount}
    />
  );
}
