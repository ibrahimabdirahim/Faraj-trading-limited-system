"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, fmt, goodsSettlementNumber } from "@/lib/format";
import GoodsSettlementRowActions, { type GoodsSettlementRow } from "./GoodsSettlementRowActions";

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };
type Product = { id: string; name: string; unit: string };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "" };
const SORTERS = { date: (r: GoodsSettlementRow) => new Date(r.date).getTime(), value: (r: GoodsSettlementRow) => r.totalValue };

export default function GoodsSettlementsTable({
  rows, suppliers, branches, products, branchNames, canEdit, canApprove, canDelete, canExport,
}: {
  rows: GoodsSettlementRow[]; suppliers: Supplier[]; branches: Branch[]; products: Product[]; branchNames: Record<string, string>;
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean;
}) {
  const [{ q, status }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.supplierName} ${branchNames[r.branchId] ?? ""} ${r.notes}`.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  }), [rows, status, q, branchNames]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<GoodsSettlementRow, "date" | "value">(filtered, SORTERS, { key: "date", dir: "desc" });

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
                  <td><GoodsSettlementRowActions row={r} suppliers={suppliers} branches={branches} products={products} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
