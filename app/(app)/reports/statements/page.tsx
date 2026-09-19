import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone } from "@/lib/timezone";
import ReportsTabs from "@/components/reports/ReportsTabs";
import StatementWorkspace from "@/components/reports/StatementWorkspace";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";

export const dynamic = "force-dynamic";

// Financial Statements tab (2026-09-15 Reports UI/UX redesign) — this is the exact same
// Supplier/Branch/Declarer/Customer Statement of Account generator that used to render directly
// at /reports (see that page's own comment for why it moved). Nothing about StatementWorkspace,
// its data fetch, or its server actions changed — only its URL and the addition of the shared
// ReportsTabs bar above it.
export default async function ReportsStatementsPage({ searchParams }: { searchParams: Promise<{ kind?: string; supplierId?: string; branchId?: string; declarerId?: string; customerId?: string; auto?: string }> }) {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  // access is independent of the permission checks — batched into the same round-trip instead of
  // a trailing sequential single-await (fetched even on the rare early-return-below path, since
  // it doesn't depend on that check's result; a small trade for saving a round-trip on every
  // other visit).
  const [canSuppliers, canBranches, canCustomers, access] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    hasPermission(user.id, "customers", "view"),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  // Declarer Statement reads the same "suppliers" module as Supplier Statement — see the
  // original /reports page's own comment for the full reasoning (unchanged).
  const canDeclarers = canSuppliers;
  if (!canSuppliers && !canBranches && !canCustomers) {
    return (
      <>
        <PageHeader title="Financial Statements" subtitle="Supplier, Branch, Declarer and Customer statements of account" />
        <ReportsTabs />
        <AccessDenied module="Financial Statements" reason="Statements require access to Suppliers, Branches, or Customers, and your role has none of them." />
      </>
    );
  }

  const [branches, suppliers, declarers, customers, settings, tz] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.customer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getSettings(),
    getConfiguredTimezone(),
  ]);
  const { kind, supplierId, branchId, declarerId, customerId, auto } = await searchParams;
  const initialKind = kind === "supplier" || kind === "branch" || kind === "declarer" || kind === "customer" ? kind : undefined;
  // 2026-09-14 "simplify report summary tables" — a simplified summary row's "View" link passes
  // the specific entity id alongside `kind` (e.g. ?kind=supplier&supplierId=X) so the statement
  // opens pre-selected to that one entity, not "All Suppliers" — see StatementWorkspace's own
  // initialEntityId/autoGenerate prop comments.
  const initialEntityId = initialKind === "supplier" ? supplierId : initialKind === "branch" ? branchId : initialKind === "declarer" ? declarerId : initialKind === "customer" ? customerId : undefined;

  return (
    <>
      <PageHeader title="Financial Statements" subtitle="Supplier, Branch, Declarer and Customer statements of account" />
      <ReportsTabs />
      <StatementWorkspace
        suppliers={canSuppliers ? suppliers : []}
        branches={canBranches ? branches : []}
        declarers={canDeclarers ? declarers : []}
        customers={canCustomers ? customers : []}
        companyName={settings.companyName}
        companyLogo={settings.companyLogo}
        tz={tz}
        canSupplier={canSuppliers}
        canBranch={canBranches}
        canDeclarer={canDeclarers}
        canCustomer={canCustomers}
        initialKind={initialKind}
        initialEntityId={initialEntityId}
        autoGenerate={auto === "1"}
      />
    </>
  );
}
