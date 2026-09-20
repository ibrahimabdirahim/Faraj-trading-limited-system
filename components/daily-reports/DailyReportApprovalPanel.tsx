"use client";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import RowCheckbox from "@/components/shared/RowCheckbox";
import { useRowSelection } from "@/lib/useRowSelection";
import { approveReport } from "@/app/actions";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import ApproveButton from "@/components/daily-reports/ApproveButton";
import ReportRowActions from "@/components/daily-reports/ReportRowActions";
import type { DailyReportRow } from "@/components/daily-reports/DailyReportsTable";
import { fmt, fmtDate, reportNumber } from "@/lib/format";

const getId = (r: DailyReportRow) => r.id;
const RECENT_LIMIT = 5;

// The APPROVAL side of the Daily Reports page — deliberately a separate surface from the
// submission side (the wizard + the reports list), so "submitting" and "approving" are never mixed
// in one button area. Rendered only for a user who already holds "daily-reports: approve"; that is
// presentation only — approveReport itself re-checks the permission and the branch server-side.
// Nothing new happens here: Approve is the existing ApproveButton/approveReport acting on the
// existing DailyReport row, Review is the existing read-only view modal. Daily Reports have
// exactly two states (pending | approved), so there is no Reject to offer.
export default function DailyReportApprovalPanel({ rows }: { rows: DailyReportRow[] }) {
  const router = useRouter();
  const pending = useMemo(() => rows.filter((r) => r.status === "pending"), [rows]);
  // Most recently APPROVED first — rows arrive in report-date order, which says nothing about when
  // they were approved.
  const recent = useMemo(() => rows.filter((r) => r.status === "approved" && r.approvedAtMs).sort((a, b) => (b.approvedAtMs ?? 0) - (a.approvedAtMs ?? 0)).slice(0, RECENT_LIMIT), [rows]);
  const { selectedIds, isSelected, toggle, toggleAll, allSelected, someSelected, clear } = useRowSelection(pending, getId);

  async function approveSelected() {
    const targets = pending.filter((r) => selectedIds.has(r.id));
    if (targets.length === 0) return;
    try {
      const results = await Promise.all(targets.map((r) => approveReport(r.id)));
      const failed = results.filter((res) => !res.ok).length;
      toast(failed === 0 ? "Reports approved" : "Some reports could not be approved", failed === 0 ? `${targets.length} report(s) approved.` : `${targets.length - failed} succeeded, ${failed} failed.`, failed === 0 ? "ok" : "err");
      clear();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    }
  }

  return (
    <aside className="dr-approval" aria-label="Daily report approval">
      <div className="card" style={{ padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <Icon name="checkCircle" size={18} stroke={2} />
          <h3 style={{ margin: 0, fontSize: 15 }}>Daily Reports Awaiting Approval</h3>
          {pending.length > 0 && <span className="tag neutral" style={{ marginLeft: "auto" }}>{pending.length}</span>}
        </div>
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>Review what a branch submitted, then approve it. Approving locks the report.</div>

        {pending.length === 0 ? (
          <div className="notice" style={{ margin: 0 }}><Icon name="info" className="ico" size={18} /><div>Nothing is waiting for approval.</div></div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <RowCheckbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} label="Select all pending reports" />
              <span style={{ fontSize: 12, color: "var(--muted)" }}>{selectedIds.size > 0 ? `${selectedIds.size} selected` : "Select all"}</span>
              <div style={{ flex: 1 }} />
              <button className="mini-btn" disabled={selectedIds.size === 0} onClick={approveSelected}>Approve selected</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {pending.map((r) => (
                <div key={r.id} className="card" style={{ padding: 12, background: "var(--surface-2)" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                    <RowCheckbox checked={isSelected(r.id)} onChange={() => toggle(r.id)} label={`Select ${r.branchName} report`} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--muted)" }}>{reportNumber(r.branchName, r.date)}</div>
                      <div className="t-name">{r.branchName}</div>
                      <div className="t-sub">{fmtDate(r.date)} · Submitted by {r.createdByName}</div>
                      <div className="t-sub num" style={{ marginTop: 2 }}>Cash {fmt(r.cashCdf)} FC{r.cashUsd ? ` + $${fmt(r.cashUsd)}` : ""}{r.expCdf || r.expUsd ? ` · Expenses ${fmt(r.expCdf)} FC${r.expUsd ? ` + $${fmt(r.expUsd)}` : ""}` : ""}</div>
                    </div>
                    <StatusBadge status="pending" tone="pending" label="Pending review" />
                  </div>
                  <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", alignItems: "center", marginTop: 10 }}>
                    <ReportRowActions row={r} canEdit={false} canDelete={false} canExport={false} reviewOnly />
                    <ApproveButton id={r.id} name={r.branchName} receipts={r.receipts} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {recent.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>RECENTLY APPROVED</div>
            {recent.map((r) => (
              <div key={r.id} className="review-line">
                <span className="rl">{r.branchName} · {fmtDate(r.date)}</span>
                <span className="rv" style={{ fontSize: 12 }}>{r.approvedByName ?? "—"} · {r.approvedAtLabel}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
