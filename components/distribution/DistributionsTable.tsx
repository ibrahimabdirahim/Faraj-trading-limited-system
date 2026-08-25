"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmt, fmtDate, distributionNumber } from "@/lib/format";
import DistributionRowActions, { type DistributionRow } from "./DistributionRowActions";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

type Option = { id: string; name: string };
type StockRow = { productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", completed: "Completed", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "pending", completed: "approved", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "", from: "", to: "" };
// Module-level, not inline — useSortableRows depends on this staying stable across renders.
const SORTERS = { date: (r: DistributionRow) => r.date.getTime(), qty: (r: DistributionRow) => r.totalQtySent };

// Same "CDF · $USD, both only if both present" join used everywhere else money totals mix
// currencies — never blended into one number.
function stockValueLabel(cdf: number, usd: number): string {
  const parts: string[] = [];
  if (cdf) parts.push(`${fmt(cdf)} CDF`);
  if (usd) parts.push(`$${fmt(usd, 2)}`);
  return parts.join(" · ") || "0 CDF";
}

export default function DistributionsTable({
  rows, warehouses, branches, products, stockByWarehouse, canEdit, canApprove, canDelete, canExport, canCreateProduct,
}: {
  rows: DistributionRow[]; warehouses: Option[]; branches: Option[]; products: ProductOption[];
  stockByWarehouse: Record<string, StockRow[]>;
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; canCreateProduct: boolean;
}) {
  const [{ q, status, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.warehouseName} ${r.branchNames.join(" ")} ${r.createdByName}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && r.date < new Date(from + "T00:00:00")) return false;
    if (to && r.date > new Date(to + "T23:59:59")) return false;
    return true;
  }), [rows, status, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<DistributionRow, "date" | "qty">(filtered, SORTERS, { key: "date", dir: "desc" });

  const exportColumns = ["Reference", "Date", "Warehouse", "Branch(es)", "Products", "Qty", "Stock Value (CDF)", "Stock Value (USD)", "Status", "Created By"];
  const exportRows = sorted.map((r) => [distributionNumber(r.seq), fmtDate(r.date), r.warehouseName, r.branchNames.join(", "), r.lineCount, r.totalQtySent, r.totalStockValueCdf, r.totalStockValueUsd, STATUS_LABEL[r.status] ?? r.status, r.createdByName]);

  if (rows.length === 0) {
    return <EmptyState icon="transfer" title="No distributions yet" description="Create a distribution to send warehouse stock to a branch." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {["", "draft", "submitted", "approved", "completed", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setFilter("status", s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search warehouse, branch, creator…" width={240} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        {canExport && sorted.length > 0 && <ExportToolbar filename="distributions" title="Product Distributions" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No distributions match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Reference</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Warehouse</th><th>Branch</th><th>Products</th>
              <SortableHeader label="Qty" sortKey="qty" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th className="num">Stock Value</th>
              <th>Status</th><th>Created By</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{distributionNumber(r.seq)}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-sub">{r.warehouseName}</td>
                  <td className="t-sub" title={r.branchNames.join(", ")}>
                    {r.branchNames.length <= 2 ? r.branchNames.join(", ") : `${r.branchNames.slice(0, 2).join(", ")} +${r.branchNames.length - 2} more`}
                  </td>
                  <td className="t-sub">{r.lineCount} product{r.lineCount === 1 ? "" : "s"}</td>
                  <td className="num">{fmt(r.totalQtySent)}</td>
                  <td className="num">{stockValueLabel(r.totalStockValueCdf, r.totalStockValueUsd)}</td>
                  <td>
                    <StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} />
                    {r.hasDiscrepancy && <span className="status blocked" style={{ marginLeft: 6 }}><i />Discrepancy</span>}
                  </td>
                  <td className="t-sub">{r.createdByName}</td>
                  <td>
                    <DistributionRowActions
                      row={r} warehouses={warehouses} branches={branches} products={products} stockByWarehouse={stockByWarehouse}
                      canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canCreateProduct={canCreateProduct}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
