"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { deleteSupplierPayment, approveSupplierPayment, unapproveSupplierPayment, getSupplierPaymentsPage } from "@/app/actions";
import { fmt, fmtDate, paymentNumber } from "@/lib/format";
import PaySupplierForm from "./PaySupplierForm";

export type PaymentRow = {
  id: string; seq: number; supplierId: string; supplierName: string; date: Date; amountUsd: number; amountCdf: number;
  method: string; referenceNumber: string; notes: string; createdByName: string; status: string; locked: boolean;
  branchId: string | null; branchName: string | null;
};

function RowActions({ row, suppliers, branches, canApprove, canEdit, canDelete }: {
  row: PaymentRow; suppliers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      await approveSupplierPayment(row.id);
      toast("Payment approved", `${row.supplierName} · Available Cash updated`); router.refresh();
    } catch {
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function doUnapprove() {
    setBusy(true);
    try {
      await unapproveSupplierPayment(row.id);
      toast("Payment unapproved", `${row.supplierName} back to pending`); router.refresh();
    } catch {
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked ? (
        canEdit && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>
      ) : (
        <>
          {canEdit && (
            <PaySupplierForm
              suppliers={suppliers} branches={branches}
              payment={{
                id: row.id, supplierId: row.supplierId, date: row.date.toISOString().slice(0, 10),
                amountUsd: row.amountUsd, amountCdf: row.amountCdf, method: row.method,
                referenceNumber: row.referenceNumber, notes: row.notes, branchId: row.branchId,
              }}
            />
          )}
          {canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
        </>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this payment?"
          description={`This increases ${row.supplierName}'s outstanding balance back and restores Available Cash by the same amount. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteSupplierPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Payment deleted", row.supplierName); router.refresh(); }}
        />
      )}
    </div>
  );
}

const PAGE_SIZE = 300;

export default function PaymentsTable({ rows: initialRows, suppliers, branches, canApprove, canEdit, canDelete }: {
  rows: PaymentRow[]; suppliers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
  const [rows, setRows] = useState(initialRows);
  const [hasMore, setHasMore] = useState(initialRows.length >= PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const page = await getSupplierPaymentsPage(rows.length);
      setRows((p) => [...p, ...page.items]);
      setHasMore(page.hasMore);
    } catch {
      toast("Could not load more", "Something went wrong. Please try again.", "err");
    } finally {
      setLoadingMore(false);
    }
  }

  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="coins" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No payments yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Pay a supplier to reduce their outstanding balance and update Available Cash.</div>
      </div></div>
    );
  }
  return (
    <>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Payment #</th><th>Date</th><th>Supplier</th><th>USD Paid</th><th>CDF Paid</th><th>Method</th><th>Reference</th><th>Branch</th><th>Status</th><th>User</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="t-sub">{paymentNumber(r.seq)}</td>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="t-name">{r.supplierName}</td>
                <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                <td className="t-sub">{r.method}</td>
                <td className="t-sub">{r.referenceNumber || "—"}</td>
                <td className="t-sub">{r.branchName || "—"}</td>
                <td><span className={`status ${r.status === "approved" ? "locked" : "pending"}`}><i />{r.status === "approved" ? "Approved" : "Pending"}</span></td>
                <td className="t-sub">{r.createdByName}</td>
                <td><RowActions row={r} suppliers={suppliers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasMore && (
        <div style={{ textAlign: "center", marginTop: 14 }}>
          <button className="btn" disabled={loadingMore} onClick={loadMore}>{loadingMore ? "Loading…" : "Load more"}</button>
        </div>
      )}
    </>
  );
}
