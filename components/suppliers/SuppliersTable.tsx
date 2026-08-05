"use client";
import { useMemo } from "react";
import { fmt, fmtDate } from "@/lib/format";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import AddSupplierForm from "./AddSupplierForm";
import SupplierRowActions from "./SupplierRowActions";
import type { SupplierBalance } from "@/lib/metrics";

const FILTER_DEFAULTS = { q: "", status: "all" };
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = { name: (s: SupplierBalance) => s.name, balance: (s: SupplierBalance) => s.balanceCdf };

export default function SuppliersTable({ suppliers, canCreate, canEdit, canDelete, canExport }: { suppliers: SupplierBalance[]; canCreate: boolean; canEdit: boolean; canDelete: boolean; canExport?: boolean }) {
  const [{ q, status }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => suppliers.filter((s) => {
    if (q && !`${s.name} ${s.company} ${s.contactPerson}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && s.status !== status) return false;
    return true;
  }), [suppliers, q, status]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<SupplierBalance, "name" | "balance">(filtered, SORTERS);

  const exportColumns = ["Supplier", "Company", "Contact", "Phone", "Status", "Outstanding CDF", "Outstanding USD", "Last Purchase"];
  const exportRows = sorted.map((s) => [s.name, s.company || "—", s.contactPerson || "—", s.phone || "—", s.status, s.balanceCdf, s.balanceUsd, s.lastPurchaseAt ? fmtDate(s.lastPurchaseAt) : "—"]);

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
              <th>Company</th><th>Contact</th><th>Phone</th><th>Status</th>
              <SortableHeader label="Outstanding Balance" sortKey="balance" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Last Purchase</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((s) => (
                <tr key={s.id}>
                  <td className="t-name">{s.name}</td>
                  <td className="t-sub">{s.company || "—"}</td>
                  <td className="t-sub">{s.contactPerson || "—"}</td>
                  <td className="t-sub">{s.phone || "—"}</td>
                  <td><StatusBadge status={s.status} tone={s.status === "Active" ? "approved" : "missing"} /></td>
                  <td className="num">{fmt(s.balanceCdf)} FC{s.balanceUsd ? ` · $${fmt(s.balanceUsd)}` : ""}</td>
                  <td className="num">{s.lastPurchaseAt ? fmtDate(s.lastPurchaseAt) : "—"}</td>
                  <td><SupplierRowActions supplier={s} canEdit={canEdit} canDelete={canDelete} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
