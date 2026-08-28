"use client";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, paymentNumber } from "@/lib/format";
import type { PaymentRow } from "./PaymentsTable";

// Read-only detail view for a single Supplier Payment — surfaces fields the list row doesn't show
// (notably Notes), and gives a clean way to review a payment without opening the editable
// PaySupplierForm (only available for pending/unlocked) or Unapproving an approved one just to
// look.
export default function SupplierPaymentDetailModal({ row, onClose }: { row: PaymentRow; onClose: () => void }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{paymentNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Supplier</span><span className="rv">{row.supplierName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            {row.amountCdf > 0 && (
              <div className="review-line">
                <span className="rl">Amount (CDF)</span>
                <span className="rv num">
                  {fmt(row.amountCdf)}
                  {row.cdfSettlesUsd && <span style={{ display: "block", fontSize: 10.5, color: "var(--muted)", fontWeight: 500 }}>→ ${fmt(row.exchangeRate ? row.amountCdf / row.exchangeRate : 0, 2)} @ {row.exchangeRate}</span>}
                </span>
              </div>
            )}
            {row.amountUsd > 0 && (
              <div className="review-line">
                <span className="rl">Amount (USD)</span>
                <span className="rv num">
                  ${fmt(row.amountUsd, 2)}
                  {row.usdSettlesCdf && <span style={{ display: "block", fontSize: 10.5, color: "var(--muted)", fontWeight: 500 }}>→ {fmt(row.amountUsd * (row.exchangeRate ?? 0))} CDF @ {row.exchangeRate}</span>}
                </span>
              </div>
            )}
            <div className="review-line"><span className="rl">Method</span><span className="rv">{row.method}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.referenceNumber || "—"}</span></div>
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{row.branchName || "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? "Approved" : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Recorded by</span><span className="rv">{row.createdByName}</span></div>
          </div>
          <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
          <p style={{ fontSize: 13 }}>{row.notes || "—"}</p>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
