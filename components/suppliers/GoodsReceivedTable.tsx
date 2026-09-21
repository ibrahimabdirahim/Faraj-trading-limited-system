"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import StatusBadge from "@/components/shared/StatusBadge";
import Pagination from "@/components/shared/Pagination";
import ExportToolbar from "@/components/shared/ExportToolbar";
import RowCheckbox from "@/components/shared/RowCheckbox";
import BulkActionsBar from "@/components/shared/BulkActionsBar";
import { useLoadMore } from "@/lib/useLoadMore";
import { useSortableRows } from "@/lib/useSortableRows";
import { useRowSelection } from "@/lib/useRowSelection";
import { deleteGoodsReceipt, approveGoodsReceipt, unapproveGoodsReceipt, getGoodsReceiptsPage, getGoodsReceivedExportData } from "@/app/actions";
import { fmt, fmtDate } from "@/lib/format";
import RecordGoodsReceivedForm, { type PurchaseLinkOption } from "./RecordGoodsReceivedForm";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Supplier = { id: string; name: string };
type Declarer = { id: string; name: string };
type Branch = { id: string; name: string };

export type GoodsReceiptRow = {
  id: string; date: string; supplierId: string; supplierName: string; branchId: string; branchName: string;
  note: string; attachment: string | null; createdByName: string; status: string; locked: boolean;
  hasLinkedPurchase: boolean; linkedPurchaseId: string | null; declarerId: string | null; declarerName: string | null;
  lines: { productId: string; productName: string; quantity: number }[];
};

const PAGE_SIZE = 300;
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via a Date object (see lib/format.ts's
// fmtDate comment for why that shifts by a day for some browser timezones). Module-level, not
// inline — useSortableRows/useRowSelection depend on these staying stable.
const SORTERS = {
  date: (r: GoodsReceiptRow) => r.date, supplier: (r: GoodsReceiptRow) => r.supplierName, declarer: (r: GoodsReceiptRow) => r.declarerName,
  branch: (r: GoodsReceiptRow) => r.branchName,
  // Underlying product names (alphabetised, so line-entry order is irrelevant) — not "name ×qty".
  goods: (r: GoodsReceiptRow) => r.lines.map((l) => l.productName.trim().toLowerCase()).sort().join(", "),
  status: (r: GoodsReceiptRow) => r.status, user: (r: GoodsReceiptRow) => r.createdByName,
};
const getId = (r: GoodsReceiptRow) => r.id;

function RowActions({ row, suppliers, declarers, branches, products, purchases, canApprove, canEdit, canDelete, canCreateProduct, onDeleted, tz }: {
  row: GoodsReceiptRow; suppliers: Supplier[]; declarers: Declarer[]; branches: Branch[]; products: ProductOption[]; purchases: PurchaseLinkOption[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean; canCreateProduct: boolean;
  // Removes this row from GoodsReceivedTable's own client-side state directly instead of
  // router.refresh() on delete — a full route refresh re-suspends this page under the shared
  // app/(app)/suppliers/loading.tsx skeleton, which is what caused "No X match these filters" to
  // flash up on both the Purchases and Supplier List pages (same root cause, fixed here too).
  onDeleted: (id: string) => void; tz: string;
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
      const res = await unapproveGoodsReceipt(row.id);
      if (res.ok) { toast("Goods receipt unapproved", `${row.supplierName} → ${row.branchName}`); router.refresh(); }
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
      {!row.locked && canEdit && (
        <RecordGoodsReceivedForm
          suppliers={suppliers} declarers={declarers} branches={branches} products={products} purchases={purchases} canCreateProduct={canCreateProduct} tz={tz}
          receipt={{ id: row.id, supplierId: row.supplierId, branchId: row.branchId, date: row.date, note: row.note, attachment: row.attachment, declarerId: row.declarerId, linkedPurchaseId: row.linkedPurchaseId, lines: row.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity })) }}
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
          onSuccess={() => { setConfirmDelete(false); toast("Goods receipt deleted", row.supplierName); onDeleted(row.id); }}
        />
      )}
    </div>
  );
}

export default function GoodsReceivedTable({ rows: initialRows, suppliers, declarers = [], branches, products, purchases = [], canApprove, canEdit, canDelete, canExport, canCreateProduct, tz }: {
  rows: GoodsReceiptRow[]; suppliers: Supplier[]; declarers?: Declarer[]; branches: Branch[]; products: ProductOption[]; purchases?: PurchaseLinkOption[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean; canCreateProduct: boolean; tz: string;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<GoodsReceiptRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getGoodsReceiptsPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q ? { q } : null,
  });

  function handleDeleted(id: string) {
    setItems((prev) => prev.filter((r) => r.id !== id));
  }

  const filtered = useMemo(() => rows.filter((r) => (
    !q || `${r.supplierName} ${r.branchName}`.toLowerCase().includes(q.toLowerCase())
  )), [rows, q]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const { selectedIds, isSelected, toggle, toggleAll, allSelected, someSelected, clear } = useRowSelection(sorted, getId);

  // The visible list is paginated client-side (useLoadMore), so `sorted.length` only reflects
  // rows loaded so far, not the true count across all pages. Mirrors the same server-verified
  // totals pattern used in PurchasesTable/PaymentsTable — this table has no date filter, so the
  // effect only re-fires on search text.
  const [serverCount, setServerCount] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const data = await getGoodsReceivedExportData({ q: q || undefined });
        if (!cancelled) setServerCount(data.totalCount);
      } catch (err) {
        if (isNextRedirectError(err)) throw err;
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q]);

  async function bulkApprove() {
    const targets = sorted.filter((r) => selectedIds.has(r.id) && r.status === "pending");
    if (targets.length === 0) { toast("Nothing to approve", "None of the selected receipts are pending."); return; }
    try {
      const results = await Promise.all(targets.map((r) => approveGoodsReceipt(r.id)));
      const failed = results.filter((res) => !res.ok).length;
      toast(failed === 0 ? "Goods receipts approved" : "Some receipts could not be approved", failed === 0 ? `${targets.length} receipt(s) approved.` : `${targets.length - failed} succeeded, ${failed} failed.`, failed === 0 ? "ok" : "err");
      clear();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    }
  }

  const exportColumns = ["Date", "Supplier", "Declarer", "Branch", "Goods", "Status", "Recorded By"];
  const exportRows = sorted.map((r) => [fmtDate(r.date), r.supplierName, r.declarerName ?? "—", r.branchName, r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join("; "), r.status, r.createdByName]);
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching AuditLogTable/PurchasesTable/PaymentsTable.
  const fetchAllExportRows = () => getGoodsReceivedExportData({ q: q || undefined }).then((data) =>
    data.rows.map((r) => [fmtDate(r.date), r.supplierName, r.declarerName ?? "—", r.branchName, r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join("; "), r.status, r.createdByName])
  );

  if (rows.length === 0) {
    return <EmptyState icon="inventory" title="No goods received yet" description="Record a delivery to update branch inventory and track what came from each supplier." />;
  }
  return (
    <>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search supplier or branch…" width={260} />
        {canExport && <ExportToolbar filename="goods-received" title="Goods Received" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
      </div>
      <BulkActionsBar count={selectedIds.size} onClear={clear}>
        {canApprove && <button className="btn btn-primary" onClick={bulkApprove}>Approve selected</button>}
      </BulkActionsBar>
      {sorted.length === 0 ? (
        <EmptyState icon="inventory" title="No receipts match this search" action={<button className="btn" onClick={() => setQ("")}>Clear search</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th style={{ width: 32 }}><RowCheckbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} label="Select all" /></th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Supplier", "supplier")}{h("Declarer", "declarer")}{h("Branch", "branch")}{h("Goods", "goods")}{h("Status", "status")}{h("Recorded By", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td><RowCheckbox checked={isSelected(r.id)} onChange={() => toggle(r.id)} label={`Select receipt from ${r.supplierName}`} /></td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-name">
                    {r.supplierName}
                    {r.attachment && <Icon name="file" size={12} style={{ marginLeft: 5, color: "var(--muted)" }} />}
                    {r.hasLinkedPurchase && <span className="status approved" style={{ marginLeft: 6 }} title="Has a linked purchase invoice"><i />Invoiced</span>}
                  </td>
                  <td className="t-sub">{r.declarerName ?? "—"}</td>
                  <td className="t-sub">{r.branchName}</td>
                  <td className="t-sub">{r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                  <td className="t-sub">{r.createdByName}</td>
                  <td><RowActions row={r} suppliers={suppliers} declarers={declarers} branches={branches} products={products} purchases={purchases} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canCreateProduct={canCreateProduct} onDeleted={handleDeleted} tz={tz} /></td>
                </tr>
              ))}
            </tbody>
            {/* No monetary "value" field exists on a goods receipt (see the model's own comment
                — it's a pure physical record; cost lives on the linked Supplier Purchase, if
                any) — showing a count here instead of fabricating a total value. */}
            <tfoot><tr className="report-totals-row">
              <td colSpan={5}>TOTAL RECEIPTS</td>
              <td className="num">{serverCount ?? sorted.length}</td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
