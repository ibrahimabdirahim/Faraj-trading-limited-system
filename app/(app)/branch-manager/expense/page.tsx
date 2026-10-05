import Link from "next/link";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { hasPermission } from "@/lib/permissions";
import { getBranchExpenseRecords, getBranchExpenseCategories, isBranchExpenseTableMissing, type BranchExpenseRecordRow, type BranchExpenseCategoryRow } from "@/lib/branchExpenseRecords";
import { isValidBusinessDate } from "@/lib/businessDate";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import BranchExpenseForm from "@/components/branch-manager/BranchExpenseForm";
import BranchExpenseTable from "@/components/branch-manager/BranchExpenseTable";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/expense (2026-10-01 "Branch Manager screen redesign") — the branch's own expense
// RECORDS (BranchExpenseRecord): Date · Expense Category · Amount, for the authenticated manager's one
// assigned branch (requireBranchManagerPage → getSingleAssignedBranch; the URL carries only the date
// filter, never a branch id). Recordkeeping only — see the model's schema comment. Categories are
// the branch's OWN list (BranchExpenseCategory, 2026-10-02 — never the company-wide ExpenseCategory);
// recording and managing categories need branches:create, the same grant as Make Payment / Goods Settlement.
export default async function BranchManagerExpensePage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; q?: string; categoryId?: string; new?: string }> }) {
  const { user, allowed, branch } = await requireBranchManagerPage("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  if (!branch) return <NoBranchAssigned />;
  const sp = await searchParams;
  const from = sp.from && isValidBusinessDate(sp.from) ? sp.from : "";
  const to = sp.to && isValidBusinessDate(sp.to) ? sp.to : "";
  const q = (sp.q ?? "").trim().slice(0, 100); // free-text search: category name or notes
  const autoOpen = sp.new === "1"; // the dashboard tile: open the form at once
  const [canRecord, tz] = await Promise.all([hasPermission(user.id, "branches", "create"), getConfiguredTimezone()]);
  let rows: BranchExpenseRecordRow[] = [];
  let allCategories: BranchExpenseCategoryRow[] = [];
  let tableMissing = false;
  try {
    allCategories = await getBranchExpenseCategories(branch.id, { includeArchived: true });
  } catch (err) {
    if (!isBranchExpenseTableMissing(err)) throw err;
    tableMissing = true;
  }
  // The filter accepts only one of THIS branch's categories (archived included, for history).
  const categoryId = sp.categoryId && allCategories.some((c) => c.id === sp.categoryId) ? sp.categoryId : "";
  const activeCategories = allCategories.filter((c) => c.status === "Active");
  try {
    if (!tableMissing) rows = await getBranchExpenseRecords(branch.id, { from: from || undefined, to: to || undefined, q: q || undefined, categoryId: categoryId || undefined });
  } catch (err) {
    if (!isBranchExpenseTableMissing(err)) throw err;
    tableMissing = true;
  }
  return (
    <>
      <nav className="exr-crumbs" aria-label="Breadcrumb">
        <Link href="/branch-manager/dashboard">Branch Manager</Link><span aria-hidden="true">›</span><span aria-current="page">Expense</span>
      </nav>
      <PageHeader
        title="Branch Expenses"
        subtitle={`${branch.name} · record keeping only (does not affect branch balance)`}
        actions={<>
          {canRecord && !tableMissing && <BranchExpenseForm categories={activeCategories.map((c) => ({ id: c.id, name: c.name }))} tz={tz} autoOpen={autoOpen} />}
          <Link href="/branch-manager/expense/categories" className="btn"><Icon name="file" className="ico" size={15} />Manage Categories</Link>
          <Link href="/branch-manager/expense/report" className="btn"><Icon name="report" className="ico" size={15} />Expense Report</Link>
        </>}
      />
      {tableMissing && (
        <div className="notice" style={{ marginBottom: 16 }}><Icon name="alert" className="ico" size={16} /><div>Branch expense records are not available yet — the database migration <code>20261002150000_branch_expense_category</code> has not been applied.</div></div>
      )}
      {/* Search (category / notes) + date range — a plain GET form, so the filter is the URL and
          survives refresh; the branch itself is never a parameter. */}
      <form method="get" className="card bm-filters bm-expense-filters" role="search">
        <div className="bm-filters-top">
          <label className="bm-search" aria-label="Search expenses"><Icon name="search" size={15} /><input type="search" name="q" className="field" placeholder="Search expenses…" defaultValue={q} /></label>
        </div>
        <div className="bm-filter-fields">
          <div className="fg"><label className="field-label" htmlFor="bx-from">From Date</label><input id="bx-from" type="date" name="from" className="field" defaultValue={from} /></div>
          <div className="fg"><label className="field-label" htmlFor="bx-to">To Date</label><input id="bx-to" type="date" name="to" className="field" defaultValue={to} /></div>
          <div className="fg"><label className="field-label" htmlFor="bx-category">Category</label>
            <select id="bx-category" name="categoryId" className="field" defaultValue={categoryId}>
              <option value="">All categories</option>
              {allCategories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "Archived" ? " (archived)" : ""}</option>)}
            </select></div>
          <div className="bm-filters-actions">
            <button type="submit" className="btn btn-primary"><Icon name="filter" className="ico" size={14} />Apply</button>
            {(from || to || q || categoryId) && <Link href="/branch-manager/expense" className="btn">Reset</Link>}
          </div>
        </div>
      </form>
      <BranchExpenseTable rows={rows} filtered={!!(from || to || q || categoryId)} />
    </>
  );
}
