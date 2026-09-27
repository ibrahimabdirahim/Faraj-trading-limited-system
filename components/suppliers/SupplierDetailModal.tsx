"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { getSupplierDetailAction } from "@/app/actions";
import { fmt, fmtDate, fmtDateInput, todayInZone, paymentNumber, goodsSettlementNumber, unitMoney } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import type { SupplierDetail } from "@/lib/metrics";

// A due date has passed and the supplier still carries any balance — payments aren't allocated
// to a specific invoice, so this is an approximation, not "this exact invoice is unpaid". Compares
// business-date strings ("YYYY-MM-DD") via todayInZone(tz) — the same pattern PurchasesTable.tsx
// already uses — never Date.now(), which compared a UTC-midnight-anchored due date against the
// viewer's own raw local instant and could mislabel a purchase as (not yet) overdue for up to ~2
// hours around the Africa/Lubumbashi midnight boundary (2026-09-17 "Master Date Architecture"
// audit — the one known exception that audit deliberately left open, now closed).
function isOverdue(dueDate: Date | null, hasBalance: boolean, tz: string): boolean {
  return !!dueDate && hasBalance && fmtDateInput(dueDate) < todayInZone(tz);
}

export default function SupplierDetailModal({ supplierId, onClose, tz }: { supplierId: string; onClose: () => void; tz: string }) {
  const [detail, setDetail] = useState<SupplierDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSupplierDetailAction(supplierId).then((d) => { if (!cancelled) setDetail(d); });
    return () => { cancelled = true; };
  }, [supplierId]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{detail?.name ?? "Supplier"}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {!detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : (
            <>
              <div className="review-block">
                <div className="review-line"><span className="rl">Company</span><span className="rv">{detail.company || "—"}</span></div>
                <div className="review-line"><span className="rl">Contact person</span><span className="rv">{detail.contactPerson || "—"}</span></div>
                <div className="review-line"><span className="rl">Phone</span><span className="rv">{detail.phone || "—"}</span></div>
                <div className="review-line"><span className="rl">Status</span><span className={`rv status ${detail.status === "Active" ? "approved" : "missing"}`}><i />{detail.status}</span></div>
                {(detail.openingCdf !== 0 || detail.openingUsd !== 0) && (
                  <div className="review-line">
                    <span className="rl">Opening balance{detail.openingEffectiveDate ? ` (as of ${fmtDate(detail.openingEffectiveDate)})` : ""}</span>
                    <span className="rv num">{fmt(detail.openingCdf)} CDF{detail.openingUsd ? ` · $${fmt(detail.openingUsd)}` : ""}</span>
                  </div>
                )}
                <div className="review-line"><span className="rl">Outstanding balance</span><span className="rv num">{fmt(detail.balanceCdf)} CDF{detail.balanceUsd ? ` · $${fmt(detail.balanceUsd)}` : ""}</span></div>
              </div>

              <label className="field-label">Purchase history</label>
              {detail.purchases.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No purchases recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.purchases.map((p) => {
                    const overdue = isOverdue(p.dueDate, detail.balanceCdf < 0 || detail.balanceUsd < 0, tz);
                    return (
                      <div key={p.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                        <div className="review-line" style={{ padding: 0, border: "none" }}>
                          <span className="rl">
                            {fmtDate(p.date)} · {p.invoiceNumber || "no invoice #"}
                            {p.hasAttachment && <Icon name="file" size={11} style={{ marginLeft: 5, color: "var(--muted)" }} />}
                            {p.voided && (
                              <span className="status blocked" style={{ marginLeft: 6 }} title={`Voided: ${p.voidReason}`}>
                                <i />Voided
                              </span>
                            )}
                            {overdue && (
                              <span className="status blocked" style={{ marginLeft: 6 }} title="This supplier has an outstanding balance past this invoice's due date — payments aren't tracked per invoice, so this is an approximation.">
                                <i />Overdue
                              </span>
                            )}
                          </span>
                          <span className="rv num">{p.currency === "USD" ? "$" : ""}{fmt(p.totalAmount)}{p.currency === "CDF" ? " FC" : ""}</span>
                        </div>
                        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2, display: "flex", flexWrap: "wrap", gap: 10 }}>
                          {p.dueDate && <span>Due {fmtDate(p.dueDate)}</span>}
                          {p.linkedGoodsReceipt && <span>Linked to delivery {fmtDate(p.linkedGoodsReceipt.date)} · {p.linkedGoodsReceipt.branchName}</span>}
                          {/* Both currencies visible at once (2026-09-08) — the OTHER currency's
                              equivalent via THIS purchase's own stored exchangeRate, never
                              today's rate (convertOneWay, lib/currencySettlementMath.ts). Never
                              a second transaction, never rolled into the supplier's balance —
                              purely a reference figure next to the real native amount above. */}
                          {p.exchangeRate && (() => {
                            const otherCurrency = p.currency === "USD" ? "CDF" : "USD";
                            const equivalent = convertOneWay(p.totalAmount, p.currency as "CDF" | "USD", p.exchangeRate);
                            return equivalent !== null ? (
                              <span>{otherCurrency === "USD" ? "$" : ""}{fmt(equivalent, otherCurrency === "USD" ? 2 : 0)}{otherCurrency === "CDF" ? " FC" : ""} @ {fmt(p.exchangeRate)}</span>
                            ) : null;
                          })()}
                        </div>
                        {p.lines.length > 0 && (
                          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                            {p.lines.map((l) => `${l.productName} ×${fmt(l.quantity)} @ ${unitMoney(l.unitCost, p.currency as "CDF" | "USD")}`).join(", ")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <label className="field-label">Payment history</label>
              {detail.payments.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No payments recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.payments.map((p) => (
                    <div className="review-line" key={p.id}>
                      <span className="rl">
                        <b>{paymentNumber(p.seq)}</b>{p.kind === "receive_cash" && <span className="tag neutral" style={{ marginLeft: 6 }} title="Cash received FROM the supplier — a − on the supplier account, like a purchase">Receive Cash</span>} · {fmtDate(p.date)} · {p.method}{p.branchName ? ` · ${p.branchName}` : ""} · {p.createdByName}
                        {" "}<span className={`status ${p.status === "approved" ? "locked" : "pending"}`} style={{ marginLeft: 6 }}><i />{p.status === "approved" ? "Approved" : "Pending"}</span>
                      </span>
                      <span className="rv num" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                        {p.amountCdf > 0 && (
                          <span>
                            {fmt(p.amountCdf)} FC
                            {p.cdfSettlesUsd && <span style={{ color: "var(--muted)", fontWeight: 500 }}> → ${fmt(p.exchangeRate ? p.amountCdf / p.exchangeRate : 0, 2)}</span>}
                          </span>
                        )}
                        {p.amountUsd > 0 && (
                          <span>
                            ${fmt(p.amountUsd, 2)}
                            {p.usdSettlesCdf && <span style={{ color: "var(--muted)", fontWeight: 500 }}> → {fmt(p.amountUsd * (p.exchangeRate ?? 0))} FC</span>}
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <label className="field-label">Goods Settlement history</label>
              {detail.goodsSettlements.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No goods settlements recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.goodsSettlements.map((s) => (
                    <div key={s.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">
                          <b>{goodsSettlementNumber(s.seq)}</b> · {fmtDate(s.date)}{s.branchName ? ` · ${s.branchName}` : " · Central Stock"}
                          {" "}<span className={`status ${s.status === "approved" ? "locked" : s.status === "rejected" || s.status === "cancelled" ? "blocked" : "pending"}`} style={{ marginLeft: 6 }}><i />{s.status.charAt(0).toUpperCase() + s.status.slice(1)}</span>
                        </span>
                        <span className="rv num">{s.currency === "USD" ? "$" : ""}{fmt(s.totalValue)}{s.currency === "CDF" ? " FC" : ""}</span>
                      </div>
                      {s.lines.length > 0 && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                          {s.lines.map((l) => `${l.productName} (qty ${fmt(l.quantity)}) — ${fmt(l.lineTotal)}`).join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <label className="field-label">Goods received</label>
              {detail.goodsReceipts.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No goods received yet.</div>
              ) : (
                <div className="review-block">
                  {detail.goodsReceipts.map((g) => (
                    <div key={g.id} style={{ padding: "6px 0" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">
                          {fmtDate(g.date)} · {g.branchName}
                          {g.hasAttachment && <Icon name="file" size={11} style={{ marginLeft: 5, color: "var(--muted)" }} />}
                          <span className={`status ${g.status === "approved" ? "locked" : "pending"}`} style={{ marginLeft: 6 }}><i />{g.status === "approved" ? "Approved" : "Pending"}</span>
                          {g.linkedPurchaseIds.length > 0 && <span className="status approved" style={{ marginLeft: 6 }} title="Has a linked purchase invoice"><i />Invoiced</span>}
                        </span>
                        <span className="rv" style={{ fontWeight: 500 }}>{g.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {detail.notes && <><label className="field-label">Notes</label><p style={{ fontSize: 13 }}>{detail.notes}</p></>}
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
