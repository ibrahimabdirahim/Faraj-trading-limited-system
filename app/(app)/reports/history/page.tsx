import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, SUPPLIER_REPORT_SLUGS } from "@/lib/reports";
import { getConfiguredTimezone } from "@/lib/timezone";
import ReportsTabs from "@/components/reports/ReportsTabs";
import ReportHistoryPageClient from "@/components/reports/ReportHistoryPageClient";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// A user only ever sees history for report types they could actually generate (mirrors
// reportRequiredModule's split between the "reports" and "suppliers" modules), so this page is
// reachable by either permission rather than gated on just one module.
export default async function ReportHistoryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const [canReports, canSuppliers] = await Promise.all([
    hasPermission(user.id, "reports", "view"),
    hasPermission(user.id, "suppliers", "view"),
  ]);
  if (!canReports && !canSuppliers) return <AccessDenied module="Report History" />;

  const reportTypes = canReports && canSuppliers
    ? REPORTS
    : canSuppliers
      ? REPORTS.filter((r) => SUPPLIER_REPORT_SLUGS.includes(r.slug))
      : REPORTS.filter((r) => !SUPPLIER_REPORT_SLUGS.includes(r.slug));

  const [users, tz] = await Promise.all([
    prisma.user.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getConfiguredTimezone(),
  ]);

  return (
    <>
      <ReportsTabs />
      <ReportHistoryPageClient reportTypes={reportTypes} users={users} canDelete={canExportReports(user.roleRef?.key)} tz={tz} />
    </>
  );
}
