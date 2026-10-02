import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCompanyExpenses, getExpenseCategories } from "@/lib/expenses";
import { getExpenseOpeningBalances } from "@/app/actions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import PageHeader from "@/components/shared/PageHeader";
import NewExpenseForm from "@/components/expenses/NewExpenseForm";
import ExpensesTable from "@/components/expenses/ExpensesTable";
import ExpenseOpeningBalancesButton from "@/components/expenses/ExpenseOpeningBalancesButton";
import PaymentsTypeSwitch from "@/components/suppliers/PaymentsTypeSwitch";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Finance → Expenses (2026-09-27 "Separate Expense Settlement and General Expense"): ONE page, two
// sections switched by tabs, each with its own list, creation button, filters, totals and exports:
//   • Expense Settlement — expenses charged to a branch (CompanyExpense.affectsBranchBalance = true).
//     Approval increases that branch's outstanding balance; no cash effect.
//   • General Expense — expenses paid by the company (affectsBranchBalance = false, no branch).
//     Approval deducts Available Cash and shows in Cash Flow; no branch effect. Every expense saved
//     before the branch rule existed already behaves exactly this way, so historical rows are listed
//     here unchanged (a historical branch-tagged cash expense keeps its branch in the export).
// ONE query (getCompanyExpenses, scoped by branch access exactly as before) split by type — never two
// competing fetches. No KPI cards, pagination, or summary charts. A "Manage Categories" link sits in
// the page header (2026-09-28 "Expense Category Management" — restored at the user's explicit
// request; the prior "page simplification" ticket had removed it, leaving the Categories page
// reachable only via a banner that disappears the moment a category exists, or a typed-in URL). The
// General Expense tab DOES carry its own Opening Balances button (2026-09-28 "General Expense: Add
// Edit and Opening Balance") — company-wide only (branchId null), reusing the pre-existing
// ExpenseOpeningBalance model/actions; the Expense Settlement tab carries none, unchanged.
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
  const [rows, categories, branches, openingBalances] = await Promise.all([
    getCompanyExpenses(access.allBranches ? {} : { branchIds: access.branchIds }),
    getExpenseCategories(false),
    // Real branches only, scoped to the caller's own branch access — the same "select a branch to
    // attribute this record to" pattern every other branch-owned-record page uses. Warehouses are
    // stock-holding locations for Inventory, never a valid expense branch.
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    // 2026-09-28 "General Expense: Add Edit and Opening Balance" — getExpenseOpeningBalances
    // returns every category's opening balance the caller can see (branch-scoped ones included);
    // filtered to branchId === null below so the General Expense tab's own button only ever shows
    // and edits company-wide rows, never reaching into a branch-scoped one (that stays the Expense
    // Settlement side's own concern, untouched here).
    getExpenseOpeningBalances(),
  ]);
  const settlements = rows.filter((r) => r.affectsBranchBalance);
  const generalExpenses = rows.filter((r) => !r.affectsBranchBalance);
  const generalOpeningBalances = openingBalances.filter((o) => o.branchId === null);
  // A branch-scoped user can't file a company-wide (branchless) expense — the same rule
  // createCompanyExpense enforces server-side (checkBranchAccess with a null branch).
  const canCreateGeneral = canCreate && access.allBranches;
  const tableProps = { categories, branches, canEdit, canApprove, canDelete, canExport, tz };

  return (
    <>
      <PageHeader
        title="Expenses" subtitle="Manage and track all company expenses in one place."
        actions={<>
          <Link href="/finance/expenses/categories" className="btn"><Icon name="coins" className="ico" size={15} />Manage Categories</Link>
          {/* Expenses Report (2026-10-02) — filters, summary and exports over the SAME rows these two tabs list. */}
          <Link href="/finance/expenses/report" className="btn btn-primary"><Icon name="report" className="ico" size={15} />Expenses Report</Link>
        </>}
      />
      {categories.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={18} /><div>No active expense categories yet — add one from inside the expense form, or <Link href="/finance/expenses/categories">manage categories</Link>.</div></div>
      )}
      <PaymentsTypeSwitch
        variant="brand" unmountInactive idPrefix="expenses-type" label="Expense type"
        tabs={[
          {
            key: "settlement", label: "Expense Settlement", icon: <Icon name="branch" size={15} />,
            action: canCreate ? <NewExpenseForm type="settlement" categories={categories} branches={branches} tz={tz} /> : null,
            panel: (
              <>
                <div className="notice" style={{ marginBottom: 14 }}><Icon name="branch" className="ico" size={18} />
                  <div><b>Expense Settlement</b> — expenses charged to a branch. When approved, the expense increases the selected branch&apos;s outstanding balance. It does not affect Available Cash or Cash Flow.</div></div>
                <ExpensesTable {...tableProps} rows={settlements} variant="settlement" />
              </>
            ),
          },
          {
            key: "general", label: "General Expense", icon: <Icon name="finance" size={15} />,
            action: canCreateGeneral ? (
              <div style={{ display: "flex", gap: 8 }}>
                <NewExpenseForm type="general" categories={categories} branches={branches} tz={tz} />
                <ExpenseOpeningBalancesButton
                  rows={generalOpeningBalances} categories={categories} branches={[]} tz={tz}
                  canCreate={canCreateGeneral} canEdit={canEdit} canDelete={canDelete}
                  title="General Expense Opening Balances" companyWideOnly
                />
              </div>
            ) : null,
            panel: (
              <>
                <div className="notice" style={{ marginBottom: 14 }}><Icon name="finance" className="ico" size={18} />
                  <div><b>General Expense</b> — expenses paid by the company. When approved, the expense is deducted from Available Cash and appears in the company Cash Flow. It never affects a branch&apos;s balance.</div></div>
                <ExpensesTable {...tableProps} rows={generalExpenses} variant="general" />
              </>
            ),
          },
        ]}
      />
    </>
  );
}
