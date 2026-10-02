import Link from "next/link";
import EmptyState from "@/components/shared/EmptyState";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import SummaryCard from "@/components/shared/SummaryCard";
import { fmt, fmtDate, money, companyExpenseNumber } from "@/lib/format";
import type { CompanyExpenseListRow } from "@/lib/expenses";
import { expenseTypeOf, EXPENSE_TYPE_LABEL, EXPENSE_REPORT_STATUS_LABEL, type ByCurrency, type ExpenseReportFilters, type ExpenseReportSummary } from "@/lib/expensesReport";

const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

// Two currencies, two lines — never one blended figure (no exchange rate is ever applied here).
function Amounts({ v }: { v: ByCurrency }) {
  return (
    <>
      <div className="kpi-val">{fmt(v.cdf)}<span className="unit">CDF</span></div>
      <div className="kpi-second"><b>${fmt(v.usd, 2)}</b><span className="sm">USD · {v.count} record{v.count === 1 ? "" : "s"}</span></div>
    </>
  );
}

// The on-screen report: summary cards + the detailed table, both over the ONE row list the page
// loaded (see lib/expensesReport.ts). Exports post exactly these rows (same filters, same order)
// to the generic /api/export route; Print uses the browser over this same page (the filter card
// is .no-print). Server component — the only client piece is the shared ExportToolbar.
export default function ExpensesReportView({ rows, summary, filters, periodLabel, canExport, tz }: {
  rows: CompanyExpenseListRow[]; summary: ExpenseReportSummary; filters: ExpenseReportFilters; periodLabel: string; canExport: boolean; tz: string;
}) {
  void tz;
  const columns = ["Reference", "Date", "Expense Type", "Category", "Branch", "Description", "Vendor", "Amount", "Currency", "Exchange Rate", "Payment Method", "Status", "Recorded By", "Notes"];
  const exportRows = rows.map((r) => [
    companyExpenseNumber(r.seq), fmtDate(r.date), EXPENSE_TYPE_LABEL[expenseTypeOf(r)], r.categoryName, r.branchName ?? "Head Office", r.description, r.vendorName || "—",
    r.amount, r.currency, r.exchangeRate ?? "—", r.paymentMethod, EXPENSE_REPORT_STATUS_LABEL[r.status] ?? r.status, r.createdByName, r.notes ?? "",
  ]);
  const typeLabel = filters.type === "all" ? "All expenses" : EXPENSE_TYPE_LABEL[filters.type];
  const subtitle = `${typeLabel} · ${periodLabel}${filters.currency ? ` · ${filters.currency} only` : ""}${filters.status ? ` · ${EXPENSE_REPORT_STATUS_LABEL[filters.status]}` : ""} · Recorded: ${fmt(summary.recorded.cdf)} CDF / $${fmt(summary.recorded.usd, 2)} USD`;
  const showSettlement = filters.type !== "general", showGeneral = filters.type !== "settlement";
  return (
    <>
      <div className="grid mini-stats exr-summary">
        {showSettlement && (
          <SummaryCard icon={<Icon name="branch" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total Expense Settlement" compact={false}>
            <Amounts v={summary.settlementApproved} /><div className="exr-card-note">Approved only · increases the branch&apos;s outstanding balance, no cash effect</div>
          </SummaryCard>
        )}
        {showGeneral && (
          <SummaryCard icon={<Icon name="finance" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Total General Expense" compact={false}>
            <Amounts v={summary.generalApproved} /><div className="exr-card-note">Approved only · deducted from Available Cash, shown in Cash Flow</div>
          </SummaryCard>
        )}
        <SummaryCard icon={<Icon name="chart" size={15} />} iconBg="color-mix(in srgb,#7c5cff 14%,transparent)" iconColor="#7c5cff" label="Total Recorded Expenses" compact={false}>
          <Amounts v={summary.recorded} /><div className="exr-card-note">Every matching record, any status · informational, not a cash figure</div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Total CDF Amount" compact={false}>
          <div className="kpi-val">{fmt(summary.recorded.cdf)}<span className="unit">FC</span></div>
          <div className="kpi-second"><span className="sm">{summary.recordedCdfCount} record{summary.recordedCdfCount === 1 ? "" : "s"} · any status</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--info-soft,var(--brand-soft))" iconColor="var(--info,var(--brand))" label="Total USD Amount" compact={false}>
          <div className="kpi-val">${fmt(summary.recorded.usd, 2)}<span className="unit">USD</span></div>
          <div className="kpi-second"><span className="sm">{summary.recordedUsdCount} record{summary.recordedUsdCount === 1 ? "" : "s"} · any status</span></div>
        </SummaryCard>
      </div>
      <div className="notice exr-note"><Icon name="info" className="ico" size={16} />
        <div>Recorded totals are sums of the listed records. Only an <b>approved General Expense</b> is a company cash outflow (Available Cash / Cash Flow); an <b>approved Expense Settlement</b> changes the branch&apos;s outstanding balance and never company cash. Pending, rejected and cancelled records change nothing. CDF and USD are reported separately — no exchange rate is applied.</div>
      </div>
      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
          <div><h3>Expenses List</h3><div className="sub">Detailed list of expense settlement and general expense records · {rows.length} record{rows.length === 1 ? "" : "s"}</div></div>
          {canExport && rows.length > 0 && <div style={{ marginLeft: "auto" }}><ExportToolbar filename={`expenses-report-${filters.from}-${filters.to}`} title="Expenses Report" columns={columns} rows={exportRows} pdfLayout={{ subtitle, orientation: "landscape" }} /></div>}
        </div>
        {rows.length === 0 ? (
          <EmptyState icon="search" title="No expenses match these filters" description="Widen the date range or clear a filter, then generate the report again." />
        ) : (
          <div className="table-wrap">
            <table className="exr-table">
              <thead><tr><th>Reference</th><th>Date</th><th>Expense Type</th><th>Category</th><th>Branch</th><th>Description</th><th className="num">Amount</th><th>Currency</th><th>Status</th><th>Recorded By</th><th className="no-print"></th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const type = expenseTypeOf(r);
                  return (
                    <tr key={r.id}>
                      <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{companyExpenseNumber(r.seq)}</td>
                      <td className="num">{fmtDate(r.date)}</td>
                      <td><span className={`exr-type exr-type-${type}`}>{EXPENSE_TYPE_LABEL[type]}</span></td>
                      <td className="t-sub">{r.categoryName}</td>
                      <td className="t-sub">{r.branchName ?? "Head Office"}</td>
                      <td className="t-sub">{r.description}{r.vendorName && <div className="t-sub">{r.vendorName}</div>}</td>
                      <td className="num" style={{ fontWeight: 600 }}>{money(r.amount, r.currency === "USD" ? "USD" : "CDF")}</td>
                      <td className="t-sub">{r.currency}</td>
                      <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={EXPENSE_REPORT_STATUS_LABEL[r.status] ?? r.status} /></td>
                      <td className="t-sub">{r.createdByName}</td>
                      <td className="no-print"><Link href={`/finance/expenses/${r.id}`} className="icon-btn" title="View expense" aria-label={`View ${companyExpenseNumber(r.seq)}`}><Icon name="eye" size={15} /></Link></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="report-totals-row">
                  <td colSpan={6}>TOTAL RECORDED ({periodLabel})</td>
                  <td className="num">{summary.recorded.cdf > 0 && <div>{money(summary.recorded.cdf, "CDF")}</div>}{summary.recorded.usd > 0 && <div>{money(summary.recorded.usd, "USD")}</div>}{summary.recorded.cdf === 0 && summary.recorded.usd === 0 && "—"}</td>
                  <td colSpan={4} className="t-sub">Per currency · any status · not a cash or balance figure</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
