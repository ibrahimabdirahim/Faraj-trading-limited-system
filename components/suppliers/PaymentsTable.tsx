"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import StatusBadge from "@/components/shared/StatusBadge";
import Pagination from "@/components/shared/Pagination";
import ExportToolbar from "@/components/shared/ExportToolbar";
import RowCheckbox from "@/components/shared/RowCheckbox";
import BulkActionsBar from "@/components/shared/BulkActionsBar";
import { useLoadMore } from "@/lib/useLoadMore";
import { useSortableRows } from "@/lib/useSortableRows";
import { useRowSelection } from "@/lib/useRowSelection";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { deleteSupplierPayment, approveSupplierPayment, unapproveSupplierPayment, getSupplierPaymentsPage, getSupplierPaymentsExportData } from "@/app/actions";
import { fmt, fmtDate, paymentNumber } from "@/lib/format";
import { applyCurrencySettlementDirection, type SettlementDirection } from "@/lib/currencySettlementMath";
import { supplierPaymentAccountSign } from "@/lib/accountSigns";

const FILTER_DEFAULTS = { q: "", from: "", to: "", status: "all" };
import PaySupplierForm from "./PaySupplierForm";
import SupplierPaymentDetailModal from "./SupplierPaymentDetailModal";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export type PaymentRow = {
  id: string; version: number; seq: number; supplierId: string; supplierName: string; date: string; amountUsd: number; amountCdf: number;
  usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; createdByName: string; status: string; locked: boolean;
  branchId: string | null; branchName: string | null;
  kind?: string; // "receive_cash" = Receive Cash (cash IN from the supplier); otherwise a payment
};

// usdSettlesCdf/cdfSettlesUsd are the on-disk representation of the settlement direction — both
// true means "both" (2026-09-06, every new payment), one true is a legacy single-direction
// settlement, neither is a plain unconverted payment. Never inferred any other way, so historical
// rows keep whatever direction they actually were created with.
function directionOf(r: { usdSettlesCdf: boolean; cdfSettlesUsd: boolean }): SettlementDirection {
  return r.usdSettlesCdf && r.cdfSettlesUsd ? "both" : r.usdSettlesCdf ? "usd_to_cdf" : r.cdfSettlesUsd ? "cdf_to_usd" : "none";
}
// USD Effect / CDF Effect (§21/§22) — the actual post-cross-conversion impact on each currency's
// balance, via the exact same shared function the server folds balances with. Never a second
// formula, so the table can never disagree with foldOpeningBalance/settleSupplierPayments.
// The row's effect on the SUPPLIER ACCOUNT, signed per the one convention (see foldOpeningBalance):
// Payment = +, Receive Cash = −. Same conversion either way; only the sign differs.
function effectsOf(r: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; kind?: string }) {
  const applied = applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, directionOf(r), r.exchangeRate);
  const sign = supplierPaymentAccountSign(r.kind);
  return { cdf: sign * applied.cdf, usd: sign * applied.usd };
}

function RowActions({ row, suppliers, branches, canApprove, canEdit, canDelete, onDeleted, tz }: {
  row: PaymentRow; suppliers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
  // Removes this row from PaymentsTable's own client-side state directly instead of
  // router.refresh() on delete — see PurchasesTable/SuppliersTable's own comment for why: a full
  // route refresh re-suspends this page under the shared app/(app)/suppliers/loading.tsx
  // skeleton, which is what caused "No X match these filters" to flash up.
  onDeleted: (id: string) => void; tz: string;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showView, setShowView] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveSupplierPayment(row.id);
      if (!res.ok) { toast("Could not approve", res.error, "err"); return; }
      toast("Payment approved", `${row.supplierName} · Available Cash updated`); router.refresh();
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
      await unapproveSupplierPayment(row.id);
      toast("Payment unapproved", `${row.supplierName} back to pending`); router.refresh();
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
      {!row.locked && canEdit && (
        <PaySupplierForm
          suppliers={suppliers} branches={branches} tz={tz}
          payment={{
            id: row.id, version: row.version, supplierId: row.supplierId, date: row.date,
            amountUsd: row.amountUsd, amountCdf: row.amountCdf, exchangeRate: row.exchangeRate,
            method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, branchId: row.branchId, kind: row.kind,
          }}
        />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked ? (
        canEdit && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>
      ) : (
        canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this payment?"
          description={`This increases ${row.supplierName}'s outstanding balance back and restores Available Cash by the same amount. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteSupplierPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Payment deleted", row.supplierName); onDeleted(row.id); }}
        />
      )}
      {showView && <SupplierPaymentDetailModal row={row} onClose={() => setShowView(false)} />}
    </div>
  );
}

const PAGE_SIZE = 300;
// Module-level, not inline — useSortableRows/useRowSelection depend on these staying stable.
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via a Date object (see lib/format.ts's
// fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = {
  type: (r: PaymentRow) => (r.kind === "receive_cash" ? "receive cash" : "pay supplier"),
  seq: (r: PaymentRow) => r.seq, date: (r: PaymentRow) => r.date, supplier: (r: PaymentRow) => r.supplierName,
  usd: (r: PaymentRow) => r.amountUsd, cdf: (r: PaymentRow) => r.amountCdf, rate: (r: PaymentRow) => r.exchangeRate,
  usdEffect: (r: PaymentRow) => effectsOf(r).usd, cdfEffect: (r: PaymentRow) => effectsOf(r).cdf,
  method: (r: PaymentRow) => r.method, reference: (r: PaymentRow) => r.referenceNumber, branch: (r: PaymentRow) => r.branchName,
  status: (r: PaymentRow) => r.status, user: (r: PaymentRow) => r.createdByName,
};
const getId = (r: PaymentRow) => r.id;

export default function PaymentsTable({ rows: initialRows, suppliers, branches, canApprove, canEdit, canDelete, canExport, tz }: {
  rows: PaymentRow[]; suppliers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const router = useRouter();
  const [{ q, from, to, status }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<PaymentRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getSupplierPaymentsPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || from || to || status !== "all" ? { q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined } : null,
  });

  function handleDeleted(id: string) {
    setItems((prev) => prev.filter((r) => r.id !== id));
  }

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.supplierName} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && r.status !== status) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, status, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const { selectedIds, isSelected, toggle, toggleAll, allSelected, someSelected, clear } = useRowSelection(sorted, getId);

  // Totals must reflect the COMPLETE filtered dataset, not just whatever page(s) are loaded —
  // re-queried server-side whenever the active filters change (debounced, same as AuditLogTable
  // and PurchasesTable), including on first mount, so the very first render's total is accurate
  // too, not just later ones. Falls back to the client-side sum over loaded rows while in flight.
  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getSupplierPaymentsExportData({ q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, from, to, status]);
  // Net of cash received back: a Receive Cash is a − in these totals, never extra money "paid".
  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + supplierPaymentAccountSign(r.kind) * r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + supplierPaymentAccountSign(r.kind) * r.amountUsd, 0), [sorted]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  async function bulkApprove() {
    const targets = sorted.filter((r) => selectedIds.has(r.id) && r.status === "pending");
    if (targets.length === 0) { toast("Nothing to approve", "None of the selected payments are pending."); return; }
    try {
      const results = await Promise.all(targets.map((r) => approveSupplierPayment(r.id)));
      const failed = results.filter((res) => !res.ok).length;
      toast(failed === 0 ? "Payments approved" : "Some payments could not be approved", failed === 0 ? `${targets.length} payment(s) approved.` : `${targets.length - failed} succeeded, ${failed} failed — a common cause is one exceeding Available Cash once others were already deducted.`, failed === 0 ? "ok" : "err");
      clear();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    }
  }

  // Every export uses the exact same shared calculation as the UI (effectsOf ->
  // applyCurrencySettlementDirection) — never a separate export-side formula (§22).
  const exportColumns = ["Payment #", "Date", "Supplier", "CDF Paid", "USD Paid", "Rate", "USD Effect", "CDF Effect", "Method", "Reference", "Branch", "Status", "User", "Type"];
  const typeLabel = (kind?: string) => (kind === "receive_cash" ? "Receive Cash" : "Pay Supplier");
  const exportRows = sorted.map((r) => {
    const eff = effectsOf(r);
    return [
      paymentNumber(r.seq), fmtDate(r.date), r.supplierName, r.amountCdf, r.amountUsd,
      r.exchangeRate ?? "—", eff.usd, eff.cdf,
      r.method, r.referenceNumber || "—", r.branchName || "—", r.status, r.createdByName, typeLabel(r.kind),
    ];
  });
  // Never exports just `sorted` (whatever's currently loaded) — fetches the complete filtered
  // dataset fresh, on every export click, so CSV/Excel/PDF always match the real total.
  const fetchAllExportRows = async () => {
    const data = await getSupplierPaymentsExportData({ q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined });
    return data.rows.map((r) => {
      const eff = effectsOf(r);
      return [
        paymentNumber(r.seq), fmtDate(r.date), r.supplierName, r.amountCdf, r.amountUsd,
        r.exchangeRate ?? "—", eff.usd, eff.cdf,
        r.method, r.referenceNumber || "—", r.branchName || "—", r.status, r.createdByName, typeLabel(r.kind),
      ];
    });
  };

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No payments yet" description="Pay a supplier to reduce their outstanding balance and update Available Cash." />;
  }
  const active = !!(q || from || to || status !== "all");
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search supplier, reference, method…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Start date</label>
            <input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">End date</label>
            <input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "approved", label: "Approved" }, { value: "pending", label: "Pending" }]} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="supplier-payments" title="Supplier Payments" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      <BulkActionsBar count={selectedIds.size} onClear={clear}>
        {canApprove && <button className="btn btn-primary" onClick={bulkApprove}>Approve selected</button>}
      </BulkActionsBar>
      {sorted.length === 0 ? (
        <EmptyState icon="coins" title="No payments match these filters" action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th style={{ width: 32 }}><RowCheckbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} label="Select all" /></th>
              {h("Payment #", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Supplier", "supplier")}
              <SortableHeader label="CDF Paid" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="USD Paid" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}{h("USD Effect", "usdEffect")}{h("CDF Effect", "cdfEffect")}
              {h("Method", "method")}{h("Reference", "reference")}{h("Branch", "branch")}{h("Status", "status")}{h("User", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = effectsOf(r);
                return (
                <tr key={r.id}>
                  <td><RowCheckbox checked={isSelected(r.id)} onChange={() => toggle(r.id)} label={`Select payment ${paymentNumber(r.seq)}`} /></td>
                  {/* A Receive Cash is cash IN from the supplier — tagged so it is never read as a payment made. */}
                  <td className="t-sub">{paymentNumber(r.seq)}{r.kind === "receive_cash" && <span className="tag neutral" style={{ marginLeft: 6 }} title="Cash received FROM the supplier — reduces the outstanding balance and increases Available Cash">Receive Cash</span>}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-name">{r.supplierName}</td>
                  <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                  <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                  <td className="num">{r.exchangeRate ?? "—"}</td>
                  <td className="num">{eff.usd !== 0 ? `$${fmt(eff.usd, 2)}` : "—"}</td>
                  <td className="num">{eff.cdf !== 0 ? `${fmt(eff.cdf)} CDF` : "—"}</td>
                  <td className="t-sub">{r.method}</td>
                  <td className="t-sub">{r.referenceNumber || "—"}</td>
                  <td className="t-sub">{r.branchName || "—"}</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                  <td className="t-sub">{r.createdByName}</td>
                  <td><RowActions row={r} suppliers={suppliers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} onDeleted={handleDeleted} tz={tz} /></td>
                </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL PAYMENTS</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} CDF` : "—"}</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td colSpan={9}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
