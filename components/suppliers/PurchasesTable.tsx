"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { deleteSupplierPurchase, getSupplierPurchasesPage } from "@/app/actions";
import { fmt, fmtDate, fmtDateInput } from "@/lib/format";
import RecordPurchaseForm from "./RecordPurchaseForm";

type Supplier = { id: string; name: string };
type Product = { id: string; name: string; unit: string };
type GoodsReceiptOption = { id: string; supplierId: string; date: string; branchName: string };

export type PurchaseRow = {
  id: string; supplierId: string; supplierName: string; date: Date; invoiceNumber: string;
  totalAmount: number; currency: string; notes: string; createdByName: string;
  dueDate: Date | null; attachment: string | null; goodsReceiptId: string | null;
  lines: { productId: string; quantity: number; unitCost: number }[];
  supplierHasBalance: boolean;
};

const PAGE_SIZE = 300;

function isOverdue(row: PurchaseRow): boolean {
  return !!row.dueDate && row.dueDate.getTime() < Date.now() && row.supplierHasBalance;
}

function RowActions({ row, suppliers, products, goodsReceipts, canEdit, canDelete }: {
  row: PurchaseRow; suppliers: Supplier[]; products: Product[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {canEdit && (
        <RecordPurchaseForm
          suppliers={suppliers} products={products} goodsReceipts={goodsReceipts}
          purchase={{
            id: row.id, supplierId: row.supplierId, date: row.date.toISOString().slice(0, 10), invoiceNumber: row.invoiceNumber,
            totalAmount: row.totalAmount, currency: row.currency, notes: row.notes,
            dueDate: row.dueDate ? fmtDateInput(row.dueDate) : null, attachment: row.attachment, goodsReceiptId: row.goodsReceiptId,
            lines: row.lines,
          }}
        />
      )}
      {canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this purchase?"
          description={`This reduces ${row.supplierName}'s outstanding balance calculation. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteSupplierPurchase(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Purchase deleted", row.supplierName); router.refresh(); }}
        />
      )}
    </div>
  );
}

export default function PurchasesTable({ rows: initialRows, suppliers, products, goodsReceipts, canEdit, canDelete }: {
  rows: PurchaseRow[]; suppliers: Supplier[]; products: Product[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean;
}) {
  const [rows, setRows] = useState(initialRows);
  const [hasMore, setHasMore] = useState(initialRows.length >= PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const page = await getSupplierPurchasesPage(rows.length);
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
        <Icon name="finance" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No purchases yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Record an invoice to start tracking what&apos;s owed to each supplier.</div>
      </div></div>
    );
  }
  return (
    <>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Supplier</th><th>Invoice #</th><th>Due Date</th><th>Amount</th><th>Currency</th><th>Recorded By</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="t-name">
                  {r.supplierName}
                  {r.attachment && <Icon name="file" size={12} style={{ marginLeft: 5, color: "var(--muted)" }} />}
                  {isOverdue(r) && (
                    <span className="status blocked" style={{ marginLeft: 6 }} title="This supplier has an outstanding balance past this invoice's due date — payments aren't tracked per invoice, so this is an approximation.">
                      <i />Overdue
                    </span>
                  )}
                </td>
                <td className="t-sub">{r.invoiceNumber || "—"}</td>
                <td className="t-sub">{r.dueDate ? fmtDate(r.dueDate) : "—"}</td>
                <td className="num">{fmt(r.totalAmount)}</td>
                <td className="t-sub">{r.currency}</td>
                <td className="t-sub">{r.createdByName}</td>
                <td><RowActions row={r} suppliers={suppliers} products={products} goodsReceipts={goodsReceipts} canEdit={canEdit} canDelete={canDelete} /></td>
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
