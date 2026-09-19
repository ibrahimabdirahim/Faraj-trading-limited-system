import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, INVENTORY_REPORT_SLUGS, reportRequiredModule } from "@/lib/reports";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import ReportsTabs from "@/components/reports/ReportsTabs";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Inventory Reports tab (2026-09-15 Reports UI/UX redesign) — a curated VIEW of report types
// that already exist (INVENTORY_REPORT_SLUGS, lib/reports.ts), rendered through the exact same
// ReportWorkspaceClient every other Reports Center page already uses. No new report builder, no
// new export route — this page only decides which of the 26 existing report types to OFFER here.
export default async function ReportsInventoryPage({ searchParams }: { searchParams: Promise<{ slug?: string; auto?: string }> }) {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  // access is independent of the permission checks — batched into the same round-trip instead of
  // a trailing sequential single-await (fetched even on the rare early-return-below path, since
  // it doesn't depend on that check's result; a small trade for saving a round-trip on every
  // other visit).
  const [canSuppliers, canBranches, access] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  // Each curated slug still needs its own module permission to actually be usable (reportRequiredModule
  // is the same function every export route already gates on) — a viewer with only "reports:view"
  // and none of the domain modules would otherwise see report cards that error out the moment they
  // try to generate one.
  const reports = REPORTS.filter((r) => INVENTORY_REPORT_SLUGS.includes(r.slug)).filter((r) => {
    const mod = reportRequiredModule(r.slug);
    if (mod === "suppliers") return canSuppliers;
    if (mod === "branches") return canBranches;
    return true; // "reports" (inventory) — already gated by the page-level check above
  });
  if (reports.length === 0) {
    return (
      <>
        <PageHeader title="Inventory Reports" subtitle="Stock value, movement and inventory-related reports" />
        <ReportsTabs />
        <AccessDenied module="Inventory Reports" reason="Inventory reports require access to Suppliers or Branches, and your role has neither." />
      </>
    );
  }

  const { slug, auto } = await searchParams;
  const [suppliers, declarers, branches, recentReportRows, tz] = await Promise.all([
    canSuppliers ? prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
    canSuppliers ? prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve([]),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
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
      <PageHeader title="Inventory Reports" subtitle="Stock value, movement and inventory-related reports" />
      <ReportsTabs />
      <ReportWorkspaceClient
        reports={reports} suppliers={suppliers} declarers={declarers} branches={branches}
        canExport={canExportReports(user.roleRef?.key)} defaultSlug={defaultSlug} recentReports={recentReportRows}
        allBranches={access.allBranches} autoGenerate={auto === "1" && defaultSlug === slug}
        tz={tz}
      />
    </>
  );
}
