"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, fmt, fmtQty } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";

export type StockAdjustmentRow = {
  id: string; date: string; branchName: string; productName: string; quantity: number;
  value: number | null; currency: string | null; exchangeRate: number | null; note: string;
};

const FILTER_DEFAULTS = { q: "", from: "", to: "" };
const SORTERS = { date: (r: StockAdjustmentRow) => new Date(r.date).getTime(), qty: (r: StockAdjustmentRow) => r.quantity };

// Read-only history of every Stock Adjustment (StockMovement type="adjustment") — this feature
// had no list/report view anywhere before this page; StockAdjustmentForm is create-only. Mirrors
// BranchDispatchesTable's own filter/sort/export pattern exactly, so this reads as the same kind
// of page as every other transaction list in the app rather than a one-off.
export default function StockAdjustmentsTable({ rows, canExport }: { rows: StockAdjustmentRow[]; canExport: boolean }) {
  const [{ q, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.branchName} ${r.productName} ${r.note}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && new Date(r.date) < new Date(from + "T00:00:00")) return false;
    if (to && new Date(r.date) > new Date(to + "T23:59:59")) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<StockAdjustmentRow, "date" | "qty">(filtered, SORTERS, { key: "date", dir: "desc" });

  // Exchange Rate/Equivalent are purely informational — the transaction's own snapshotted rate,
  // "—" when none was recorded (most rows, since Value/Currency are optional on Stock
  // Adjustment). Quantity itself is entirely unaffected — this table never recalculates it.
  const exportColumns = ["Date", "Branch", "Product", "Type", "Quantity", "Value", "Currency", "Exchange Rate", "Equivalent", "Note"];
  const exportRows = sorted.map((r) => {
    const equivalent = r.value != null && r.currency && r.exchangeRate ? convertOneWay(r.value, r.currency as "CDF" | "USD", r.exchangeRate) : null;
    const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
    return [
      fmtDate(new Date(r.date)), r.branchName, r.productName, r.quantity >= 0 ? "Increase" : "Decrease", r.quantity,
      r.value ?? "—", r.currency ?? "—", r.exchangeRate ?? "—",
      equivalent !== null ? `${otherCurrency} ${equivalent.toLocaleString()}` : "—", r.note || "—",
    ];
  });

  if (rows.length === 0) {
    return <EmptyState icon="transfer" title="No stock adjustments yet" description="Use Stock Adjustment on the Inventory page to record a physical count discrepancy or damaged/lost goods." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search branch, product, note…" width={260} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        <div style={{ flex: 1 }} />
        {canExport && sorted.length > 0 && <ExportToolbar filename="stock-adjustments" title="Stock Adjustments" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No adjustments match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Branch</th><th>Product</th><th>Type</th>
              <SortableHeader label="Quantity" sortKey="qty" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Value</th><th>Exchange Rate</th><th>Equivalent</th><th>Note</th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const equivalent = r.value != null && r.currency && r.exchangeRate ? convertOneWay(r.value, r.currency as "CDF" | "USD", r.exchangeRate) : null;
                const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
                return (
                  <tr key={r.id}>
                    <td>{fmtDate(new Date(r.date))}</td>
                    <td>{r.branchName}</td>
                    <td className="t-name">{r.productName}</td>
                    <td>{r.quantity >= 0 ? "Increase" : "Decrease"}</td>
                    <td className="num">{fmtQty(Math.abs(r.quantity))}</td>
                    <td className="num">{r.value != null && r.currency ? `${fmt(r.value)} ${r.currency}` : "—"}</td>
                    <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                    <td className="num">{equivalent !== null ? `${otherCurrency} ${fmt(equivalent)}` : "—"}</td>
                    <td>{r.note || "—"}</td>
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
