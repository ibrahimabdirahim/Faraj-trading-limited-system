"use client";
import { declarerUnitCostLabel } from "@/lib/inventoryExport";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { getDeclarerDetailAction } from "@/app/actions";
import { fmt, fmtDate, money, unitMoney, paymentNumber } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { DeclarerDetail } from "@/lib/declarers";

// Sign convention (2026-09-14 accounting fix): NEGATIVE = the Declarer owes Faraj OS,
// POSITIVE = Faraj OS owes the Declarer, ZERO = settled — see foldDeclarerBalance's own doc
// comment (lib/declarers.ts) for the full rule. Both currencies are independent (never blended
// into one figure), so the caption reads whichever currency actually carries the debt/credit —
// when they disagree in sign (rare, but possible), both are named explicitly.
function outstandingCaption(cdf: number, usd: number): string {
  const round = (n: number) => Math.round(n * 100) / 100;
  const c = round(cdf), u = round(usd);
  if (c === 0 && u === 0) return "Settled";
  if (c <= 0 && u <= 0) return "Declarer owes us";
  if (c >= 0 && u >= 0) return "We owe declarer";
  return c < 0 ? "Declarer owes us in CDF · we owe declarer in USD" : "We owe declarer in CDF · declarer owes us in USD";
}

// Declarer's own profile view (§14/§15 of the 2026-09-12 spec) — mirrors SupplierDetailModal
// exactly: one scrollable modal with labeled sections (Overview/Declarations/Payments/Stock/
// Dispatch), not a separate tabbed page — Supplier has no dedicated /suppliers/[id] page either
// (its own "profile" IS this same modal pattern), so Declarer follows the same architecture
// rather than inventing a new one. Statement lives in Reports (see StatementWorkspace), same as
// Supplier's own Statement of Account — never duplicated here.
export default function DeclarerDetailModal({ declarerId, onClose }: { declarerId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<DeclarerDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    getDeclarerDetailAction(declarerId)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [declarerId]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 640 }}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>{detail?.name ?? "Declarer"}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {!detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : (
            <>
              <label className="field-label">Overview</label>
              <div className="review-block">
                <div className="review-line"><span className="rl">Company</span><span className="rv">{detail.company || "—"}</span></div>
                <div className="review-line"><span className="rl">Contact person</span><span className="rv">{detail.contactPerson || "—"}</span></div>
                <div className="review-line"><span className="rl">Phone</span><span className="rv">{detail.phone || "—"}</span></div>
                <div className="review-line"><span className="rl">Status</span><span className={`rv status ${detail.status === "Active" ? "approved" : "missing"}`}><i />{detail.status}</span></div>
                {(detail.openingCdf !== 0 || detail.openingUsd !== 0) && (
                  <div className="review-line">
                    <span className="rl">Opening balance{detail.openingEffectiveDate ? ` (as of ${fmtDate(detail.openingEffectiveDate)})` : ""}</span>
                    <span className="rv num">{fmt(detail.openingCdf)} CDF · ${fmt(detail.openingUsd)}</span>
                  </div>
                )}
                <div className="review-line"><span className="rl">Declaration charges</span><span className="rv num">{fmt(detail.feesCdf)} CDF · ${fmt(detail.feesUsd)}</span></div>
                <div className="review-line"><span className="rl">Payments</span><span className="rv num">{fmt(detail.paidCdf)} CDF · ${fmt(detail.paidUsd)}</span></div>
                <div className="review-line">
                  <span className="rl" style={{ fontWeight: 700 }}>Current outstanding</span>
                  <span className="rv num" style={{ fontWeight: 700 }}>
                    {fmt(detail.balanceCdf)} CDF · ${fmt(detail.balanceUsd)}
                    <div style={{ fontWeight: 400, fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>{outstandingCaption(detail.balanceCdf, detail.balanceUsd)}</div>
                  </span>
                </div>
                <div className="review-line"><span className="rl">Stock</span><span className="rv num">{fmt(detail.stockTotals.totalQuantity)} units</span></div>
              </div>

              <label className="field-label">Declarations (purchase history)</label>
              {detail.purchases.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No declarations recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.purchases.map((p) => (
                    <div key={p.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">
                          {fmtDate(p.date)} · {p.invoiceNumber || "no invoice #"} · {p.supplierName}
                          {p.voided && <span className="status blocked" style={{ marginLeft: 6 }}><i />Voided</span>}
                        </span>
                        <span className="rv num">Declaration: {money(p.declarationTotal, p.currency as "CDF" | "USD")}</span>
                      </div>
                      {p.lines.length > 0 && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                          {p.lines.map((l) => `${l.productName} ×${fmt(l.quantity)} @ ${money(l.declarationFee, p.currency as "CDF" | "USD")}`).join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <label className="field-label">Payments</label>
              {detail.payments.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No payments recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.payments.map((p) => (
                    <div className="review-line" key={p.id}>
                      <span className="rl">
                        <b>{paymentNumber(p.seq)}</b> · {fmtDate(p.date)} · {p.method}
                        {" "}<span className={`status ${p.status === "approved" ? "locked" : "pending"}`} style={{ marginLeft: 6 }}><i />{p.status === "approved" ? "Approved" : "Pending"}</span>
                      </span>
                      <span className="rv num">{p.amountCdf > 0 ? `${fmt(p.amountCdf)} FC` : ""}{p.amountCdf > 0 && p.amountUsd > 0 ? " · " : ""}{p.amountUsd > 0 ? `$${fmt(p.amountUsd)}` : ""}</span>
                    </div>
                  ))}
                </div>
              )}

              {detail.openingStock.length > 0 && (
                <>
                  <label className="field-label">Opening Goods Balance</label>
                  <div className="review-block">
                    {detail.openingStock.map((r) => (
                      <div className="review-line" key={r.id}>
                        <span className="rl">{r.productName} <span style={{ color: "var(--muted)" }}>({fmtDate(r.date)})</span></span>
                        <span className="rv num">{fmt(r.quantity)} {r.unit} × {unitMoney(r.unitCost, r.currency as "CDF" | "USD")} = {money(r.goodsValue, r.currency as "CDF" | "USD")}{r.exchangeRate != null && <span style={{ color: "var(--muted)", fontWeight: 500 }}> · rate {fmt(r.exchangeRate)} FC/$</span>}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              <label className="field-label">Stock</label>
              {detail.stock.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No stock held.</div>
              ) : (
                <div className="review-block">
                  {detail.stock.map((r) => (
                    <div key={r.productId} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">{r.productName}</span>
                        <span className="rv num" style={r.quantity < 0 ? { fontWeight: 700, color: "var(--crit)" } : { fontWeight: 700 }}>
                          {fmt(r.quantity)} units{r.quantity < 0 ? " (Deficit)" : ""} · {money(r.stockValue, r.currency as "CDF" | "USD")}
                        </span>
                      </div>
                      {/* Landed Cost = Purchase Cost + Declaration Fee + Transport Cost (§3 of the
                          2026-09-14 fix, extended 2026-09-28 to include transport) — shown
                          explicitly, never silently collapsed into a single figure that could be
                          mistaken for the declaration fee alone. supplierPrice/declarationFee/
                          transportCost are the quantity-weighted figures of the cost layers still LEFT
                          (FIFO, 2026-11-16) for this declarer's stock of this product — see
                          getDeclarerStockRows' own comment (lib/declarers.ts). */}
                      <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                        Unit Cost (FIFO — remaining layers): {declarerUnitCostLabel(r).text}/unit{r.layers.some((l) => l.repriced && l.remaining > 0) ? <> — includes units at a new price set on this stock (purchase records unchanged)</> : r.mixedCurrency ? <> — stock bought in more than one currency, each layer keeps its own currency and saved rate</> : <> = Purchase Cost: {unitMoney(r.supplierPrice, r.landedCurrency as "CDF" | "USD")}/unit + Declaration Fee: {unitMoney(r.declarationFee, r.landedCurrency as "CDF" | "USD")}/unit{r.transportCost > 0 && <> + Transport Cost: {unitMoney(r.transportCost, r.landedCurrency as "CDF" | "USD")}/unit</>}</>}{declarerUnitCostLabel(r).note ? ` · ${declarerUnitCostLabel(r).note}` : ""}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <label className="field-label">Dispatch</label>
              {detail.dispatches.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No dispatches recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.dispatches.map((disp) => (
                    <div className="review-line" key={disp.id}>
                      <span className="rl">
                        {fmtDate(disp.date)} · {disp.reference || "—"}
                        {" "}<span className={`status ${disp.status === "approved" ? "locked" : "pending"}`} style={{ marginLeft: 6 }}><i />{disp.status === "approved" ? "Approved" : "Pending"}</span>
                      </span>
                      <span className="rv">{disp.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</span>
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
