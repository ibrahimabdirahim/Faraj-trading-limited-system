"use client";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { getCustomerDetailAction } from "@/app/actions";
import { fmt, fmtDate, money, paymentNumber } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";
import type { CustomerDetail } from "@/lib/customers";

// Customer's own profile view (§5 of the Customers feature spec) — mirrors DeclarerDetailModal/
// SupplierDetailModal exactly: one scrollable modal with labeled sections (Overview/Sales/
// Payments), not a separate tabbed page. Statement lives in its own /customers/statements tab
// (StatementWorkspace), never duplicated here.
export default function CustomerDetailModal({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<CustomerDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    getCustomerDetailAction(customerId)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [customerId]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 640 }}>
        <div className="modal-head"><Icon name="users" size={20} stroke={2} /><h3>{detail?.name ?? "Customer"}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {!detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : (
            <>
              <label className="field-label">Overview</label>
              <div className="review-block">
                <div className="review-line"><span className="rl">Customer Type</span><span className="rv">{detail.customerType}</span></div>
                {detail.company && <div className="review-line"><span className="rl">Company</span><span className="rv">{detail.company}</span></div>}
                <div className="review-line"><span className="rl">Phone</span><span className="rv">{detail.phone || "—"}</span></div>
                <div className="review-line"><span className="rl">Email</span><span className="rv">{detail.email || "—"}</span></div>
                <div className="review-line"><span className="rl">Address</span><span className="rv">{detail.address || "—"}</span></div>
                <div className="review-line"><span className="rl">Status</span><span className={`rv status ${detail.status === "Active" ? "approved" : "missing"}`}><i />{detail.status}</span></div>
                {(detail.openingCdf !== 0 || detail.openingUsd !== 0) && (
                  <div className="review-line">
                    <span className="rl">Opening balance{detail.openingEffectiveDate ? ` (as of ${fmtDate(detail.openingEffectiveDate)})` : ""}</span>
                    <span className="rv num">{fmt(detail.openingCdf)} CDF · ${fmt(detail.openingUsd)}</span>
                  </div>
                )}
                <div className="review-line"><span className="rl">Total Sales</span><span className="rv num">{fmt(detail.soldCdf)} CDF · ${fmt(detail.soldUsd)}</span></div>
                <div className="review-line"><span className="rl">Total Payments</span><span className="rv num">{fmt(detail.paidCdf)} CDF · ${fmt(detail.paidUsd)}</span></div>
                {/* Customer-facing positive display (2026-09-14 "customer statement balance must
                    display positive") — detail.balanceCdf/balanceUsd (foldCustomerBalance's own
                    "opening - sales + payments" fold, negative = customer owes us) are completely
                    unchanged; only the magnitude shown here is always positive. */}
                <div className="review-line"><span className="rl">Outstanding balance</span><span className="rv num">{fmt(Math.abs(detail.balanceCdf))} CDF{detail.balanceUsd ? ` · $${fmt(Math.abs(detail.balanceUsd))}` : ""}</span></div>
              </div>

              <label className="field-label">Sales</label>
              {detail.sales.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No sales recorded yet.</div>
              ) : (
                <div className="review-block">
                  {detail.sales.map((s) => (
                    <div key={s.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                      <div className="review-line" style={{ padding: 0, border: "none" }}>
                        <span className="rl">
                          {fmtDate(s.date)} · {s.referenceNumber || "no reference"}
                          {s.voided && <span className="status blocked" style={{ marginLeft: 6 }}><i />Voided</span>}
                        </span>
                        <span className="rv num">{s.amountUsd > 0 ? `$${fmt(s.amountUsd, 2)}` : ""}{s.amountCdf > 0 && s.amountUsd > 0 ? " · " : ""}{s.amountCdf > 0 ? `${fmt(s.amountCdf)} CDF` : ""}</span>
                      </div>
                      {s.lines.length > 0 && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                          {s.lines.map((l) => `${l.productName} ×${fmt(l.quantity)} @ ${money(l.unitPrice, s.currency as "CDF" | "USD")}`).join(", ")}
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

              {detail.notes && <><label className="field-label">Notes</label><p style={{ fontSize: 13 }}>{detail.notes}</p></>}
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
