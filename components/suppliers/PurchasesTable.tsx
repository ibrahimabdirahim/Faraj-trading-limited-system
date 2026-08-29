"use client";
import { useMemo, useState } from "react";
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
import { useUrlFilters } from "@/lib/useUrlFilters";
import { deleteSupplierPurchase, voidSupplierPurchase, getSupplierPurchasesPage } from "@/app/actions";
import { fmt, fmtDate, fmtDateInput } from "@/lib/format";
import RecordPurchaseForm from "./RecordPurchaseForm";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const FILTER_DEFAULTS = { q: "", from: "", to: "" };

type Supplier = { id: string; name: string };
type GoodsReceiptOption = { id: string; supplierId: string; date: string; branchName: string };

export type PurchaseRow = {
  id: string; version: number; supplierId: string; supplierName: string; date: Date; invoiceNumber: string;
  totalAmount: number; currency: string; notes: string; createdByName: string;
  dueDate: Date | null; attachment: string | null; goodsReceiptId: string | null;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number }[];
  supplierHasBalance: boolean;
  voided: boolean; voidReason: string;
};

// A purchase has no draft/approval lifecycle — it's live the instant it's created, so voiding
// (not deleting) is the only safe way to reverse one that's already affected the supplier's
// balance. Requires both a reason (kept permanently on the record, shown in Supplier Detail and
// the audit log) and the acting user's own password, same re-auth bar as a hard delete.
function VoidPurchaseModal({ row, onClose, onSuccess }: { row: PurchaseRow; onClose: () => void; onSuccess: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await voidSupplierPurchase(row.id, reason, password);
      if (res.ok) onSuccess(reason);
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
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="modal-head"><Icon name="alert" size={20} stroke={2} /><h3>Void this purchase?</h3>
          <button type="button" className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 13 }}>
            This removes {fmt(row.totalAmount)} {row.currency} from {row.supplierName}&apos;s outstanding balance and every report/statement going forward. The original record is kept, never deleted — it stays visible on the supplier&apos;s detail page marked as voided.
          </p>
          <div style={{ marginTop: 12 }}>
            <label className="field-label">Reason for voiding (required)</label>
            <textarea className="field" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="e.g. Entered twice by mistake, invoice cancelled by supplier…" />
          </div>
          <div style={{ marginTop: 12 }}>
            <label className="field-label">Confirm your password to proceed</label>
            <input
              className="field" type="password" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && password && reason.trim() && !busy) confirm(); }}
            />
          </div>
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          <button type="button" className="btn btn-primary" style={{ background: "var(--warn)", borderColor: "var(--warn)" }} disabled={busy || !password || !reason.trim()} onClick={confirm}>
            {busy ? "Voiding…" : "Void purchase"}
          </button>
        </div>
      </div>
    </div>
  );
}

const PAGE_SIZE = 300;
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = { date: (r: PurchaseRow) => r.date.getTime(), amount: (r: PurchaseRow) => r.totalAmount };

function isOverdue(row: PurchaseRow): boolean {
  return !!row.dueDate && row.dueDate.getTime() < Date.now() && row.supplierHasBalance;
}

function RowActions({ row, suppliers, goodsReceipts, canEdit, canDelete, products, canCreateProduct, onVoided, onDeleted }: {
  row: PurchaseRow; suppliers: Supplier[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean;
  products: ProductOption[]; canCreateProduct: boolean;
  // Updates this ONE row directly in the table's own client-side state instead of
  // router.refresh() — see PurchasesTable's own comment on why: a full route refresh re-suspends
  // this page under app/(app)/suppliers/loading.tsx, which was the actual cause of "the whole
  // page disappears/reloads" reported against this exact delete flow.
  onVoided: (id: string, reason: string) => void; onDeleted: (id: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmVoid, setConfirmVoid] = useState(false);

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {/* A voided purchase already has zero live financial effect — it can be permanently
          removed like any other terminal-state record. A live one can only be voided, never
          hard-deleted (see deleteSupplierPurchase/voidSupplierPurchase in app/actions.ts). */}
      {!row.voided && canEdit && (
        <RecordPurchaseForm
          suppliers={suppliers} goodsReceipts={goodsReceipts} products={products} canCreateProduct={canCreateProduct}
          purchase={{
            id: row.id, version: row.version, supplierId: row.supplierId, date: row.date.toISOString().slice(0, 10), invoiceNumber: row.invoiceNumber,
            totalAmount: row.totalAmount, currency: row.currency, notes: row.notes,
            dueDate: row.dueDate ? fmtDateInput(row.dueDate) : null, attachment: row.attachment, goodsReceiptId: row.goodsReceiptId,
            lines: row.lines,
          }}
        />
      )}
      {!row.voided && canDelete && <button type="button" className="icon-btn" title="Void purchase" aria-label="Void purchase" onClick={() => setConfirmVoid(true)}><Icon name="alert" size={15} /></button>}
      {row.voided && canDelete && <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmVoid && (
        <VoidPurchaseModal
          row={row}
          onClose={() => setConfirmVoid(false)}
          onSuccess={(reason) => { setConfirmVoid(false); toast("Purchase voided", row.supplierName); onVoided(row.id, reason); }}
        />
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Permanently delete this voided purchase?"
          description={`${row.supplierName}'s balance is unaffected either way — this was already voided. This only removes the record itself, permanently.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteSupplierPurchase(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Purchase deleted", row.supplierName); onDeleted(row.id); }}
        />
      )}
    </div>
  );
}

export default function PurchasesTable({ rows: initialRows, suppliers, goodsReceipts, canEdit, canDelete, canExport, products, canCreateProduct }: {
  rows: PurchaseRow[]; suppliers: Supplier[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean; canExport?: boolean;
  products: ProductOption[]; canCreateProduct: boolean;
}) {
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<PurchaseRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getSupplierPurchasesPage,
  });
  const [{ q, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);

  // Update this table's own client-side row state directly instead of router.refresh() after a
  // void/delete — a full route refresh re-suspends this page under the shared
  // app/(app)/suppliers/loading.tsx skeleton (header + table replaced entirely) while the
  // server re-fetches, which is what "the whole purchases page disappears/reloads" actually
  // was. The mutation itself already happened server-side (and already calls revalidatePath, so
  // a later real navigation still sees fresh data) — this just keeps the currently-mounted page,
  // its filters, and scroll position untouched, updating only the affected row.
  function handleVoided(id: string, reason: string) {
    setItems((prev) => prev.map((r) => (r.id === id ? { ...r, voided: true, voidReason: reason } : r)));
  }
  function handleDeleted(id: string) {
    setItems((prev) => prev.filter((r) => r.id !== id));
  }

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.supplierName} ${r.invoiceNumber}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && r.date < new Date(from + "T00:00:00")) return false;
    if (to && r.date > new Date(to + "T23:59:59")) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<PurchaseRow, "date" | "amount">(filtered, SORTERS, { key: "date", dir: "desc" });

  // Totals over the currently visible (filtered/sorted) rows, CDF/USD summed independently — a
  // purchase is single-currency per row, so this is just a per-currency bucket sum.
  const totalCdf = useMemo(() => sorted.filter((r) => r.currency === "CDF" && !r.voided).reduce((a, r) => a + r.totalAmount, 0), [sorted]);
  const totalUsd = useMemo(() => sorted.filter((r) => r.currency === "USD" && !r.voided).reduce((a, r) => a + r.totalAmount, 0), [sorted]);

  const exportColumns = ["Date", "Supplier", "Invoice #", "Due Date", "Amount", "Currency", "Recorded By"];
  const exportRows = sorted.map((r) => [fmtDate(r.date), r.supplierName, r.invoiceNumber || "—", r.dueDate ? fmtDate(r.dueDate) : "—", r.totalAmount, r.currency, r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="finance" title="No purchases yet" description="Record an invoice to start tracking what's owed to each supplier." />;
  }
  const active = !!(q || from || to);
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search supplier or invoice #…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Start date</label>
            <input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">End date</label>
            <input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="supplier-purchases" title="Supplier Purchases" columns={exportColumns} rows={exportRows} />}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="finance" title="No purchases match these filters" action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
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
                    {r.voided && (
                      <span className="status blocked" style={{ marginLeft: 6 }} title={`Voided: ${r.voidReason}`}>
                        <i />Voided
                      </span>
                    )}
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
                  <td><RowActions row={r} suppliers={suppliers} goodsReceipts={goodsReceipts} canEdit={canEdit} canDelete={canDelete} products={products} canCreateProduct={canCreateProduct} onVoided={handleVoided} onDeleted={handleDeleted} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL PURCHASE VALUE</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : ""}{totalCdf > 0 && totalUsd > 0 ? " · " : ""}{totalUsd > 0 ? `$${fmt(totalUsd)}` : ""}{totalCdf === 0 && totalUsd === 0 ? "—" : ""}</td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
