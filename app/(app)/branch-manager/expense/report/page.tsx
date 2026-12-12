import Link from "next/link";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getBranchExpenseRecords, getBranchExpenseCategories, sumBranchExpenseRecords, branchExpenseRecordsIn, buildBranchExpenseStatement, isBranchExpenseTableMissing, type BranchExpenseRecordRow, type BranchExpenseCategoryRow } from "@/lib/branchExpenseRecords";
import { isValidBusinessDate } from "@/lib/businessDate";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getSettings } from "@/lib/settings";
import { getFinanceRateHistory } from "@/lib/expenseCurrency";
import { fmtDate, todayInZone } from "@/lib/format";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Icon from "@/components/shared/Icon";
import StatementPaper, { statementAmount } from "@/components/shared/StatementPaper";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/expense/report — the branch's INFORMATIONAL expense report (2026-10-02
// "Complete Branch Expense"), since 2026-10-05 laid out on the same statement paper as Finance →
// Expenses → Expenses Report (components/shared/StatementPaper.tsx): one compact control bar over
// a white paper listing the period's records with a running total, per currency. Same DESIGN,
// separate DATA: this page reads only the branch's own records and the branch's own categories
// (lib/branchExpenseRecords.ts) — never the company-wide categories, the company expenses, the
// cash ledger or a balance — and it is not part of the Statement/General Report builders. There
// is no opening figure and no balance here: "Total" is the sum of the recorded amounts listed,
// for display only. Branch = the manager's server-resolved branch; the URL carries only the
// period, one of this branch's categories and the currency — never a branch id. Print uses the
// browser over exactly the paper on screen.
export default async function BranchManagerExpenseReportPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; categoryId?: string; currency?: string }> }) {
  const { allowed, branch } = await requireBranchManagerPage("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  if (!branch) return <NoBranchAssigned />;
  const sp = await searchParams;
  const [tz, settings] = await Promise.all([getConfiguredTimezone(), getSettings()]);
  const today = todayInZone(tz);
  // Default period: the current business month (configured timezone).
  const from = sp.from && isValidBusinessDate(sp.from) ? sp.from : `${today.slice(0, 7)}-01`;
  const to = sp.to && isValidBusinessDate(sp.to) ? sp.to : today;
  const currency = sp.currency === "CDF" || sp.currency === "USD" ? sp.currency : undefined;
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
  // A chosen currency shows EVERY record in it; what has no rate is listed separately below.
  const inCurrency = currency ? branchExpenseRecordsIn(rows, currency, await getFinanceRateHistory()) : null;
  const originals = new Map(rows.map((r) => [r.id, r]));
  if (inCurrency) rows = inCurrency.rows;
  const missing = inCurrency?.missing ?? [];
  const totals = sumBranchExpenseRecords(rows);
  const sections = buildBranchExpenseStatement(rows, { currency, singleCategory: !!categoryId });
  const byCategory = new Map<string, { cdf: number; usd: number }>();
  for (const r of rows) {
    const t = byCategory.get(r.categoryName) ?? { cdf: 0, usd: 0 };
    if (r.currency === "USD") t.usd += r.amount; else t.cdf += r.amount;
    byCategory.set(r.categoryName, t);
  }
  const categoryName = categoryId ? categories.find((c) => c.id === categoryId)?.name ?? "—" : "All categories";
  const columns = ["Date", "Category", "Amount", "Currency", "Description", ...(currency ? ["Original Amount", "Original Currency"] : [])];
  const exportRows = [
    ...rows.map((r) => [fmtDate(r.date), r.categoryName, r.amount, r.currency, r.notes, ...(currency ? [originals.get(r.id)!.amount, originals.get(r.id)!.currency] : [])]),
    ...missing.map((r) => [fmtDate(r.date), r.categoryName, "Missing exchange rate", currency!, r.notes, r.amount, r.currency]),
  ];
  return (
    <>
      <div className="no-print">
        <nav className="exr-crumbs" aria-label="Breadcrumb">
          <Link href="/branch-manager/dashboard">Branch Manager</Link><span aria-hidden="true">›</span><Link href="/branch-manager/expense">Expense</Link><span aria-hidden="true">›</span><span aria-current="page">Expense Report</span>
        </nav>
        <PageHeader
          title="Branch Expense Report"
          subtitle={`${branch.name} · view and print your branch's recorded expenses · informational`}
          actions={<Link href="/branch-manager/expense" className="btn">← Back to Expenses</Link>}
        />
      </div>
      <div className="card exr-bar no-print">
        <form method="get" id="bxr-form" className="exr-fields" aria-label="Report filters">
          <div className="fg"><label className="field-label" htmlFor="bxr-category">Expense Category</label>
            <select id="bxr-category" name="categoryId" className="field" defaultValue={categoryId}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "Archived" ? " (archived)" : ""}</option>)}
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="bxr-from">From Date</label><input id="bxr-from" type="date" name="from" className="field" defaultValue={from} /></div>
          <div className="fg"><label className="field-label" htmlFor="bxr-to">To Date</label><input id="bxr-to" type="date" name="to" className="field" defaultValue={to} /></div>
          <div className="fg"><label className="field-label" htmlFor="bxr-currency">Currency</label>
            <select id="bxr-currency" name="currency" className="field exr-narrow" defaultValue={currency ?? ""}>
              <option value="">CDF &amp; USD</option><option value="CDF">CDF</option><option value="USD">USD</option>
            </select></div>
        </form>
        <div className="exr-actions">
          <button type="submit" form="bxr-form" className="btn btn-primary"><Icon name="search" className="ico" size={14} />View Report</button>
          {!tableMissing && <ExportToolbar filename={`branch-expenses-${from}-${to}`} title={`${branch.name} — Branch expenses ${from} to ${to}`} columns={columns} rows={exportRows} formats={["print"]} singleLabel="Print" />}
        </div>
      </div>
      {tableMissing ? (
        <div className="notice"><Icon name="alert" className="ico" size={16} /><div>Branch expense records are not available yet — the database migration <code>20261002150000_branch_expense_category</code> has not been applied.</div></div>
      ) : (
        <StatementPaper
          companyName={settings.companyName} title="Branch expense report"
          meta={[{ label: "Expense category", value: categoryName }, { label: "Date", value: `${fmtDate(from)} – ${fmtDate(to)}` }, { label: "Branch", value: branch.name }]}
          sections={sections.map((s) => ({ currency: s.currency, lines: s.lines, closing: s.currency === "USD" ? totals.usd : totals.cdf }))}
          amountLabel="Expense" runningLabel="Total" closingLabel="Total recorded"
          emptyText="No expenses recorded in this period"
        >
          {!categoryId && byCategory.size > 1 && (
            <>
              <h3 className="exr-sub">By category</h3>
              <div className="table-wrap">
                <table className="exr-statement exr-bycat">
                  <thead><tr><th>Category</th><th className="num">CDF</th><th className="num">USD</th></tr></thead>
                  <tbody>
                    {[...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, t]) => (
                      <tr key={name}><td>{name}</td><td className="num">{t.cdf > 0 ? statementAmount(t.cdf, "CDF") : "—"}</td><td className="num">{t.usd > 0 ? statementAmount(t.usd, "USD") : "—"}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {missing.length > 0 && (
            <div className="exr-note" role="note" data-testid="missing-rates">
              <p><b>Missing exchange rate — not included in the {currency} total:</b></p>
              <ul>{missing.map((r) => <li key={r.id}>{fmtDate(r.date)} · {r.categoryName} · {statementAmount(r.amount, r.currency)} {r.currency}</li>)}</ul>
            </div>
          )}
          {!!inCurrency?.financeRated && <p className="exr-note">{inCurrency.financeRated} record{inCurrency.financeRated === 1 ? "" : "s"} converted to {currency} at the Finance exchange rate in force on the record&apos;s date.</p>}
          <p className="exr-note">Total recorded is the sum of the amounts listed — not cash spent, not a balance change.</p>
        </StatementPaper>
      )}
    </>
  );
}
