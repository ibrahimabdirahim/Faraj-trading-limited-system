"use client";
import { useMemo, useState } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, fmt, goodsSettlementNumber } from "@/lib/format";
import GoodsSettlementRowActions, { type GoodsSettlementRow } from "./GoodsSettlementRowActions";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "", from: "", to: "" };
const SORTERS = { date: (r: GoodsSettlementRow) => new Date(r.date).getTime(), value: (r: GoodsSettlementRow) => r.totalValue };

export default function GoodsSettlementsTable({
  rows: initialRows, suppliers, branches, branchNames, canEdit, canApprove, canDelete, canExport, products, canCreateProduct,
}: {
  rows: GoodsSettlementRow[]; suppliers: Supplier[]; branches: Branch[]; branchNames: Record<string, string>;
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean;
  products: ProductOption[]; canCreateProduct: boolean;
}) {
  // Own copy of the row list so a delete can remove just that one row directly instead of
  // forcing a router.refresh() — see SuppliersTable's own comment for the full reasoning
  // (a full route refresh re-suspends this page under the shared
  // app/(app)/suppliers/loading.tsx skeleton, which produced "No settlements match these
  // filters" on delete). Render-time resync (not an effect) if the server ever sends fresh
  // `initialRows` for an unrelated reason.
  const [rows, setRows] = useState(initialRows);
  const [syncedFrom, setSyncedFrom] = useState(initialRows);
  if (syncedFrom !== initialRows) {
    setSyncedFrom(initialRows);
    setRows(initialRows);
  }
  function handleDeleted(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }

  const [{ q, status, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.supplierName} ${branchNames[r.branchId] ?? ""} ${r.notes}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && new Date(r.date) < new Date(from + "T00:00:00")) return false;
    if (to && new Date(r.date) > new Date(to + "T23:59:59")) return false;
    return true;
  }), [rows, status, q, branchNames, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<GoodsSettlementRow, "date" | "value">(filtered, SORTERS, { key: "date", dir: "desc" });

  // Totals over the currently visible (filtered/sorted) rows, CDF/USD summed independently — a
  // settlement is single-currency per row, so this is just a per-currency bucket sum.
  const totalCdf = useMemo(() => sorted.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.totalValue, 0), [sorted]);
  const totalUsd = useMemo(() => sorted.filter((r) => r.currency === "USD").reduce((a, r) => a + r.totalValue, 0), [sorted]);

  const exportColumns = ["Reference", "Date", "Supplier", "Branch", "Value", "Currency", "Line Items", "Status", "Notes"];
  const exportRows = sorted.map((r) => [goodsSettlementNumber(r.seq), fmtDate(new Date(r.date)), r.supplierName, branchNames[r.branchId] ?? "—", r.totalValue, r.currency, r.lines.length, STATUS_LABEL[r.status] ?? r.status, r.notes || "—"]);

  if (rows.length === 0) {
    return <EmptyState icon="truck" title="No goods settlements yet" description="Record a Goods Settlement when a supplier takes physical goods instead of a cash payment." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {["", "draft", "submitted", "approved", "rejected", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setFilter("status", s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search supplier, branch, notes…" width={260} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        {canExport && sorted.length > 0 && <ExportToolbar filename="supplier-goods-settlements" title="Supplier Goods Settlements" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No settlements match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Reference</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Supplier</th><th>Branch</th>
              <SortableHeader label="Value" sortKey="value" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Line Items</th><th>Status</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{goodsSettlementNumber(r.seq)}</td>
                  <td className="num">{fmtDate(new Date(r.date))}</td>
                  <td className="t-sub">{r.supplierName}</td>
                  <td className="t-sub">{branchNames[r.branchId] ?? "—"}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{r.currency === "USD" ? "$" : ""}{fmt(r.totalValue)}{r.currency === "CDF" ? " FC" : ""}</td>
                  <td className="t-sub">{r.lines.length}</td>
                  <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                  <td><GoodsSettlementRowActions row={r} suppliers={suppliers} branches={branches} branchName={branchNames[r.branchId] ?? "—"} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} products={products} canCreateProduct={canCreateProduct} onDeleted={handleDeleted} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL SETTLEMENT VALUE</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : ""}{totalCdf > 0 && totalUsd > 0 ? " · " : ""}{totalUsd > 0 ? `$${fmt(totalUsd)}` : ""}{totalCdf === 0 && totalUsd === 0 ? "—" : ""}</td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
    </>
  );
}
