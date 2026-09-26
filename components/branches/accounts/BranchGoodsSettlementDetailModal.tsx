"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtQty, branchGoodsSettlementNumber, unitMoney } from "@/lib/format";
import { getBranchGoodsSettlementBalanceContext } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { BranchGoodsSettlementRow } from "./BranchGoodsSettlementRowActions";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

// Read-only detail view for a single Branch Goods Settlement — the one place a settlement's full
// line-item breakdown (Product / Qty / Unit Cost / Total) AND its financial effect (Amount
// Settled / Outstanding Before / New Outstanding Balance) are both visible for any status,
// without needing an editable form (only available for draft/rejected) or approving/rejecting it
// just to look. Outstanding Before/After come from getBranchGoodsSettlementBalanceContext, the
// exact same canonical foldBranchGoodsBalance/computeBranchPaymentEffect functions everywhere
// else uses — never a separate calculation, never sign-flipped. Makes the Branch -> Central
// Stock direction explicit — this is a RETURN, not a receipt.
export default function BranchGoodsSettlementDetailModal({ row, onClose }: { row: BranchGoodsSettlementRow; onClose: () => void }) {
  const [ctx, setCtx] = useState<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getBranchGoodsSettlementBalanceContext(row.id)
      .then((c) => { if (!cancelled) setCtx(c); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [row.id]);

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
            {/* A goods-accounted settlement (2026-09-27) stores goods value + additional amount as its
                effect: show that split. A row saved earlier keeps the single Amount Settled it always had. */}
            {row.goodsAccounted && row.lines.length > 0 && (
              <div className="review-line"><span className="rl">Goods Returned Value</span><span className="rv num">{unitMoney(row.totalValue, row.currency as "CDF" | "USD")}</span></div>
            )}
            {row.goodsAccounted && row.lines.length > 0 && (
              <div className="review-line"><span className="rl">Additional Settlement</span><span className="rv num">{[
                (row.amountCdf - (row.currency === "CDF" ? row.totalValue : 0)) > 0.005 ? `${fmt(row.amountCdf - (row.currency === "CDF" ? row.totalValue : 0))} FC` : "",
                (row.amountUsd - (row.currency === "USD" ? row.totalValue : 0)) > 0.005 ? `$${fmt(row.amountUsd - (row.currency === "USD" ? row.totalValue : 0), 2)}` : "",
              ].filter(Boolean).join(" + ") || "—"}</span></div>
            )}
            <div className="review-line"><span className="rl">{row.goodsAccounted && row.lines.length > 0 ? "Total Reduction (CDF)" : "Amount Settled (CDF)"}</span><span className="rv num">{row.amountCdf > 0 ? `${fmt(row.amountCdf)} FC` : "—"}</span></div>
            <div className="review-line"><span className="rl">{row.goodsAccounted && row.lines.length > 0 ? "Total Reduction (USD)" : "Amount Settled (USD)"}</span><span className="rv num">{row.amountUsd > 0 ? `$${fmt(row.amountUsd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">Rate</span><span className="rv num">{row.exchangeRate ?? "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{STATUS_LABEL[row.status] ?? row.status}</span></div>
          </div>

          <div className="review-block" style={{ marginTop: 10 }}>
            <div className="review-line"><span className="rl">Outstanding Before (CDF)</span><span className="rv num">{ctx ? fmt(ctx.beforeCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">Outstanding Before (USD)</span><span className="rv num">{ctx ? `$${fmt(ctx.beforeUsd, 2)}` : "…"}</span></div>
            {/* ALWAYS the real signed balance — positive = branch owes Faraj, negative = Faraj
                owes branch, zero = settled, exactly matching foldBranchGoodsBalance (lib/metrics.ts)
                and the Branch Statement report. Never Math.abs()'d, never softened. */}
            <div className="review-line"><span className="rl">New Outstanding Balance (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? fmt(ctx.afterCdf) : "…"}</span></div>
            <div className="review-line"><span className="rl">New Outstanding Balance (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{ctx ? `$${fmt(ctx.afterUsd, 2)}` : "…"}</span></div>
          </div>

          {row.lines.length > 0 && (
            <>
              <label className="field-label" style={{ marginTop: 14 }}>Products Returned — Branch → Central Stock</label>
              <div className="table-wrap" style={{ marginTop: 4 }}>
                <table>
                  <thead><tr><th>Product</th><th>Qty</th><th>Unit Cost</th><th>Total</th></tr></thead>
                  <tbody>
                    {row.lines.map((l, i) => (
                      <tr key={i}>
                        <td className="t-name">{l.productName}</td>
                        <td className="num">{fmtQty(l.quantity)}</td>
                        <td className="num">{unitMoney(l.unitCost, row.currency as "CDF" | "USD")}<UnitValueEquivalent amount={l.unitCost} currency={row.currency as "CDF" | "USD"} rate={row.exchangeRate} /></td>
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
            </>
          )}

          {row.notes && (<><label className="field-label" style={{ marginTop: 14 }}>Notes</label><p style={{ fontSize: 13 }}>{row.notes}</p></>)}
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
