"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader from "@/components/shared/SortableHeader";
import StatusBadge from "@/components/shared/StatusBadge";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useSortableRows } from "@/lib/useSortableRows";
import { deleteBranchPayment, approveBranchPayment, unapproveBranchPayment } from "@/app/actions";
import { fmt, fmtDate, branchPaymentNumber } from "@/lib/format";
import RecordBranchPaymentForm from "./RecordBranchPaymentForm";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };

export type BranchPaymentRow = {
  id: string; seq: number; branchId: string; branchName: string; date: string;
  amountCdf: number; amountUsd: number; method: string; referenceNumber: string; notes: string;
  status: string; locked: boolean; createdByName: string;
};

function RowActions({ row, branches, canEdit, canDelete }: { row: BranchPaymentRow; branches: Branch[]; canEdit: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveBranchPayment(row.id);
      if (!res.ok) { toast("Could not approve", res.error, "err"); return; }
      toast("Payment approved", `${row.branchName} · balance updated`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function doUnapprove() {
    setBusy(true);
    try {
      await unapproveBranchPayment(row.id);
      toast("Payment unapproved", `${row.branchName} back to pending`); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {row.status === "pending" && canEdit && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked ? (
        canEdit && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>
      ) : (
        <>
          {canEdit && (
            <RecordBranchPaymentForm
              branches={branches}
              payment={{ id: row.id, branchId: row.branchId, date: row.date, amountCdf: row.amountCdf, amountUsd: row.amountUsd, method: row.method, referenceNumber: row.referenceNumber, notes: row.notes }}
            />
          )}
          {canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
        </>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this payment?"
          description={`This removes a credit, so ${row.branchName}'s outstanding balance moves back down (more owed). This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteBranchPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Payment deleted", row.branchName); router.refresh(); }}
        />
      )}
    </div>
  );
}

const SORTERS = { date: (r: BranchPaymentRow) => new Date(r.date).getTime(), cdf: (r: BranchPaymentRow) => r.amountCdf, usd: (r: BranchPaymentRow) => r.amountUsd };

export default function BranchPaymentsTable({ rows, branches, canEdit, canDelete, canExport }: {
  rows: BranchPaymentRow[]; branches: Branch[]; canEdit: boolean; canDelete: boolean; canExport?: boolean;
}) {
  const [q, setQ] = useState("");
  const filtered = useMemo(() => rows.filter((r) => !q || `${r.branchName} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(q.toLowerCase())), [rows, q]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<BranchPaymentRow, "date" | "cdf" | "usd">(filtered, SORTERS, { key: "date", dir: "desc" });

  const exportColumns = ["Payment #", "Date", "Branch", "CDF Paid", "USD Paid", "Method", "Reference", "Status", "User"];
  const exportRows = sorted.map((r) => [branchPaymentNumber(r.seq), fmtDate(new Date(r.date)), r.branchName, r.amountCdf, r.amountUsd, r.method, r.referenceNumber || "—", r.status, r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No branch payments yet" description="Record a payment from a branch to reduce its outstanding balance." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search branch, reference, method…" width={260} />
        {canExport && <ExportToolbar filename="branch-payments" title="Branch Payments" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="coins" title="No payments match this search" action={<button className="btn" onClick={() => setQ("")}>Clear search</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Payment #</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Branch</th>
              <SortableHeader label="CDF Paid" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="USD Paid" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Method</th><th>Reference</th><th>Status</th><th>User</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="t-sub">{branchPaymentNumber(r.seq)}</td>
                  <td className="num">{fmtDate(new Date(r.date))}</td>
                  <td className="t-name">{r.branchName}</td>
                  <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                  <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                  <td className="t-sub">{r.method}</td>
                  <td className="t-sub">{r.referenceNumber || "—"}</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                  <td className="t-sub">{r.createdByName}</td>
                  <td><RowActions row={r} branches={branches} canEdit={canEdit} canDelete={canDelete} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
