"use client";
import { useEffect } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import ReportRowActions from "@/components/daily-reports/ReportRowActions";
import NewReportButton from "@/components/daily-reports/NewReportButton";
import type { DailyReportRow } from "@/components/daily-reports/DailyReportsTable";
import { fmt, fmtDate } from "@/lib/format";
import { openReportWizard } from "@/lib/toast";

export type BranchDailyReportRow = DailyReportRow & { number: string; submittedAt: string };
type StatusFilter = "" | "pending" | "approved";

// The existing Daily Report statuses: pending (shown as "Submitted") and approved — there is no
// draft/cancelled state in the Daily Report model, so the chips are All / Submitted / Approved.
const CHIPS: { value: StatusFilter; label: string }[] = [{ value: "", label: "All" }, { value: "pending", label: "Submitted" }, { value: "approved", label: "Approved" }];

// Reference · Date · Status · Cash Collected · Expenses (reporting-only) · Submitted At · Actions.
// Row actions are the existing ReportRowActions — the same View / Edit / Delete / Print the Daily
// Reports page uses. NEVER an Approve control, and never the Unlock (= un-approve) control on an
// approved row (2026-09-23 "Branch Manager cannot approve"): `canEdit` is passed as
// `canEdit && !r.locked`, which is exactly the Edit button on a pending report and nothing on an
// approved one. The server rejects the role in approveReport/unlockReport anyway.
// Desktop: table; ≤640px: the same rows as cards (see .bm-report-cards).
export default function BranchDailyReportsTable({ rows, status, canEdit, canDelete, canExport, canCreate, branchId }: { rows: BranchDailyReportRow[]; status: StatusFilter; canEdit: boolean; canDelete: boolean; canExport: boolean; canCreate: boolean; branchId: string }) {
  const params = useSearchParams();
  const wantNew = params.get("new") === "1";
  // "Create Daily Report" quick action (dashboard) lands here with ?new=1 and opens the existing
  // wizard, pre-selected to this branch — only when the user may create.
  useEffect(() => { if (wantNew && canCreate) openReportWizard(branchId); }, [wantNew, canCreate, branchId]);
  const chips = (
    <nav className="bm-chips" aria-label="Report status">
      {CHIPS.map((c) => <Link key={c.value} href={c.value ? `/branch-manager/daily-reports?status=${c.value}` : "/branch-manager/daily-reports"} className={`bm-chip ${status === c.value ? "active" : ""}`}>{c.label}</Link>)}
    </nav>
  );
  if (rows.length === 0) {
    return (
      <div className="bm-page">
        {chips}
        <EmptyState icon="report" title="No daily reports yet" description={status ? "No reports with this status." : "Reports you submit for your branch will appear here."} action={canCreate ? <NewReportButton branchId={branchId} /> : undefined} />
      </div>
    );
  }
  return (
    <div className="bm-page">
      {chips}
      <div className="bm-report-cards">
        {rows.map((r) => (
          <div key={r.id} className="card bm-report-card">
            <div className="bm-report-card-head">
              <span className="bm-act-ico tone-info"><Icon name="report" size={16} /></span>
              <div style={{ minWidth: 0, flex: 1 }}><div style={{ fontFamily: "var(--mono)", fontWeight: 700 }}>{r.number}</div><div className="bm-muted">{fmtDate(r.date)}</div></div>
              <StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending approval"} />
            </div>
            <div className="bm-report-card-grid">
              <div><div className="bm-kpi-label">Cash Collected</div><div className="num" style={{ fontWeight: 700 }}>{fmt(r.cashCdf)} CDF</div>{r.cashUsd ? <div className="bm-muted num">${fmt(r.cashUsd, 2)}</div> : null}</div>
              <div><div className="bm-kpi-label">Expenses</div><div className="num" style={{ fontWeight: 700 }}>{fmt(r.expCdf)} CDF</div>{r.expUsd ? <div className="bm-muted num">${fmt(r.expUsd, 2)}</div> : null}</div>
            </div>
            <div className="bm-report-card-foot"><span className="bm-muted">Submitted {r.submittedAt} · {r.createdByName}</span><ReportRowActions row={r} canEdit={canEdit && !r.locked} canDelete={canDelete} canExport={canExport} /></div>
          </div>
        ))}
      </div>
      <div className="card bm-desktop-only" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Reference</th><th>Date</th><th>Status</th><th className="num">Cash Collected</th><th className="num">Expenses</th><th>Submitted At</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ fontFamily: "var(--mono)", fontWeight: 600 }}>{r.number}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending approval"} /></td>
                  <td className="num">{fmt(r.cashCdf)} CDF{r.cashUsd ? <div className="t-sub">${fmt(r.cashUsd, 2)}</div> : null}</td>
                  <td className="num">{fmt(r.expCdf)} CDF{r.expUsd ? <div className="t-sub">${fmt(r.expUsd, 2)}</div> : null}</td>
                  <td>{r.submittedAt}<div className="t-sub">{r.createdByName}</div></td>
                  <td style={{ textAlign: "right" }}><ReportRowActions row={r} canEdit={canEdit && !r.locked} canDelete={canDelete} canExport={canExport} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
