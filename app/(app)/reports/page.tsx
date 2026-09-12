import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getSettings } from "@/lib/settings";
import StatementWorkspace from "@/components/reports/StatementWorkspace";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// The old multi-type Reports Center (ReportWorkspaceClient + the full REPORTS grid) no longer
// renders here — this page is now just the Supplier/Branch/Declarer/Customer Statement of
// Account generator. That component, lib/reports.ts's report builders, their export routes, and
// Report History (/reports/history) are all untouched and still fully functional —
// ReportWorkspaceClient still renders live at /suppliers/reports, /branches/accounts/report and
// /customers/reports (each pre-scoped to their own report subset), and still reads/writes the
// same GeneratedReport rows Report History lists. Only this page's own rendering of it was
// removed, per explicit product decision: the other report types (Expense, Cash, Finance,
// Inventory, Daily/Weekly/Monthly/Annual/Custom, Monthly Profit, ...) have no other in-app entry
// point to GENERATE a new one right now — intentional, not an oversight.
export default async function ReportsPage() {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  const [canSuppliers, canBranches, canCustomers] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    hasPermission(user.id, "customers", "view"),
  ]);
  // Declarer Statement reads the same "suppliers" module as Supplier Statement (a Declarer is a
  // financial party in that same domain — see lib/declarers.ts's own reasoning, established in
  // the 2026-09-11 spec), so it shares canSuppliers rather than a new permission.
  const canDeclarers = canSuppliers;
  // Every Statement type needs its own module permission too (Supplier/Declarer Statement reads
  // supplier data, Branch Statement reads branch data, Customer Statement reads customer data) —
  // a role with "reports:view" but none of those has nothing to generate a statement from.
  if (!canSuppliers && !canBranches && !canCustomers) {
    return <AccessDenied module="Reports" reason="Statements require access to Suppliers, Branches, or Customers, and your role has none of them." />;
  }

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [branches, suppliers, declarers, customers, settings] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.customer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getSettings(),
  ]);
  return (
    <StatementWorkspace
      suppliers={canSuppliers ? suppliers : []}
      branches={canBranches ? branches : []}
      declarers={canDeclarers ? declarers : []}
      customers={canCustomers ? customers : []}
      companyName={settings.companyName}
      companyLogo={settings.companyLogo}
      canSupplier={canSuppliers}
      canBranch={canBranches}
      canDeclarer={canDeclarers}
      canCustomer={canCustomers}
    />
  );
}
