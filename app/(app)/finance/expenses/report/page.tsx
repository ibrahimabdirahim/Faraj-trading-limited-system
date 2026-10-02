import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getExpenseCategories } from "@/lib/expenses";
import { getExpenseReportRows, summarizeExpenseReport, EXPENSE_REPORT_STATUSES, EXPENSE_REPORT_STATUS_LABEL, type ExpenseReportFilters, type ExpenseReportType } from "@/lib/expensesReport";
import { isValidBusinessDate } from "@/lib/businessDate";
import { getConfiguredTimezone } from "@/lib/timezone";
import { fmtDate, todayInZone } from "@/lib/format";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import ExpensesReportView from "@/components/expenses/ExpensesReportView";

export const dynamic = "force-dynamic";

// Finance → Expenses → Expenses Report (2026-10-02). A filtered, exportable view of the SAME
// CompanyExpense rows the Expenses page's two tabs list (lib/expensesReport.ts → getCompanyExpenses),
// kept as the two existing types — Expense Settlement (branch balance) and General Expense (company
// cash) — shown together or one at a time. Every filter is a URL parameter (a plain GET form), so the
// report is re-rendered server-side on each change, the period is always visible, and the exports
// (CSV/Excel/PDF through the generic /api/export route, print through the browser) carry exactly the
// rows on screen. Authorization is server-side: expense-management:view to open, :export to export,
// and the caller's branch access bounds the query (a branch id in the URL can never widen it).
// Nothing financial is read or written here — the summary cards are sums of the listed rows.
export default async function ExpensesReportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  const sp = await searchParams;
  const [canExport, tz, access] = await Promise.all([hasPermission(user.id, "expense-management", "export"), getConfiguredTimezone(), getBranchAccess(user.id, user.roleRef?.key)]);
  const today = todayInZone(tz);
  const filters: ExpenseReportFilters = {
    from: sp.from && isValidBusinessDate(sp.from) ? sp.from : `${today.slice(0, 7)}-01`,
    to: sp.to && isValidBusinessDate(sp.to) ? sp.to : today,
    type: (["all", "settlement", "general"] as ExpenseReportType[]).includes(sp.type as ExpenseReportType) ? (sp.type as ExpenseReportType) : "all",
    branchId: sp.branchId || undefined,
    categoryId: sp.categoryId || undefined,
    currency: sp.currency === "CDF" || sp.currency === "USD" ? sp.currency : undefined,
    status: (EXPENSE_REPORT_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status : undefined,
    q: (sp.q ?? "").trim().slice(0, 100) || undefined,
  };
  const [rows, categories, branches] = await Promise.all([
    getExpenseReportRows(filters, access.allBranches ? undefined : access.branchIds),
    getExpenseCategories(true),
    prisma.branch.findMany({ where: { type: "branch", ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);
  const summary = summarizeExpenseReport(rows);
  const periodLabel = `${fmtDate(filters.from)} – ${fmtDate(filters.to)}`;
  const isFiltered = Object.keys(sp).some((k) => sp[k]);

  return (
    <>
      <PageHeader
        title="Expenses Report"
        subtitle={`View and analyse Expense Settlement and General Expense records · ${periodLabel}`}
        actions={<>
          <Link href="/finance/expenses" className="btn"><Icon name="branch" className="ico" size={15} />Expense Settlement</Link>
          <Link href="/finance/expenses" className="btn"><Icon name="finance" className="ico" size={15} />General Expense</Link>
          <span className="btn btn-primary" aria-current="page"><Icon name="report" className="ico" size={15} />Expenses Report</span>
        </>}
      />
      <form method="get" className="card exr-filters no-print" aria-label="Report filters">
        <div className="exr-filter-grid">
          <div className="fg"><label className="field-label" htmlFor="exr-from">From Date</label><input id="exr-from" type="date" name="from" className="field" defaultValue={filters.from} /></div>
          <div className="fg"><label className="field-label" htmlFor="exr-to">To Date</label><input id="exr-to" type="date" name="to" className="field" defaultValue={filters.to} /></div>
          <div className="fg"><label className="field-label" htmlFor="exr-type">Expense Type</label>
            <select id="exr-type" name="type" className="field" defaultValue={filters.type}>
              <option value="all">All Expenses</option><option value="settlement">Expense Settlement</option><option value="general">General Expense</option>
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="exr-branch">Branch</label>
            <select id="exr-branch" name="branchId" className="field" defaultValue={filters.branchId ?? ""}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="exr-category">Category</label>
            <select id="exr-category" name="categoryId" className="field" defaultValue={filters.categoryId ?? ""}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status !== "Active" ? " (inactive)" : ""}</option>)}
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="exr-currency">Currency</label>
            <select id="exr-currency" name="currency" className="field" defaultValue={filters.currency ?? ""}>
              <option value="">All currencies</option><option value="CDF">CDF</option><option value="USD">USD</option>
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="exr-status">Status</label>
            <select id="exr-status" name="status" className="field" defaultValue={filters.status ?? ""}>
              <option value="">All statuses</option>
              {EXPENSE_REPORT_STATUSES.map((s) => <option key={s} value={s}>{EXPENSE_REPORT_STATUS_LABEL[s]}</option>)}
            </select></div>
          <div className="fg exr-filter-q"><label className="field-label" htmlFor="exr-q">Search</label><input id="exr-q" type="search" name="q" className="field" placeholder="Search reference, description…" defaultValue={filters.q ?? ""} /></div>
          <div className="exr-filter-actions">
            <button type="submit" className="btn btn-primary"><Icon name="search" className="ico" size={14} />Generate Report</button>
            {isFiltered && <Link href="/finance/expenses/report" className="btn"><Icon name="history" className="ico" size={14} />Reset</Link>}
          </div>
        </div>
      </form>
      <ExpensesReportView rows={rows} summary={summary} filters={filters} periodLabel={periodLabel} canExport={canExport} tz={tz} />
    </>
  );
}
