"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { fmt, fmtDate } from "@/lib/format";
import { approveDeclarerDispatch, unapproveDeclarerDispatch, deleteDeclarerDispatch } from "@/app/actions";
import DeclarerDispatchForm from "./DeclarerDispatchForm";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export type DeclarerDispatchRow = {
  id: string; date: string; reference: string; declarerId: string; declarerName: string; status: string; locked: boolean; notes: string;
  lines: { productId: string; productName: string; quantity: number; unitCost: number; currency: string }[];
};

type Declarer = { id: string; name: string };

function RowActions({ row, declarers, canApprove, canEdit, canDelete }: {
  row: DeclarerDispatchRow; declarers: Declarer[]; canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveDeclarerDispatch(row.id);
      if (res.ok) { toast("Declarer dispatch approved", `${row.declarerName} → now counts toward Central Stock`); router.refresh(); }
      else toast("Could not approve", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally { setBusy(false); }
  }

  async function doUnapprove() {
    setBusy(true);
    try {
      const res = await unapproveDeclarerDispatch(row.id);
      if (res.ok) { toast("Declarer dispatch unapproved", row.declarerName); router.refresh(); }
      else toast("Could not unapprove", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally { setBusy(false); }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {!row.locked && canEdit && (
        <DeclarerDispatchForm
          declarers={declarers}
          dispatch={{ id: row.id, declarerId: row.declarerId, date: row.date, reference: row.reference, notes: row.notes, lines: row.lines }}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked && canEdit && <button className="icon-btn" title="Unapprove to edit/void" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>}
      {!row.locked && canDelete && <button className="icon-btn" title="Void" aria-label="Void" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Void this declarer dispatch?"
          description={`This removes the record and restores ${row.declarerName}'s Declarer Stock — the goods never reached Central Stock.`}
          confirmLabel="Void Dispatch"
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDeclarerDispatch(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Declarer dispatch voided", row.declarerName); router.refresh(); }}
        />
      )}
    </div>
  );
}

export default function DeclarerDispatchTable({ rows, declarers, canApprove, canEdit, canDelete }: {
  rows: DeclarerDispatchRow[]; declarers: Declarer[]; canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
  if (rows.length === 0) {
    return <EmptyState icon="transfer" title="No declarer dispatches yet" description="Move goods from Declarer Stock into Central Stock once they clear customs." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>
          <th>Date</th><th>Reference</th><th>Declarer</th><th>Products</th><th>Destination</th><th>Status</th><th></th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="num">{fmtDate(r.date)}</td>
              <td className="t-sub">{r.reference || "—"}</td>
              <td className="t-name">{r.declarerName}</td>
              <td className="t-sub">{r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</td>
              <td className="t-sub">Central Stock</td>
              <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
              <td><RowActions row={r} declarers={declarers} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
