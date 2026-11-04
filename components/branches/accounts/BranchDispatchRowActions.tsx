"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { useRouter } from "next/navigation";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { submitBranchGoodsDispatch, approveBranchGoodsDispatch, unapproveBranchGoodsDispatch, rejectBranchGoodsDispatch, cancelBranchGoodsDispatch, deleteBranchGoodsDispatch } from "@/app/actions";
import { branchDispatchNumber } from "@/lib/format";
import RecordBranchDispatchForm from "./RecordBranchDispatchForm";
import { isBranchDispatchEditable } from "@/lib/branchPriceLock";
import BranchDispatchDetailModal from "./BranchDispatchDetailModal";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };

export type BranchDispatchRow = {
  id: string; version: number; seq: number; branchId: string; branchName: string; date: string;
  warehouseId: string | null; warehouseName: string | null;
  currency: string; totalValue: number; exchangeRate: number | null; notes: string; status: string;
  // Branch Manager page only (2026-10-23): this draft was recorded by the signed-in manager, so they may submit it for approval
  // without branches:edit (the server re-checks ownership, branch access and status — this only decides whether the button shows).
  submittableByMe?: boolean;
  // Branch Manager page only: recorded by the signed-in manager — they may edit / cancel / delete it while it awaits approval (the server re-checks owner, branch and status).
  mine?: boolean;
  lines: { productId: string | null; productName: string; quantity: number; unitPrice: number; lineTotal: number }[];
  // The receipt acknowledgement (BranchGoodsDispatch.receivedAt/receivedById) is no longer shown
  // anywhere in this table (2026-10-02 "Remove the Receipt column"); the stored fields are untouched.
};

// Same local ReasonModal shape as GoodsSettlementRowActions/ExpenseRowActions — reason always
// optional, same reject/cancel affordance for this feature's identical Draft/Submitted/
// Approved/Rejected/Cancelled lifecycle.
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

export default function BranchDispatchRowActions({
  row, branches, canEdit, canApprove, canDelete, products, canCreateProduct, tz, lockPrices = false,
}: {
  row: BranchDispatchRow; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean;
  products: ProductOption[]; canCreateProduct: boolean; tz: string;
  lockPrices?: boolean; // Branch Manager pages — see RecordBranchDispatchForm
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showView, setShowView] = useState(false);

  async function doSubmit() {
    setBusy(true);
    try {
      const res = await submitBranchGoodsDispatch(row.id);
      if (res.ok) { toast("Dispatch submitted", "Awaiting approval"); router.refresh(); }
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
      const res = await approveBranchGoodsDispatch(row.id);
      if (res.ok) { toast("Dispatch approved", "Branch balance updated"); router.refresh(); }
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
      const res = await unapproveBranchGoodsDispatch(row.id);
      if (res.ok) { toast("Dispatch unapproved", "Reject it to make it editable again"); router.refresh(); }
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
      <button className="icon-btn" title="View details" aria-label="View details" onClick={() => setShowView(true)}><Icon name="eye" size={15} /></button>
      {/* Editable until approved (2026-10-17): draft, submitted (pending approval) and rejected —
          isBranchDispatchEditable is the same list updateBranchGoodsDispatch enforces. */}
      {isBranchDispatchEditable(row.status) && (canEdit || (row.mine && row.status === "draft")) && (
        <RecordBranchDispatchForm
          branches={branches} products={products} canCreateProduct={canCreateProduct} tz={tz} lockPrices={lockPrices}
          dispatch={{ id: row.id, version: row.version, branchId: row.branchId, date: row.date, currency: row.currency, exchangeRate: row.exchangeRate, notes: row.notes, lines: row.lines }}
        />
      )}
      {row.status === "draft" && (canEdit || row.submittableByMe) && <button className="icon-btn" title="Submit for approval" aria-label="Submit" disabled={busy} onClick={doSubmit}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Reject" aria-label="Reject" onClick={() => setShowReject(true)}><Icon name="x" size={15} /></button>}
      {row.status === "approved" && canApprove && <button className="icon-btn" title="Unapprove to edit (then reject to change it)" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>}
      {["draft", "submitted"].includes(row.status) && (canEdit || row.mine) && <button className="icon-btn" title="Cancel" aria-label="Cancel" onClick={() => setShowCancel(true)}><Icon name="trash" size={15} /></button>}
      {["draft", "rejected", "cancelled"].includes(row.status) && (canDelete || row.mine) && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}

      {showReject && (
        <ReasonModal
          title={`Reject ${branchDispatchNumber(row.seq)}?`}
          description={`${row.branchName}'s dispatch will be marked rejected and can be corrected and resubmitted.`}
          confirmLabel="Reject dispatch"
          onConfirm={(reason) => rejectBranchGoodsDispatch(row.id, reason)}
          onClose={() => setShowReject(false)}
          onSuccess={() => { setShowReject(false); toast("Dispatch rejected", branchDispatchNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showCancel && (
        <ReasonModal
          title={`Cancel ${branchDispatchNumber(row.seq)}?`}
          description={`${row.branchName}'s dispatch will be marked cancelled. This can't be undone.`}
          confirmLabel="Cancel dispatch"
          onConfirm={(reason) => cancelBranchGoodsDispatch(row.id, reason)}
          onClose={() => setShowCancel(false)}
          onSuccess={() => { setShowCancel(false); toast("Dispatch cancelled", branchDispatchNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete ${branchDispatchNumber(row.seq)}?`}
          description={`This permanently removes ${row.branchName}'s dispatch record.`}
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteBranchGoodsDispatch(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Dispatch deleted", branchDispatchNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showView && <BranchDispatchDetailModal row={row} onClose={() => setShowView(false)} />}
    </div>
  );
}
