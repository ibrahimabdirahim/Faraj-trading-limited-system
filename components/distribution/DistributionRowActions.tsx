"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { submitDistribution, approveDistribution, cancelDistribution, deleteDistribution } from "@/app/actions";
import { distributionNumber } from "@/lib/format";
import NewDistributionForm from "./NewDistributionForm";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Option = { id: string; name: string };
type StockRow = { productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number };

export type DistributionRow = {
  id: string; version: number; seq: number; date: Date;
  warehouseBranchId: string; warehouseName: string; branchIds: string[]; branchNames: string[];
  status: string; hasDiscrepancy: boolean; note: string;
  lineCount: number; totalQtySent: number; createdByName: string;
  totalStockValueCdf: number; totalStockValueUsd: number;
  lines: { productId: string; branchId: string; quantitySent: number; unitCost: number; unitCostCurrency: string }[];
};

// Up to 2 names joined, then "+N more" — matches the server-side branchNameList in app/actions.ts.
function branchNameList(names: string[]): string {
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
}

function CancelModal({ row, onClose, onSuccess }: { row: DistributionRow; onClose: () => void; onSuccess: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    try {
      const res = await cancelDistribution(row.id, reason);
      if (res.ok) onSuccess();
      else setError(res.error ?? "Could not cancel this distribution.");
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
        <div className="modal-head"><Icon name="x" size={20} stroke={2} /><h3>Cancel {distributionNumber(row.seq)}?</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 13 }}>This releases the warehouse stock reserved for {branchNameList(row.branchNames)}. This can&apos;t be undone.</p>
          <label className="field-label">Reason (optional)</label>
          <textarea className="field" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose} disabled={busy}>Back</button>
          <div className="spacer" />
          <button className="btn btn-primary" style={{ background: "var(--crit)", borderColor: "var(--crit)" }} disabled={busy} onClick={confirm}>{busy ? "Cancelling…" : "Cancel distribution"}</button>
        </div>
      </div>
    </div>
  );
}

export default function DistributionRowActions({
  row, warehouses, branches, products, stockByWarehouse, canEdit, canApprove, canDelete, canCreateProduct,
}: {
  row: DistributionRow; warehouses: Option[]; branches: Option[]; products: ProductOption[];
  stockByWarehouse: Record<string, StockRow[]>;
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canCreateProduct: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  async function doSubmit() {
    setBusy(true);
    try {
      const res = await submitDistribution(row.id);
      if (res.ok) { toast("Distribution submitted", "Awaiting approval"); router.refresh(); }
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
      const res = await approveDistribution(row.id);
      if (res.ok) { toast("Distribution approved", `${branchNameList(row.branchNames)} has been notified`); router.refresh(); }
      else toast("Could not approve", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <Link href={`/product-distribution/${row.id}`} className="icon-btn" title="View" aria-label="View"><Icon name="eye" size={15} /></Link>
      {row.status === "draft" && canEdit && (
        <NewDistributionForm
          warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse} canCreateProduct={canCreateProduct}
          distribution={{
            id: row.id, version: row.version, warehouseBranchId: row.warehouseBranchId,
            date: row.date.toISOString().slice(0, 10), note: row.note,
            lines: row.lines.map((l) => ({ branchId: l.branchId, productId: l.productId, quantity: l.quantitySent })),
          }}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {row.status === "draft" && canEdit && <button className="icon-btn" title="Submit for approval" aria-label="Submit" disabled={busy} onClick={doSubmit}><Icon name="check" size={15} /></button>}
      {row.status === "submitted" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {["draft", "submitted", "approved"].includes(row.status) && canEdit && <button className="icon-btn" title="Cancel" aria-label="Cancel" onClick={() => setShowCancel(true)}><Icon name="x" size={15} /></button>}
      {["draft", "cancelled"].includes(row.status) && canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}

      {showCancel && <CancelModal row={row} onClose={() => setShowCancel(false)} onSuccess={() => { setShowCancel(false); toast("Distribution cancelled", distributionNumber(row.seq)); router.refresh(); }} />}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete ${distributionNumber(row.seq)}?`}
          description={`This permanently removes this draft/cancelled distribution to ${branchNameList(row.branchNames)}.`}
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteDistribution(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Distribution deleted", distributionNumber(row.seq)); router.refresh(); }}
        />
      )}
    </div>
  );
}
