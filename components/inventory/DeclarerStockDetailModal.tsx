"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, money, unitMoney } from "@/lib/format";
import { getDeclarerProductStockDetailAction } from "@/app/actions";
import type { DeclarerProductStockDetail } from "@/lib/declarers";

// The audit-trail drill-down behind ONE Declarer's ONE product row on the Inventory page's
// Declarer Stock section (2026-09-14 "Declarer Stock — complete fix", §10) — "Opening Stock +
// Purchases − Approved Dispatches = Current Stock", made transparent, plus every underlying
// purchase/dispatch line item with its own date/reference/cost. Deliberately a SEPARATE modal
// from ProductDetailModal (which stays Central/Branch-Stock-focused, unchanged) rather than
// overloading that one component with a third, declarer-scoped mode — the data and the question
// being answered ("where did THIS declarer's THIS product quantity come from?") are both
// genuinely different from "what's this product's Central/Branch Stock position?".
export default function DeclarerStockDetailModal({ declarerId, productId, onClose }: { declarerId: string; productId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<DeclarerProductStockDetail | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getDeclarerProductStockDetailAction(declarerId, productId).then((d) => { if (!cancelled) { setDetail(d); setLoading(false); } });
    return () => { cancelled = true; };
  }, [declarerId, productId]);

  const cur = (c: string) => c as "CDF" | "USD";

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 680 }}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>{detail ? `${detail.productName} — ${detail.declarerName}` : "Declarer Stock Detail"}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {loading ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : !detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Not found.</div>
          ) : (
            <>
              <div className="review-block">
                <div className="review-line"><span className="rl">Declarer</span><span className="rv">{detail.declarerName}</span></div>
                <div className="review-line"><span className="rl">Category</span><span className="rv">{detail.category ?? "—"}</span></div>
                <div className="review-line"><span className="rl">Opening Stock</span><span className="rv num">{fmt(detail.openingQuantity)} {detail.unit}{detail.openingQuantity ? ` @ ${unitMoney(detail.openingUnitCost, cur(detail.openingCurrency))}` : ""}{detail.openingQuantity && detail.openingExchangeRate != null ? ` · rate ${fmt(detail.openingExchangeRate)} FC/$` : ""}</span></div>
                <div className="review-line"><span className="rl">+ Purchases (this Declarer)</span><span className="rv num">{fmt(detail.purchasedQuantity)} {detail.unit}</span></div>
                <div className="review-line"><span className="rl">− Approved Dispatches</span><span className="rv num">{fmt(detail.approvedDispatchedQuantity)} {detail.unit}</span></div>
                {detail.adjustments.length > 0 && <div className="review-line"><span className="rl">± Stock Adjustments</span><span className="rv num">{detail.adjustedQuantity > 0 ? "+" : ""}{fmt(detail.adjustedQuantity)} {detail.unit}</span></div>}
                <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 4 }}>
                  <span className="rl" style={{ fontWeight: 700 }}>= Current Stock</span>
                  <span className="rv num" style={{ fontWeight: 700, color: detail.quantity < 0 ? "var(--crit)" : undefined }}>{fmt(detail.quantity)} {detail.unit}</span>
                </div>
                {/* Unit Cost = this declarer's Average Landed Purchase Cost of this product
                    (lib/declarerStockCost.ts) — server value; Stock Value = quantity × it. */}
                <div className="review-line"><span className="rl">Unit Cost{detail.priceSet ? ` (price set ${detail.priceSet.date}${detail.purchasedQuantity ? ", later purchases averaged in" : ""})` : detail.unitCostSource === "no-purchase-history" ? " (no purchase history — 0)" : " (Avg Landed Purchase Cost)"}</span><span className="rv num">{unitMoney(detail.unitCost, cur(detail.currency))}</span></div>
                <div className="review-line"><span className="rl">Stock Value</span><span className="rv num" style={{ fontWeight: 700 }}>{money(detail.stockValue, cur(detail.currency))}</span></div>
              </div>

              <label className="field-label">Purchase history — routed through {detail.declarerName} only</label>
              {detail.purchases.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No purchases recorded for this declarer/product.</div>
              ) : (
                <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 10, marginBottom: 14 }}>
                  <table>
                    <thead><tr><th>Date</th><th>Supplier</th><th>Invoice</th><th className="num">Qty</th><th className="num">Unit Cost</th><th className="num">Decl. Fee</th><th className="num">Transport</th></tr></thead>
                    <tbody>
                      {detail.purchases.map((p) => (
                        <tr key={p.id}>
                          <td className="t-sub">{fmtDate(p.date)}</td>
                          <td className="t-name">{p.supplierName}</td>
                          <td className="dot-unit">{p.invoiceNumber || "—"}</td>
                          <td className="num">{fmt(p.quantity)}</td>
                          {/* Equivalent at THIS purchase's own stored rate — never today's. */}
                          <td className="num">{unitMoney(p.unitCost, cur(p.currency))}<UnitValueEquivalent amount={p.unitCost} currency={cur(p.currency)} rate={p.exchangeRate} /></td>
                          <td className="num">{unitMoney(p.declarationFee, cur(p.currency))}<UnitValueEquivalent amount={p.declarationFee} currency={cur(p.currency)} rate={p.exchangeRate} /></td>
                          {/* p.transportCost (2026-09-28) is already this line's own share, expressed
                              in the purchase's own currency (`p.currency`) — see
                              getDeclarerProductStockDetail's own comment (lib/declarers.ts). */}
                          <td className="num">{p.transportCost > 0 ? <>{unitMoney(p.transportCost, cur(p.currency))}<UnitValueEquivalent amount={p.transportCost} currency={cur(p.currency)} rate={p.exchangeRate} /></> : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {detail.adjustments.length > 0 && (
                <>
                  <label className="field-label">Stock adjustment history</label>
                  <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 10, marginBottom: 12 }}>
                    <table>
                      <thead><tr><th>Date</th><th>Reason</th><th className="num">Change</th><th className="num">Before → After</th><th>Notes</th></tr></thead>
                      <tbody>
                        {detail.adjustments.map((a) => (
                          <tr key={a.id}>
                            <td className="t-sub">{fmtDate(a.date)}</td>
                            <td className="dot-unit">{a.reason}</td>
                            <td className="num" style={{ color: a.quantity < 0 ? "var(--crit)" : "var(--good)", fontWeight: 600 }}>{a.quantity > 0 ? "+" : ""}{fmt(a.quantity)}</td>
                            <td className="num">{fmt(a.quantityBefore)} → {fmt(a.quantityAfter)}</td>
                            <td className="t-sub" style={{ whiteSpace: "pre-wrap" }}>{a.notes || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              <label className="field-label">Dispatch history — from {detail.declarerName} only</label>
              {detail.dispatches.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No dispatches recorded for this declarer/product.</div>
              ) : (
                <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 10 }}>
                  <table>
                    <thead><tr><th>Date</th><th>Reference</th><th>Status</th><th className="num">Qty</th><th className="num">Unit Cost</th></tr></thead>
                    <tbody>
                      {detail.dispatches.map((d) => (
                        <tr key={d.id}>
                          <td className="t-sub">{fmtDate(d.date)}</td>
                          <td className="dot-unit">{d.reference || "—"}</td>
                          <td className="dot-unit">{d.status === "approved" ? "Approved" : "Pending"}</td>
                          <td className="num">{fmt(d.quantity)}</td>
                          <td className="num">{unitMoney(d.unitCost, cur(d.currency))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
