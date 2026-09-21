"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtQty, branchDispatchNumber, unitMoney } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import type { BranchDispatchRow } from "./BranchDispatchRowActions";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

// Read-only detail view for a single Goods Dispatch — the one place a dispatch's full line-item
// breakdown (Product / Qty / Unit Price / Total) is visible without opening the editable Record
// form (only available for draft/rejected) or Unapproving an approved dispatch just to look.
// Always available regardless of status.
export default function BranchDispatchDetailModal({ row, onClose }: { row: BranchDispatchRow; onClose: () => void }) {
  // Purely informational — the snapshotted rate this dispatch was entered with (never today's
  // current rate), and the equivalent-currency figure derived live from it. Never affects
  // row.totalValue/currency or Branch Goods Outstanding.
  const converted = row.exchangeRate ? convertOneWay(row.totalValue, row.currency as "CDF" | "USD", row.exchangeRate) : null;
  const otherCurrency = row.currency === "USD" ? "CDF" : "USD";
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {/* Widened (2026-09-07) from 640 so the Products line-item table has real room to breathe
          — a layout-only change, same modal/overlay CSS as every other detail view; still
          shrinks naturally on small viewports via .modal's own width:100%. */}
      <div className="modal" style={{ maxWidth: 860 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{branchDispatchNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Source Warehouse</span><span className="rv">{row.warehouseName ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{row.branchName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Currency</span><span className="rv">{row.currency}</span></div>
            {row.exchangeRate && (
              <div className="review-line"><span className="rl">Exchange Rate</span><span className="rv num">1 USD = {fmt(row.exchangeRate)} CDF</span></div>
            )}
            {converted !== null && (
              <div className="review-line"><span className="rl">Converted Total ({otherCurrency})</span><span className="rv num">{otherCurrency === "USD" ? "$" : ""}{fmt(converted, otherCurrency === "USD" ? 2 : 0)}{otherCurrency === "CDF" ? " FC" : ""}</span></div>
            )}
            <div className="review-line"><span className="rl">Status</span><span className="rv">{STATUS_LABEL[row.status] ?? row.status}</span></div>
            {/* Branch manager's own receipt acknowledgement — separate from Status above, see
                BranchDispatchRow.receivedAt's own comment. */}
            <div className="review-line"><span className="rl">Branch Receipt</span><span className="rv">{row.receivedAt ? `✓ Received${row.receivedByName ? ` by ${row.receivedByName}` : ""} on ${fmtDate(row.receivedAt)}` : row.status === "approved" ? "Awaiting branch confirmation" : "—"}</span></div>
          </div>

          <label className="field-label" style={{ marginTop: 14 }}>Products</label>
          <div className="table-wrap" style={{ marginTop: 4 }}>
            <table>
              <thead><tr><th>Product / Description</th><th>Qty</th><th>Unit Price</th><th>Total</th></tr></thead>
              <tbody>
                {row.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="t-name">{l.productName}</td>
                    <td className="num">{fmtQty(l.quantity)}</td>
                    {/* Same "0 decimals if whole, up to 2 if fractional" rule fmtQty already
                        applies to Qty (lib/format.ts) — Unit Price/Total default fmt() to 0
                        decimals, which silently rounded away a decimal unit price entirely
                        (2.50 -> "3") instead of just hiding a trailing ".00" (2026-09-08 fix). */}
                    <td className="num">{unitMoney(l.unitPrice, row.currency as "CDF" | "USD")}<UnitValueEquivalent amount={l.unitPrice} currency={row.currency as "CDF" | "USD"} rate={row.exchangeRate} /></td>
                    <td className="num">{fmt(l.lineTotal, l.lineTotal % 1 === 0 ? 0 : 2)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td colSpan={3}>TOTAL</td>
                <td className="num">{fmt(row.totalValue, row.totalValue % 1 === 0 ? 0 : 2)} {row.currency}</td>
              </tr></tfoot>
            </table>
          </div>

          {row.notes && (<><label className="field-label" style={{ marginTop: 14 }}>Notes</label><p style={{ fontSize: 13 }}>{row.notes}</p></>)}
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
