import Link from "next/link";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { hasPermission } from "@/lib/permissions";
import { getExpenseCategories } from "@/lib/expenses";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import EmptyState from "@/components/shared/EmptyState";
import Icon from "@/components/shared/Icon";
import NewCategoryForm from "@/components/expenses/NewCategoryForm";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/expense/categories — the company-wide ExpenseCategory list a branch manager can
// pick from. Never a second category system: the exact same rows the Admin page and General
// Expenses use. The page needs expense-management:view (the role's default). "New Category"
// (2026-10-02 mobile redesign) renders ONLY when the account really holds expense-management:create
// — the same NewCategoryForm → createExpenseCategory the Admin page uses, whose server gate is that
// same permission — and "Edit" only with expense-management:edit, opening the Admin categories page.
// The Branch Manager role's defaults grant neither, so a manager sees a read-only list unless an
// administrator widens that account's grants; nothing here broadens access.
export default async function BranchManagerExpenseCategoriesPage() {
  const { user, allowed, branch } = await requireBranchManagerPage("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  if (!branch) return <NoBranchAssigned />;
  const [canCreate, canEdit, categories, tz] = await Promise.all([
    hasPermission(user.id, "expense-management", "create"), hasPermission(user.id, "expense-management", "edit"),
    getExpenseCategories(false), getConfiguredTimezone(),
  ]);
  return (
    <>
      <PageHeader
        title="Expense Categories"
        subtitle="Categories available for your branch expense records"
        actions={<>
          <Link href="/branch-manager/expense" className="btn"><Icon name="chevronDown" className="ico" size={13} style={{ transform: "rotate(90deg)" }} />Back to Expenses</Link>
          {canCreate && <NewCategoryForm existing={categories.map((c) => ({ id: c.id, name: c.name }))} tz={tz} />}
        </>}
      />
      {categories.length === 0 ? (
        <EmptyState icon="file" title="No active categories" description={canCreate ? "Use New Category to add the first one." : "Ask an administrator to add expense categories under Finance → Expenses → Categories."} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Category Name</th><th>Description</th>{canEdit && <th className="num">Actions</th>}</tr></thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id}>
                  <td className="t-name">{c.name}{c.code && <span className="t-sub" style={{ marginLeft: 8, fontFamily: "var(--mono)" }}>{c.code}</span>}</td>
                  <td className="t-sub">{c.description || "—"}</td>
                  {canEdit && <td className="num"><Link href="/finance/expenses/categories" className="btn" style={{ padding: "4px 10px", fontSize: 12 }}>Edit</Link></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
