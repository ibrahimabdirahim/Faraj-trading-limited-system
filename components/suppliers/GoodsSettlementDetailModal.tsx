"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, fmtQty, goodsSettlementNumber, unitMoney } from "@/lib/format";
import { goodsReturnedValue, additionalFromEffect } from "@/lib/goodsSettlementTotals";
import type { GoodsSettlementRow } from "./GoodsSettlementRowActions";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

// A settlement's REAL actual paid amounts (2026-09-08 dual-currency redesign — mirrors
// SupplierPaymentDetailModal's own row.amountCdf/row.amountUsd exactly, never a converted
// equivalent). Legacy rows (created before the redesign) carry amountCdf===amountUsd===0, so fall
// back to the old single-currency totalValue/currency reading — same fallback used everywhere
// else this pair appears (GoodsSettlementsTable, lib/reports.ts, lib/metrics.ts).
function settledAmountsOf(r: { totalValue: number; currency: string; amountCdf: number; amountUsd: number }): { cdf: number; usd: number } {
  if (r.amountCdf === 0 && r.amountUsd === 0) return { cdf: r.currency === "CDF" ? r.totalValue : 0, usd: r.currency === "USD" ? r.totalValue : 0 };
  return { cdf: r.amountCdf, usd: r.amountUsd };
}

// Read-only detail view for a single Goods Settlement — the one place a settlement's full
// line-item breakdown (Product / Qty / Unit Value / Total) is visible for any status, without
// needing an editable form (only available for draft/rejected) or approving/rejecting it just
// to look. Always available regardless of status.
export default function GoodsSettlementDetailModal({ row, onClose }: { row: GoodsSettlementRow; onClose: () => void }) {
  const { cdf, usd } = settledAmountsOf(row);
  // A goods-accounted settlement's stored amounts already INCLUDE the goods' value (2026-09-27) —
  // split back into "goods value" and "additional amount" for display only; the balance itself
  // always folds the stored amounts (Total Reduction), never these derived rows.
  const goodsCur = row.currency === "USD" ? "USD" : "CDF";
  const goodsValue = row.goodsAccounted ? goodsReturnedValue(row.lines.map((l) => ({ quantity: l.quantity, unitCost: l.value }))) : 0;
  const extra = row.goodsAccounted ? additionalFromEffect(row.amountCdf, row.amountUsd, goodsValue, goodsCur) : null;
  const extraText = extra ? [extra.additionalCdf > 0 ? `${fmt(extra.additionalCdf)} FC` : "", extra.additionalUsd > 0 ? `$${fmt(extra.additionalUsd, 2)}` : ""].filter(Boolean).join(" + ") : "";
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 640 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{goodsSettlementNumber(row.seq)}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Supplier</span><span className="rv">{row.supplierName}</span></div>
            {/* Branchless since 2026-09-27 — the goods leave Central Stock. A historical row still shows the branch it was recorded under. */}
            <div className="review-line"><span className="rl">Goods from</span><span className="rv">Central Stock{row.branchName ? ` · recorded under ${row.branchName}` : ""}</span></div>
            <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(row.date)}</span></div>
            {row.goodsAccounted && <div className="review-line"><span className="rl">Goods Settled Value</span><span className="rv num">{fmt(goodsValue, goodsCur === "USD" ? 2 : 0)} {goodsCur}</span></div>}
            {row.goodsAccounted && <div className="review-line"><span className="rl">Additional Amount</span><span className="rv num">{extraText || "—"}</span></div>}
            <div className="review-line"><span className="rl">{row.goodsAccounted ? "Total Reduction (CDF)" : "Amount Settled (CDF)"}</span><span className="rv num">{cdf > 0 ? `${fmt(cdf)} FC` : "—"}</span></div>
            <div className="review-line"><span className="rl">{row.goodsAccounted ? "Total Reduction (USD)" : "Amount Settled (USD)"}</span><span className="rv num">{usd > 0 ? `$${fmt(usd, 2)}` : "—"}</span></div>
            <div className="review-line"><span className="rl">Rate</span><span className="rv num">{row.exchangeRate ? `1 USD = ${fmt(row.exchangeRate)} CDF` : "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className="rv">{STATUS_LABEL[row.status] ?? row.status}</span></div>
            {row.goodsAccounted && (
              <div className="review-line"><span className="rl">Central Stock</span><span className="rv">{row.status === "approved" ? "Goods deducted from Central Stock" : "Goods deducted when approved (no stock effect yet)"}</span></div>
            )}
          </div>

          {row.lines.length > 0 && (
            <>
              <label className="field-label" style={{ marginTop: 14 }}>{row.goodsAccounted ? "Goods Settled" : "Goods Taken (itemized reference only)"}</label>
              <div className="table-wrap" style={{ marginTop: 4 }}>
                <table>
                  <thead><tr><th>Product / Description</th><th>Qty</th><th>Unit Value</th><th>Total</th></tr></thead>
                  <tbody>
                    {row.lines.map((l, i) => (
                      <tr key={i}>
                        <td className="t-name">{l.productName}</td>
                        <td className="num">{fmtQty(l.quantity)}</td>
                        <td className="num">{unitMoney(l.value, row.currency as "CDF" | "USD")}<UnitValueEquivalent amount={l.value} currency={row.currency as "CDF" | "USD"} rate={row.exchangeRate} /></td>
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
            </>
          )}

          {row.notes && (<><label className="field-label" style={{ marginTop: 14 }}>Notes</label><p style={{ fontSize: 13 }}>{row.notes}</p></>)}
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
