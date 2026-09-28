import Link from "next/link";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getExpenseCategories } from "@/lib/expenses";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import NewCategoryForm from "@/components/expenses/NewCategoryForm";
import CategoriesTable from "@/components/expenses/CategoriesTable";

export const dynamic = "force-dynamic";

export default async function ExpenseCategoriesPage() {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  // Two independent batches merged into one — neither depended on the other's result.
  const [canCreate, canEdit, canDelete, categories, tz] = await Promise.all([
    hasPermission(user.id, "expense-management", "create"),
    hasPermission(user.id, "expense-management", "edit"),
    hasPermission(user.id, "expense-management", "delete"),
    getExpenseCategories(true),
    getConfiguredTimezone(),
  ]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Manage Expense Categories</div><div className="page-sub">Rent, salaries, utilities, and any other custom category</div></div>
        <div className="head-actions">
          <Link href="/finance/expenses" className="btn"><Icon name="history" className="ico" size={15} />Back to Expenses</Link>
          {canCreate && <NewCategoryForm existing={categories} />}
        </div>
      </div>
      <CategoriesTable categories={categories} canEdit={canEdit} canDelete={canDelete} tz={tz} />
    </>
  );
}
