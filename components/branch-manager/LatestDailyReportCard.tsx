import Link from "next/link";
import NewReportButton from "@/components/daily-reports/NewReportButton";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import { fmt, fmtDate } from "@/lib/format";
import type { Section, BranchManagerLatestReport } from "@/lib/branchManagerDashboard";
import { WidgetError } from "./WidgetErrorBoundary";

// The branch's actual latest DailyReport row. Cash is the report's own cashCdf/cashUsd (the linked
// Branch Payment's amounts); Expenses are its reporting-only BranchExpense lines — shown, never
// subtracted from anything.
// Edit is offered only when the existing Daily Report rules allow it: daily-reports:edit AND the
// report is not approved/locked (updateDailyReport rejects a locked report server-side anyway).
export default function LatestDailyReportCard({ latestReport, canCreate, canEdit, branchId }: { latestReport: Section<BranchManagerLatestReport>; canCreate: boolean; canEdit: boolean; branchId?: string }) {
  return (
    <div className="card bm-panel">
      <div className="bm-panel-head"><h3>Latest Daily Report</h3>{canCreate && <NewReportButton label="Create New Report" branchId={branchId} />}</div>
      {!latestReport.ok ? <WidgetError /> : !latestReport.data ? (
        <div className="bm-empty">No daily report submitted yet{canCreate ? <> · <Link href="/branch-manager/daily-reports">Create Daily Report →</Link></> : null}</div>
      ) : (
        <>
          <div className="bm-report-head">
            <span className="bm-act-ico tone-info"><Icon name="report" size={18} /></span>
            <div><div style={{ fontWeight: 700, fontFamily: "var(--mono)" }}>{latestReport.data.number}</div><div className="bm-muted">{fmtDate(latestReport.data.date)}</div></div>
            <div style={{ marginLeft: "auto" }}><StatusBadge status={latestReport.data.status} tone={latestReport.data.status === "approved" ? "approved" : "pending"} label={latestReport.data.status === "approved" ? "Approved" : "Submitted"} /></div>
          </div>
          <div className="bm-report-grid">
            <div><div className="bm-kpi-label">Cash Collected</div><div className="num" style={{ fontWeight: 700 }}>{fmt(latestReport.data.cashCdf)} CDF</div><div className="bm-muted num">${fmt(latestReport.data.cashUsd, 2)} USD</div></div>
            <div><div className="bm-kpi-label">Expenses <span className="bm-muted">(reporting only)</span></div><div className="num" style={{ fontWeight: 700 }}>{fmt(latestReport.data.expensesCdf)} CDF</div><div className="bm-muted num">${fmt(latestReport.data.expensesUsd, 2)} USD</div></div>
            <div><div className="bm-kpi-label">Submitted At</div><div style={{ fontWeight: 700 }}>{latestReport.data.submittedAt}</div><div className="bm-muted">{latestReport.data.submittedBy}</div></div>
          </div>
          <div className="bm-report-actions">
            <Link href="/branch-manager/daily-reports" className="btn"><Icon name="eye" className="ico" size={14} />View Report</Link>
            {canEdit && !latestReport.data.locked && latestReport.data.status !== "approved" && <Link href="/branch-manager/daily-reports" className="btn"><Icon name="edit" className="ico" size={14} />Edit Report</Link>}
          </div>
        </>
      )}
    </div>
  );
}
