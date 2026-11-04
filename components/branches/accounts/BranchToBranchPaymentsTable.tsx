"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Pagination from "@/components/shared/Pagination";
import { useSortableRows } from "@/lib/useSortableRows";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useLoadMore } from "@/lib/useLoadMore";
import { approveBranchToBranchPayment, unapproveBranchToBranchPayment, deleteBranchToBranchPayment, getBranchToBranchPage, getBranchToBranchExportData } from "@/app/actions";
import { toast } from "@/lib/toast";
import RecordBranchToBranchPaymentForm from "./RecordBranchToBranchPaymentForm";
import { fmt, fmtDate } from "@/lib/format";
import type { BranchTransferRow } from "@/lib/branchTransfers";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const PAGE_SIZE = 300;
const FILTER_DEFAULTS = { q: "", from: "", to: "", status: "all", branchId: "all" };
type Branch = { id: string; name: string };
const signed = (n: number, digits = 0) => `${n < 0 ? "-" : ""}${fmt(Math.abs(n), digits)}`;

const SORTERS = {
  date: (r: BranchTransferRow) => r.date, reference: (r: BranchTransferRow) => r.referenceNumber || r.number, from: (r: BranchTransferRow) => r.fromBranchName,
  to: (r: BranchTransferRow) => r.toBranchName, cdf: (r: BranchTransferRow) => r.amountCdf, usd: (r: BranchTransferRow) => r.amountUsd, rate: (r: BranchTransferRow) => r.exchangeRate,
  fromAfter: (r: BranchTransferRow) => r.fromAfterCdf, toAfter: (r: BranchTransferRow) => r.toAfterCdf, status: (r: BranchTransferRow) => r.status,
};
type Filters = Parameters<typeof getBranchToBranchPage>[1];

function RowActions({ row, branches, tz, canApprove, canEdit, canDelete }: { row: BranchTransferRow; branches: Branch[]; tz: string; canApprove: boolean; canEdit: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [view, setView] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<{ ok: boolean; error?: string }>, okTitle: string) {
    setBusy(true);
    try {
      const res = await fn();
      if (!res.ok) { toast("Could not update", res.error ?? "Please try again.", "err"); return; }
      toast(okTitle, `${row.fromBranchName} → ${row.toBranchName}`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not update", "Something went wrong. Please try again.", "err");
    } finally { setBusy(false); }
  }
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button className="icon-btn" title="View" aria-label="View" onClick={() => setView(true)}><Icon name="eye" size={15} /></button>
      {/* Editable until approved (2026-11-02): pending + unlocked only, with branches:edit — the server re-checks permission, branch access, status and version. */}
      {row.status === "pending" && !row.locked && canEdit && (
        <RecordBranchToBranchPaymentForm branches={branches} tz={tz} transfer={{ id: row.id, version: row.version, fromBranchId: row.fromBranchId, toBranchId: row.toBranchId, date: row.date, amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate, method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, charges: row.charges, chargesCurrency: row.chargesCurrency }} />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve — moves both balances" aria-label="Approve" disabled={busy} onClick={() => run(() => approveBranchToBranchPayment(row.id), "Transfer approved")}><Icon name="check" size={15} /></button>}
      {row.locked
        ? (canApprove && <button className="icon-btn" title="Unapprove" aria-label="Unapprove" disabled={busy} onClick={() => run(() => unapproveBranchToBranchPayment(row.id), "Transfer unapproved")}><Icon name="unlock" size={15} /></button>)
        : (canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>)}
      {confirmDelete && (
        <ConfirmDeleteModal title="Delete this transfer?" description={`${row.number} (${row.fromBranchName} → ${row.toBranchName}) is still pending, so no balance has moved. This can't be undone.`}
          onClose={() => setConfirmDelete(false)} onConfirm={(password) => deleteBranchToBranchPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Transfer deleted", row.number); router.refresh(); }} />
      )}
      {view && <DetailModal row={row} onClose={() => setView(false)} />}
    </div>
  );
}

// Read-only detail — the same figures the list row carries (derived once, server-side, from the
// ONE transaction), plus a Print link to the document view.
function DetailModal({ row, onClose }: { row: BranchTransferRow; onClose: () => void }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>{row.number}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">From</span><span className="rv">{row.fromBranchName}</span></div>
            <div className="review-line"><span className="rl">To</span><span className="rv">{row.toBranchName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Amount (CDF)</span><span className="rv num">{row.amountCdf > 0 ? `${fmt(row.amountCdf)} CDF` : "—"}</span></div>
            <div className="review-line"><span className="rl">Amount (USD)</span><span className="rv num">{row.amountUsd > 0 ? `$${fmt(row.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">Exchange rate</span><span className="rv num">{row.exchangeRate}</span></div>
            <div className="review-line"><span className="rl">Method</span><span className="rv">{row.method}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.referenceNumber || "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? `Approved${row.approvedByName ? ` by ${row.approvedByName}` : ""}` : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Recorded by</span><span className="rv">{row.createdByName}</span></div>
          </div>
          <div className="field-row" style={{ marginTop: 10 }}>
            <div className="review-block" style={{ background: "var(--crit-soft)" }}>
              <div style={{ fontWeight: 700, color: "var(--crit)", marginBottom: 4 }}>From: {row.fromBranchName}</div>
              <div className="review-line"><span className="rl">Before</span><span className="rv num">{signed(row.fromBeforeCdf)} CDF · ${signed(row.fromBeforeUsd, 2)}</span></div>
              <div className="review-line"><span className="rl">After</span><span className="rv num" style={{ fontWeight: 700 }}>{signed(row.fromAfterCdf)} CDF · ${signed(row.fromAfterUsd, 2)}</span></div>
            </div>
            <div className="review-block" style={{ background: "var(--good-soft)" }}>
              <div style={{ fontWeight: 700, color: "var(--good)", marginBottom: 4 }}>To: {row.toBranchName}</div>
              <div className="review-line"><span className="rl">Before</span><span className="rv num">{signed(row.toBeforeCdf)} CDF · ${signed(row.toBeforeUsd, 2)}</span></div>
              <div className="review-line"><span className="rl">After</span><span className="rv num" style={{ fontWeight: 700 }}>{signed(row.toAfterCdf)} CDF · ${signed(row.toAfterUsd, 2)}</span></div>
            </div>
          </div>
          {row.notes && <div style={{ marginTop: 10, fontSize: 13 }}><b>Notes: </b>{row.notes}</div>}
          {row.status === "pending" && <div style={{ marginTop: 10, fontSize: 12, color: "var(--muted)" }}>Pending — the balances above show what approval will do; nothing has moved yet.</div>}
        </div>
        <div className="modal-foot">
          <a className="btn" href={`/print/branch-transfer/${row.id}`} target="_blank" rel="noreferrer"><Icon name="printer" className="ico" size={15} />Print</a>
          <div className="spacer" /><button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// "Branch to Branch Payment" tab (2026-09-23) — ONE row per BranchToBranchPayment, both derived
// balance effects on the same row. Never merged with Branch Payment or Give Cash rows.
export default function BranchToBranchPaymentsTable({ rows: initialRows, branches, tz, canApprove, canEdit, canDelete, canExport }: {
  rows: BranchTransferRow[]; branches: Branch[]; tz: string; canApprove: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean;
}) {
  const [{ q, from, to, status, branchId }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const serverFilters: Filters | null = q || from || to || status !== "all" || branchId !== "all"
    ? { q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined, branchId: branchId !== "all" ? branchId : undefined } : null;
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<BranchTransferRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: (offset, f) => getBranchToBranchPage(offset, f), filters: serverFilters,
  });
  const filtered = useMemo(() => rows.filter((r) => {
    if (status !== "all" && r.status !== status) return false;
    if (branchId !== "all" && r.fromBranchId !== branchId && r.toBranchId !== branchId) return false;
    if (q && !`${r.number} ${r.fromBranchName} ${r.toBranchName} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, status, branchId, q, from, to]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + r.amountUsd, 0), [sorted]);
  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getBranchToBranchExportData(serverFilters ?? {});
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, from, to, status, branchId]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf, totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  const exportColumns = ["Reference", "Date", "From Branch", "To Branch", "CDF", "USD", "Exchange Rate", "From Balance After (CDF)", "From Balance After (USD)", "To Balance After (CDF)", "To Balance After (USD)", "Method", "Status", "Recorded By"];
  const toExport = (r: BranchTransferRow) => [r.referenceNumber || r.number, fmtDate(r.date), r.fromBranchName, r.toBranchName, r.amountCdf, r.amountUsd, r.exchangeRate, r.fromAfterCdf, r.fromAfterUsd, r.toAfterCdf, r.toAfterUsd, r.method, r.status === "approved" ? "Approved" : "Pending", r.createdByName];
  const fetchAllExportRows = () => getBranchToBranchExportData(serverFilters ?? {}).then((d) => d.rows.map(toExport));

  if (rows.length === 0 && !serverFilters) {
    return <EmptyState icon="transfer" title="No branch-to-branch payments yet" description="Record a transfer of value from one branch account to another." />;
  }
  const active = !!serverFilters;
  return (
    <div className="card">
      <div className="card-head"><div><h3>Branch to Branch Payments</h3><div className="sub">One transfer moves both branch balances once approved — never a Faraj cash movement</div></div></div>
      <div style={{ padding: "0 16px 16px" }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}><label className="field-label">Search</label><SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search reference, branch, method…" /></div>
          <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Start date</label><input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} /></div>
          <div className="fg" style={{ minWidth: 140 }}><label className="field-label">End date</label><input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} /></div>
          <div className="fg" style={{ minWidth: 160 }}><label className="field-label">Branch</label><EntityFilter value={branchId} onChange={(v) => setFilter("branchId", v)} allLabel="All branches" options={branches.map((b) => ({ value: b.id, label: b.name }))} /></div>
          <div className="fg"><label className="field-label">Status</label><EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="All statuses" options={[{ value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }]} /></div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="branch-to-branch-payments" title="Branch to Branch Payments" columns={exportColumns} rows={sorted.map(toExport)} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="transfer" title="No transfers match these filters" action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="table-wrap">
          <table id="branch-to-branch-table">
            <thead><tr>
              {h("Date", "date")}{h("Reference", "reference")}{h("From Branch", "from")}{h("To Branch", "to")}{h("CDF", "cdf", "num")}{h("USD", "usd", "num")}{h("Exchange Rate", "rate", "num")}
              {h("From Balance After", "fromAfter", "num")}{h("To Balance After", "toAfter", "num")}{h("Status", "status")}<th>Actions</th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id} title={r.notes || undefined}>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{r.referenceNumber || r.number}{r.referenceNumber ? <div style={{ fontSize: 11, color: "var(--faint)" }}>{r.number}</div> : null}</td>
                  <td className="t-name">{r.fromBranchName}</td>
                  <td className="t-name">{r.toBranchName}</td>
                  <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} FC` : "0 FC"}</td>
                  <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                  <td className="num">{fmt(r.exchangeRate)}</td>
                  <td className="num" style={{ color: r.fromAfterCdf < 0 ? "var(--crit)" : undefined }}>{signed(r.fromAfterCdf)} FC</td>
                  <td className="num" style={{ color: r.toAfterCdf < 0 ? "var(--crit)" : undefined }}>{signed(r.toAfterCdf)} FC</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "approved" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                  <td><RowActions row={r} branches={branches} tz={tz} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL TRANSFERRED</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : "—"}</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td colSpan={5}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <div style={{ padding: "0 16px 16px" }}><Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} /></div>
    </div>
  );
}
