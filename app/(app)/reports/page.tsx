import { prisma } from "@/lib/db";
import { REPORTS, MONTHLY_PROFIT_REPORT_SLUGS } from "@/lib/reports";
import { checkPageAccess, hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  // Supplier-domain report types (Purchase/Payment/Goods Received/Outstanding Balance) require
  // "suppliers:view" rather than "reports:view" — see reportRequiredModule in lib/reports.ts.
  // A user without that permission simply doesn't see those types in the Report Type selector.
  const [canSuppliers, canBranches] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
  ]);
  let reports = canSuppliers ? REPORTS : REPORTS.filter((r) => r.slug !== "purchase" && r.slug !== "payment" && r.slug !== "goods-received" && r.slug !== "outstanding-balance");
  // Branch Settlement Report requires "branches:view" the same way — see BRANCH_ACCOUNTS_REPORT_SLUGS.
  if (!canBranches) reports = reports.filter((r) => r.slug !== "branch-settlement");
  // Monthly Branch Profit reports are Super Administrator/General Administrator only (see
  // canManageMonthlyProfit) — hidden from the Report Type selector entirely for anyone else,
  // same treatment as the supplier-only slugs above.
  if (!canManageMonthlyProfit(user.roleRef?.key)) {
    reports = reports.filter((r) => !MONTHLY_PROFIT_REPORT_SLUGS.includes(r.slug));
  }

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [branches, suppliers, recentReportRows] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    // Reports Center's "Recent Reports" strip — this user's own last 5 generated reports, not
    // company-wide (that's the separate /reports/history page). Same GeneratedReport model, no
    // new schema.
    prisma.generatedReport.findMany({
      where: { generatedById: user.id, deletedAt: null },
      orderBy: { generatedAt: "desc" }, take: 5,
      select: { id: true, slug: true, title: true, generatedAt: true },
    }),
  ]);
  return (
    <ReportWorkspaceClient
      reports={reports} branches={branches} suppliers={suppliers}
      canExport={canExportReports(user.roleRef?.key)} recentReports={recentReportRows}
      allBranches={access.allBranches}
    />
  );
}
