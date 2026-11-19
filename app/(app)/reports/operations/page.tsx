import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, OPERATIONAL_REPORT_SLUGS, reportRequiredModule } from "@/lib/reports";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import ReportsTabs from "@/components/reports/ReportsTabs";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { getConfiguredTimezone } from "@/lib/timezone";
import { parseGeneralReportPeriod } from "@/lib/generalReportPeriod";

export const dynamic = "force-dynamic";

// Operational Reports tab (2026-09-15 Reports UI/UX redesign) — same curated-view pattern as
// /reports/inventory (see that page's own comment): OPERATIONAL_REPORT_SLUGS (lib/reports.ts)
// picks which of the 26 existing report types to offer here, rendered through the same
// ReportWorkspaceClient, gated per-slug by the same reportRequiredModule every export route uses.
export default async function ReportsOperationsPage({ searchParams }: { searchParams: Promise<{ slug?: string; auto?: string; from?: string; to?: string }> }) {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  // access is independent of the permission checks — batched into the same round-trip instead of
  // a trailing sequential single-await (fetched even on the rare early-return-below path, since
  // it doesn't depend on that check's result; a small trade for saving a round-trip on every
  // other visit).
  const [canSuppliers, canBranches, canCustomers, canExpense, access] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    hasPermission(user.id, "customers", "view"),
    hasPermission(user.id, "expense-management", "view"),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const reports = REPORTS.filter((r) => OPERATIONAL_REPORT_SLUGS.includes(r.slug)).filter((r) => {
    const mod = reportRequiredModule(r.slug);
    if (mod === "suppliers") return canSuppliers;
    if (mod === "branches") return canBranches;
    if (mod === "customers") return canCustomers;
    if (mod === "expense-management") return canExpense;
    return true; // "reports" (cash) — already gated by the page-level check above
  });
  if (reports.length === 0) {
    return (
      <>
        <PageHeader title="Operational Reports" />
        <ReportsTabs />
        <AccessDenied module="Operational Reports" reason="Operational reports require access to Suppliers, Branches, Customers, or Expenses, and your role has none of them." />
      </>
    );
  }

  const { slug, auto, from: fromParam = "", to: toParam = "" } = await searchParams;
  // The General Report View link carries its selected period (?from=&to=): validated by the same rule the General Report uses, then handed to the workspace as its starting filters — a bad pair is ignored (live report), never guessed.
  const period = parseGeneralReportPeriod(fromParam, toParam); const initialPeriod = period.ok && period.period ? period.period : null;
  const [suppliers, declarers, branches, customers, recentReportRows, tz] = await Promise.all([
    canSuppliers ? prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
    canSuppliers ? prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    canCustomers ? prisma.customer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
    prisma.generatedReport.findMany({
      where: { generatedById: user.id, deletedAt: null, slug: { in: reports.map((r) => r.slug) } },
      orderBy: { generatedAt: "desc" }, take: 5,
      select: { id: true, slug: true, title: true, generatedAt: true },
    }),
    getConfiguredTimezone(),
  ]);

  const defaultSlug = slug && reports.some((r) => r.slug === slug) ? slug : reports[0]?.slug;

  return (
    <>
      <PageHeader title="Operational Reports" />
      <ReportsTabs />
      <ReportWorkspaceClient
        reports={reports} suppliers={suppliers} declarers={declarers} branches={branches} customers={customers}
        canExport={canExportReports(user.roleRef?.key)} defaultSlug={defaultSlug} recentReports={recentReportRows}
        allBranches={access.allBranches} autoGenerate={auto === "1" && defaultSlug === slug} initialFrom={initialPeriod?.from} initialTo={initialPeriod?.to}
        tz={tz}
      />
    </>
  );
}
