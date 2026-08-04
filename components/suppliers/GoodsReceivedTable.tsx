"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { deleteGoodsReceipt, approveGoodsReceipt, unapproveGoodsReceipt } from "@/app/actions";
import { fmt, fmtDate } from "@/lib/format";

export type GoodsReceiptRow = {
  id: string; date: Date; supplierName: string; branchName: string; note: string; createdByName: string;
  status: string; locked: boolean;
  lines: { productName: string; quantity: number }[];
};

function RowActions({ row, canApprove, canEdit, canDelete }: { row: GoodsReceiptRow; canApprove: boolean; canEdit: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveGoodsReceipt(row.id);
      if (res.ok) { toast("Goods receipt approved", `${row.supplierName} → ${row.branchName} · now counts toward warehouse stock`); router.refresh(); }
      else toast("Could not approve", res.error, "err");
    } catch {
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function doUnapprove() {
    setBusy(true);
    try {
      const res = await unapproveGoodsReceipt(row.id);
      if (res.ok) { toast("Goods receipt unapproved", `${row.supplierName} → ${row.branchName}`); router.refresh(); }
      else toast("Could not unapprove", res.error, "err");
    } catch {
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked && canEdit && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>}
      {!row.locked && canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this goods receipt?"
          description={`This removes the record from ${row.supplierName} at ${row.branchName} on ${fmtDate(row.date)}. Stock movement history is kept.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteGoodsReceipt(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Goods receipt deleted", row.supplierName); router.refresh(); }}
        />
      )}
    </div>
  );
}

export default function GoodsReceivedTable({ rows, canApprove, canEdit, canDelete }: { rows: GoodsReceiptRow[]; canApprove: boolean; canEdit: boolean; canDelete: boolean }) {
  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="inventory" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No goods received yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Record a delivery to update branch inventory and track what came from each supplier.</div>
      </div></div>
    );
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr><th>Date</th><th>Supplier</th><th>Branch</th><th>Goods</th><th>Status</th><th>Recorded By</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="num">{fmtDate(r.date)}</td>
              <td className="t-name">{r.supplierName}</td>
              <td className="t-sub">{r.branchName}</td>
              <td className="t-sub">{r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</td>
              <td><span className={`status ${r.status === "approved" ? "locked" : "pending"}`}><i />{r.status === "approved" ? "Approved" : "Pending"}</span></td>
              <td className="t-sub">{r.createdByName}</td>
              <td><RowActions row={r} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
