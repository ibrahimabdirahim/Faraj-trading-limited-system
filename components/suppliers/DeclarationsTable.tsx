"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import SortableHeader from "@/components/shared/SortableHeader";
import StatusBadge from "@/components/shared/StatusBadge";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useSortableRows } from "@/lib/useSortableRows";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { deleteDeclaration } from "@/app/actions";
import { fmtDate, money, fmt } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import DeclarationForm from "./DeclarationForm";

export type DeclarationRow = {
  id: string; version: number; declarationNumber: string; supplierId: string; supplierName: string;
  date: string; reference: string; currency: string; totalAmount: number; exchangeRate: number | null; paid: number; outstanding: number;
  status: string; goodsReceiptCount: number; notes: string;
  products: { productName: string; quantity: number }[];
};

const FILTER_DEFAULTS = { q: "", status: "all" };
const STATUS_TONE = { open: "approved", closed: "missing" } as const;

function RowActions({ row, suppliers, canEdit, canDelete, onDeleted }: {
  row: DeclarationRow; suppliers: { id: string; name: string }[]; canEdit: boolean; canDelete: boolean;
  // Removes this row from DeclarationsTable's own client-side state directly instead of
  // router.refresh() on delete — see SuppliersTable's own comment for why.
  onDeleted: (id: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <Link href={`/suppliers/declarations/${row.id}`} className="icon-btn" title="View details" aria-label="View details"><Icon name="eye" size={15} /></Link>
      {canEdit && (
        <DeclarationForm
          suppliers={suppliers}
          declaration={{ id: row.id, version: row.version, declarationNumber: row.declarationNumber, supplierId: row.supplierId, date: row.date, reference: row.reference, currency: row.currency, totalAmount: row.totalAmount, exchangeRate: row.exchangeRate, notes: row.notes, status: row.status }}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this declaration?"
          description={row.goodsReceiptCount > 0 || row.products.length > 0 || row.paid > 0
            ? `${row.declarationNumber} has linked goods received or payment history — it will be archived (hidden from lists) rather than erased, keeping that history intact.`
            : `This removes ${row.declarationNumber} from ${row.supplierName}. This can't be undone.`}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDeclaration(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Declaration deleted", row.declarationNumber); onDeleted(row.id); }}
        />
      )}
    </div>
  );
}

// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via a Date object (see lib/format.ts's
// fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = { date: (r: DeclarationRow) => r.date, total: (r: DeclarationRow) => r.totalAmount, outstanding: (r: DeclarationRow) => r.outstanding };

export default function DeclarationsTable({ rows: initialRows, suppliers, canEdit, canDelete, canExport, trashedCount = 0 }: {
  rows: DeclarationRow[]; suppliers: { id: string; name: string }[]; canEdit: boolean; canDelete: boolean; canExport?: boolean; trashedCount?: number;
}) {
  // Own copy of the row list so a delete can remove just that one row directly instead of
  // forcing a router.refresh() — see SuppliersTable's own comment for the full reasoning.
  const [rows, setRows] = useState(initialRows);
  const [syncedFrom, setSyncedFrom] = useState(initialRows);
  if (syncedFrom !== initialRows) {
    setSyncedFrom(initialRows);
    setRows(initialRows);
  }
  function handleDeleted(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }

  const [{ q, status }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.declarationNumber} ${r.supplierName} ${r.reference}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && r.status !== status) return false;
    return true;
  }), [rows, q, status]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<DeclarationRow, "date" | "total" | "outstanding">(filtered, SORTERS, { key: "date", dir: "desc" });

  // Exchange Rate/Equivalent are purely informational — the transaction's own snapshotted rate
  // (never today's current rate), "—" when none was recorded.
  const exportColumns = ["Declaration #", "Supplier", "Date", "Products", "Currency", "Total", "Exchange Rate", "Equivalent", "Paid", "Outstanding", "Status"];
  const exportRows = sorted.map((r) => {
    const equivalent = r.exchangeRate ? convertOneWay(r.totalAmount, r.currency as "CDF" | "USD", r.exchangeRate) : null;
    const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
    return [
      r.declarationNumber, r.supplierName, fmtDate(r.date), r.products.map((p) => `${p.productName} ×${p.quantity}`).join("; ") || "—", r.currency, r.totalAmount,
      r.exchangeRate ?? "—", equivalent !== null ? `${otherCurrency} ${equivalent.toLocaleString()}` : "—", r.paid, r.outstanding, r.status,
    ];
  });

  if (rows.length === 0) {
    return <EmptyState icon="file" title="No declarations yet" description="Create a Declaration to track a supplier's import/customs shipment as its own payable obligation." />;
  }
  const active = !!(q || status !== "all");
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search declaration #, supplier, reference…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} />
          </div>
          {active && <button className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="declarations" title="Declarations" columns={exportColumns} rows={exportRows} />}
          {canDelete && <Link href="/suppliers/declarations/trash" className="btn"><Icon name="trash" className="ico" size={15} />Trash{trashedCount > 0 ? ` (${trashedCount})` : ""}</Link>}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="file" title="No declarations match these filters" action={<button className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Declaration #</th><th>Supplier</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="Total" sortKey="total" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Rate</th><th>Equivalent</th>
              <th>Paid</th>
              <SortableHeader label="Outstanding" sortKey="outstanding" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Products</th><th>Status</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                // Purely informational — the transaction's own snapshotted rate (never today's
                // current rate), "—" when none was recorded.
                const equivalent = r.exchangeRate ? convertOneWay(r.totalAmount, r.currency as "CDF" | "USD", r.exchangeRate) : null;
                const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
                return (
                  <tr key={r.id}>
                    <td className="t-name">{r.declarationNumber}</td>
                    <td className="t-sub">{r.supplierName}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td className="num">{money(r.totalAmount, r.currency as "CDF" | "USD")}</td>
                    <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                    <td className="num">{equivalent !== null ? `${otherCurrency} ${fmt(equivalent)}` : "—"}</td>
                    <td className="num">{money(r.paid, r.currency as "CDF" | "USD")}</td>
                    <td className="num" style={{ fontWeight: 700, color: r.outstanding > 0 ? "var(--crit)" : undefined }}>{money(r.outstanding, r.currency as "CDF" | "USD")}</td>
                    <td className="t-sub">{r.products.length === 0 ? "—" : r.products.map((p) => `${p.productName} ×${p.quantity}`).join(", ")}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={r.status === "open" ? "Open" : "Closed"} /></td>
                    <td><RowActions row={r} suppliers={suppliers} canEdit={canEdit} canDelete={canDelete} onDeleted={handleDeleted} /></td>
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
