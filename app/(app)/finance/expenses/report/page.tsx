import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import { getExpenseCategories } from "@/lib/expenses";
import { getExpenseStatement, resolveSubjectBranch, type ExpenseStatementFilters } from "@/lib/expensesReport";
import { isValidBusinessDate } from "@/lib/businessDate";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getSettings } from "@/lib/settings";
import { fmtDate, todayInZone } from "@/lib/format";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import ExpensesReportView, { expenseStatementExport } from "@/components/expenses/ExpensesReportView";
import ExportToolbar from "@/components/shared/ExportToolbar";

export const dynamic = "force-dynamic";

// Finance → Expenses → Expenses Report. Redesigned 2026-10-05 from a dashboard (KPI cards + wide
// grid) into a plain accounting statement: one compact control bar (Branch, Expense Category,
// Date, Currency) over a white "paper" listing BBF, the approved expenses from that date with a
// running balance, and the current balance — see lib/expensesReport.ts for where every figure
// comes from. Every control is a URL parameter of a plain GET form, so the statement is rendered
// server-side on each change and the exports (CSV/Excel/PDF through the generic /api/export route,
// Print through the browser) carry exactly the statement on screen. `Date` is the statement's
// first day (`from`); it runs to today unless a `to` is already in the URL. Authorization is
// server-side: expense-management:view to open, :export to export, and the caller's branch access
// bounds the query (a branch id in the URL can never widen it).
export default async function ExpensesReportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user, allowed } = await checkPageAccess("expense-management", "view");
  if (!allowed) return <AccessDenied module="Expenses" />;
  const sp = await searchParams;
  const [canExport, tz, access, settings] = await Promise.all([hasPermission(user.id, "expense-management", "export"), getConfiguredTimezone(), getBranchAccess(user.id, user.roleRef?.key), getSettings()]);
  const today = todayInZone(tz);
  const restrict = access.allBranches ? undefined : access.branchIds;
  const filters: ExpenseStatementFilters = {
    from: sp.from && isValidBusinessDate(sp.from) ? sp.from : `${today.slice(0, 7)}-01`,
    to: sp.to && isValidBusinessDate(sp.to) ? sp.to : today,
    branchId: resolveSubjectBranch(sp.branchId || undefined, restrict),
    categoryId: sp.categoryId || undefined,
    currency: sp.currency === "CDF" || sp.currency === "USD" ? sp.currency : undefined,
  };
  const [sections, categories, branches] = await Promise.all([
    getExpenseStatement(filters, restrict),
    getExpenseCategories(true),
    prisma.branch.findMany({ where: { type: "branch", ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);
  const categoryName = filters.categoryId ? categories.find((c) => c.id === filters.categoryId)?.name ?? "—" : "All categories";
  const branchName = filters.branchId ? branches.find((b) => b.id === filters.branchId)?.name : undefined;
  const dateLabel = filters.to === today ? fmtDate(filters.from) : `${fmtDate(filters.from)} – ${fmtDate(filters.to)}`;
  const exp = expenseStatementExport(sections, filters.from), pdf = expenseStatementExport(sections, filters.from, true);
  const filename = `expenses-report-${filters.from}-${filters.to}`;
  const pdfLayout = { subtitle: `expense category: ${categoryName} · Date: ${dateLabel}${branchName ? ` · Branch: ${branchName}` : ""}`, orientation: "portrait" as const, columnAlign: exp.columnAlign, boldLastRow: sections.length === 1 };

  return (
    <>
      <div className="no-print">
        <nav className="exr-crumbs" aria-label="Breadcrumb">
          <Link href="/finance">Finance</Link><span aria-hidden="true">›</span><Link href="/finance/expenses">Expenses</Link><span aria-hidden="true">›</span><span aria-current="page">Expenses Report</span>
        </nav>
        <PageHeader
          title="Expenses Report"
          subtitle="View and print a simple expense statement"
          actions={<Link href="/finance/expenses" className="btn">← Back to Expenses</Link>}
        />
      </div>
      <div className="card exr-bar no-print">
        <form method="get" id="exr-form" className="exr-fields" aria-label="Report filters">
          <div className="fg"><label className="field-label" htmlFor="exr-branch">Branch</label>
            <select id="exr-branch" name="branchId" className="field" defaultValue={filters.branchId ?? ""}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="exr-category">Expense Category</label>
            <select id="exr-category" name="categoryId" className="field" defaultValue={filters.categoryId ?? ""}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status !== "Active" ? " (inactive)" : ""}</option>)}
            </select></div>
          <div className="fg"><label className="field-label" htmlFor="exr-from">Date</label><input id="exr-from" type="date" name="from" className="field" defaultValue={filters.from} /></div>
          {sp.to && isValidBusinessDate(sp.to) && <input type="hidden" name="to" value={sp.to} />}
          <div className="fg"><label className="field-label" htmlFor="exr-currency">Currency</label>
            <select id="exr-currency" name="currency" className="field" defaultValue={filters.currency ?? ""}>
              <option value="">CDF &amp; USD</option><option value="CDF">CDF</option><option value="USD">USD</option>
            </select></div>
        </form>
        <div className="exr-actions">
          <button type="submit" form="exr-form" className="btn btn-primary"><Icon name="search" className="ico" size={14} />View Report</button>
          {/* Two toolbars, one row of buttons: the PDF gets the figures as the paper shows them, Excel / CSV get plain numbers. */}
          {canExport && <>
            <ExportToolbar filename={filename} title="Expense report" columns={pdf.columns} rows={pdf.rows} formats={["print", "pdf"]} pdfLayout={pdfLayout} />
            <ExportToolbar filename={filename} title="Expense report" columns={exp.columns} rows={exp.rows} formats={["excel", "csv"]} pdfLayout={pdfLayout} />
          </>}
        </div>
      </div>
      <ExpensesReportView sections={sections} from={filters.from} categoryName={categoryName} branchName={branchName} dateLabel={dateLabel} companyName={settings.companyName} />
    </>
  );
}
