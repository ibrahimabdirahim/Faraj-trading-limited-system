"use client";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtQty, branchGoodsSettlementNumber } from "@/lib/format";
import type { BranchGoodsSettlementRow } from "./BranchGoodsSettlementRowActions";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

// Read-only detail view for a single Branch Goods Settlement — the one place a settlement's full
// line-item breakdown (Product / Qty / Unit Cost / Total) is visible for any status, without
// needing an editable form (only available for draft/rejected) or approving/rejecting it just to
// look. Always available regardless of status. Makes the Branch -> Central Stock direction
// explicit (§20 of the 2026-09-13 spec), unlike a plain "Branch" line — this is a RETURN, not a
// receipt.
export default function BranchGoodsSettlementDetailModal({ row, onClose }: { row: BranchGoodsSettlementRow; onClose: () => void }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 640 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{branchGoodsSettlementNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Branch (source)</span><span className="rv">{row.branchName}</span></div>
            <div className="review-line"><span className="rl">Destination</span><span className="rv">{row.centralBranchName ?? "Central Stock"}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{branchGoodsSettlementNumber(row.seq)}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{STATUS_LABEL[row.status] ?? row.status}</span></div>
          </div>

          <label className="field-label" style={{ marginTop: 14 }}>Products Returned — Branch → Central Stock</label>
          <div className="table-wrap" style={{ marginTop: 4 }}>
            <table>
              <thead><tr><th>Product</th><th>Qty</th><th>Unit Cost</th><th>Total</th></tr></thead>
              <tbody>
                {row.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="t-name">{l.productName}</td>
                    <td className="num">{fmtQty(l.quantity)}</td>
                    <td className="num">{fmt(l.unitCost, l.unitCost % 1 === 0 ? 0 : 2)}</td>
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
