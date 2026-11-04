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
import { deleteCustomerPayment, approveCustomerPayment, unapproveCustomerPayment, getCustomerPaymentsPage, getCustomerPaymentsExportData } from "@/app/actions";
import { fmt, fmtDate, paymentNumber } from "@/lib/format";
import { applyCurrencySettlementDirection, type SettlementDirection } from "@/lib/currencySettlementMath";
import ReceiveCustomerPaymentForm from "./ReceiveCustomerPaymentForm";
import CustomerPaymentDetailModal from "./CustomerPaymentDetailModal";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const FILTER_DEFAULTS = { q: "", from: "", to: "", status: "all" };

// Customer counterpart to DeclarerPaymentsTable/PaymentsTable (Supplier). Same approve/edit/
// delete/export behavior — the three payment kinds must never be mixed into one table (§27 of the
// Customers feature spec: financial separation), so this is a fully separate component reading
// only CustomerPayment rows. Related Sale (§18) comes from the payment's own linked CustomerSale —
// never re-entered, never a second source of truth.
export type CustomerPaymentRow = {
  id: string; version: number; seq: number; customerId: string; customerName: string; date: string; amountUsd: number; amountCdf: number;
  usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; createdByName: string; status: string; locked: boolean;
  branchId: string | null; branchName: string | null; saleId: string | null; saleReference: string | null; products: string | null;
};

function directionOf(r: { usdSettlesCdf: boolean; cdfSettlesUsd: boolean }): SettlementDirection {
  return r.usdSettlesCdf && r.cdfSettlesUsd ? "both" : r.usdSettlesCdf ? "usd_to_cdf" : r.cdfSettlesUsd ? "cdf_to_usd" : "none";
}
function effectsOf(r: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null }) {
  return applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, directionOf(r), r.exchangeRate);
}

function RowActions({ row, customers, branches, canApprove, canEdit, canDelete, onDeleted, tz }: {
  row: CustomerPaymentRow; customers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean;
  onDeleted: (id: string) => void; tz: string;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showView, setShowView] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveCustomerPayment(row.id);
      if (!res.ok) { toast("Could not approve", res.error, "err"); return; }
      toast("Payment approved", `${row.customerName}'s balance updated`); router.refresh();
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
      await unapproveCustomerPayment(row.id);
      toast("Payment unapproved", `${row.customerName} back to pending`); router.refresh();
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
        <ReceiveCustomerPaymentForm
          customers={customers} branches={branches} tz={tz}
          payment={{
            id: row.id, version: row.version, customerId: row.customerId, date: row.date,
            amountUsd: row.amountUsd, amountCdf: row.amountCdf, exchangeRate: row.exchangeRate,
            method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, branchId: row.branchId, saleId: row.saleId,
          }}
        />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked ? (
        canApprove && <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>
      ) : (
        canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this payment?"
          description={`This increases ${row.customerName}'s outstanding balance back by the same amount. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteCustomerPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Payment deleted", row.customerName); onDeleted(row.id); }}
        />
      )}
      {showView && <CustomerPaymentDetailModal row={row} onClose={() => setShowView(false)} />}
    </div>
  );
}

const PAGE_SIZE = 300;
const SORTERS = {
  seq: (r: CustomerPaymentRow) => r.seq, date: (r: CustomerPaymentRow) => r.date, customer: (r: CustomerPaymentRow) => r.customerName,
  sale: (r: CustomerPaymentRow) => r.saleReference, usd: (r: CustomerPaymentRow) => r.amountUsd, cdf: (r: CustomerPaymentRow) => r.amountCdf,
  rate: (r: CustomerPaymentRow) => r.exchangeRate, usdEffect: (r: CustomerPaymentRow) => effectsOf(r).usd, cdfEffect: (r: CustomerPaymentRow) => effectsOf(r).cdf,
  method: (r: CustomerPaymentRow) => r.method, reference: (r: CustomerPaymentRow) => r.referenceNumber,
  status: (r: CustomerPaymentRow) => r.status, user: (r: CustomerPaymentRow) => r.createdByName,
};
const getId = (r: CustomerPaymentRow) => r.id;

export default function CustomerPaymentsTable({ rows: initialRows, customers, branches, canApprove, canEdit, canDelete, canExport, tz }: {
  rows: CustomerPaymentRow[]; customers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const router = useRouter();
  const [{ q, from, to, status }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<CustomerPaymentRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getCustomerPaymentsPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || from || to || status !== "all" ? { q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined } : null,
  });

  function handleDeleted(id: string) {
    setItems((prev) => prev.filter((r) => r.id !== id));
  }

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.customerName} ${r.products ?? ""} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && r.status !== status) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, status, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const { selectedIds, isSelected, toggle, toggleAll, allSelected, someSelected, clear } = useRowSelection(sorted, getId);

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getCustomerPaymentsExportData({ q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, from, to, status]);
  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + r.amountUsd, 0), [sorted]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  async function bulkApprove() {
    const targets = sorted.filter((r) => selectedIds.has(r.id) && r.status === "pending");
    if (targets.length === 0) { toast("Nothing to approve", "None of the selected payments are pending."); return; }
    try {
      const results = await Promise.all(targets.map((r) => approveCustomerPayment(r.id)));
      const failed = results.filter((res) => !res.ok).length;
      toast(failed === 0 ? "Payments approved" : "Some payments could not be approved", failed === 0 ? `${targets.length} payment(s) approved.` : `${targets.length - failed} succeeded, ${failed} failed.`, failed === 0 ? "ok" : "err");
      clear();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    }
  }

  const exportColumns = ["Payment #", "Date", "Customer", "Related Sale", "USD Received", "CDF Received", "Rate", "USD Effect", "CDF Effect", "Method", "Reference", "Status", "User"];
  const exportRows = sorted.map((r) => {
    const eff = effectsOf(r);
    return [
      paymentNumber(r.seq), fmtDate(r.date), r.customerName, r.saleReference ?? "—", r.amountUsd, r.amountCdf,
      r.exchangeRate ?? "—", eff.usd, eff.cdf,
      r.method, r.referenceNumber || "—", r.status, r.createdByName,
    ];
  });
  const fetchAllExportRows = async () => {
    const data = await getCustomerPaymentsExportData({ q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined });
    return data.rows.map((r) => {
      const eff = effectsOf(r);
      return [
        paymentNumber(r.seq), fmtDate(r.date), r.customerName, r.saleReference ?? "—", r.amountUsd, r.amountCdf,
        r.exchangeRate ?? "—", eff.usd, eff.cdf,
        r.method, r.referenceNumber || "—", r.status, r.createdByName,
      ];
    });
  };

  if (rows.length === 0) {
    return <EmptyState icon="coins" title="No customer payments yet" description="Receive a payment to reduce a customer's outstanding balance." />;
  }
  const active = !!(q || from || to || status !== "all");
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search customer, product, reference…" />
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
          {canExport && <ExportToolbar filename="customer-payments" title="Customer Payments" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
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
              {h("Customer", "customer")}
              {h("Related Sale", "sale")}
              <SortableHeader label="USD Received" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="CDF Received" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}{h("USD Effect", "usdEffect")}{h("CDF Effect", "cdfEffect")}
              {h("Method", "method")}{h("Reference", "reference")}{h("Status", "status")}{h("User", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = effectsOf(r);
                return (
                <tr key={r.id}>
                  <td><RowCheckbox checked={isSelected(r.id)} onChange={() => toggle(r.id)} label={`Select payment ${paymentNumber(r.seq)}`} /></td>
                  <td className="t-sub">{paymentNumber(r.seq)}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-name">{r.customerName}</td>
                  <td className="t-sub">{r.saleReference ?? "—"}</td>
                  <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                  <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                  <td className="num">{r.exchangeRate ?? "—"}</td>
                  <td className="num">{eff.usd !== 0 ? `$${fmt(eff.usd, 2)}` : "—"}</td>
                  <td className="num">{eff.cdf !== 0 ? `${fmt(eff.cdf)} CDF` : "—"}</td>
                  <td className="t-sub">{r.method}</td>
                  <td className="t-sub">{r.referenceNumber || "—"}</td>
                  <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
                  <td className="t-sub">{r.createdByName}</td>
                  <td><RowActions row={r} customers={customers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} onDeleted={handleDeleted} tz={tz} /></td>
                </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={5}>TOTAL PAYMENTS</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} CDF` : "—"}</td>
              <td colSpan={7}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
