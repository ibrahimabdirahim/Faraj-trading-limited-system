import Link from "next/link";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { hasPermission } from "@/lib/permissions";
import { getBranchExpenseCategories, isBranchExpenseTableMissing, type BranchExpenseCategoryRow } from "@/lib/branchExpenseRecords";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import BranchCategoryManager from "@/components/branch-manager/BranchCategoryManager";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/expense/categories — the branch's OWN expense categories (BranchExpenseCategory,
// 2026-10-02 "Independent Branch Manager expense categories"): create, rename, archive, restore,
// Active and Archived views. Entirely separate from the company-wide ExpenseCategory list
// (Finance → Expenses → Categories), which this page never reads or touches. The branch is the
// session's single assignment (requireBranchManagerPage); managing needs branches:create — the
// same grant as recording a branch expense — so no new permission exists.
export default async function BranchManagerExpenseCategoriesPage() {
  const { user, allowed, branch } = await requireBranchManagerPage("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  if (!branch) return <NoBranchAssigned />;
  const canManage = await hasPermission(user.id, "branches", "create");
  let categories: BranchExpenseCategoryRow[] = [];
  let tableMissing = false;
  try {
    categories = await getBranchExpenseCategories(branch.id, { includeArchived: true });
  } catch (err) {
    if (!isBranchExpenseTableMissing(err)) throw err;
    tableMissing = true;
  }
  return (
    <>
      <PageHeader
        title="Expense Categories"
        subtitle={`${branch.name} · your branch's own categories for branch expense records`}
        actions={<Link href="/branch-manager/expense" className="btn"><Icon name="chevronDown" className="ico" size={13} style={{ transform: "rotate(90deg)" }} />Back to Expenses</Link>}
      />
      {tableMissing ? (
        <div className="notice"><Icon name="alert" className="ico" size={16} /><div>Branch expense categories are not available yet — the database migration <code>20261002150000_branch_expense_category</code> has not been applied.</div></div>
      ) : (
        <BranchCategoryManager categories={categories} canManage={canManage} />
      )}
    </>
  );
}
