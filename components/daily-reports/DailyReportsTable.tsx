"use client";
import Link from "next/link";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import PageHeader from "@/components/shared/PageHeader";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import SortableHeader from "@/components/shared/SortableHeader";
import RowCheckbox from "@/components/shared/RowCheckbox";
import BulkActionsBar from "@/components/shared/BulkActionsBar";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Pagination from "@/components/shared/Pagination";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { useRowSelection } from "@/lib/useRowSelection";
import { useLoadMore } from "@/lib/useLoadMore";
import { approveReport, getDailyReportsPage, getDailyReportsExportData } from "@/app/actions";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import NewReportButton from "@/components/daily-reports/NewReportButton";
import ApproveButton from "@/components/daily-reports/ApproveButton";
import ReportRowActions from "@/components/daily-reports/ReportRowActions";
import { fmt, fmtDate, reportNumber } from "@/lib/format";

export type DailyReportRow = {
  id: string;
  version: number;
  date: string;
  branchId: string;
  branchName: string;
  branchManager: string;
  cashCdf: number;
  cashUsd: number;
  expCdf: number;
  expUsd: number;
  // "WhatsApp" (the schema default — every manually-typed report, regardless of how the branch
  // actually phoned it in) vs "Branch Payment" (auto-created/rolled-into from one or more
  // approved-or-pending Branch Payments — see lib/branchDailyLink.ts). Rendered as a subtle badge
  // only for the latter; a normal report shows nothing extra.
  source: string;
  linkedPaymentCount: number;
  status: "approved" | "pending";
  locked: boolean;
  createdByName: string;
  note: string;
  expenses: { id: string; description: string; amount: number; currency: string }[];
  receipts: { id: string; productName: string; unit: string; quantity: number; supplier: string; note: string }[];
};

const FILTER_DEFAULTS = { q: "", from: "", to: "", branchId: "all", status: "all" };
// Module-level, not inline — useSortableRows/useRowSelection depend on these staying stable
// across renders (see their own comments for why). r.date is a "YYYY-MM-DD" string — sorted/
// compared as a STRING (lexicographic order on zero-padded ISO dates is chronological order),
// never via a Date object (see lib/format.ts's fmtDate comment for why that shifts by a day for
// some browser timezones).
const SORTERS = {
  date: (r: DailyReportRow) => r.date,
  cashCdf: (r: DailyReportRow) => r.cashCdf,
  cashUsd: (r: DailyReportRow) => r.cashUsd,
  expenses: (r: DailyReportRow) => r.expCdf,
  profit: (r: DailyReportRow) => r.cashCdf - r.expCdf,
};
const getId = (r: DailyReportRow) => r.id;
const PAGE_SIZE = 300;

// getDailyReportsPage's items are structurally identical to DailyReportRow (same
// mapDailyReportRow the initial server-rendered page.tsx query also uses) but come back as a
// plain inferred shape from the server action, not the client-only DailyReportRow type itself —
// same cast convention BranchPaymentsTable/BranchDispatchesTable already use for their own
// paginated fetchers.
async function fetchDailyReportsPage(offset: number): Promise<{ items: DailyReportRow[]; hasMore: boolean }> {
  const page = await getDailyReportsPage(offset);
  return { items: page.items as DailyReportRow[], hasMore: page.hasMore };
}

export default function DailyReportsTable({
  rows: initialRows, branches, canCreate, canEdit, canDelete, canExport, canApprove, missing, pendingToday, trashedCount,
}: {
  rows: DailyReportRow[];
  branches: { id: string; name: string; manager: string }[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
  canApprove: boolean;
  missing: number;
  pendingToday: number;
  trashedCount: number;
}) {
  const router = useRouter();
  const [{ q, from, to, branchId, status }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<DailyReportRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: fetchDailyReportsPage,
  });

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.branchName} ${r.branchManager} ${r.createdByName}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (branchId !== "all" && r.branchId !== branchId) return false;
    if (status !== "all" && r.status !== status) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, branchId, status, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<DailyReportRow, "date" | "cashCdf" | "cashUsd" | "expenses" | "profit">(filtered, SORTERS, { key: "date", dir: "desc" });

  const { selectedIds, isSelected, toggle, toggleAll, allSelected, someSelected, clear } = useRowSelection(sorted, getId);

  async function bulkApprove() {
    const targets = sorted.filter((r) => selectedIds.has(r.id) && r.status === "pending");
    if (targets.length === 0) { toast("Nothing to approve", "None of the selected reports are pending."); return; }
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

  const active = !!(q || from || to || branchId !== "all" || status !== "all");

  const exportColumns = ["Report #", "Date", "Branch", "Manager", "Cash CDF", "Cash USD", "Expenses CDF", "Expenses USD", "Profit CDF", "Status", "Created By"];
  const exportRows = sorted.map((r) => [
    reportNumber(r.branchName, r.date), fmtDate(r.date), r.branchName, r.branchManager,
    r.cashCdf, r.cashUsd, r.expCdf, r.expUsd, r.cashCdf - r.expCdf, r.status, r.createdByName,
  ]);
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching the Supplier/Branch tables' own established pattern.
  const fetchAllExportRows = () => getDailyReportsExportData({
    q: q || undefined, branchId: branchId !== "all" ? branchId : undefined, status: status !== "all" ? status : undefined,
    from: from || undefined, to: to || undefined,
  }).then((data) => data.rows);

  return (
    <>
      <PageHeader
        title="Daily Reports"
        subtitle="Every evening's branch report — transcribed from WhatsApp into the system"
        actions={<>
          <Link href="/reports-daily/trash" className="btn"><Icon name="trash" className="ico" size={15} />Trash{trashedCount > 0 ? ` (${trashedCount})` : ""}</Link>
          {canExport && <Link href="/reports" className="btn"><Icon name="download" className="ico" size={15} />Full Reports</Link>}
          {canCreate && <NewReportButton />}
        </>}
      />

      {(missing > 0 || pendingToday > 0) && (
        <div className="notice"><Icon name="info" className="ico" size={18} />
          <div>{pendingToday > 0 && <><b>{pendingToday} report(s) awaiting approval today.</b> </>}{missing > 0 && <>{missing} branch(es) have not reported today.</>}</div></div>
      )}

      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Branch, manager, creator…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Start date</label>
            <input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">End date</label>
            <input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 160 }}>
            <label className="field-label">Branch</label>
            <EntityFilter value={branchId} onChange={(v) => setFilter("branchId", v)} allLabel="All branches" options={branches.map((b) => ({ value: b.id, label: b.name }))} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "approved", label: "Approved" }, { value: "pending", label: "Pending" }]} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && sorted.length > 0 && <ExportToolbar filename="daily-reports" title="Daily Reports" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>

      <BulkActionsBar count={selectedIds.size} onClear={clear}>
        {canApprove && <button className="btn btn-primary" onClick={bulkApprove}>Approve selected</button>}
      </BulkActionsBar>

      {sorted.length === 0 ? (
        <EmptyState
          icon="report"
          title={rows.length === 0 ? "No reports yet" : "No reports match these filters"}
          description={rows.length === 0 ? "As branches send their evening WhatsApp reports, enter them here. Each one updates the dashboard, inventory and branch scores automatically." : "Try widening the date range or clearing a filter."}
          action={rows.length === 0 ? (canCreate && <NewReportButton label="Enter first report" />) : <button className="btn" onClick={resetFilters}>Reset filters</button>}
        />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th style={{ width: 32 }}><RowCheckbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} label="Select all" /></th>
              <th>Report #</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Branch</th>
              <SortableHeader label="Cash CDF" sortKey="cashCdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="Cash USD" sortKey="cashUsd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="Expenses" sortKey="expenses" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="Profit" sortKey="profit" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Status</th><th>Created By</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const profit = r.cashCdf - r.expCdf;
                return (
                  <tr key={r.id}>
                    <td><RowCheckbox checked={isSelected(r.id)} onChange={() => toggle(r.id)} label={`Select ${r.branchName} report`} /></td>
                    <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{reportNumber(r.branchName, r.date)}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td>
                      <div className="t-name">{r.branchName}</div>
                      <div className="t-sub">
                        {r.branchManager}
                        {r.source === "Branch Payment" && (
                          <span className="tag neutral" style={{ marginLeft: 6, verticalAlign: "middle" }} title={`Derived from ${r.linkedPaymentCount} branch payment${r.linkedPaymentCount === 1 ? "" : "s"}`}>
                            Via Branch Payment
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="num">{fmt(r.cashCdf)}</td>
                    <td className="num">{r.cashUsd ? "$" + fmt(r.cashUsd) : "—"}</td>
                    <td className="num">{r.expCdf ? fmt(r.expCdf) + " FC" : "—"}{r.expUsd ? " + $" + fmt(r.expUsd) : ""}</td>
                    <td className="num" style={{ color: profit < 0 ? "var(--crit)" : undefined }}>{fmt(profit)} FC</td>
                    <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved · Locked" : "Pending review"} /></td>
                    <td className="t-sub">{r.createdByName}</td>
                    <td>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end", alignItems: "center" }}>
                        {r.status === "pending" && canApprove && <ApproveButton id={r.id} name={r.branchName} receipts={r.receipts} />}
                        <ReportRowActions row={r} canEdit={canEdit} canDelete={canDelete} canExport={canExport} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
