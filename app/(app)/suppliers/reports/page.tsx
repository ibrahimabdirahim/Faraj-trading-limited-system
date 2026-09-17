import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, SUPPLIER_REPORT_SLUGS } from "@/lib/reports";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Same unified reporting workspace as /reports, pre-scoped to the 4 supplier-domain report
// types and gated on "suppliers:view" instead — kept as its own route so the existing
// Suppliers tab navigation (SupplierTabs) still lands somewhere native to that section.
export default async function SupplierReportsPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Supplier Reports" />;
  const reports = REPORTS.filter((r) => SUPPLIER_REPORT_SLUGS.includes(r.slug));
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [suppliers, branches, recentReportRows, canDeleteSuppliers, tz] = await Promise.all([
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.generatedReport.findMany({
      where: { generatedById: user.id, deletedAt: null, slug: { in: SUPPLIER_REPORT_SLUGS } },
      orderBy: { generatedAt: "desc" }, take: 5,
      select: { id: true, slug: true, title: true, generatedAt: true },
    }),
    hasPermission(user.id, "suppliers", "delete"),
    getConfiguredTimezone(),
  ]);

  return (
    <ReportWorkspaceClient
      reports={reports} suppliers={suppliers} branches={branches}
      canExport={canExportReports(user.roleRef?.key)} defaultSlug={reports[0]?.slug} recentReports={recentReportRows}
      allBranches={access.allBranches}
      // Also true for an admin-tier user (canExportReports) — they could already delete via
      // /reports/history, this just surfaces the same ability here too, matching
      // deleteGeneratedReport's own combined check.
      canDeletePurchase={canDeleteSuppliers || canExportReports(user.roleRef?.key)}
      tz={tz}
    />
  );
}
