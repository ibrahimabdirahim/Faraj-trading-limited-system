"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { getBranchGoodsDetailAction } from "@/app/actions";
import { fmt, fmtDate, branchDispatchNumber, branchPaymentNumber, branchGoodsSettlementNumber } from "@/lib/format";
import type { BranchGoodsDetail } from "@/lib/metrics";

import { buildLedger } from "@/lib/branchGoodsLedger";

// buildLedger lives in lib/branchGoodsLedger.ts (a pure module, so a plain Node script can use the
// exact same function); re-exported here for the callers that already import it from this file.
export { buildLedger, type Txn } from "@/lib/branchGoodsLedger";

export default function BranchGoodsDetailModal({ branchId, onClose }: { branchId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<BranchGoodsDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    getBranchGoodsDetailAction(branchId).then((d) => { if (!cancelled) setDetail(d); });
    return () => { cancelled = true; };
  }, [branchId]);

  const ledgerCdf = detail ? buildLedger(detail, "CDF") : [];
  const ledgerUsd = detail ? buildLedger(detail, "USD") : [];

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 620 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{detail?.name ?? "Branch"}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {!detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : (
            <>
              <div className="review-block">
                <div className="review-line"><span className="rl">Manager</span><span className="rv">{detail.manager || "—"}</span></div>
                {(detail.openingCdf !== 0 || detail.openingUsd !== 0) && (
                  <div className="review-line">
                    <span className="rl">Opening balance{detail.openingEffectiveDate ? ` (as of ${fmtDate(detail.openingEffectiveDate)})` : ""}</span>
                    <span className="rv num">{fmt(detail.openingCdf)} CDF{detail.openingUsd ? ` · $${fmt(detail.openingUsd)}` : ""}</span>
                  </div>
                )}
                <div className="review-line"><span className="rl">Outstanding balance</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(detail.balanceCdf)} CDF{detail.balanceUsd ? ` · $${fmt(detail.balanceUsd)}` : ""}</span></div>
              </div>

              <label className="field-label">Goods Dispatched history</label>
              {detail.dispatches.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No goods dispatched yet.</div>
              ) : (
                <div className="review-block">
                  {detail.dispatches.map((d) => (
                    <div key={d.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">
                          <b>{branchDispatchNumber(d.seq)}</b> · {fmtDate(d.date)}
                          {" "}<span className={`status ${d.status === "approved" ? "locked" : d.status === "rejected" || d.status === "cancelled" ? "blocked" : "pending"}`} style={{ marginLeft: 6 }}><i />{d.status.charAt(0).toUpperCase() + d.status.slice(1)}</span>
                        </span>
                        <span className="rv num">{d.currency === "USD" ? "$" : ""}{fmt(d.totalValue)}{d.currency === "CDF" ? " FC" : ""}</span>
                      </div>
                      {d.lines.length > 0 && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                          {d.lines.map((l) => `${l.productName} (qty ${fmt(l.quantity)}) — ${fmt(l.lineTotal)}`).join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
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
                        <b>{branchPaymentNumber(p.seq)}</b> · {fmtDate(p.date)} · {p.method} · {p.createdByName}
                        {" "}<span className={`status ${p.status === "approved" ? "locked" : "pending"}`} style={{ marginLeft: 6 }}><i />{p.status === "approved" ? "Approved" : "Pending"}</span>
                      </span>
                      <span className="rv num" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                        {p.amountCdf > 0 && (
                          <span>
                            {fmt(p.amountCdf)} FC
                            {p.settlementDirection === "cdf_to_usd" && <span style={{ display: "block", fontSize: 10.5, color: "var(--muted)", fontWeight: 500 }}>→ ${fmt(p.exchangeRate ? p.amountCdf / p.exchangeRate : 0, 2)}</span>}
                          </span>
                        )}
                        {p.amountUsd > 0 && (
                          <span>
                            ${fmt(p.amountUsd, 2)}
                            {p.settlementDirection === "usd_to_cdf" && <span style={{ display: "block", fontSize: 10.5, color: "var(--muted)", fontWeight: 500 }}>→ {fmt(p.amountUsd * (p.exchangeRate ?? 0))} FC</span>}
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {detail.attributedPayments.length > 0 && (
                <>
                  <label className="field-label">Supplier / Declarer payments attributed to this branch</label>
                  <div className="review-block">
                    {detail.attributedPayments.map((p) => (
                      <div className="review-line" key={p.id}>
                        <span className="rl">
                          <b>{p.reference}</b> · {fmtDate(p.date)} · {p.description}
                          {" "}<span className={`status ${p.status === "approved" ? "locked" : "pending"}`} style={{ marginLeft: 6 }}><i />{p.status === "approved" ? "Approved" : "Pending"}</span>
                        </span>
                        <span className="rv num">{[p.amountCdf ? `${fmt(p.amountCdf)} FC` : "", p.amountUsd ? `$${fmt(p.amountUsd, 2)}` : ""].filter(Boolean).join(" + ")}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              <label className="field-label">Goods Settlement history</label>
              {detail.settlements.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No goods settlements recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.settlements.map((s) => (
                    <div key={s.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">
                          <b>{branchGoodsSettlementNumber(s.seq)}</b> · {fmtDate(s.date)}
                          {" "}<span className={`status ${s.status === "approved" ? "locked" : s.status === "rejected" || s.status === "cancelled" ? "blocked" : "pending"}`} style={{ marginLeft: 6 }}><i />{s.status.charAt(0).toUpperCase() + s.status.slice(1)}</span>
                        </span>
                        <span className="rv num" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                          {s.amountCdf > 0 && <span>{fmt(s.amountCdf)} FC</span>}
                          {s.amountUsd > 0 && <span>${fmt(s.amountUsd, 2)}</span>}
                        </span>
                      </div>
                      {/* Real per-product Qty/Unit Cost breakdown (2026-09-19 — "make Branch
                          Goods Settlement match Supplier Goods Settlement"), mirroring the Goods
                          Dispatched history's own lines summary directly above, and
                          SupplierDetailModal's own goodsSettlements[].lines rendering — purely
                          informational, never affects the real amountCdf/amountUsd shown above. */}
                      {s.lines.length > 0 && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                          {s.lines.map((l) => `${l.productName} (qty ${fmt(l.quantity)}) — ${fmt(l.lineTotal)}`).join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <label className="field-label">Transaction history (CDF) — approved only</label>
              {ledgerCdf.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No approved CDF activity yet.</div>
              ) : (
                <div className="table-wrap" style={{ marginBottom: 16 }}>
                  <table>
                    <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Change</th><th>Balance After</th></tr></thead>
                    <tbody>
                      {ledgerCdf.map((t, i) => (
                        <tr key={i}>
                          <td className="t-sub">{fmtDate(t.date)}</td>
                          <td className="t-sub">{t.type}</td>
                          <td className="t-sub">{t.reference}</td>
                          <td className="num" style={{ color: t.amount < 0 ? "var(--crit)" : undefined }}>{t.amount >= 0 ? "+" : ""}{fmt(t.amount)}</td>
                          <td className="num" style={{ fontWeight: 600 }}>{fmt(t.balanceAfter)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {ledgerUsd.length > 0 && (
                <>
                  <label className="field-label">Transaction history (USD) — approved only</label>
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Change</th><th>Balance After</th></tr></thead>
                      <tbody>
                        {ledgerUsd.map((t, i) => (
                          <tr key={i}>
                            <td className="t-sub">{fmtDate(t.date)}</td>
                            <td className="t-sub">{t.type}</td>
                            <td className="t-sub">{t.reference}</td>
                            <td className="num" style={{ color: t.amount < 0 ? "var(--crit)" : undefined }}>{t.amount >= 0 ? "+" : ""}${fmt(t.amount, 2)}</td>
                            <td className="num" style={{ fontWeight: 600 }}>${fmt(t.balanceAfter, 2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
