"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, money, paymentNumber } from "@/lib/format";
import { getCustomerPaymentBalanceContext, getSaleLinesForSaleAction } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { CustomerPaymentRow } from "./CustomerPaymentsTable";

// Customer counterpart to DeclarerPaymentDetailModal — same shape, same read-only purpose, plus
// the Sale breakdown (§12 of the Customers feature spec): the user must know exactly which
// products generated this payment, never just a bare "Received $X" figure.
export default function CustomerPaymentDetailModal({ row, onClose }: { row: CustomerPaymentRow; onClose: () => void }) {
  const [ctx, setCtx] = useState<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null>(null);
  const [sale, setSale] = useState<{ referenceNumber: string; currency: string; exchangeRate?: number | null; lines: { productId: string | null; productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number }[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getCustomerPaymentBalanceContext(row.id)
      .then((c) => { if (!cancelled) setCtx(c); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    if (row.saleId) {
      getSaleLinesForSaleAction(row.saleId)
        .then((d) => { if (!cancelled) setSale(d); })
        .catch((err) => { if (isNextRedirectError(err)) throw err; });
    }
    return () => { cancelled = true; };
  }, [row.id, row.saleId]);

  // The sale lines are always priced in the SALE's own currency (never guessed from the
  // payment's own amounts, which can legitimately mix USD+CDF) — see sale.currency, sourced
  // from getSaleLinesForSaleAction. Falls back to CDF only while still loading.
  const currency = (sale?.currency ?? "CDF") as "CDF" | "USD";

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{paymentNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Status</span><span className="rv">{row.status === "approved" ? "Approved" : "Pending"}</span></div>
            <div className="review-line"><span className="rl">Customer</span><span className="rv">{row.customerName}</span></div>
            <div className="review-line"><span className="rl">Related Sale</span><span className="rv">{row.saleReference ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{row.referenceNumber || "—"}</span></div>
            <div className="review-line"><span className="rl">Branch</span><span className="rv">{row.branchName || "—"}</span></div>
            <div className="review-line"><span className="rl">USD Received</span><span className="rv num">{row.amountUsd > 0 ? `$${fmt(row.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">CDF Received</span><span className="rv num">{row.amountCdf > 0 ? `${fmt(row.amountCdf)} CDF` : "—"}</span></div>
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

          {row.saleId && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>RELATED SALE</div>
              {!sale ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Loading…</div>
              ) : (
                <div className="card table-wrap">
                  <table>
                    <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Unit Price</th><th className="num">Sale Amount</th></tr></thead>
                    <tbody>
                      {sale.lines.map((l, i) => (
                        <tr key={i}>
                          <td>{l.productName}</td>
                          <td className="num">{fmt(l.quantity)}</td>
                          {/* The SALE's own stored rate — not this payment's, and never today's. */}
                          <td className="num">{money(l.unitPrice, currency)}<UnitValueEquivalent amount={l.unitPrice} currency={currency} rate={sale.exchangeRate} /></td>
                          <td className="num">{money(l.lineTotal, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr className="report-totals-row">
                      <td colSpan={3}>TOTAL</td>
                      <td className="num">{money(sale.lines.reduce((a, l) => a + l.lineTotal, 0), currency)}</td>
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
