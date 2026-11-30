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
  branchId: string | null; branchName: string | null; affectsBranchBalance: boolean;
  kind?: string; // "receive_cash" = Receive Cash (cash IN from the supplier); otherwise a payment
  charges?: number; chargesCurrency?: string; // bank / transaction charges (2026-10-30)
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
// Payment = +, Receive Cash = −. Same conversion either way; only the sign differs. Kept exactly as
// it was when this table showed both kinds mixed together — a table now scoped to ONE kind (see
// `kind` prop below) still shows the true, correctly-signed balance effect of every one of its own
// rows; only the row-mixing was the problem, never this formula.
function effectsOf(r: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; kind?: string }) {
  const applied = applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, directionOf(r), r.exchangeRate);
  const sign = supplierPaymentAccountSign(r.kind);
  return { cdf: sign * applied.cdf, usd: sign * applied.usd };
}

function RowActions({ row, isReceiveCash, suppliers, branches, canApprove, canEdit, canDelete, onDeleted, tz }: {
  row: PaymentRow; isReceiveCash: boolean; suppliers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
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
      toast(isReceiveCash ? "Receive Cash approved" : "Payment approved", `${row.supplierName} · Available Cash updated`); router.refresh();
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
      toast(isReceiveCash ? "Receive Cash unapproved" : "Payment unapproved", `${row.supplierName} back to pending`); router.refresh();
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
            method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, branchId: row.branchId, affectsBranchBalance: row.affectsBranchBalance, kind: row.kind, charges: row.charges, chargesCurrency: row.chargesCurrency,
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
          title={isReceiveCash ? "Delete this Receive Cash record?" : "Delete this payment?"}
          // A Payment is a + on the supplier account and cash OUT; deleting it reverses both —
          // the balance goes back down (more owed) and Available Cash is restored. A Receive Cash
          // is the mirror image (− on the account, cash IN); deleting it reverses THAT: the
          // balance goes back up and Available Cash is reduced by the same amount. Never the same
          // sentence for both — see supplierPaymentAccountSign (lib/accountSigns.ts).
          description={isReceiveCash
            ? `This reduces Available Cash and increases ${row.supplierName}'s outstanding balance back by the same amount. This can't be undone.`
            : `This increases ${row.supplierName}'s outstanding balance back and restores Available Cash by the same amount. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteSupplierPayment(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast(isReceiveCash ? "Receive Cash deleted" : "Payment deleted", row.supplierName); onDeleted(row.id); }}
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
// No "type" sorter any more (2026-09-22) — every row a given PaymentsTable instance renders is
// already the ONE kind it was scoped to (see the `kind` prop), so a Type column/sort would be
// constant across every row and carries no information.
const SORTERS = {
  seq: (r: PaymentRow) => r.seq, date: (r: PaymentRow) => r.date, supplier: (r: PaymentRow) => r.supplierName,
  usd: (r: PaymentRow) => r.amountUsd, cdf: (r: PaymentRow) => r.amountCdf, rate: (r: PaymentRow) => r.exchangeRate,
  usdEffect: (r: PaymentRow) => effectsOf(r).usd, cdfEffect: (r: PaymentRow) => effectsOf(r).cdf,
  method: (r: PaymentRow) => r.method, reference: (r: PaymentRow) => r.referenceNumber, branch: (r: PaymentRow) => r.branchName,
  status: (r: PaymentRow) => r.status, user: (r: PaymentRow) => r.createdByName,
};
const getId = (r: PaymentRow) => r.id;

// Renders EITHER the Pay Supplier list OR the Receive Cash list — never both at once, and never
// from a mixed dataset. `kind` fixes which SupplierPayment.kind this instance shows: it is
// threaded into every data path (the initial rows a caller passes in, "Load more"'s own
// server-side page fetch, the debounced totals fetch, and the full-dataset export fetch) via the
// SAME canonical supplierPaymentsWhere() filter (lib/listFilters.ts) the page's own initial
// server-side query already uses — so this table can never show, total, or export a row of the
// other kind, on screen or in a downloaded file (2026-09-22 "Pay Supplier vs Receive Cash —
// completely separate lists"; previously ONE table read every SupplierPayment regardless of kind
// and only distinguished them with an inline tag).
export default function PaymentsTable({ rows: initialRows, kind, suppliers, branches, canApprove, canEdit, canDelete, canExport, tz }: {
  rows: PaymentRow[]; kind: "payment" | "receive_cash"; suppliers: { id: string; name: string; balanceCdf: number; balanceUsd: number }[]; branches: { id: string; name: string }[];
  canApprove: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const isReceiveCash = kind === "receive_cash";
  const router = useRouter();
  const [{ q, from, to, status }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  // `kind` is ALWAYS part of the filters object (never conditional like q/from/to/status below) —
  // without this, "Load more" past the first page (see useLoadMore's own "no active filter" path)
  // would fall back to fetching the next page with no kind filter at all and silently start
  // mixing the other transaction kind back in once a supplier/branch has more than PAGE_SIZE rows.
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<PaymentRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getSupplierPaymentsPage,
    filters: { kind, q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined },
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
      const data = await getSupplierPaymentsExportData({ kind, q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [kind, q, from, to, status]);
  // The plain amount paid/received for THIS kind — no netting against the other kind (there is
  // none in this dataset; see supplierPaymentsWhere/getSupplierPaymentsExportData). Before the two
  // kinds were split into separate tables this summed `supplierPaymentAccountSign(r.kind) *
  // r.amountCdf` to net a Receive Cash off the Pay Supplier total in one combined figure — with
  // the two lists now completely separate there is nothing left to net, so this is just the sum of
  // the "CDF Paid"/"CDF Received" column itself.
  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + r.amountUsd, 0), [sorted]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  async function bulkApprove() {
    const targets = sorted.filter((r) => selectedIds.has(r.id) && r.status === "pending");
    if (targets.length === 0) { toast("Nothing to approve", isReceiveCash ? "None of the selected Receive Cash records are pending." : "None of the selected payments are pending."); return; }
    try {
      const results = await Promise.all(targets.map((r) => approveSupplierPayment(r.id)));
      const failed = results.filter((res) => !res.ok).length;
      const noun = isReceiveCash ? "record(s)" : "payment(s)";
      toast(failed === 0 ? "Approved" : "Some could not be approved", failed === 0 ? `${targets.length} ${noun} approved.` : `${targets.length - failed} succeeded, ${failed} failed — a common cause is one exceeding Available Cash once others were already deducted.`, failed === 0 ? "ok" : "err");
      clear();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    }
  }

  // Every export uses the exact same shared calculation as the UI (effectsOf ->
  // applyCurrencySettlementDirection) — never a separate export-side formula (§22). No kind/type
  // column any more (2026-09-22) — an export from this table is ALREADY exactly one kind (see the
  // `kind` prop/filter above), so a column that would read the same value on every row is dropped
  // rather than carried along as dead weight.
  const exportColumns = [isReceiveCash ? "Receive Cash #" : "Payment #", "Date", "Supplier", isReceiveCash ? "CDF Received" : "CDF Paid", isReceiveCash ? "USD Received" : "USD Paid", "Rate", "USD Effect", "CDF Effect", "Method", "Reference", "Branch", "Status", "User"];
  const exportRows = sorted.map((r) => {
    const eff = effectsOf(r);
    return [
      paymentNumber(r.seq), fmtDate(r.date), r.supplierName, r.amountCdf, r.amountUsd,
      r.exchangeRate ?? "—", eff.usd, eff.cdf,
      r.method, r.referenceNumber || "—", r.branchName || "—", r.status, r.createdByName,
    ];
  });
  // Never exports just `sorted` (whatever's currently loaded) — fetches the complete filtered
  // dataset fresh, on every export click, so CSV/Excel/PDF always match the real total. Scoped to
  // THIS table's own kind, same as every other data path here.
  const fetchAllExportRows = async () => {
    const data = await getSupplierPaymentsExportData({ kind, q: q || undefined, from: from || undefined, to: to || undefined, status: status !== "all" ? status : undefined });
    return data.rows.map((r) => {
      const eff = effectsOf(r);
      return [
        paymentNumber(r.seq), fmtDate(r.date), r.supplierName, r.amountCdf, r.amountUsd,
        r.exchangeRate ?? "—", eff.usd, eff.cdf,
        r.method, r.referenceNumber || "—", r.branchName || "—", r.status, r.createdByName,
      ];
    });
  };

  if (rows.length === 0) {
    return isReceiveCash
      ? <EmptyState icon="download" title="No cash received yet" description="Record cash received from a supplier to reduce their outstanding balance and increase Available Cash." />
      : <EmptyState icon="coins" title="No payments yet" description="Pay a supplier to reduce their outstanding balance and update Available Cash." />;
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
          {canExport && <ExportToolbar filename={isReceiveCash ? "supplier-receive-cash" : "supplier-payments"} title={isReceiveCash ? "Receive Cash" : "Supplier Payments"} columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      <BulkActionsBar count={selectedIds.size} onClear={clear}>
        {canApprove && <button className="btn btn-primary" onClick={bulkApprove}>Approve selected</button>}
      </BulkActionsBar>
      {sorted.length === 0 ? (
        <EmptyState icon="coins" title={isReceiveCash ? "No Receive Cash records match these filters" : "No payments match these filters"} action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th style={{ width: 32 }}><RowCheckbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} label="Select all" /></th>
              {h(isReceiveCash ? "Receive Cash #" : "Payment #", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Supplier", "supplier")}
              <SortableHeader label={isReceiveCash ? "CDF Received" : "CDF Paid"} sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label={isReceiveCash ? "USD Received" : "USD Paid"} sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}{h("USD Effect", "usdEffect")}{h("CDF Effect", "cdfEffect")}
              {h("Method", "method")}{h("Reference", "reference")}{h("Branch", "branch")}{h("Status", "status")}{h("User", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = effectsOf(r);
                return (
                <tr key={r.id}>
                  <td><RowCheckbox checked={isSelected(r.id)} onChange={() => toggle(r.id)} label={`Select ${isReceiveCash ? "Receive Cash" : "payment"} ${paymentNumber(r.seq)}`} /></td>
                  <td className="t-sub">{paymentNumber(r.seq)}</td>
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
                  <td><RowActions row={r} isReceiveCash={isReceiveCash} suppliers={suppliers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} onDeleted={handleDeleted} tz={tz} /></td>
                </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>{isReceiveCash ? "TOTAL RECEIVED" : "TOTAL PAID"}</td>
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
