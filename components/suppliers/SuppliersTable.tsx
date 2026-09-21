"use client";
import { useMemo, useState } from "react";
import { fmtDate, money, negColor } from "@/lib/format";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import AddSupplierForm from "./AddSupplierForm";
import SupplierRowActions from "./SupplierRowActions";
import { supplierPaymentStatus, type SupplierBalance, type SupplierPaymentStatus } from "@/lib/metrics";

const FILTER_DEFAULTS = { q: "", status: "all", paymentStatus: "all" };
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = {
  name: (s: SupplierBalance) => s.name, company: (s: SupplierBalance) => s.company, contact: (s: SupplierBalance) => s.contactPerson,
  phone: (s: SupplierBalance) => s.phone, status: (s: SupplierBalance) => s.status, payment: (s: SupplierBalance) => supplierPaymentStatus(s),
  balance: (s: SupplierBalance) => s.balanceCdf, lastPurchase: (s: SupplierBalance) => s.lastPurchaseAt,
};
// Same tone vocabulary the Dashboard's Supplier Overview chart uses for its slice colors
// (approved=--good, pending=--warn, blocked=--crit) — clicking a slice links here with a
// matching paymentStatus, so the badge a supplier gets in this table is the same color as the
// slice it came from.
const PAYMENT_TONE: Record<SupplierPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const PAYMENT_LABEL: Record<SupplierPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };

export default function SuppliersTable({ suppliers: initialSuppliers, canCreate, canEdit, canDelete, canExport, tz }: { suppliers: SupplierBalance[]; canCreate: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean; tz: string }) {
  const [{ q, status, paymentStatus }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  // Own copy of the row list instead of reading `initialSuppliers` directly, so a delete can
  // remove just that one row from THIS state — see handleDeleted below for why: calling
  // router.refresh() after a delete re-suspends this whole page under the shared
  // app/(app)/suppliers/loading.tsx skeleton, which is what actually produced "No suppliers
  // match these filters" flashing up (a stale, momentarily-empty filtered view during the
  // refetch), not a real absence of matching suppliers. Render-time resync (not an effect) if
  // the server ever sends fresh `initialSuppliers` for an unrelated reason (e.g. this page is
  // revisited via back/forward nav) — same pattern as lib/useLoadMore.ts.
  const [suppliers, setSuppliers] = useState(initialSuppliers);
  const [syncedFrom, setSyncedFrom] = useState(initialSuppliers);
  if (syncedFrom !== initialSuppliers) {
    setSyncedFrom(initialSuppliers);
    setSuppliers(initialSuppliers);
  }
  function handleDeleted(id: string) {
    setSuppliers((prev) => prev.filter((s) => s.id !== id));
  }

  const filtered = useMemo(() => suppliers.filter((s) => {
    if (q && !`${s.name} ${s.company} ${s.contactPerson}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && s.status !== status) return false;
    if (paymentStatus !== "all" && supplierPaymentStatus(s) !== paymentStatus) return false;
    return true;
  }), [suppliers, q, status, paymentStatus]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS);

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const exportColumns = ["Supplier", "Company", "Contact", "Phone", "Status", "Payment Status", "Outstanding CDF", "Outstanding USD", "Last Purchase"];
  const exportRows = sorted.map((s) => [s.name, s.company || "—", s.contactPerson || "—", s.phone || "—", s.status, PAYMENT_LABEL[supplierPaymentStatus(s)], s.balanceCdf, s.balanceUsd, s.lastPurchaseAt ? fmtDate(s.lastPurchaseAt) : "—"]);

  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 200 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Name, company, contact…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "Active", label: "Active" }, { value: "Inactive", label: "Inactive" }]} />
          </div>
          <div className="fg" style={{ minWidth: 160 }}>
            <label className="field-label">Payment Status</label>
            <EntityFilter value={paymentStatus} onChange={(v) => setFilter("paymentStatus", v)} allLabel="Any payment status" options={[{ value: "paid", label: "Paid" }, { value: "partial", label: "Partially Paid" }, { value: "unpaid", label: "Unpaid" }]} />
          </div>
          {canExport && sorted.length > 0 && <ExportToolbar filename="suppliers" title="Suppliers" columns={exportColumns} rows={exportRows} />}
        </div>
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          icon="truck"
          title={suppliers.length === 0 ? "No suppliers yet" : "No suppliers match these filters"}
          description={suppliers.length === 0 ? "Add your first supplier to start recording purchases and payments." : "Try a different search or status."}
          action={suppliers.length === 0 && canCreate ? <AddSupplierForm /> : undefined}
        />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <SortableHeader label="Supplier" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Company", "company")}{h("Contact", "contact")}{h("Phone", "phone")}{h("Status", "status")}{h("Payment", "payment")}
              <SortableHeader label="Outstanding Balance" sortKey="balance" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Last Purchase", "lastPurchase")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((s) => {
                const payment = supplierPaymentStatus(s);
                return (
                <tr key={s.id}>
                  <td className="t-name">{s.name}</td>
                  <td className="t-sub">{s.company || "—"}</td>
                  <td className="t-sub">{s.contactPerson || "—"}</td>
                  <td className="t-sub">{s.phone || "—"}</td>
                  <td><StatusBadge status={s.status} tone={s.status === "Active" ? "approved" : "missing"} /></td>
                  <td><StatusBadge status={payment} tone={PAYMENT_TONE[payment]} label={PAYMENT_LABEL[payment]} /></td>
                  <td className="num">
                    <span style={{ color: negColor(s.balanceCdf) }}>{money(s.balanceCdf, "CDF")}</span>
                    {s.balanceUsd ? <> · <span style={{ color: negColor(s.balanceUsd) }}>{money(s.balanceUsd, "USD")}</span></> : null}
                  </td>
                  <td className="num">{s.lastPurchaseAt ? fmtDate(s.lastPurchaseAt) : "—"}</td>
                  <td><SupplierRowActions supplier={s} canEdit={canEdit} canDelete={canDelete} onDeleted={handleDeleted} tz={tz} /></td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
