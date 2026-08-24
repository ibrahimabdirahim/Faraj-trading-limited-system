import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getSettings } from "@/lib/settings";
import StatementWorkspace from "@/components/reports/StatementWorkspace";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// The old multi-type Reports Center (ReportWorkspaceClient + the full REPORTS grid) no longer
// renders here — this page is now just the Supplier/Branch Statement of Account generator. That
// component, lib/reports.ts's 21 report builders, their export routes, and Report History
// (/reports/history) are all untouched and still fully functional — ReportWorkspaceClient still
// renders live at /suppliers/reports and /branches/accounts/report (pre-scoped to their own
// report subsets), and still reads/writes the same GeneratedReport rows Report History lists.
// Only this page's own rendering of it was removed, per explicit product decision: the other ~16
// report types (Expense, Cash, Distribution, Finance, Inventory, Daily/Weekly/Monthly/Annual/
// Custom, Monthly Profit, ...) have no other in-app entry point to GENERATE a new one right now —
// intentional, not an oversight.
export default async function ReportsPage() {
  const { user, allowed } = await checkPageAccess("reports", "view");
  if (!allowed) return <AccessDenied module="Reports" />;

  const [canSuppliers, canBranches] = await Promise.all([
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
  ]);
  // Both Statement types need their own module permission too (Supplier Statement reads
  // supplier data, Branch Statement reads branch data) — a role with "reports:view" but neither
  // has nothing to generate a statement from.
  if (!canSuppliers && !canBranches) {
    return <AccessDenied module="Reports" reason="Statements require access to Suppliers or Branches, and your role has neither." />;
  }

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [branches, suppliers, settings] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getSettings(),
  ]);
  return (
    <StatementWorkspace
      suppliers={canSuppliers ? suppliers : []}
      branches={canBranches ? branches : []}
      companyName={settings.companyName}
      companyLogo={settings.companyLogo}
      canSupplier={canSuppliers}
      canBranch={canBranches}
    />
  );
}
