"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import { fmt, fmtDate, money, unitMoney } from "@/lib/format";
import { transportNumber, type TransportDetail, type TransportPaymentStatus } from "@/lib/transport";
import { getTransportDetailAction } from "@/app/actions";
import { isNextRedirectError } from "@/lib/nextRedirect";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";

const STATUS_TONE: Record<TransportPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const STATUS_LABEL: Record<TransportPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };
const SOURCE_LABEL = { purchase: "Purchase", goods_received: "Goods Received", dispatch: "Declarer Dispatch" } as const;

// Transport Details (2026-09-25) — one obligation in full, fetched through getTransportDetailAction
// (server-gated on suppliers:view) so a client can never read an obligation it isn't allowed to.
// Driver resolves through the source dispatch (never typed here); the calculation block shows the
// stored amount and, for a per-line-allocated dispatch Transport, the quantity and per-unit figure
// it was derived from — display only, nothing is recomputed. Paying uses the SAME
// RecordTransportPaymentForm as the Transport page.
export default function TransportDetailModal({ transportId, canPay, tz, onClose }: { transportId: string; canPay: boolean; tz: string; onClose: () => void }) {
  const [detail, setDetail] = useState<TransportDetail | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    getTransportDetailAction(transportId).then((d) => { if (!cancelled) setDetail(d); }).catch((err) => { if (isNextRedirectError(err)) throw err; if (!cancelled) setDetail(null); });
    return () => { cancelled = true; };
  }, [transportId]);
  const cur = detail?.currency ?? "CDF";

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 760 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>Transport {detail ? transportNumber(detail.seq) : ""}</h3>
          {detail && <span style={{ marginLeft: 10 }}><StatusBadge status={detail.status} tone={STATUS_TONE[detail.status]} label={STATUS_LABEL[detail.status]} /></span>}
          <button type="button" className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "72vh", overflowY: "auto" }}>
          {detail === undefined ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : detail === null ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>This transport record could not be loaded.</div>
          ) : (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                <div className="review-block" style={{ marginBottom: 0 }}>
                  <div className="review-line"><span className="rl">Driver</span><span className="rv">{detail.driverId ? <Link href={`/inventory/drivers/${detail.driverId}`}>{detail.driverName}</Link> : detail.transporterName}</span></div>
                  <div className="review-line"><span className="rl">Driver No</span><span className="rv" style={{ fontFamily: "var(--mono)" }}>{detail.driverNo || "—"}</span></div>
                  <div className="review-line"><span className="rl">{SOURCE_LABEL[detail.sourceType]}</span><span className="rv" style={{ fontFamily: "var(--mono)" }}>{detail.sourceNumber || "—"}</span></div>
                  <div className="review-line"><span className="rl">{detail.sourceType === "dispatch" ? "Declarer" : "Supplier"}</span><span className="rv">{detail.declarerName ?? detail.supplierName ?? "—"}</span></div>
                  <div className="review-line"><span className="rl">{detail.sourceType === "dispatch" ? "Dispatch Date" : "Purchase Date"}</span><span className="rv num">{detail.sourceDate ? fmtDate(detail.sourceDate) : "—"}</span></div>
                  <div className="review-line"><span className="rl">Transport Date</span><span className="rv num">{fmtDate(detail.date)}</span></div>
                  <div className="review-line"><span className="rl">Currency</span><span className="rv">{detail.currency}</span></div>
                </div>
                <div className="review-block" style={{ marginBottom: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", padding: "10px 0 2px" }}>TRANSPORT CALCULATION</div>
                  <div className="review-line"><span className="rl">Quantity</span><span className="rv num">{detail.totalQuantity > 0 ? fmt(detail.totalQuantity) : "—"}</span></div>
                  <div className="review-line"><span className="rl">Transport / Unit</span><span className="rv num">{detail.transportPerUnit != null ? unitMoney(detail.transportPerUnit, cur) : (detail.lineAllocated ? "varies by line" : "—")}</span></div>
                  <div className="review-line"><span className="rl">Total Transport</span><span className="rv num" style={{ fontWeight: 700 }}>{money(detail.amount, cur)}</span></div>
                  <div className="review-line"><span className="rl">Paid</span><span className="rv num">{money(detail.paid, cur)}</span></div>
                  <div className="review-line"><span className="rl">Outstanding</span><span className="rv num" style={{ color: detail.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: 700 }}>{money(detail.outstanding, cur)}</span></div>
                  <div className="review-line"><span className="rl">Status</span><span className="rv"><StatusBadge status={detail.status} tone={STATUS_TONE[detail.status]} label={STATUS_LABEL[detail.status]} /></span></div>
                </div>
              </div>

              {detail.lines.length > 0 && (
                <>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>GOODS</div>
                  <div className="card table-wrap">
                    <table>
                      <thead><tr><th>Product</th><th className="num">Quantity</th><th className="num">Unit Price</th><th className="num">Amount</th>{detail.lineAllocated && <th className="num">Transport / Unit</th>}{detail.lineAllocated && <th className="num">Transport</th>}</tr></thead>
                      <tbody>
                        {detail.lines.map((l, i) => (
                          <tr key={i}>
                            <td>{l.productName}</td>
                            <td className="num">{fmt(l.quantity)}</td>
                            <td className="num">{unitMoney(l.unitCost, l.currency as "CDF" | "USD")}</td>
                            <td className="num">{money(l.value, l.currency as "CDF" | "USD")}</td>
                            {detail.lineAllocated && <td className="num">{l.transportCost > 0 ? unitMoney(l.transportPerUnit, cur) : "—"}</td>}
                            {detail.lineAllocated && <td className="num">{l.transportCost > 0 ? money(l.transportCost, cur) : "—"}</td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>PAYMENTS ({detail.payments.length})</div>
              {detail.payments.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No payments yet.</div>
              ) : (
                <div className="card table-wrap">
                  <table>
                    <thead><tr><th>Date</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th>Recorded By</th></tr></thead>
                    <tbody>
                      {detail.payments.map((p) => (
                        <tr key={p.id}><td className="num">{fmtDate(p.date)}</td><td className="num">{money(p.amount, cur)}</td><td className="t-sub">{p.method}</td><td className="t-sub">{p.referenceNumber || "—"}</td><td className="t-sub">{p.createdByName}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {detail.notes && <div style={{ marginTop: 12, fontSize: 13 }}><b>Notes: </b>{detail.notes}</div>}
            </>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <div className="spacer" />
          {detail && canPay && detail.outstanding > 0 && (
            <RecordTransportPaymentForm transportId={detail.id} transportSeq={detail.seq} transporterName={detail.transporterName} driverName={detail.driverName} driverNo={detail.driverNo} transportCost={detail.amount} paidSoFar={detail.paid} currency={cur} outstanding={detail.outstanding} tz={tz} />
          )}
        </div>
      </div>
    </div>
  );
}
