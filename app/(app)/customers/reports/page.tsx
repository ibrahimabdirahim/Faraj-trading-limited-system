import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, CUSTOMER_REPORT_SLUGS } from "@/lib/reports";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Customer's own dedicated reports section (§16 of the Customers feature spec — same design as
// Supplier/Branch/Declarer Reports) — the exact same unified reporting workspace as
// /suppliers/reports, /branches/accounts/report and /suppliers/declarers/reports, pre-scoped to
// the Customer-domain report types instead. Gated on "customers:view". Deliberately no
// <CustomerTabs /> here — matches the existing codebase convention that every Reports/Statement
// page is its own self-contained workspace (see /suppliers/reports's own comment: reachable FROM
// the tab bar on other pages, but doesn't show it once you're here), never a one-off exception.
export default async function CustomerReportsPage() {
  const { user, allowed } = await checkPageAccess("customers", "view");
  if (!allowed) return <AccessDenied module="Customer Reports" />;
  const reports = REPORTS.filter((r) => CUSTOMER_REPORT_SLUGS.includes(r.slug));
  const [customers, recentReportRows, canDeleteCustomers, tz] = await Promise.all([
    prisma.customer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.generatedReport.findMany({
      where: { generatedById: user.id, deletedAt: null, slug: { in: CUSTOMER_REPORT_SLUGS } },
      orderBy: { generatedAt: "desc" }, take: 5,
      select: { id: true, slug: true, title: true, generatedAt: true },
    }),
    hasPermission(user.id, "customers", "delete"),
    getConfiguredTimezone(),
  ]);

  return (
    <ReportWorkspaceClient
      reports={reports} suppliers={[]} branches={[]} customers={customers}
      canExport={canExportReports(user.roleRef?.key)} defaultSlug={reports[0]?.slug} recentReports={recentReportRows}
      allBranches={true}
      canDeletePurchase={canDeleteCustomers || canExportReports(user.roleRef?.key)}
      tz={tz}
    />
  );
}
