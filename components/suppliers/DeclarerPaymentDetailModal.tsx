"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, money, paymentNumber } from "@/lib/format";
import { getDeclarerPaymentBalanceContext, getDeclarationLinesForPurchaseAction } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { DeclarerPaymentRow } from "./DeclarerPaymentsTable";

// Declarer counterpart to SupplierPaymentDetailModal — same shape, same read-only purpose, plus
// the Declaration Details breakdown (§32 of the 2026-09-12 spec): the user must know exactly
// which goods generated this payment, never just a bare "Paid $X" figure.
export default function DeclarerPaymentDetailModal({ row, onClose }: { row: DeclarerPaymentRow; onClose: () => void }) {
  const [ctx, setCtx] = useState<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null>(null);
  const [declaration, setDeclaration] = useState<{ supplierName: string; invoiceNumber: string; currency: string; lines: { productId: string | null; productName: string; quantity: number; declarationFee: number; declarationAmount: number }[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getDeclarerPaymentBalanceContext(row.id)
      .then((c) => { if (!cancelled) setCtx(c); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    if (row.purchaseId) {
      getDeclarationLinesForPurchaseAction(row.purchaseId)
        .then((d) => { if (!cancelled) setDeclaration(d); })
        .catch((err) => { if (isNextRedirectError(err)) throw err; });
    }
    return () => { cancelled = true; };
  }, [row.id, row.purchaseId]);

  // The declaration lines are always priced in the PURCHASE's own currency (never guessed from
  // the payment's own amounts, which can legitimately mix USD+CDF regardless of what currency
  // the underlying declaration fee was actually recorded in — see declaration.currency, sourced
  // from getDeclarationLinesForPurchaseAction). Falls back to CDF only while still loading.
  const currency = (declaration?.currency ?? "CDF") as "CDF" | "USD";

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{paymentNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? "Approved" : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Declarer</span><span className="rv">{row.declarerName}</span></div>
            <div className="review-line"><span className="rl">Related Supplier</span><span className="rv">{row.supplierName ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Related Purchase</span><span className="rv">{declaration?.invoiceNumber ?? (row.purchaseId ? "…" : "—")}</span></div>
            <div className="review-line"><span className="rl">Related Products</span><span className="rv">{row.products ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.referenceNumber || "—"}</span></div>
            {(row.charges ?? 0) > 0 && <div className="review-line"><span className="rl">Charges (separate expense)</span><span className="rv num">{money(row.charges ?? 0, row.chargesCurrency === "USD" ? "USD" : "CDF")}</span></div>}
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{row.branchName || "—"}</span></div>
            <div className="review-line"><span className="rl">Amount Paid (CDF)</span><span className="rv num">{row.amountCdf > 0 ? `${fmt(row.amountCdf)} CDF` : "—"}</span></div>
            <div className="review-line"><span className="rl">Amount Paid (USD)</span><span className="rv num">{row.amountUsd > 0 ? `$${fmt(row.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">Exchange Rate</span><span className="rv num">{row.exchangeRate ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Method</span><span className="rv">{row.method}</span></div>
            <div className="review-line"><span className="rl">Recorded by</span><span className="rv">{row.createdByName}</span></div>
          </div>
          <div className="review-block" style={{ marginTop: 10 }}>
            <div className="review-line"><span className="rl">Outstanding Before (CDF)</span><span className="rv num">{ctx ? fmt(ctx.beforeCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Outstanding Before (USD)</span><span className="rv num">{ctx ? `$${fmt(ctx.beforeUsd, 2)}` : "…"}</span></div>
            <div className="review-line"><span className="rl">USD Effect</span><span className="rv num">{ctx ? `$${fmt(ctx.afterUsd - ctx.beforeUsd, 2)}` : "…"}</span></div>
            <div className="review-line"><span className="rl">CDF Effect</span><span className="rv num">{ctx ? fmt(ctx.afterCdf - ctx.beforeCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? fmt(ctx.afterCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? `$${fmt(ctx.afterUsd, 2)}` : "…"}</span></div>
          </div>

          {/* §32 — the user must know exactly which goods generated this payment. */}
          {row.purchaseId && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>DECLARATION DETAILS</div>
              {!declaration ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Loading…</div>
              ) : (
                <div className="card table-wrap">
                  <table>
                    <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Declaration Fee</th><th className="num">Declaration Amount</th></tr></thead>
                    <tbody>
                      {declaration.lines.map((l, i) => (
                        <tr key={i}>
                          <td>{l.productName}</td>
                          <td className="num">{fmt(l.quantity)}</td>
                          <td className="num">{money(l.declarationFee, currency)}</td>
                          <td className="num">{money(l.declarationAmount, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr className="report-totals-row">
                      <td colSpan={3}>TOTAL</td>
                      <td className="num">{money(declaration.lines.reduce((a, l) => a + l.declarationAmount, 0), currency)}</td>
                    </tr></tfoot>
                  </table>
                </div>
              )}
            </>
          )}

          <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
          <p style={{ fontSize: 13 }}>{row.notes || "—"}</p>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
