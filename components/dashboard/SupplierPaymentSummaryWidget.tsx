"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import SupplierDetailModal from "@/components/suppliers/SupplierDetailModal";
import { compact, fmtDate } from "@/lib/format";
import type { SupplierPaymentSummary, SupplierPaymentSummaryRow, SupplierPaymentStatus } from "@/lib/metrics";

// Same tone vocabulary used everywhere else in the app for this exact 3-state semantic
// (approved=--good, pending=--warn, blocked=--crit) — subtle badges, not bright backgrounds,
// matching StatusBadge's existing `.status.<tone>` styling (soft-tinted, not solid fills).
const TONE: Record<SupplierPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const LABEL: Record<SupplierPaymentStatus, string> = { paid: "Paid", partial: "Partial", unpaid: "Unpaid" };

function dualAmount(cdf: number, usd: number): string {
  return `${compact(cdf)} CDF${usd ? ` · $${compact(usd)}` : ""}`;
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 9, color: "var(--muted)", fontWeight: 600, textTransform: "uppercase", letterSpacing: ".02em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
      <div className="num" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{value}</div>
    </div>
  );
}

function RowTooltip({ row }: { row: SupplierPaymentSummaryRow }) {
  return (
    <div style={{
      position: "absolute", right: 0, top: "100%", marginTop: 4, zIndex: 5, width: 200,
      background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8,
      padding: "8px 10px", boxShadow: "var(--shadow)", fontSize: 11, pointerEvents: "none",
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 3 }}><span style={{ color: "var(--muted)" }}>Last payment</span><span style={{ fontWeight: 600 }}>{row.lastPaymentAt ? fmtDate(row.lastPaymentAt) : "Never"}</span></div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 3 }}><span style={{ color: "var(--muted)" }}>Purchases</span><span style={{ fontWeight: 600 }}>{row.purchaseCount}</span></div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 3 }}><span style={{ color: "var(--muted)" }}>Avg. payment time</span><span style={{ fontWeight: 600 }}>{row.avgPaymentDays !== null ? `${Math.round(row.avgPaymentDays)}d` : "—"}</span></div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><span style={{ color: "var(--muted)" }}>Outstanding</span><span style={{ fontWeight: 600 }}>{dualAmount(row.balanceCdf, row.balanceUsd)}</span></div>
    </div>
  );
}

const NO_ROWS: SupplierPaymentSummaryRow[] = []; // stable reference while the summary is still loading

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  name: (r: SupplierPaymentSummaryRow) => r.name, purchased: (r: SupplierPaymentSummaryRow) => r.totalPurchaseCdf,
  paid: (r: SupplierPaymentSummaryRow) => r.totalPaidCdf, outstanding: (r: SupplierPaymentSummaryRow) => r.balanceCdf,
  status: (r: SupplierPaymentSummaryRow) => r.status,
};

export default function SupplierPaymentSummaryWidget({ data, masked, tz }: { data: SupplierPaymentSummary | null; masked: boolean; tz: string }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(data?.topOutstanding ?? NO_ROWS, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);

  if (masked) {
    return (
      <div className="report-chart-card compact" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 4 }}>
        <Icon name="lock" size={20} stroke={1.5} style={{ color: "var(--muted)" }} />
        <div style={{ fontSize: 11, color: "var(--muted)" }}>No permission to view supplier figures.</div>
      </div>
    );
  }
  if (!data || data.totalSuppliers === 0) {
    return (
      <div className="report-chart-card compact">
        <div className="report-section-title"><Icon name="truck" size={13} />Supplier Payment Summary</div>
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>
          No supplier data available.
        </div>
      </div>
    );
  }

  return (
    <div className="report-chart-card compact">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <div className="report-section-title" style={{ margin: 0 }}><Icon name="truck" size={13} />Supplier Payment Summary</div>
        <Link href="/suppliers" className="mini-btn" style={{ marginLeft: "auto" }}>View All Suppliers</Link>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5,1fr)", gap: 6, marginBottom: 8, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
        <MiniStat label="Suppliers" value={String(data.totalSuppliers)} />
        <MiniStat label="Paid" value={String(data.paidCount)} />
        <MiniStat label="Unpaid" value={String(data.unpaidCount)} />
        <MiniStat label="Total Paid" value={dualAmount(data.totalPaidCdf, data.totalPaidUsd)} />
        <MiniStat label="Outstanding" value={dualAmount(data.totalOutstandingCdf, data.totalOutstandingUsd)} />
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <table className="dash-table" style={{ width: "100%" }}>
          <thead><tr>{h("Supplier", "name")}{h("Purchased", "purchased", "num")}{h("Paid", "paid", "num")}{h("Outstanding", "outstanding", "num")}{h("Status", "status")}</tr></thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={row.id}
                style={{ cursor: "pointer", position: "relative" }}
                onClick={() => setViewingId(row.id)}
                onMouseEnter={() => setHoveredId(row.id)}
                onMouseLeave={() => setHoveredId((id) => (id === row.id ? null : id))}
              >
                <td className="t-name" style={{ position: "relative" }}>
                  {row.name}
                  {hoveredId === row.id && <RowTooltip row={row} />}
                </td>
                <td className="num" style={{ textAlign: "right" }}>{dualAmount(row.totalPurchaseCdf, row.totalPurchaseUsd)}</td>
                <td className="num" style={{ textAlign: "right" }}>{dualAmount(row.totalPaidCdf, row.totalPaidUsd)}</td>
                <td className="num" style={{ textAlign: "right" }}>{dualAmount(row.balanceCdf, row.balanceUsd)}</td>
                <td><StatusBadge status={row.status} tone={TONE[row.status]} label={LABEL[row.status]} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {viewingId && <SupplierDetailModal supplierId={viewingId} onClose={() => setViewingId(null)} tz={tz} />}
    </div>
  );
}
