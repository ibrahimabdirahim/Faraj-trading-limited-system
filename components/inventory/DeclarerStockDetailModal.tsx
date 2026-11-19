"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, fmtDate, money, unitMoney } from "@/lib/format";
import { getDeclarerProductStockDetailAction } from "@/app/actions";
import type { DeclarerProductStockDetail } from "@/lib/declarers";
import { declarerUnitCostLabel, declarerLayerExtraLabel, declarerLayersValueIn, declarerPurchasePriceIn, declarerLandedCostIn, declarerExtraIn, declarerReferencePriceIn } from "@/lib/inventoryExport";
import type { CurrencyCode } from "@/lib/currencyOptions";

// The audit-trail drill-down behind ONE Declarer's ONE product row on the Inventory page's
// Declarer Stock section (2026-09-14 "Declarer Stock — complete fix", §10) — "Opening Stock +
// Purchases − Approved Dispatches = Current Stock", made transparent, plus every underlying
// purchase/dispatch line item with its own date/reference/cost. Deliberately a SEPARATE modal
// from ProductDetailModal (which stays Central/Branch-Stock-focused, unchanged) rather than
// overloading that one component with a third, declarer-scoped mode — the data and the question
// being answered ("where did THIS declarer's THIS product quantity come from?") are both
// genuinely different from "what's this product's Central/Branch Stock position?".
// `currency` (2026-11-17): the display currency selected on the Declarer Stock card — the summary lines show it, exactly like the View All row this was opened from; the layer table below keeps each batch's ORIGINAL recorded amounts and currency.
export default function DeclarerStockDetailModal({ declarerId, productId, onClose, currency }: { declarerId: string; productId: string; onClose: () => void; currency?: CurrencyCode }) {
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
              {/* Simplified view (2026-11-18): management sees price, Stock In, Stock Out and Balance first. Everything technical (opening / purchases / FIFO layers / cost notes / histories) is kept, unchanged,
                  one click away under "Cost & movement history" — nothing was removed or recalculated. Balance = Stock In − Stock Out (the same FIFO replay's totals). */}
              {(() => {
                const dcur = (currency ?? (detail.currency === "USD" ? "USD" : "CDF")) as CurrencyCode;
                const none = detail.unitCostSource === "no-purchase-history";
                const pp = declarerPurchasePriceIn(detail, dcur), lc = declarerLandedCostIn(detail, dcur);
                const warn = detail.unknownCostQuantity > 0 ? `${fmt(detail.unknownCostQuantity)} ${detail.unit} with no recorded cost — counted in the balance, not valued` : none ? "No price recorded" : pp.unavailable || lc.unavailable ? `No saved exchange rate to show this price in ${dcur}` : null;
                const mark = warn ? <span className="decl-warn" title={warn} aria-label={warn}> ⚠</span> : null;
                return (
                  <div className="decl-summary" data-testid="decl-summary">
                    <div className="review-line"><span className="rl">Product</span><span className="rv">{detail.productName}</span></div>
                    <div className="review-line"><span className="rl">Purchase Unit Price ({dcur})</span><span className="rv num" data-col="summary-purchase">{none ? "—" : pp.text}{mark}</span></div>
                    <div className="review-line"><span className="rl">Landed Unit Cost ({dcur})</span><span className="rv num" data-col="summary-landed">{none ? "—" : lc.text}</span></div>
                    <div className="review-line"><span className="rl">Current Reference Price ({dcur})</span><span className="rv num" data-col="summary-reference">{(() => { const rp = declarerReferencePriceIn(detail, dcur); return <>{rp.text}{!rp.isSet && <span className="t-sub" style={{ display: "block", fontSize: 11 }}>no reference price set — landed cost</span>}</>; })()}</span></div>
                    <div className="review-line"><span className="rl">Stock In</span><span className="rv num" data-col="summary-in">{fmt(detail.stockIn)} {detail.unit}</span></div>
                    <div className="review-line"><span className="rl">Stock Out</span><span className="rv num" data-col="summary-out">{fmt(detail.stockOut)} {detail.unit}</span></div>
                    <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 4 }}><span className="rl" style={{ fontWeight: 700 }}>Balance</span><span className="rv num" data-col="summary-balance" style={{ fontWeight: 700, color: detail.quantity < 0 ? "var(--crit)" : undefined }}>{fmt(detail.quantity)} {detail.unit}</span></div>
                  </div>
                );
              })()}
              <details className="decl-more" data-testid="decl-more" style={{ marginTop: 12 }}>
                <summary style={{ cursor: "pointer", fontSize: 12.5, fontWeight: 600, color: "var(--brand-2)" }}>Cost &amp; movement history</summary>
                <div style={{ marginTop: 10 }}>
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
                {/* Unit Cost (FIFO, 2026-11-16) = the cost of the units still on hand, from their REMAINING purchase layers (lib/declarerFifo.ts) — several layers: a labelled weighted equivalent. Stock Value = the sum of what is left in each layer, each in its own currency. */}
                {(() => { const l = currency ? declarerLandedCostIn(detail, currency) : declarerUnitCostLabel(detail); return (
                  <div className="review-line"><span className="rl">Landed Unit Cost (FIFO — remaining layers only){currency ? ` — ${currency}` : ""}</span><span className="rv num" data-col="detail-landed">{detail.unitCostSource === "no-purchase-history" ? "—" : l.text}{l.note && <span className="t-sub" style={{ display: "block", fontSize: 11 }}>{l.note}</span>}</span></div>
                ); })()}
                <div className="review-line"><span className="rl">Purchase Unit Price (supplier price only){currency ? ` — ${currency}` : ""}</span><span className="rv num" data-col="detail-purchase">{detail.unitCostSource === "no-purchase-history" ? "—" : currency ? declarerPurchasePriceIn(detail, currency).text : declarerUnitCostLabel(detail).purchase}</span></div>
                <div className="review-line"><span className="rl">Declaration Fee per Unit{currency ? ` — ${currency}` : ""}</span><span className="rv num">{detail.unitCostSource === "no-purchase-history" ? "—" : currency ? declarerExtraIn(detail, "declarationFee", currency) : declarerLayerExtraLabel(detail, "declarationFee")}</span></div>
                <div className="review-line"><span className="rl">Transport per Unit{currency ? ` — ${currency}` : ""}</span><span className="rv num">{detail.unitCostSource === "no-purchase-history" ? "—" : currency ? declarerExtraIn(detail, "transportCost", currency) : declarerLayerExtraLabel(detail, "transportCost")}</span></div>
                <div className="review-line"><span className="rl">Stock Value{currency ? ` — ${currency}` : ""}</span><span className="rv num" style={{ fontWeight: 700 }} data-col="detail-value">{currency ? (() => { const v = declarerLayersValueIn(detail, currency); return v == null ? "—" : money(v, currency); })() : (detail.mixedCurrency ? [...new Set(detail.layers.filter((l) => l.remaining > 0 && l.costKnown).map((l) => l.currency))].map((c) => money(detail.layers.filter((l) => l.remaining > 0 && l.costKnown && l.currency === c).reduce((a, l) => a + l.valueRemaining, 0), cur(c))).join(" + ") : money(detail.stockValue, cur(detail.currency)))}</span></div>
                {detail.priceSet && <div className="review-line"><span className="rl">Reference price set {detail.priceSet.date}</span><span className="rv t-sub">{unitMoney(detail.priceSet.unitCost, detail.priceSet.currency as "CDF" | "USD")} · reference only — does not change any batch cost</span></div>}
              </div>

              <label className="field-label">Cost layers — oldest first; dispatches take the oldest layer that still has stock</label>
              {detail.layers.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No cost layers for this declarer/product.</div>
              ) : (
                <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 10, marginBottom: 14 }}>
                  <table>
                    <thead><tr><th>Date</th><th>Source</th><th className="num">Original</th><th className="num">Left</th><th className="num">Purchase unit price</th><th className="num">+ Declaration fee / unit</th><th className="num">+ Transport / unit</th><th className="num">Landed unit cost</th><th className="num">Value left</th></tr></thead>
                    <tbody>
                      {detail.layers.map((l) => (
                        <tr key={l.key} style={l.remaining <= 0 ? { opacity: 0.55 } : undefined}>
                          <td className="t-sub">{l.date}</td>
                          <td className="t-name">{l.kind === "purchase" ? `${l.supplierName}${l.invoiceNumber ? ` · ${l.invoiceNumber}` : ""}` : l.kind === "opening" ? "Opening goods" : "Stock adjustment (+)"}</td>
                          <td className="num">{fmt(l.originalQuantity)}</td>
                          <td className="num" style={{ fontWeight: 600 }}>{fmt(l.remaining)}{l.remaining <= 0 ? " (used up)" : ""}</td>
                          {/* The supplier's price exactly as recorded on the purchase (own currency, never converted) — kept apart from the landed cost beside it. */}
                          <td className="num">{l.costKnown ? <>{unitMoney(l.unitCost, cur(l.currency))}<UnitValueEquivalent amount={l.unitCost} currency={cur(l.currency)} rate={l.exchangeRate} />{!(l.exchangeRate != null && Number.isFinite(l.exchangeRate) && l.exchangeRate > 0) && <span className="valuation-note">no saved exchange rate — cannot be expressed in {l.currency === "USD" ? "CDF" : "USD"}</span>}</> : <span className="t-sub">no cost source</span>}</td>
                          <td className="num t-sub" data-col="decl-fee">{l.costKnown && l.declarationFee > 0 ? `+ ${unitMoney(l.declarationFee, cur(l.currency))}` : "—"}</td>
                          <td className="num t-sub" data-col="transport">{l.costKnown && l.transportCost > 0 ? `+ ${unitMoney(l.transportCost, cur(l.currency))}` : "—"}</td>
                          <td className="num">{l.costKnown ? unitMoney(l.landedUnitCost, cur(l.currency)) : "—"}</td>
                          <td className="num">{l.costKnown ? money(l.valueRemaining, cur(l.currency)) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {detail.unknownCostQuantity > 0 && <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>{fmt(detail.unknownCostQuantity)} {detail.unit} added by a stock adjustment have no cost source: they are counted in the quantity but not valued — nothing is invented.</div>}
              {detail.deficitQuantity > 0 && <div style={{ fontSize: 12, color: "var(--crit)", marginBottom: 12 }}>{fmt(detail.deficitQuantity)} {detail.unit} were dispatched with no matching stock on hand (a deficit).</div>}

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
                    <thead><tr><th>Date</th><th>Reference</th><th>Status</th><th className="num">Qty</th><th className="num">Unit Cost</th><th>Layers consumed (FIFO)</th></tr></thead>
                    <tbody>
                      {detail.dispatches.map((d) => (
                        <tr key={d.id}>
                          <td className="t-sub">{fmtDate(d.date)}</td>
                          <td className="dot-unit">{d.reference || "—"}</td>
                          <td className="dot-unit">{d.status === "approved" ? "Approved" : "Pending"}</td>
                          <td className="num">{fmt(d.quantity)}</td>
                          <td className="num">{unitMoney(d.unitCost, cur(d.currency))}</td>
                          <td className="t-sub">{d.status !== "approved" ? "— (pending: no stock effect yet)" : detail.layerConsumptions.filter((c) => c.dispatchId === d.id).map((c) => `${fmt(c.quantity)} @ ${unitMoney(c.landedUnitCost, cur(c.currency))} (${detail.layers.find((l) => l.key === c.layerKey)?.date ?? "?"})`).join(" + ") || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
                </div>
              </details>
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
