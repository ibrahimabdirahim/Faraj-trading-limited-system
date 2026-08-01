import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, SUPPLIER_REPORT_SLUGS } from "@/lib/reports";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// Same unified reporting workspace as /reports, pre-scoped to the 4 supplier-domain report
// types and gated on "suppliers:view" instead — kept as its own route so the existing
// Suppliers tab navigation (SupplierTabs) still lands somewhere native to that section.
export default async function SupplierReportsPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Supplier Reports" />;
  const [suppliers, branches] = await Promise.all([
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);
  const reports = REPORTS.filter((r) => SUPPLIER_REPORT_SLUGS.includes(r.slug));

  return <ReportWorkspaceClient reports={reports} suppliers={suppliers} branches={branches} canExport={canExportReports(user.roleRef?.key)} defaultSlug={reports[0]?.slug} />;
}
