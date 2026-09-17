import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, DECLARER_REPORT_SLUGS } from "@/lib/reports";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Declarer's own dedicated reports section (§20 of the 2026-09-12 spec: "Do NOT mix Declarer
// reports into Supplier reports") — same unified reporting workspace as /suppliers/reports and
// /branches/accounts/report, pre-scoped to the Declarer-domain report types instead. Gated on
// "suppliers:view" (a Declarer is a financial party in that same domain — see lib/declarers.ts's
// own reasoning), matching every other Declarer surface in this app.
export default async function DeclarerReportsPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Declarer Reports" />;
  const reports = REPORTS.filter((r) => DECLARER_REPORT_SLUGS.includes(r.slug));
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [suppliers, declarers, branches, recentReportRows, canDeleteSuppliers, tz] = await Promise.all([
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.generatedReport.findMany({
      where: { generatedById: user.id, deletedAt: null, slug: { in: DECLARER_REPORT_SLUGS } },
      orderBy: { generatedAt: "desc" }, take: 5,
      select: { id: true, slug: true, title: true, generatedAt: true },
    }),
    hasPermission(user.id, "suppliers", "delete"),
    getConfiguredTimezone(),
  ]);

  return (
    <ReportWorkspaceClient
      reports={reports} suppliers={suppliers} declarers={declarers} branches={branches}
      canExport={canExportReports(user.roleRef?.key)} defaultSlug={reports[0]?.slug} recentReports={recentReportRows}
      allBranches={access.allBranches}
      canDeletePurchase={canDeleteSuppliers || canExportReports(user.roleRef?.key)}
      tz={tz}
    />
  );
}
