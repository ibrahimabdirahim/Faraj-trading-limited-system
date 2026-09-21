"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { getBranchGoodsDetailAction } from "@/app/actions";
import { fmt, fmtDate, branchDispatchNumber, branchPaymentNumber, branchCashGivenNumber, branchGoodsSettlementNumber } from "@/lib/format";
import type { BranchGoodsDetail } from "@/lib/metrics";
import { applyCurrencySettlementDirection, goodsSettlementNativeAmounts, type SettlementDirection } from "@/lib/currencySettlementMath";
import { branchPaymentAccountSign } from "@/lib/accountSigns";

// date is a "YYYY-MM-DD" string throughout — see BranchGoodsDetail's own comment in
// lib/metrics.ts for why (never a Date object crossing into this client component).
export type Txn = { date: string; type: string; reference: string; description: string; amount: number; status: string };

// Merges approved dispatches (always −), Give Cash (always −), approved payments (+ — see that
// loop's own comment) and approved goods settlements (always +) into one running-balance ledger, CDF and USD kept as
// separate running totals — exactly the "Transaction History" shape
// the spec describes (Date/Type/Reference/Change/Balance After), built from the same canonical
// figures getBranchGoodsDetail already returns, never re-derived independently. Negative = owed
// (see foldBranchGoodsBalance in lib/metrics.ts) — this running balance must always land on the
// exact same final number as detail.balanceCdf/balanceUsd (the "Outstanding balance" shown above
// it in this same modal), since both trace back to the identical canonical fold.
export function buildLedger(detail: BranchGoodsDetail, currency: "CDF" | "USD") {
  const txns: Txn[] = [];
  if (currency === "CDF" ? detail.openingCdf !== 0 : detail.openingUsd !== 0) {
    // "1970-01-01" sentinel (matches the previous new Date(0) behavior) only when no effective
    // date was ever recorded — sorts first, same as before, and is still a valid displayable date.
    txns.push({ date: detail.openingEffectiveDate ?? "1970-01-01", type: "Opening Balance", reference: "—", description: "Carried forward", amount: currency === "CDF" ? detail.openingCdf : detail.openingUsd, status: "—" });
  }
  // foldBranchGoodsBalance ignores everything dated before the opening balance's effective date
  // (the opening already carries it), so this history must too or the two would disagree.
  const counted = (date: string) => !detail.openingEffectiveDate || date >= detail.openingEffectiveDate;
  for (const d of detail.dispatches) {
    if (d.status !== "approved" || !counted(d.date)) continue;
    // A charge against the branch — negative = owed, so this SUBTRACTS, same direction and the
    // SAME "both" conversion as foldBranchGoodsBalance: a dispatch priced in the other currency
    // still counts here, converted at this dispatch's OWN stored rate (never today's rate). With
    // no stored rate it has no value in this currency — in the fold as well — so it is skipped.
    const applied = applyCurrencySettlementDirection(d.currency === "CDF" ? d.totalValue : 0, d.currency === "USD" ? d.totalValue : 0, "both", d.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    const products = `${d.lines.length} product${d.lines.length === 1 ? "" : "s"}`;
    const description = d.currency === currency ? products : `${products} · ${d.currency === "USD" ? "$" : ""}${fmt(d.totalValue)}${d.currency === "CDF" ? " CDF" : ""} @ ${fmt(d.exchangeRate ?? 0)}`;
    txns.push({ date: d.date, type: "Goods Dispatched", reference: branchDispatchNumber(d.seq), description, amount: -amt, status: d.status });
  }
  for (const g of detail.cashGiven) {
    if (!counted(g.date)) continue;
    // Give Cash — Faraj handed cash TO the branch, so it SUBTRACTS (the branch owes more), the same
    // direction as Goods Dispatched and the same "both" conversion foldBranchGoodsBalance applies.
    const applied = applyCurrencySettlementDirection(g.amountCdf, g.amountUsd, "both", g.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    txns.push({ date: g.date, type: "Give Cash", reference: branchCashGivenNumber(g.seq), description: g.method, amount: -amt, status: "—" });
  }
  for (const p of detail.payments) {
    if (p.status !== "approved" || !counted(p.date)) continue;
    // A Branch Payment is POSITIVE — it reduces what the branch owes. Same conversion the server
    // fold uses, and the sign comes from the same branchPaymentAccountSign helper, so only a
    // historical row that stores "us_to_branch" is ever negative.
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as SettlementDirection, p.exchangeRate);
    const sign = branchPaymentAccountSign(p.flowDirection);
    const amt = sign * (currency === "CDF" ? applied.cdf : applied.usd);
    if (!amt) continue;
    txns.push({ date: p.date, type: "Payment", reference: branchPaymentNumber(p.seq), description: p.method, amount: amt, status: p.status });
  }
  for (const s of detail.settlements) {
    if (s.status !== "approved" || !counted(s.date)) continue;
    // Goods Settlement (2026-09-14, direction corrected 2026-09-19) — a branch settling what it
    // owes with physical goods instead of cash. Always ADDS, the SAME direction as a
    // "branch_to_us" Payment — see foldBranchGoodsBalance's own settledCdf/settledUsd comment
    // (lib/metrics.ts), never a second formula. This loop previously SUBTRACTED, a stale leftover
    // of the superseded pre-2026-09-18 rule that was fixed everywhere else (foldBranchGoodsBalance,
    // buildBranchStatement, getBranchGoodsSettlementBalanceContext) but missed here, which made
    // this modal's own "Transaction history" running balance silently disagree with the
    // "Outstanding balance" figure shown right above it in the SAME modal.
    const nativeAmounts = goodsSettlementNativeAmounts(s);
    const applied = applyCurrencySettlementDirection(nativeAmounts.amountCdf, nativeAmounts.amountUsd, "both", s.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    txns.push({ date: s.date, type: "Goods Settlement", reference: branchGoodsSettlementNumber(s.seq), description: "Goods returned", amount: amt, status: s.status });
  }
  // Plain string comparison — never round-tripped through Date (see the Txn type's own comment).
  txns.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let running = 0;
  return txns.map((t) => { running += t.amount; return { ...t, balanceAfter: running }; });
}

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

              <label className="field-label">Transaction history (CDF) — approved only, running balance</label>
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
                  <label className="field-label">Transaction history (USD) — approved only, running balance</label>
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
