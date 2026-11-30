"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, fmt, fmtQty, unitMoney } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";

export type StockAdjustmentRow = {
  id: string; date: string; branchName: string; productName: string; quantity: number;
  value: number | null; currency: string | null; exchangeRate: number | null; note: string;
  // Set when the row stored no value: its value is quantity × this last purchase price (2026-11-28).
  lastPurchaseUnitPrice?: number | null;
};

const FILTER_DEFAULTS = { q: "", from: "", to: "" };
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via `new Date(r.date)` (see
// lib/format.ts's fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = {
  date: (r: StockAdjustmentRow) => r.date, branch: (r: StockAdjustmentRow) => r.branchName, product: (r: StockAdjustmentRow) => r.productName,
  type: (r: StockAdjustmentRow) => (r.quantity >= 0 ? "increase" : "decrease"), qty: (r: StockAdjustmentRow) => r.quantity,
  value: (r: StockAdjustmentRow) => r.value, rate: (r: StockAdjustmentRow) => r.exchangeRate,
  // Same figure the Equivalent cell shows — the value at the adjustment's OWN stored rate.
  equivalent: (r: StockAdjustmentRow) => (r.value != null && r.currency && r.exchangeRate ? convertOneWay(r.value, r.currency as "CDF" | "USD", r.exchangeRate) : null),
  note: (r: StockAdjustmentRow) => r.note,
};

// Read-only history of every Stock Adjustment (StockMovement type="adjustment") — this feature
// had no list/report view anywhere before this page; StockAdjustmentForm is create-only. Mirrors
// BranchDispatchesTable's own filter/sort/export pattern exactly, so this reads as the same kind
// of page as every other transaction list in the app rather than a one-off.
export default function StockAdjustmentsTable({ rows, canExport }: { rows: StockAdjustmentRow[]; canExport: boolean }) {
  const [{ q, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.branchName} ${r.productName} ${r.note}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Exchange Rate/Equivalent are purely informational — the transaction's own snapshotted rate,
  // "—" when none was recorded (most rows, since Value/Currency are optional on Stock
  // Adjustment). Quantity itself is entirely unaffected — this table never recalculates it.
  const exportColumns = ["Date", "Branch", "Product", "Type", "Quantity", "Value", "Currency", "Value Basis", "Exchange Rate", "Equivalent", "Note"];
  const exportRows = sorted.map((r) => {
    const equivalent = r.value != null && r.currency && r.exchangeRate ? convertOneWay(r.value, r.currency as "CDF" | "USD", r.exchangeRate) : null;
    const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
    return [
      fmtDate(r.date), r.branchName, r.productName, r.quantity >= 0 ? "Increase" : "Decrease", r.quantity,
      r.value ?? "—", r.currency ?? "—", r.lastPurchaseUnitPrice != null ? `Last purchase price ${r.lastPurchaseUnitPrice}` : r.value != null ? "Entered" : "No purchase price", r.exchangeRate ?? "—",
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
              {h("Branch", "branch")}{h("Product", "product")}{h("Type", "type")}
              <SortableHeader label="Quantity" sortKey="qty" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Value", "value")}{h("Exchange Rate", "rate")}{h("Equivalent", "equivalent")}{h("Note", "note")}
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const equivalent = r.value != null && r.currency && r.exchangeRate ? convertOneWay(r.value, r.currency as "CDF" | "USD", r.exchangeRate) : null;
                const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
                return (
                  <tr key={r.id}>
                    <td>{fmtDate(r.date)}</td>
                    <td>{r.branchName}</td>
                    <td className="t-name">{r.productName}</td>
                    <td>{r.quantity >= 0 ? "Increase" : "Decrease"}</td>
                    <td className="num">{fmtQty(Math.abs(r.quantity))}</td>
                    <td className="num">{r.value != null && r.currency ? `${fmt(r.value)} ${r.currency}` : <span className="t-sub">No purchase price</span>}{r.lastPurchaseUnitPrice != null && r.currency && <span className="valuation-note">at last purchase price {unitMoney(r.lastPurchaseUnitPrice, r.currency as "CDF" | "USD")}</span>}</td>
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
