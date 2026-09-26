"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { useRouter } from "next/navigation";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { submitSupplierGoodsSettlement, approveSupplierGoodsSettlement, unapproveSupplierGoodsSettlement, rejectSupplierGoodsSettlement, cancelSupplierGoodsSettlement, deleteSupplierGoodsSettlement } from "@/app/actions";
import { goodsSettlementNumber } from "@/lib/format";
import RecordGoodsSettlementForm from "./RecordGoodsSettlementForm";
import GoodsSettlementDetailModal from "./GoodsSettlementDetailModal";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };

export type GoodsSettlementRow = {
  id: string; version: number; seq: number; supplierId: string; supplierName: string; branchId: string; date: string;
  // currency/totalValue describe the itemized goods lines only (see the schema's own comment on
  // SupplierGoodsSettlement) — never the settlement's own financial effect, which is always
  // amountCdf/amountUsd below (2026-09-08 — mirrors SupplierPayment exactly).
  currency: string; totalValue: number; notes: string; status: string;
  amountCdf: number; amountUsd: number;
  // true = the stored amounts include the goods' value and the goods leave Central Stock while approved.
  goodsAccounted: boolean;
  // Purely informational (2026-09-08) — never today's current rate.
  exchangeRate: number | null;
  lines: { productId: string | null; productName: string; quantity: number; value: number; lineTotal: number }[];
};

// Same local ReasonModal shape as ExpenseRowActions — reason always optional, same reject/cancel
// affordance for this feature's identical Draft/Submitted/Approved/Rejected/Cancelled lifecycle.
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

export default function GoodsSettlementRowActions({
  row, suppliers, branches, branchName, canEdit, canApprove, canDelete, products, canCreateProduct, onDeleted, tz,
}: {
  row: GoodsSettlementRow; suppliers: Supplier[]; branches: Branch[]; branchName: string;
  canEdit: boolean; canApprove: boolean; canDelete: boolean;
  products: ProductOption[]; canCreateProduct: boolean;
  // Removes this row from GoodsSettlementsTable's own client-side state directly instead of
  // router.refresh() on delete — see SuppliersTable's own comment for why.
  onDeleted: (id: string) => void; tz: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showView, setShowView] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  async function doSubmit() {
    setBusy(true);
    try {
      const res = await submitSupplierGoodsSettlement(row.id);
      if (res.ok) { toast("Settlement submitted", "Awaiting approval"); router.refresh(); }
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
      const res = await approveSupplierGoodsSettlement(row.id);
      if (res.ok) { toast("Settlement approved", "Supplier balance updated"); router.refresh(); }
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
      const res = await unapproveSupplierGoodsSettlement(row.id);
      if (res.ok) { toast("Settlement unapproved", "Reject it to make it editable again"); router.refresh(); }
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
      {["draft", "rejected"].includes(row.status) && canEdit && (
        <RecordGoodsSettlementForm
          suppliers={suppliers} branches={branches} products={products} canCreateProduct={canCreateProduct} tz={tz}
          settlement={{ id: row.id, version: row.version, supplierId: row.supplierId, branchId: row.branchId, date: row.date, currency: row.currency, notes: row.notes, amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate, goodsAccounted: row.goodsAccounted, lines: row.lines }}
        />
      )}
      {row.status === "draft" && canEdit && <button className="icon-btn" title="Submit for approval" aria-label="Submit" disabled={busy} onClick={doSubmit}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Reject" aria-label="Reject" onClick={() => setShowReject(true)}><Icon name="x" size={15} /></button>}
      {row.status === "approved" && canEdit && <button className="icon-btn" title="Unapprove to edit (then reject to change it)" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>}
      {["draft", "submitted"].includes(row.status) && canEdit && <button className="icon-btn" title="Cancel" aria-label="Cancel" onClick={() => setShowCancel(true)}><Icon name="trash" size={15} /></button>}
      {["draft", "rejected", "cancelled"].includes(row.status) && canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}

      {showReject && (
        <ReasonModal
          title={`Reject ${goodsSettlementNumber(row.seq)}?`}
          description={`${row.supplierName}'s settlement will be marked rejected and can be corrected and resubmitted.`}
          confirmLabel="Reject settlement"
          onConfirm={(reason) => rejectSupplierGoodsSettlement(row.id, reason)}
          onClose={() => setShowReject(false)}
          onSuccess={() => { setShowReject(false); toast("Settlement rejected", goodsSettlementNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showCancel && (
        <ReasonModal
          title={`Cancel ${goodsSettlementNumber(row.seq)}?`}
          description={`${row.supplierName}'s settlement will be marked cancelled. This can't be undone.`}
          confirmLabel="Cancel settlement"
          onConfirm={(reason) => cancelSupplierGoodsSettlement(row.id, reason)}
          onClose={() => setShowCancel(false)}
          onSuccess={() => { setShowCancel(false); toast("Settlement cancelled", goodsSettlementNumber(row.seq)); router.refresh(); }}
        />
      )}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete ${goodsSettlementNumber(row.seq)}?`}
          description={`This permanently removes ${row.supplierName}'s settlement record.`}
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteSupplierGoodsSettlement(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Settlement deleted", goodsSettlementNumber(row.seq)); onDeleted(row.id); }}
        />
      )}
      {showView && <GoodsSettlementDetailModal row={row} branchName={branchName} onClose={() => setShowView(false)} />}
    </div>
  );
}
