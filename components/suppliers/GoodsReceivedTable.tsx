"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { deleteGoodsReceipt, approveGoodsReceipt, unapproveGoodsReceipt, getGoodsReceiptsPage } from "@/app/actions";
import { fmt, fmtDate } from "@/lib/format";
import RecordGoodsReceivedForm from "./RecordGoodsReceivedForm";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
type Product = { id: string; name: string; unit: string };

export type GoodsReceiptRow = {
  id: string; date: Date; supplierId: string; supplierName: string; branchId: string; branchName: string;
  note: string; attachment: string | null; createdByName: string; status: string; locked: boolean;
  hasLinkedPurchase: boolean;
  lines: { productId: string; productName: string; quantity: number }[];
};

const PAGE_SIZE = 300;

function RowActions({ row, suppliers, branches, products, canApprove, canEdit, canDelete }: {
  row: GoodsReceiptRow; suppliers: Supplier[]; branches: Branch[]; products: Product[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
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
      {!row.locked && canEdit && (
        <RecordGoodsReceivedForm
          suppliers={suppliers} branches={branches} products={products}
          receipt={{ id: row.id, supplierId: row.supplierId, branchId: row.branchId, date: row.date.toISOString().slice(0, 10), note: row.note, attachment: row.attachment, lines: row.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })) }}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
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

export default function GoodsReceivedTable({ rows: initialRows, suppliers, branches, products, canApprove, canEdit, canDelete }: {
  rows: GoodsReceiptRow[]; suppliers: Supplier[]; branches: Branch[]; products: Product[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
}) {
  const [rows, setRows] = useState(initialRows);
  const [hasMore, setHasMore] = useState(initialRows.length >= PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const page = await getGoodsReceiptsPage(rows.length);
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
        <Icon name="inventory" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No goods received yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Record a delivery to update branch inventory and track what came from each supplier.</div>
      </div></div>
    );
  }
  return (
    <>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Supplier</th><th>Branch</th><th>Goods</th><th>Status</th><th>Recorded By</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="t-name">
                  {r.supplierName}
                  {r.attachment && <Icon name="file" size={12} style={{ marginLeft: 5, color: "var(--muted)" }} />}
                  {r.hasLinkedPurchase && <span className="status approved" style={{ marginLeft: 6 }} title="Has a linked purchase invoice"><i />Invoiced</span>}
                </td>
                <td className="t-sub">{r.branchName}</td>
                <td className="t-sub">{r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</td>
                <td><span className={`status ${r.status === "approved" ? "locked" : "pending"}`}><i />{r.status === "approved" ? "Approved" : "Pending"}</span></td>
                <td className="t-sub">{r.createdByName}</td>
                <td><RowActions row={r} suppliers={suppliers} branches={branches} products={products} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} /></td>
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
