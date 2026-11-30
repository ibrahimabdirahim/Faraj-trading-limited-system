"use client";
import { useMemo } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { fmtDate, fmtQty, declarerStockAdjustmentNumber, money, unitMoney } from "@/lib/format";

export type DeclarerStockAdjustmentRow = {
  id: string; seq: number; date: string; declarerName: string; productName: string; unit: string;
  quantity: number; quantityBefore: number; quantityAfter: number; reason: string; notes: string; createdByName: string;
  // The product's last purchase price on or before the adjustment (2026-11-28) — null = no purchase price recorded.
  unitPrice?: number | null; priceCurrency?: string | null;
};

const FILTER_DEFAULTS = { q: "", from: "", to: "" };
// r.date is "YYYY-MM-DD" — compared and sorted as a STRING, never round-tripped through Date (see StockAdjustmentsTable).
const SORTERS = {
  seq: (r: DeclarerStockAdjustmentRow) => r.seq, date: (r: DeclarerStockAdjustmentRow) => r.date, declarer: (r: DeclarerStockAdjustmentRow) => r.declarerName,
  product: (r: DeclarerStockAdjustmentRow) => r.productName, type: (r: DeclarerStockAdjustmentRow) => (r.quantity >= 0 ? "increase" : "decrease"), qty: (r: DeclarerStockAdjustmentRow) => r.quantity,
  before: (r: DeclarerStockAdjustmentRow) => r.quantityBefore, after: (r: DeclarerStockAdjustmentRow) => r.quantityAfter, reason: (r: DeclarerStockAdjustmentRow) => r.reason, user: (r: DeclarerStockAdjustmentRow) => r.createdByName,
};

// Read-only, immutable history of Declarer Stock Adjustments — filters, sorting and export like every other transaction list.
export default function DeclarerStockAdjustmentsTable({ rows, canExport }: { rows: DeclarerStockAdjustmentRow[]; canExport: boolean }) {
  const [{ q, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.declarerName} ${r.productName} ${r.reason} ${r.notes} ${r.createdByName} ${declarerStockAdjustmentNumber(r.seq)}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, from, to]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const exportColumns = ["Adjustment #", "Date", "Declarer", "Product", "Type", "Quantity", "Before", "After", "Last Purchase Price", "Value", "Currency", "Reason", "Notes", "By"];
  const exportRows = sorted.map((r) => [declarerStockAdjustmentNumber(r.seq), fmtDate(r.date), r.declarerName, r.productName, r.quantity >= 0 ? "Increase" : "Decrease", r.quantity, r.quantityBefore, r.quantityAfter, r.unitPrice ?? "No purchase price", r.unitPrice != null ? Math.abs(r.quantity) * r.unitPrice : "—", r.priceCurrency ?? "—", r.reason, r.notes || "—", r.createdByName]);

  if (rows.length === 0) return <EmptyState icon="transfer" title="No Declarer Stock adjustments yet" description="Use Stock Adjustment on the Declarer Stock card to correct a declarer's counted quantity or record damaged/lost goods." />;
  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search declarer, product, reason, notes…" width={280} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        <div style={{ flex: 1 }} />
        {canExport && sorted.length > 0 && <ExportToolbar filename="declarer-stock-adjustments" title="Declarer Stock Adjustments" columns={exportColumns} rows={exportRows} />}
      </div>
      {sorted.length === 0 ? <EmptyState icon="search" title="No adjustments match these filters" /> : (
        <div className="card table-wrap">
          <table>
            <thead><tr>{h("Adjustment #", "seq")}{h("Date", "date")}{h("Declarer", "declarer")}{h("Product", "product")}{h("Type", "type")}{h("Quantity", "qty", "num")}{h("Before", "before", "num")}{h("After", "after", "num")}<th className="num">Last Purchase Price</th><th className="num">Value</th>{h("Reason", "reason")}<th>Notes</th>{h("By", "user")}</tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{declarerStockAdjustmentNumber(r.seq)}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-name">{r.declarerName}</td>
                  <td>{r.productName}</td>
                  <td style={{ color: r.quantity < 0 ? "var(--crit)" : "var(--good)", fontWeight: 600 }}>{r.quantity >= 0 ? "Increase" : "Decrease"}</td>
                  <td className="num">{r.quantity > 0 ? "+" : ""}{fmtQty(r.quantity)} {r.unit}</td>
                  <td className="num">{fmtQty(r.quantityBefore)}</td>
                  <td className="num">{fmtQty(r.quantityAfter)}</td>
                  <td className="num">{r.unitPrice != null && r.priceCurrency ? unitMoney(r.unitPrice, r.priceCurrency as "CDF" | "USD") : <span className="t-sub">No purchase price</span>}</td>
                  <td className="num">{r.unitPrice != null && r.priceCurrency ? money(Math.abs(r.quantity) * r.unitPrice, r.priceCurrency as "CDF" | "USD") : "—"}</td>
                  <td>{r.reason}</td>
                  <td className="t-sub" style={{ whiteSpace: "pre-wrap", maxWidth: 280 }}>{r.notes || "—"}</td>
                  <td className="t-sub">{r.createdByName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
