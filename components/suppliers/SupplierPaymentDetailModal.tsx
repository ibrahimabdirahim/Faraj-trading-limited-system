"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, money, paymentNumber } from "@/lib/format";
import { getSupplierPaymentBalanceContext } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { PaymentRow } from "./PaymentsTable";

// Read-only detail view for a single Supplier Payment — surfaces fields the list row doesn't show
// (notably Notes, Outstanding Before, Balance After Payment), and gives a clean way to review a
// payment without opening the editable PaySupplierForm (only available for pending/unlocked) or
// Unapproving an approved one just to look.
//
// 2026-09-06 redesign (§12): always shows Amount Paid USD, Amount Paid CDF, Rate, Outstanding
// Before (both currencies), and Balance After Payment (both currencies) — never hiding either
// currency when both were entered. Outstanding Before/After come from
// getSupplierPaymentBalanceContext, which folds the supplier's real transaction history via the
// same shared foldOpeningBalance/applyCurrencySettlementDirection functions everywhere else uses —
// never a separate calculation.
export default function SupplierPaymentDetailModal({ row, onClose }: { row: PaymentRow; onClose: () => void }) {
  const [ctx, setCtx] = useState<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSupplierPaymentBalanceContext(row.id)
      .then((c) => { if (!cancelled) setCtx(c); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [row.id]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{row.kind === "receive_cash" ? "Receive Cash · " : ""}{paymentNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Supplier</span><span className="rv">{row.supplierName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">{row.kind === "receive_cash" ? "Amount Received (CDF)" : "Amount Paid (CDF)"}</span><span className="rv num">{row.amountCdf > 0 ? `${fmt(row.amountCdf)} CDF` : "—"}</span></div>
            <div className="review-line"><span className="rl">{row.kind === "receive_cash" ? "Amount Received (USD)" : "Amount Paid (USD)"}</span><span className="rv num">{row.amountUsd > 0 ? `$${fmt(row.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">Rate</span><span className="rv num">{row.exchangeRate ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Method</span><span className="rv">{row.method}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.referenceNumber || "—"}</span></div>
            {(row.charges ?? 0) > 0 && <div className="review-line"><span className="rl">Charges (separate expense)</span><span className="rv num">{money(row.charges ?? 0, row.chargesCurrency === "USD" ? "USD" : "CDF")}</span></div>}
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{row.branchName || "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? "Approved" : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Recorded by</span><span className="rv">{row.createdByName}</span></div>
          </div>
          <div className="review-block" style={{ marginTop: 10 }}>
            <div className="review-line"><span className="rl">Outstanding Before (CDF)</span><span className="rv num">{ctx ? fmt(ctx.beforeCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Outstanding Before (USD)</span><span className="rv num">{ctx ? `$${fmt(ctx.beforeUsd, 2)}` : "…"}</span></div>
            {/* USD/CDF Effect — same "Payment Detail must show the payment's own effect, not just
                before/after" standard Declarer/Customer Payment Detail already use (2026-09-13
                Declarer/Customer/Supplier/Branch consistency standardization) — derived from the
                exact same ctx already fetched above, never a second calculation. */}
            <div className="review-line"><span className="rl">USD Effect</span><span className="rv num">{ctx ? `$${fmt(ctx.afterUsd - ctx.beforeUsd, 2)}` : "…"}</span></div>
            <div className="review-line"><span className="rl">CDF Effect</span><span className="rv num">{ctx ? fmt(ctx.afterCdf - ctx.beforeCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? fmt(ctx.afterCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? `$${fmt(ctx.afterUsd, 2)}` : "…"}</span></div>
          </div>
          <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
          <p style={{ fontSize: 13 }}>{row.notes || "—"}</p>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
