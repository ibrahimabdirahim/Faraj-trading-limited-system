import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCompanyExpenses, getExpenseCategories, getCompanyExpenseBreakdown, getCompanyExpensePaymentTypeBreakdown, getExpenseManagementDashboardSummary } from "@/lib/expenses";
import { getBranchExpenseRows } from "@/lib/branchExpenses";
import { resolveDateRange } from "@/lib/metrics";
import { getExpenseOpeningBalances } from "@/app/actions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { fmt } from "@/lib/format";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import PageHeader from "@/components/shared/PageHeader";
import SummaryCard from "@/components/shared/SummaryCard";
import NewExpenseForm from "@/components/expenses/NewExpenseForm";
import ExpensesTable from "@/components/expenses/ExpensesTable";
import ExpenseSummaryPanel from "@/components/expenses/ExpenseSummaryPanel";
import ExpenseOpeningBalancesButton from "@/components/expenses/ExpenseOpeningBalancesButton";
import BranchExpensesTable from "@/components/expenses/BranchExpensesTable";
import BranchExpenseMonthlySummary from "@/components/expenses/BranchExpenseMonthlySummary";
import PaymentsTypeSwitch from "@/components/suppliers/PaymentsTypeSwitch";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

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
  // resolveDateRange's own "month" preset (start of this calendar month, in the configured
  // business timezone, through today) — never new Date().getMonth()/getFullYear(), which read
  // the server process's own local calendar instead of the business one (2026-09-17 "LIVE
  // server showing incorrect dates" investigation).
  const { from: monthStart, to: monthEnd } = resolveDateRange("month", tz);

  const [rows, categories, branches, summary, categoryBreakdown, paymentTypeBreakdown, openingBalances, branchExpenseRows] = await Promise.all([
    getCompanyExpenses(access.allBranches ? {} : { branchIds: access.branchIds }),
    getExpenseCategories(false),
    // Real branches only, scoped to the caller's own branch access — the same "select a branch to
    // attribute this record to" pattern every other branch-owned-record page uses (Branch
    // Payments, Goods Dispatch, Supplier Payments, etc.). Warehouses are stock-holding locations
    // for Inventory, not a valid Expense Scope target, so they're deliberately never included
    // here (unlike Inventory's own page, which genuinely needs both).
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    getExpenseManagementDashboardSummary(),
    getCompanyExpenseBreakdown(monthStart, monthEnd),
    getCompanyExpensePaymentTypeBreakdown(monthStart, monthEnd),
    getExpenseOpeningBalances(),
    // Branch Expenses (BranchExpense — REPORTING ONLY, see its own schema comment) — the ONE
    // query the "Branch Expenses" tab, its monthly summary and its per-branch drill-down all read;
    // never a second/competing fetch. Scoped to the caller's own branch access, same as `rows`
    // above.
    getBranchExpenseRows(access.allBranches ? {} : { branchIds: access.branchIds }),
  ]);

  // "Average Expense" — derived from the same monthCdf/monthCount the KPI card above it shows,
  // never a separately-computed figure. CDF only (matching this app's "never blend currencies"
  // rule) — a business running mostly in USD would want a second card, not a blended average.
  const avgExpenseCdf = summary.monthCount > 0 ? summary.monthCdf / summary.monthCount : 0;

  return (
    <>
      <PageHeader title="Expenses" subtitle="General (company) expenses and branch-reported expenses, in one place" />

      {/* Two switchable tabs (2026-09-22 "Branch Expenses must be reporting-only") — never both
          tables shown at once. General Expenses (CompanyExpense — real accounting spend, unchanged
          behavior) and Branch Expenses (BranchExpense — reporting only, read straight from the
          Daily Report's own Expense step, never a second creation path — see BranchExpense's own
          schema comment) are two entirely different models; this switch is presentation only and
          never blends their totals. `unmountInactive`: only the active tab's data is rendered. */}
      <PaymentsTypeSwitch
        unmountInactive idPrefix="expenses-type" label="Expense type"
        tabs={[
          {
            key: "general", label: "General Expenses",
            action: <>
              <Link href="/finance/expenses/categories" className="btn"><Icon name="coins" className="ico" size={15} />Manage Categories</Link>
              <ExpenseOpeningBalancesButton rows={openingBalances} categories={categories} branches={branches} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} tz={tz} />
              {canCreate && <NewExpenseForm categories={categories} branches={branches} tz={tz} />}
            </>,
            panel: (
              <>
                <div className="kpi-grid-v2 dash" style={{ marginBottom: 16 }}>
                  <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--cdf-soft)" iconColor="var(--cdf)" label="Total Expenses (CDF)" compact>
                    <div className="kpi-val num">{fmt(summary.monthCdf)} <span className="unit">CDF</span></div>
                    <div className="kpi-second"><span className="sm">This Month</span></div>
                  </SummaryCard>
                  <SummaryCard icon={<Icon name="finance" size={15} />} iconBg="var(--usd-soft)" iconColor="var(--usd)" label="Total Expenses (USD)" compact>
                    <div className="kpi-val num">${fmt(summary.monthUsd, 2)} <span className="unit">USD</span></div>
                    <div className="kpi-second"><span className="sm">This Month</span></div>
                  </SummaryCard>
                  <SummaryCard icon={<Icon name="report" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Expenses Count" compact>
                    <div className="kpi-val num">{summary.monthCount}</div>
                    <div className="kpi-second"><span className="sm">This Month</span></div>
                  </SummaryCard>
                  <SummaryCard icon={<Icon name="bars" size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Average Expense" compact>
                    <div className="kpi-val num">{fmt(avgExpenseCdf)} <span className="unit">CDF</span></div>
                    <div className="kpi-second"><span className="sm">This Month</span></div>
                  </SummaryCard>
                </div>

                {categories.length === 0 && (
                  <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={18} /><div>No active expense categories yet — <Link href="/finance/expenses/categories">create one</Link> before recording an expense.</div></div>
                )}

                {/* The table is the panel's main content — full width, own row — with the
                    Summary/Analytics panel BELOW it (never beside it as a .dash-2col sidebar; that
                    arrangement flattened ExpensesTable's own multi-element return into the grid's
                    second, 320px-wide column, which is what squeezed the table itself into that
                    narrow column). */}
                <ExpensesTable rows={rows} categories={categories} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} />
                <ExpenseSummaryPanel monthCdf={summary.monthCdf} monthUsd={summary.monthUsd} byCategory={categoryBreakdown.byCategory} byPaymentType={paymentTypeBreakdown} />
              </>
            ),
          },
          {
            key: "branch", label: "Branch Expenses",
            action: <Link href="/reports-daily" className="btn"><Icon name="report" className="ico" size={15} />Record via Daily Report</Link>,
            panel: (
              <>
                <BranchExpenseMonthlySummary rows={branchExpenseRows} branches={branches} />
                <BranchExpensesTable rows={branchExpenseRows} branches={branches} canExport={canExport} />
              </>
            ),
          },
        ]}
      />
    </>
  );
}
