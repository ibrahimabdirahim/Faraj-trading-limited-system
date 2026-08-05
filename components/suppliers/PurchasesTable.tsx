"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader from "@/components/shared/SortableHeader";
import Pagination from "@/components/shared/Pagination";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useLoadMore } from "@/lib/useLoadMore";
import { useSortableRows } from "@/lib/useSortableRows";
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
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = { date: (r: PurchaseRow) => r.date.getTime(), amount: (r: PurchaseRow) => r.totalAmount };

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

export default function PurchasesTable({ rows: initialRows, suppliers, products, goodsReceipts, canEdit, canDelete, canExport }: {
  rows: PurchaseRow[]; suppliers: Supplier[]; products: Product[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean; canExport?: boolean;
}) {
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<PurchaseRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getSupplierPurchasesPage,
  });
  const [q, setQ] = useState("");

  const filtered = useMemo(() => rows.filter((r) => (
    !q || `${r.supplierName} ${r.invoiceNumber}`.toLowerCase().includes(q.toLowerCase())
  )), [rows, q]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<PurchaseRow, "date" | "amount">(filtered, SORTERS, { key: "date", dir: "desc" });

  const exportColumns = ["Date", "Supplier", "Invoice #", "Due Date", "Amount", "Currency", "Recorded By"];
  const exportRows = sorted.map((r) => [fmtDate(r.date), r.supplierName, r.invoiceNumber || "—", r.dueDate ? fmtDate(r.dueDate) : "—", r.totalAmount, r.currency, r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="finance" title="No purchases yet" description="Record an invoice to start tracking what's owed to each supplier." />;
  }
  return (
    <>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search supplier or invoice #…" width={260} />
        {canExport && <ExportToolbar filename="supplier-purchases" title="Supplier Purchases" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="finance" title="No purchases match this search" action={<button className="btn" onClick={() => setQ("")}>Clear search</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Supplier</th><th>Invoice #</th><th>Due Date</th>
              <SortableHeader label="Amount" sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Currency</th><th>Recorded By</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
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
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
