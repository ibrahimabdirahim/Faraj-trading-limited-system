"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, branchPaymentNumber } from "@/lib/format";
import { getBranchPaymentBalanceContext } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { BranchPaymentRow } from "./BranchPaymentsTable";

// Read-only detail view for a single Branch Payment — surfaces fields the list row doesn't show
// (notably Notes, Outstanding Before, Balance After Payment), and gives a clean way to review a
// payment without opening the editable Record form (only available for pending/unlocked) or
// Unapproving an approved one just to look.
//
// 2026-09-06 redesign (§12): always shows Amount Paid USD, Amount Paid CDF, Rate, Outstanding
// Before (both currencies), and Balance After Payment (both currencies) — never hiding either
// currency when both were entered. Outstanding Before/After come from
// getBranchPaymentBalanceContext, which folds the branch's real transaction history via the same
// shared foldBranchGoodsBalance/applyCurrencySettlementDirection functions everywhere else uses —
// never a separate calculation.
export default function BranchPaymentDetailModal({ row, onClose }: { row: BranchPaymentRow; onClose: () => void }) {
  const [ctx, setCtx] = useState<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null>(null);

  useEffect(() => {
    if (row.isReference) return;
    let cancelled = false;
    getBranchPaymentBalanceContext(row.id)
      .then((c) => { if (!cancelled) setCtx(c); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [row.id, row.isReference]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{branchPaymentNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{row.branchName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Amount Paid (CDF)</span><span className="rv num">{row.amountCdf > 0 ? `${fmt(row.amountCdf)} CDF` : "—"}</span></div>
            <div className="review-line"><span className="rl">Amount Paid (USD)</span><span className="rv num">{row.amountUsd > 0 ? `$${fmt(row.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">Rate</span><span className="rv num">{row.exchangeRate ?? "—"}</span></div>
            {/* "Balance Effect" (2026-09-20 — was "Direction") — every NEW payment always
                SUBTRACTS from the outstanding balance regardless of its sign (see
                deriveBranchPaymentFlowDirection's own comment, lib/currencySettlementMath.ts);
                "Added" only ever appears on a historical row created under an earlier, now-
                superseded rule. Never a real-world payer/payee claim: every real Branch Payment is
                physically the branch remitting cash to Head Office regardless of this value. */}
            {!row.isReference && <div className="review-line"><span className="rl">Balance Effect</span><span className="rv">{row.flowDirection === "us_to_branch" ? "Reversed — increases the amount owed (recorded under an earlier rule)" : "Reduces the amount owed"}</span></div>}
            <div className="review-line"><span className="rl">Method</span><span className="rv">{row.method}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.referenceNumber || "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? "Approved" : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Recorded by</span><span className="rv">{row.createdByName}</span></div>
          </div>
          {!row.isReference && (
            <div className="review-block" style={{ marginTop: 10 }}>
              <div className="review-line"><span className="rl">Outstanding Before (CDF)</span><span className="rv num">{ctx ? fmt(ctx.beforeCdf) : "…"}</span></div>
              <div className="review-line"><span className="rl">Outstanding Before (USD)</span><span className="rv num">{ctx ? `$${fmt(ctx.beforeUsd, 2)}` : "…"}</span></div>
              {/* USD/CDF Effect — same "Payment Detail must show the payment's own effect, not
                  just before/after" standard Declarer/Customer Payment Detail already use
                  (2026-09-13 consistency standardization) — derived from the exact same ctx
                  already fetched above, never a second calculation. */}
              <div className="review-line"><span className="rl">USD Effect</span><span className="rv num">{ctx ? `$${fmt(ctx.afterUsd - ctx.beforeUsd, 2)}` : "…"}</span></div>
              <div className="review-line"><span className="rl">CDF Effect</span><span className="rv num">{ctx ? fmt(ctx.afterCdf - ctx.beforeCdf) : "…"}</span></div>
              {/* ALWAYS the real signed balance (2026-09-14 final correction) — positive = branch
                  owes Faraj, negative = Faraj owes branch, zero = settled, exactly matching
                  foldBranchGoodsBalance (lib/metrics.ts) and the Branch Statement report. A prior
                  version stripped the sign here once the balance crossed zero; reverted per
                  explicit instruction — this figure must never be softened or hidden. */}
              <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? fmt(ctx.afterCdf) : "…"}</span></div>
              <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? `$${fmt(ctx.afterUsd, 2)}` : "…"}</span></div>
            </div>
          )}
          <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
          <p style={{ fontSize: 13 }}>{row.notes || "—"}</p>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
