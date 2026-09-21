"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import { fmt } from "@/lib/format";
import type { StockStatus } from "@/lib/stockStatus";

export type LowStockRow = { productId: string; productName: string; unit: string; centralStock: number; minimumStock: number; difference: number; status: StockStatus };

const STOCK_STATUS_TONE = { Normal: "approved", "Low Stock": "pending", "Out of Stock": "blocked" } as const;

// The Products page's Low Stock KPI (2026-09-07) — same `.kpi-v2` markup SummaryCard renders
// (non-compact, matching every other card on this specific page), duplicated here rather than
// adding an onClick prop to that shared, mostly-server-rendered component, since this card needs
// real client interactivity (a modal) SummaryCard's plain function-component shape doesn't
// support. `rows` is already fully computed server-side (see getProductStockLevels in
// lib/distribution.ts, the one canonical Central Stock engine) and pre-filtered to non-Normal
// products — this component only renders what it's given, never recomputes stock itself.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  product: (r: LowStockRow) => r.productName, stock: (r: LowStockRow) => r.centralStock, minimum: (r: LowStockRow) => r.minimumStock,
  difference: (r: LowStockRow) => r.difference, status: (r: LowStockRow) => r.status,
};

export default function LowStockCard({ rows, anyThresholdConfigured }: { rows: LowStockRow[]; anyThresholdConfigured: boolean }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const [open, setOpen] = useState(false);
  const count = rows.length;
  // "0 · nothing to reorder" is only a meaningful claim once at least one product actually has a
  // reorder level set — computeStockStatus (lib/stockStatus.ts) never flags a product with no
  // threshold no matter how low its real stock is, so an empty catalogue-wide count here could
  // otherwise just as easily mean "nobody has configured reordering yet", not "stock is healthy".
  const noThresholdsYet = count === 0 && !anyThresholdConfigured;

  return (
    <>
      <button
        type="button"
        className="card kpi-v2 hover-lift fade-in-up"
        style={{ cursor: "pointer", textAlign: "left", border: "none", width: "100%" }}
        onClick={() => setOpen(true)}
      >
        <div className="kpi-top">
          <div className="kpi-ico" style={{ background: "var(--warn-soft)", color: "var(--warn)" }}><Icon name="alert" size={15} /></div>
          <div className="kpi-label">Low stock</div>
        </div>
        <div className="kpi-val">{count}<span className="unit">{noThresholdsYet ? "no reorder levels set" : count === 0 ? "nothing to reorder" : count === 1 ? "product needs attention" : "products below reorder level"}</span></div>
      </button>

      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 680 }}>
            <div className="modal-head"><Icon name="alert" size={20} stroke={2} /><h3>Products Below Reorder Level</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body" style={{ maxHeight: "65vh", overflowY: "auto" }}>
              {noThresholdsYet ? (
                <EmptyState icon="alert" title="No reorder levels set" description="No product has a minimum stock level configured yet, so none can be flagged as low. Set one on a product to start tracking it here." />
              ) : count === 0 ? (
                <EmptyState icon="alert" title="Nothing to reorder" description="Every product with a reorder level is currently at or above it." />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr>
                      {h("Product", "product")}{h("Central Stock", "stock", "num")}{h("Minimum Stock", "minimum", "num")}{h("Difference", "difference", "num")}{h("Status", "status")}
                    </tr></thead>
                    <tbody>
                      {sorted.map((r) => (
                        <tr key={r.productId}>
                          <td className="t-name">{r.productName}</td>
                          <td className="num">{fmt(r.centralStock)} {r.unit}</td>
                          <td className="num">{fmt(r.minimumStock)} {r.unit}</td>
                          <td className="num" style={{ color: "var(--crit)", fontWeight: 600 }}>{fmt(r.difference)}</td>
                          <td><StatusBadge status={r.status} tone={STOCK_STATUS_TONE[r.status]} label={r.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-foot"><button className="btn btn-primary" onClick={() => setOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}
