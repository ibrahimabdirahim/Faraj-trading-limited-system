import { prisma } from "@/lib/db";
import { REPORTS, MONTHLY_PROFIT_REPORT_SLUGS } from "@/lib/reports";
import { checkPageAccess, hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  // Supplier-domain report types (Purchase/Payment/Goods Received/Outstanding Balance) require
  // "suppliers:view" rather than "reports:view" — see reportRequiredModule in lib/reports.ts.
  // A user without that permission simply doesn't see those types in the Report Type selector.
  const canSuppliers = await hasPermission(user.id, "suppliers", "view");
  let reports = canSuppliers ? REPORTS : REPORTS.filter((r) => r.slug !== "purchase" && r.slug !== "payment" && r.slug !== "goods-received" && r.slug !== "outstanding-balance");
  // Monthly Branch Profit reports are Super Administrator/General Administrator only (see
  // canManageMonthlyProfit) — hidden from the Report Type selector entirely for anyone else,
  // same treatment as the supplier-only slugs above.
  if (!canManageMonthlyProfit(user.roleRef?.key)) {
    reports = reports.filter((r) => !MONTHLY_PROFIT_REPORT_SLUGS.includes(r.slug));
  }

  const [branches, suppliers] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return <ReportWorkspaceClient reports={reports} branches={branches} suppliers={suppliers} canExport={canExportReports(user.roleRef?.key)} />;
}
