"use client";
import { useEffect, useRef, useState } from "react";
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
  // True for a branch expense (approval changes its branch's balance, never Available Cash).
  affectsBranchBalance?: boolean;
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
  row, categories, branches, canEdit, canApprove, canDelete, tz,
}: {
  row: ExpenseRow; categories: Category[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; tz: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Same outside-click-to-close pattern as Topbar.tsx's notification/search menus — one
  // established convention, not a new one invented for this table.
  useEffect(() => {
    if (!menuOpen) return;
    function onClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [menuOpen]);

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
      if (res.ok) { toast("Expense approved", row.affectsBranchBalance ? "Branch outstanding balance updated" : "Available Cash updated"); router.refresh(); }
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
      if (res.ok) { toast("Expense unapproved", row.affectsBranchBalance ? "Removed from the branch outstanding balance" : "Amount restored to Available Cash"); router.refresh(); }
      else toast("Could not unapprove", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  // Same condition set as before, just organized into "always visible" (View) vs. "behind the
  // More menu" — no permission or status gate changed, only where each button renders.
  const canShowEdit = ["draft", "rejected"].includes(row.status) && canEdit;
  const canShowSubmit = row.status === "draft" && canEdit;
  const canShowApprove = row.status === "submitted" && canApprove;
  const canShowReject = row.status === "submitted" && canApprove;
  const canShowUnapprove = row.status === "approved" && canEdit;
  const canShowCancel = ["draft", "submitted"].includes(row.status) && canEdit;
  const canShowDelete = ["draft", "rejected", "cancelled", "approved"].includes(row.status) && canDelete;
  const hasMoreActions = canShowEdit || canShowSubmit || canShowApprove || canShowReject || canShowUnapprove || canShowCancel || canShowDelete;

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <Link href={`/finance/expenses/${row.id}`} className="icon-btn" title="View" aria-label="View"><Icon name="eye" size={15} /></Link>
      {hasMoreActions && (
        <div ref={menuRef} style={{ position: "relative" }}>
          <button className="icon-btn" title="More" aria-label="More actions" onClick={() => setMenuOpen((v) => !v)}><Icon name="more" size={15} /></button>
          {menuOpen && (
            <div className="search-results" style={{ top: "calc(100% + 4px)", right: 0, left: "auto", width: 190, padding: 4 }}>
              {/* Edit's own modal is rendered OUTSIDE this dropdown (below, alongside
                  Reject/Cancel/Delete's modals) — controlled via showEdit rather than
                  NewExpenseForm's own `trigger`-click-opens pattern. Rendering NewExpenseForm
                  (and the "open" state that lives inside it) as a CHILD of this dropdown meant
                  closing the menu — which must happen the instant an item inside it is clicked —
                  unmounted the form before its own `setOpen(true)` from the same click ever
                  committed: both state updates land in the same React batch, so the parent's
                  `menuOpen: false` (removing this whole subtree) always won over the child's own
                  `open: true`, and the modal never appeared. Lifting the boolean up here (like
                  showReject/showCancel/showDelete already do) fixes that, since this component
                  itself never unmounts when the menu closes. */}
              {canShowEdit && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }} onClick={() => { setMenuOpen(false); setShowEdit(true); }}><Icon name="edit" size={14} />Edit</button>}
              {canShowSubmit && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }} disabled={busy} onClick={() => { setMenuOpen(false); doSubmit(); }}><Icon name="check" size={14} />Submit for approval</button>}
              {canShowApprove && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }} disabled={busy} onClick={() => { setMenuOpen(false); doApprove(); }}><Icon name="check" size={14} />Approve</button>}
              {canShowReject && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }} onClick={() => { setMenuOpen(false); setShowReject(true); }}><Icon name="x" size={14} />Reject</button>}
              {canShowUnapprove && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }} disabled={busy} onClick={() => { setMenuOpen(false); doUnapprove(); }}><Icon name="unlock" size={14} />Unapprove</button>}
              {canShowCancel && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }} onClick={() => { setMenuOpen(false); setShowCancel(true); }}><Icon name="trash" size={14} />Cancel</button>}
              {canShowDelete && <button className="search-result-item" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--crit)" }} onClick={() => { setMenuOpen(false); setShowDelete(true); }}><Icon name="trash" size={14} />Delete</button>}
            </div>
          )}
        </div>
      )}

      {canShowEdit && (
        <NewExpenseForm
          type={row.affectsBranchBalance ? "settlement" : "general"}
          categories={categories} branches={branches} expenseId={row.id} tz={tz}
          open={showEdit} onOpenChange={setShowEdit}
        />
      )}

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
          description={
            row.status === "approved"
              ? `This is an APPROVED expense — deleting "${row.description}" permanently removes it and ${row.affectsBranchBalance ? "removes its amount from the branch's outstanding balance." : "restores its amount to Available Cash."}`
              : `This permanently removes "${row.description}".`
          }
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteCompanyExpense(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Expense deleted", row.status === "approved" ? `${companyExpenseNumber(row.seq)} · ${row.affectsBranchBalance ? "Branch balance updated" : "Available Cash updated"}` : companyExpenseNumber(row.seq)); router.refresh(); }}
        />
      )}
    </div>
  );
}
