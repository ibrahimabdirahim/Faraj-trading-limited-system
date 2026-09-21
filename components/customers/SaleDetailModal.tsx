"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, money } from "@/lib/format";
import { getCustomerSaleBalanceContext } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";

export type SaleDetailRow = {
  id: string; seq: number; customerName: string; date: string; referenceNumber: string;
  currency: string; amountCdf: number; amountUsd: number; exchangeRate: number | null;
  lines: { productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number }[];
  voided: boolean; voidReason: string;
};

// The Sales tab's own "Click View" detail (§16 of the dual-currency Customer Sale redesign) —
// Sale Number, Date, Customer, Reference, Products (in their own pricing currency — see
// CustomerSale's schema comment), FINANCIAL SUMMARY (the real dual USD/CDF amounts + rate — never
// mixed with the per-product currency), and CUSTOMER BALANCE (Before/Effect/After, live from
// getCustomerSaleBalanceContext — the same canonical foldCustomerBalance every other Customer
// balance surface uses, never a UI-only figure), making the transaction completely traceable.
export default function SaleDetailModal({ sale, onClose }: { sale: SaleDetailRow; onClose: () => void }) {
  const [ctx, setCtx] = useState<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getCustomerSaleBalanceContext(sale.id)
      .then((c) => { if (!cancelled) setCtx(c); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [sale.id]);

  const lineCur = sale.currency as "CDF" | "USD";

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-lg">
        <div className="modal-head"><Icon name="finance" size={20} stroke={2} /><h3>Sale #{1000 + sale.seq}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block" style={{ marginBottom: 16 }}>
            <div className="review-line"><span className="rl">Customer</span><span className="rv">{sale.customerName}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(sale.date)}</span></div>
            <div className="review-line"><span className="rl">Reference</span><span className="rv">{sale.referenceNumber || "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className={`rv status ${sale.voided ? "blocked" : "approved"}`}><i />{sale.voided ? `Voided — ${sale.voidReason}` : "Active"}</span></div>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>PRODUCTS</div>
          <div className="card table-wrap" style={{ marginBottom: 16 }}>
            <table>
              <thead><tr><th>Product</th><th className="num">Quantity</th><th>Unit</th><th className="num">Unit Price</th><th className="num">Line Total</th></tr></thead>
              <tbody>
                {sale.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.productName}</td>
                    <td className="num">{fmt(l.quantity)}</td>
                    <td>{l.unit || "—"}</td>
                    <td className="num">{money(l.unitPrice, lineCur)}<UnitValueEquivalent amount={l.unitPrice} currency={lineCur} rate={sale.exchangeRate} /></td>
                    <td className="num">{money(l.lineTotal, lineCur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>FINANCIAL SUMMARY</div>
          <div className="review-block" style={{ marginBottom: 16 }}>
            <div className="review-line"><span className="rl">USD Amount</span><span className="rv num">{sale.amountUsd > 0 ? `$${fmt(sale.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">CDF Amount</span><span className="rv num">{sale.amountCdf > 0 ? `${fmt(sale.amountCdf)} CDF` : "—"}</span></div>
            <div className="review-line"><span className="rl">Exchange Rate</span><span className="rv num">{sale.exchangeRate ? fmt(sale.exchangeRate) : "—"}</span></div>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>CUSTOMER BALANCE</div>
          <div className="review-block">
            <div className="review-line"><span className="rl">Balance Before (USD)</span><span className="rv num">{ctx ? `$${fmt(ctx.beforeUsd, 2)}` : "…"}</span></div>
            <div className="review-line"><span className="rl">Balance Before (CDF)</span><span className="rv num">{ctx ? fmt(ctx.beforeCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Sale Effect (USD)</span><span className="rv num">{ctx ? `$${fmt(ctx.beforeUsd - ctx.afterUsd, 2)}` : "…"}</span></div>
            <div className="review-line"><span className="rl">Sale Effect (CDF)</span><span className="rv num">{ctx ? fmt(ctx.beforeCdf - ctx.afterCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Balance After (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? `$${fmt(ctx.afterUsd, 2)}` : "…"}</span></div>
            <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Balance After (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? fmt(ctx.afterCdf) : "…"}</span></div>
          </div>
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
