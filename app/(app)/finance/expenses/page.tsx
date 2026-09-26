import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCompanyExpenses, getExpenseCategories } from "@/lib/expenses";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import PageHeader from "@/components/shared/PageHeader";
import NewExpenseForm from "@/components/expenses/NewExpenseForm";
import ExpensesTable from "@/components/expenses/ExpensesTable";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Finance → Expenses (2026-09-27 "Complete Expenses page redesign"): ONE unified expense list —
// header (title, description, New Expense), the filters/export toolbar and the table, nothing else.
// No General/Branch tabs, no KPI cards, no pagination footer, no summary or chart panels, and no
// Manage Categories / Expense Opening Balances buttons (both features and their routes still exist;
// Categories stays in the sidebar). The list is every CompanyExpense the caller may see — the same
// getCompanyExpenses query, scoped by branch access exactly as before — and the table shows ALL of
// them (filtering, sorting and export all run over the complete set, never a first page).
export default async function ExpensesPage() {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  // access is independent of the permission checks — batched into the same round-trip instead
  // of a trailing sequential single-await.
  const [canCreate, canEdit, canApprove, canDelete, canExport, tz, access] = await Promise.all([
    hasPermission(user.id, "expense-management", "create"),
    hasPermission(user.id, "expense-management", "edit"),
    hasPermission(user.id, "expense-management", "approve"),
    hasPermission(user.id, "expense-management", "delete"),
    hasPermission(user.id, "expense-management", "export"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const [rows, categories, branches] = await Promise.all([
    getCompanyExpenses(access.allBranches ? {} : { branchIds: access.branchIds }),
    getExpenseCategories(false),
    // Real branches only, scoped to the caller's own branch access — the same "select a branch to
    // attribute this record to" pattern every other branch-owned-record page uses (Branch
    // Payments, Goods Dispatch, Supplier Payments, etc.). Warehouses are stock-holding locations
    // for Inventory, never a valid expense branch, so they're deliberately not included here.
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <>
      <PageHeader
        title="Expenses" subtitle="Manage and track company expenses in one place."
        actions={canCreate ? <NewExpenseForm categories={categories} branches={branches} tz={tz} /> : undefined}
      />
      {categories.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={18} /><div>No active expense categories yet — <Link href="/finance/expenses/categories">create one</Link> before recording an expense.</div></div>
      )}
      <ExpensesTable rows={rows} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} />
    </>
  );
}
