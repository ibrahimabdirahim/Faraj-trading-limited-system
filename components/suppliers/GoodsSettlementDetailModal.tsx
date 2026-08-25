"use client";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtQty, goodsSettlementNumber } from "@/lib/format";
import type { GoodsSettlementRow } from "./GoodsSettlementRowActions";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

// Read-only detail view for a single Goods Settlement — the one place a settlement's full
// line-item breakdown (Product / Qty / Unit Value / Total) is visible for any status, without
// needing an editable form (only available for draft/rejected) or approving/rejecting it just
// to look. Always available regardless of status.
export default function GoodsSettlementDetailModal({ row, branchName, onClose }: { row: GoodsSettlementRow; branchName: string; onClose: () => void }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 640 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{goodsSettlementNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Supplier</span><span className="rv">{row.supplierName}</span></div>
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{branchName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(new Date(row.date))}</span></div>
            <div className="review-line"><span className="rl">Currency</span><span className="rv">{row.currency}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{STATUS_LABEL[row.status] ?? row.status}</span></div>
          </div>

          <label className="field-label" style={{ marginTop: 14 }}>Goods Taken</label>
          <div className="table-wrap" style={{ marginTop: 4 }}>
            <table>
              <thead><tr><th>Product / Description</th><th>Qty</th><th>Unit Value</th><th>Total</th></tr></thead>
              <tbody>
                {row.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="t-name">{l.productName}</td>
                    <td className="num">{fmtQty(l.quantity)}</td>
                    <td className="num">{fmt(l.value)}</td>
                    <td className="num">{fmt(l.lineTotal)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td colSpan={3}>TOTAL</td>
                <td className="num">{fmt(row.totalValue)} {row.currency}</td>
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
