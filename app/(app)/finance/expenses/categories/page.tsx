import Link from "next/link";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getExpenseCategories, getExpenseCategoryTotals, getExpenseCategoryDisplayBalances } from "@/lib/expenses";
import { getSettings } from "@/lib/settings";
import { getExpenseOpeningBalances } from "@/app/actions";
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
  const [canCreate, canEdit, canDelete, categoryRows, tz, openingBalances, totals, display, settings] = await Promise.all([
    hasPermission(user.id, "expense-management", "create"),
    hasPermission(user.id, "expense-management", "edit"),
    hasPermission(user.id, "expense-management", "delete"),
    getExpenseCategories(true),
    getConfiguredTimezone(),
    // 2026-09-29 "Add Opening Balance and Currency to Expense Category Edit" — the SAME
    // getExpenseOpeningBalances action the General Expense tab already uses, filtered to
    // branchId === null (company-wide) here too: this page's Edit form never exposes a branch
    // picker, so it only ever shows/edits a category's OWN company-wide balance, one row per
    // currency — never a branch-scoped one (that stays the Expense Settlement side's concern).
    getExpenseOpeningBalances(),
    // The Balance column: each category's total balance per currency (replaces the old bill count).
    getExpenseCategoryTotals(),
    // 2026-11-18: the same balances expressed in ONE display currency (saved rate → Finance fallback → "Not converted"); the table picks CDF or USD with the shared CurrencySelect, defaulting to the Primary currency.
    getExpenseCategoryDisplayBalances(),
    getSettings(),
  ]);
  const openingBalancesByCategory = new Map<string, { id: string; currency: string; amount: number; effectiveDate: string; notes: string }[]>();
  for (const o of openingBalances) {
    if (o.branchId !== null) continue;
    const list = openingBalancesByCategory.get(o.categoryId) ?? [];
    list.push({ id: o.id, currency: o.currency, amount: o.amount, effectiveDate: o.effectiveDate, notes: o.notes });
    openingBalancesByCategory.set(o.categoryId, list);
  }
  const categories = categoryRows.map((c) => ({ ...c, openingBalances: openingBalancesByCategory.get(c.id) ?? [], balances: totals.get(c.id) ?? [], display: display.get(c.id) ? { CDF: display.get(c.id)!.CDF, USD: display.get(c.id)!.USD } : undefined }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Manage Expense Categories</div><div className="page-sub">Rent, salaries, utilities, and any other custom category</div></div>
        <div className="head-actions">
          <Link href="/finance/expenses" className="btn"><Icon name="history" className="ico" size={15} />Back to Expenses</Link>
          {canCreate && <NewCategoryForm existing={categories} tz={tz} />}
        </div>
      </div>
      <CategoriesTable categories={categories} canEdit={canEdit} canDelete={canDelete} tz={tz} defaultCurrency={settings.primaryCurrency} />
    </>
  );
}
