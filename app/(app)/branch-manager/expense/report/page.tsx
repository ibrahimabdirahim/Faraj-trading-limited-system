import Link from "next/link";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getBranchExpenseRecords, getBranchExpenseCategories, sumBranchExpenseRecords, isBranchExpenseTableMissing, type BranchExpenseRecordRow, type BranchExpenseCategoryRow } from "@/lib/branchExpenseRecords";
import { isValidBusinessDate } from "@/lib/businessDate";
import { getConfiguredTimezone } from "@/lib/timezone";
import { fmtDate, money, todayInZone } from "@/lib/format";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import EmptyState from "@/components/shared/EmptyState";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Icon from "@/components/shared/Icon";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/expense/report — the branch's INFORMATIONAL expense report (2026-10-02
// "Complete Branch Expense"): Date · Category · Amount · Description for the chosen period, with
// per-currency totals that are sums of the recorded amounts for display only. Deliberately not a
// financial report: it reads only BranchExpenseRecord (never the cash ledger, balances or General
// Expenses), it is not part of the Statement/General Report builders, and its total is never cash
// spent, a balance change or a company outflow. Branch = the manager's server-resolved branch; the
// URL carries only the period. Print uses the browser (the same ExportToolbar print every table
// uses) over exactly the rows on screen — the same filter, the same branch.
export default async function BranchManagerExpenseReportPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; categoryId?: string }> }) {
  const { allowed, branch } = await requireBranchManagerPage("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  if (!branch) return <NoBranchAssigned />;
  const sp = await searchParams;
  const tz = await getConfiguredTimezone();
  const today = todayInZone(tz);
  // Default period: the current business month (configured timezone).
  const from = sp.from && isValidBusinessDate(sp.from) ? sp.from : `${today.slice(0, 7)}-01`;
  const to = sp.to && isValidBusinessDate(sp.to) ? sp.to : today;
  let rows: BranchExpenseRecordRow[] = [];
  let categories: BranchExpenseCategoryRow[] = [];
  let tableMissing = false;
  try {
    categories = await getBranchExpenseCategories(branch.id, { includeArchived: true });
  } catch (err) {
    if (!isBranchExpenseTableMissing(err)) throw err;
    tableMissing = true;
  }
  // Only one of THIS branch's categories is accepted as a filter (archived included, for history).
  const categoryId = sp.categoryId && categories.some((c) => c.id === sp.categoryId) ? sp.categoryId : "";
  try {
    if (!tableMissing) rows = await getBranchExpenseRecords(branch.id, { from, to, categoryId: categoryId || undefined });
  } catch (err) {
    if (!isBranchExpenseTableMissing(err)) throw err;
    tableMissing = true;
  }
  const totals = sumBranchExpenseRecords(rows);
  const byCategory = new Map<string, { cdf: number; usd: number }>();
  for (const r of rows) {
    const t = byCategory.get(r.categoryName) ?? { cdf: 0, usd: 0 };
    if (r.currency === "USD") t.usd += r.amount; else t.cdf += r.amount;
    byCategory.set(r.categoryName, t);
  }
  const columns = ["Date", "Category", "Amount", "Currency", "Description"];
  const exportRows = rows.map((r) => [fmtDate(r.date), r.categoryName, r.amount, r.currency, r.notes]);
  return (
    <>
      <PageHeader
        title="Branch Expense Report"
        subtitle={`${branch.name} · recorded expenses ${fmtDate(from)} – ${fmtDate(to)} · informational`}
        actions={<>
          <Link href="/branch-manager/expense" className="btn"><Icon name="chevronDown" className="ico" size={13} style={{ transform: "rotate(90deg)" }} />Back to Expenses</Link>
          {rows.length > 0 && <ExportToolbar filename={`branch-expenses-${from}-${to}`} title={`${branch.name} — Branch expenses ${from} to ${to}`} columns={columns} rows={exportRows} formats={["print"]} singleLabel="Print" />}
        </>}
      />
      <form method="get" className="card bm-filters bm-expense-filters">
        <div className="bm-filter-fields" style={{ marginTop: 0 }}>
          <div className="fg"><label className="field-label" htmlFor="bxr-from">From Date</label><input id="bxr-from" type="date" name="from" className="field" defaultValue={from} /></div>
          <div className="fg"><label className="field-label" htmlFor="bxr-to">To Date</label><input id="bxr-to" type="date" name="to" className="field" defaultValue={to} /></div>
          <div className="fg"><label className="field-label" htmlFor="bxr-category">Category</label>
            <select id="bxr-category" name="categoryId" className="field" defaultValue={categoryId}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "Archived" ? " (archived)" : ""}</option>)}
            </select></div>
          <div className="bm-filters-actions"><button type="submit" className="btn btn-primary"><Icon name="report" className="ico" size={14} />Generate</button></div>
        </div>
      </form>
      {tableMissing ? (
        <div className="notice"><Icon name="alert" className="ico" size={16} /><div>Branch expense records are not available yet — the database migration <code>20261002150000_branch_expense_category</code> has not been applied.</div></div>
      ) : rows.length === 0 ? (
        <EmptyState icon="file" title="No expenses recorded in this period" description="Change the dates, or record expenses from Expense → New Expense." />
      ) : (
        <>
          <div className="bm-balance-row" style={{ marginBottom: 14 }}>
            <div className="card bm-balance"><div className="bm-balance-label"><Icon name="coins" size={14} /> Total recorded (CDF)</div><div className="bm-balance-val num">{money(totals.cdf, "CDF")}</div><div className="bm-balance-sub">{rows.filter((r) => r.currency === "CDF").length} record(s) · informational</div></div>
            <div className="card bm-balance"><div className="bm-balance-label"><Icon name="coins" size={14} /> Total recorded (USD)</div><div className="bm-balance-val num">{money(totals.usd, "USD")}</div><div className="bm-balance-sub">{rows.filter((r) => r.currency === "USD").length} record(s) · informational</div></div>
          </div>
          <div className="card table-wrap" style={{ marginBottom: 14 }}>
            <table>
              <thead><tr><th>Date</th><th>Category</th><th className="num">Amount</th><th>Description</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}><td className="num">{fmtDate(r.date)}</td><td className="t-name">{r.categoryName}</td><td className="num">{money(r.amount, r.currency)}</td><td className="t-sub">{r.notes || "—"}</td></tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="report-totals-row"><td colSpan={2}>TOTAL RECORDED EXPENSES ({fmtDate(from)} – {fmtDate(to)})</td><td className="num">{totals.cdf > 0 && <div>{money(totals.cdf, "CDF")}</div>}{totals.usd > 0 && <div>{money(totals.usd, "USD")}</div>}</td><td className="t-sub">Sum of recorded amounts — not cash spent, not a balance change</td></tr>
              </tfoot>
            </table>
          </div>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>By category</th><th className="num">CDF</th><th className="num">USD</th></tr></thead>
              <tbody>
                {[...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, t]) => (
                  <tr key={name}><td className="t-name">{name}</td><td className="num">{t.cdf > 0 ? money(t.cdf, "CDF") : "—"}</td><td className="num">{t.usd > 0 ? money(t.usd, "USD") : "—"}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
