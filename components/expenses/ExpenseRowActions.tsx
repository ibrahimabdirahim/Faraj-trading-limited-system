"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { submitCompanyExpense, approveCompanyExpense, rejectCompanyExpense, unapproveCompanyExpense, cancelCompanyExpense, deleteCompanyExpense } from "@/app/actions";
import { companyExpenseNumber } from "@/lib/format";
import NewExpenseForm from "./NewExpenseForm";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

export type ExpenseRow = {
  id: string; seq: number; description: string; status: string;
};

function ReasonModal({ title, description, confirmLabel, onConfirm, onClose, onSuccess }: {
  title: string; description: string; confirmLabel: string;
  onConfirm: (reason: string) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void; onSuccess: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    try {
      const res = await onConfirm(reason);
      if (res.ok) onSuccess();
      else setError(res.error ?? "Something went wrong.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-head"><Icon name="x" size={20} stroke={2} /><h3>{title}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 13 }}>{description}</p>
          <label className="field-label">Reason (optional)</label>
          <textarea className="field" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose} disabled={busy}>Back</button>
          <div className="spacer" />
          <button className="btn btn-primary" style={{ background: "var(--crit)", borderColor: "var(--crit)" }} disabled={busy} onClick={confirm}>{busy ? "Working…" : confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export default function ExpenseRowActions({
  row, categories, branches, canEdit, canApprove, canDelete,
}: {
  row: ExpenseRow; categories: Category[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  async function doSubmit() {
    setBusy(true);
    try {
      const res = await submitCompanyExpense(row.id);
      if (res.ok) { toast("Expense submitted", "Awaiting approval"); router.refresh(); }
      else toast("Could not submit", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not submit", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveCompanyExpense(row.id);
      if (res.ok) { toast("Expense approved", "Available Cash updated"); router.refresh(); }
      else toast("Could not approve", res.error, "err");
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
      const res = await unapproveCompanyExpense(row.id);
      if (res.ok) { toast("Expense unapproved", "Amount restored to Available Cash"); router.refresh(); }
      else toast("Could not unapprove", res.error, "err");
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
      <Link href={`/finance/expenses/${row.id}`} className="icon-btn" title="View" aria-label="View"><Icon name="eye" size={15} /></Link>
      {["draft", "rejected"].includes(row.status) && canEdit && (
        <NewExpenseForm
          categories={categories} branches={branches} expenseId={row.id}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {row.status === "draft" && canEdit && <button className="icon-btn" title="Submit for approval" aria-label="Submit" disabled={busy} onClick={doSubmit}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Reject" aria-label="Reject" onClick={() => setShowReject(true)}><Icon name="x" size={15} /></button>}
      {row.status === "approved" && canEdit && <button className="icon-btn" title="Unapprove" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>}
      {["draft", "submitted"].includes(row.status) && canEdit && <button className="icon-btn" title="Cancel" aria-label="Cancel" onClick={() => setShowCancel(true)}><Icon name="trash" size={15} /></button>}
      {["draft", "rejected", "cancelled"].includes(row.status) && canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}

      {showReject && (
        <ReasonModal
          title={`Reject ${companyExpenseNumber(row.seq)}?`}
          description={`"${row.description}" will be marked rejected and can be corrected and resubmitted.`}
          confirmLabel="Reject expense"
          onConfirm={(reason) => rejectCompanyExpense(row.id, reason)}
          onClose={() => setShowReject(false)}
          onSuccess={() => { setShowReject(false); toast("Expense rejected", companyExpenseNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showCancel && (
        <ReasonModal
          title={`Cancel ${companyExpenseNumber(row.seq)}?`}
          description={`"${row.description}" will be marked cancelled. This can't be undone.`}
          confirmLabel="Cancel expense"
          onConfirm={(reason) => cancelCompanyExpense(row.id, reason)}
          onClose={() => setShowCancel(false)}
          onSuccess={() => { setShowCancel(false); toast("Expense cancelled", companyExpenseNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete ${companyExpenseNumber(row.seq)}?`}
          description={`This permanently removes "${row.description}".`}
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteCompanyExpense(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Expense deleted", companyExpenseNumber(row.seq)); router.refresh(); }}
        />
      )}
    </div>
  );
}
