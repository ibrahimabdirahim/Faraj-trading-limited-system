"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import { approveDeclarationPayment, unapproveDeclarationPayment, deleteDeclarationPayment } from "@/app/actions";
import { fmt, fmtDate, declarationPaymentNumber, fmtDateInput } from "@/lib/format";
import type { SettlementDirection } from "@/lib/currencySettlementMath";
import PayDeclarationForm from "./PayDeclarationForm";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export type DeclarationPaymentRow = {
  id: string; version: number; seq: number; date: Date; amountCdf: number; amountUsd: number;
  settlementDirection: string; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; status: string; locked: boolean; createdByName: string;
};

function describeAmounts(cdf: number, usd: number): string {
  const parts: string[] = [];
  if (cdf > 0) parts.push(`${fmt(cdf)} CDF`);
  if (usd > 0) parts.push(`$${fmt(usd, 2)}`);
  return parts.join(" + ") || "0";
}

function RowActions({ row, declaration, canApprove, canEdit, canDelete, onDeleted }: {
  row: DeclarationPaymentRow; declaration: { id: string; declarationNumber: string; currency: string; outstanding: number };
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
  // Removes this row from DeclarationPaymentsTable's own client-side state directly instead of
  // router.refresh() on delete — see SuppliersTable's own comment for why. Approve/unapprove
  // still refresh (the declaration's own Outstanding figure, rendered by the parent detail page,
  // needs a real server recompute either way).
  onDeleted: (id: string) => void;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveDeclarationPayment(row.id);
      if (!res.ok) { toast("Could not approve", res.error, "err"); return; }
      toast("Payment approved", `${declaration.declarationNumber} · Available Cash updated`); router.refresh();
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
      await unapproveDeclarationPayment(row.id);
      toast("Payment unapproved", `${declaration.declarationNumber} back to pending`); router.refresh();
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
      {!row.locked && canEdit && (
        <PayDeclarationForm
          declaration={declaration}
          payment={{
            id: row.id, version: row.version, date: fmtDateInput(row.date), amountCdf: row.amountCdf, amountUsd: row.amountUsd,
            settlementDirection: row.settlementDirection as SettlementDirection, exchangeRate: row.exchangeRate,
            method: row.method, referenceNumber: row.referenceNumber, notes: row.notes,
          }}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked ? (
        canEdit && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>
      ) : (
        canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this payment?"
          description={`This increases ${declaration.declarationNumber}'s outstanding balance back. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDeclarationPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Payment deleted", declaration.declarationNumber); onDeleted(row.id); }}
        />
      )}
    </div>
  );
}

export default function DeclarationPaymentsTable({ rows: initialRows, declaration, canApprove, canEdit, canDelete }: {
  rows: DeclarationPaymentRow[]; declaration: { id: string; declarationNumber: string; currency: string; outstanding: number };
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
  // Own copy of the row list so a delete can remove just that one row directly instead of
  // forcing a router.refresh() — see SuppliersTable's own comment for the full reasoning. Safe
  // here specifically because deleteDeclarationPayment only ever applies to a still-pending
  // payment (a locked/approved one shows Unapprove instead, never Delete — see RowActions
  // above), and a pending payment never contributed to `declaration.outstanding` in the first
  // place (Outstanding = Total - APPROVED payments only), so removing it locally can never
  // leave that figure stale.
  const [rows, setRows] = useState(initialRows);
  const [syncedFrom, setSyncedFrom] = useState(initialRows);
  if (syncedFrom !== initialRows) {
    setSyncedFrom(initialRows);
    setRows(initialRows);
  }
  function handleDeleted(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No payments recorded" description="Add a Declaration Payment to reduce this declaration's outstanding balance." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>
          <th>Payment #</th><th>Date</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>User</th><th></th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="t-sub">{declarationPaymentNumber(r.seq)}</td>
              <td className="num">{fmtDate(r.date)}</td>
              <td className="num">{describeAmounts(r.amountCdf, r.amountUsd)}</td>
              <td className="t-sub">{r.method}</td>
              <td className="t-sub">{r.referenceNumber || "—"}</td>
              <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
              <td className="t-sub">{r.createdByName}</td>
              <td><RowActions row={r} declaration={declaration} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} onDeleted={handleDeleted} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
