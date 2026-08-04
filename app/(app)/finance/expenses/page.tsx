import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCompanyExpenses, getExpenseCategories } from "@/lib/expenses";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import NewExpenseForm from "@/components/expenses/NewExpenseForm";
import ExpensesTable from "@/components/expenses/ExpensesTable";

export const dynamic = "force-dynamic";

export default async function ExpenseManagementPage() {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expense Management" />;
  const [canCreate, canEdit, canApprove, canDelete] = await Promise.all([
    hasPermission(user.id, "expense-management", "create"),
    hasPermission(user.id, "expense-management", "edit"),
    hasPermission(user.id, "expense-management", "approve"),
    hasPermission(user.id, "expense-management", "delete"),
  ]);

  const [rows, categories, branches] = await Promise.all([
    getCompanyExpenses(),
    getExpenseCategories(false),
    prisma.branch.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Expense Management</div><div className="page-sub">Head Office & company expenses — outside the Daily Report</div></div>
        <div className="head-actions">
          <Link href="/finance/expenses/categories" className="btn"><Icon name="coins" className="ico" size={15} />Manage Categories</Link>
          {canCreate && <NewExpenseForm categories={categories} branches={branches} />}
        </div>
      </div>
      {categories.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={18} /><div>No active expense categories yet — <Link href="/finance/expenses/categories">create one</Link> before recording an expense.</div></div>
      )}
      <ExpensesTable rows={rows} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} />
    </>
  );
}
