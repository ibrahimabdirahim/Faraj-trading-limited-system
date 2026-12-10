"use client";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import { fmt, fmtDate, money, declarerDispatchNumber } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import { transportNumber, transportRoom, driverPaymentNumber, isApprovedTransportPayment, type TransportPaymentStatus } from "@/lib/transport";
import type { DriverProfile as DriverProfileData } from "@/lib/drivers";
import RecordTransportPaymentForm from "@/components/suppliers/RecordTransportPaymentForm";
import { rateText, usdEquivalentText } from "@/lib/transportRate";
import TransportDetailModal from "@/components/suppliers/TransportDetailModal";

const STATUS_TONE: Record<TransportPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const STATUS_LABEL: Record<TransportPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };

// The ONE Driver Profile view (2026-09-25) — rendered by /inventory/drivers/[id] only. Every
// number here is the driver's own slice of the Transport page's canonical rows (getDriverProfile,
// lib/drivers.ts): per-currency totals from foldTransportByDriver, statuses already computed by
// transportPaymentStatus, payments from flattenTransportPaymentHistory. Nothing is recomputed,
// nothing is stored, and CDF/USD are shown side by side, never added together.
//
// "Pay Driver" (Part 13 of the spec): the existing Transport Payment architecture pays ONE
// obligation at a time (createTransportPayment — a payment belongs to exactly one Transport and
// may never exceed its outstanding), and there is no cross-obligation allocation rule in this app.
// So Pay Driver opens a picker of this driver's open obligations, and each one is paid through
// the SAME RecordTransportPaymentForm the Transport page uses — never a second payment path.
export default function DriverProfile({ profile, canViewTransport, canPay, canEditTransport = false, tz }: { profile: DriverProfileData; canViewTransport: boolean; canPay: boolean; canEditTransport?: boolean; tz: string }) {
  const { driver, dispatchCount, transportJobs, openingBalance, totals, dispatches, transports, payments, otherPayments } = profile;
  // Opening Balance is Driver data (2026-09-26) — shown to anyone who can open this profile
  // (inventory:view), independent of canViewTransport (that gate is for Transport-derived money).
  const openingLines: { currency: "CDF" | "USD"; amount: number }[] = openingBalance
    ? [openingBalance.amountCdf !== 0 ? [{ currency: "CDF" as const, amount: openingBalance.amountCdf }] : [], openingBalance.amountUsd !== 0 ? [{ currency: "USD" as const, amount: openingBalance.amountUsd }] : []].flat()
    : [];
  const [payOpen, setPayOpen] = useState(false);
  const [viewingTransport, setViewingTransport] = useState<string | null>(null);
  const openObligations = transports.filter((t) => t.outstanding > 0);
  const currencies = totals.map((t) => t.currency);

  return (
    <>
      {/* Header card: only fields that exist on Driver (name, number, status, notes) — no
          phone/vehicle/licence is fabricated (see Driver's own schema comment). */}
      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
          <div className="avatar" style={{ width: 52, height: 52, fontSize: 18, background: "var(--brand-soft)", color: "var(--brand)", fontWeight: 700 }}>{driver.name.trim().charAt(0).toUpperCase() || "?"}</div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>{driver.name}</h2>
              <StatusBadge status={driver.status} tone={driver.status === "Active" ? "approved" : "missing"} />
            </div>
            <div className="t-sub" style={{ marginTop: 4 }}>Driver No: <span style={{ fontFamily: "var(--mono)" }}>{driver.driverNo || "—"}</span> · Added {formatLocalDate(driver.createdAt, tz)}</div>
            {driver.notes && <div style={{ fontSize: 13, marginTop: 8 }}>{driver.notes}</div>}
            {openingLines.length > 0 && (
              <div className="t-sub" style={{ marginTop: 6 }}>
                Opening Balance: {openingLines.map((l, i) => <span key={l.currency}>{i > 0 ? " · " : ""}{money(l.amount, l.currency)}</span>)}
                {openingBalance?.effectiveDate && <> as of {fmtDate(openingBalance.effectiveDate)}</>}
              </div>
            )}
          </div>
          {canViewTransport && canPay && (
            <button type="button" className="btn btn-primary" disabled={openObligations.length === 0} title={openObligations.length === 0 ? "Nothing outstanding for this driver" : undefined} onClick={() => setPayOpen(true)}>
              <Icon name="coins" className="ico" size={15} />Pay Driver
            </button>
          )}
        </div>
      </div>

      {/* Summary — one Total Transport / Paid / Outstanding set PER CURRENCY. */}
      <div className="transport-kpis">
        <div className="transport-kpi">
          <div className="kpi-ico" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name="transfer" size={18} /></div>
          <div><div className="transport-kpi-label">Dispatches</div><div className="transport-kpi-val">{fmt(dispatchCount)}</div></div>
        </div>
        {canViewTransport && (
          <div className="transport-kpi">
            <div className="kpi-ico" style={{ background: "var(--surface-2)", color: "var(--muted)" }}><Icon name="truck" size={18} /></div>
            <div><div className="transport-kpi-label">Transport Jobs</div><div className="transport-kpi-val">{fmt(transportJobs)}</div></div>
          </div>
        )}
        {canViewTransport && (totals.length === 0 ? (
          <div className="transport-kpi"><div className="kpi-ico" style={{ background: "var(--surface-2)", color: "var(--muted)" }}><Icon name="finance" size={18} /></div><div><div className="transport-kpi-label">Total Transport</div><div className="transport-kpi-val">—</div></div></div>
        ) : totals.map((t) => (
          <div key={t.currency} className="transport-kpi" style={{ gridColumn: "span 1" }}>
            <div className="kpi-ico" style={{ background: "var(--crit-soft)", color: "var(--crit)" }}><Icon name="finance" size={18} /></div>
            <div>
              <div className="transport-kpi-label">Transport{currencies.length > 1 ? ` (${t.currency})` : ""}</div>
              <div className="transport-kpi-val">{money(t.transportCost, t.currency)}</div>
              <div className="t-sub">Paid {money(t.paid, t.currency)} · <span style={{ color: t.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: 650 }}>Outstanding {money(t.outstanding, t.currency)}</span></div>
            </div>
          </div>
        )))}
      </div>

      {canViewTransport && (
        <div className="card" style={{ padding: 16, marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
            <div><h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Transport History ({transports.length})</h3></div>
            <Link href="/suppliers/transport" className="btn"><Icon name="truck" className="ico" size={14} />View all</Link>
          </div>
          {transports.length === 0 ? (
            <EmptyState icon="truck" title="No transport yet" description="Transport recorded on this driver's dispatches will appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>Dispatch</th><th>Transport #</th><th>Source</th><th className="num">Transport</th><th className="num">Paid</th><th className="num">Outstanding</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {transports.map((r) => (
                    <tr key={r.id}>
                      <td className="num">{fmtDate(r.date)}</td>
                      <td style={{ fontFamily: "var(--mono)" }}>{r.dispatchSeq != null ? <Link href="/inventory/declarer-dispatch">{declarerDispatchNumber(r.dispatchSeq)}</Link> : "—"}</td>
                      <td style={{ fontFamily: "var(--mono)" }}>{transportNumber(r.seq)}</td>
                      <td className="t-sub" title={r.sourceLabel}>{r.sourceLabel}</td>
                      <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
                      <td className="num">{money(r.paid, r.currency as "CDF" | "USD")}
                        {/* A payment reassigned to another driver still pays this job, but no longer counts on this driver's account. */}
                        {r.payments.filter((p) => isApprovedTransportPayment(p) && p.payeeDriverId && p.payeeDriverId !== driver.id).map((p) => (
                          <div key={p.id} className="t-sub" data-testid="paid-to-other-driver">{money(p.amount, r.currency as "CDF" | "USD")} paid to {p.payeeDriverName}</div>
                        ))}
                      </td>
                      <td className="num" style={{ color: r.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: r.outstanding > 0 ? 650 : undefined }}>{money(r.outstanding, r.currency as "CDF" | "USD")}</td>
                      <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status]} label={STATUS_LABEL[r.status]} /></td>
                      <td>
                        <div style={{ display: "flex", gap: 4, justifyContent: "flex-end", alignItems: "center" }}>
                          <button type="button" className="icon-btn" title="Transport details" aria-label="Transport details" onClick={() => setViewingTransport(r.id)}><Icon name="eye" size={15} /></button>
                          {canPay && transportRoom(r) > 0 && (
                            <RecordTransportPaymentForm transportId={r.id} transportSeq={r.seq} transporterName={r.transporterName} driverName={r.driverName} driverNo={r.driverNo} transportCost={r.amount} paidSoFar={r.paid} currency={r.currency as "CDF" | "USD"} outstanding={transportRoom(r)} tz={tz} buttonLabel="Pay" />
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {canViewTransport && (
        <div className="card" style={{ padding: 16, marginBottom: 16 }}>
          <div style={{ marginBottom: 12 }}><h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Payment History ({payments.length})</h3></div>
          {payments.length === 0 ? (
            <EmptyState icon="coins" title="No payments yet" description="Payments made with Pay Driver / Pay Transport will appear here." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>Transport #</th><th className="num">Amount</th><th>Currency</th><th className="num">Rate (FC/$)</th><th className="num">USD Equivalent</th><th>Method</th><th>Reference</th><th className="num">Remaining after</th><th>Recorded By</th></tr></thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="num">{fmtDate(p.date)}</td>
                      <td style={{ fontFamily: "var(--mono)" }}>{transportNumber(p.transportSeq)}</td>
                      <td className="num">{money(p.amount, p.currency as "CDF" | "USD")}</td>
                      <td className="t-sub">{p.currency}</td>
                      <td className="num t-sub">{rateText(p.exchangeRate)}</td>
                      <td className="num">{usdEquivalentText(p)}</td>
                      <td className="t-sub">{p.method}</td>
                      <td className="t-sub">{p.referenceNumber || "—"}</td>
                      <td className="num">{money(p.outstandingAfter, p.currency as "CDF" | "USD")}</td>
                      <td className="t-sub">{p.createdByName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {canViewTransport && otherPayments.length > 0 && (
        <div className="card" style={{ padding: 16, marginBottom: 16 }}>
          <div style={{ marginBottom: 12 }}><h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Other Payments ({otherPayments.length})</h3>
            <div className="t-sub">Payments not linked to a dispatch. Only approved ones change the balance.</div></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Payment #</th><th>Date</th><th className="num">Amount</th><th className="num">Rate (FC/$)</th><th className="num">USD Equivalent</th><th>Details</th><th>Method</th><th>Status</th><th className="num">Reduced owed</th><th className="num">Beyond owed (credit)</th></tr></thead>
              <tbody>
                {otherPayments.map((p) => (
                  <tr key={p.id}>
                    <td className="t-sub">{driverPaymentNumber(p.seq)}</td>
                    <td className="num">{fmtDate(p.date)}</td>
                    <td className="num">{money(p.amount, p.currency)}</td>
                    <td className="num t-sub">{rateText(p.exchangeRate)}</td>
                    <td className="num">{usdEquivalentText(p)}</td>
                    <td className="t-sub">{p.notes}</td>
                    <td className="t-sub">{p.method}</td>
                    <td><StatusBadge status={p.status} tone={p.status === "approved" ? "locked" : "pending"} label={p.status === "approved" ? "Approved" : "Pending"} /></td>
                    <td className="num">{p.status === "approved" ? money(p.appliedToOutstanding, p.currency) : "—"}</td>
                    <td className="num">{p.status === "approved" ? money(p.excessOwed, p.currency) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ marginBottom: 12 }}><h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>Dispatches ({dispatchCount})</h3></div>
        {dispatches.length === 0 ? (
          <EmptyState icon="transfer" title="No dispatches yet" description="Select this driver on a Declarer Dispatch to see it here." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Dispatch</th><th>Declarer</th><th>Reference</th><th className="num">Quantity</th><th>Status</th></tr></thead>
              <tbody>
                {dispatches.map((d) => (
                  <tr key={d.id}>
                    <td className="num">{fmtDate(d.date)}</td>
                    <td style={{ fontFamily: "var(--mono)" }}><Link href="/inventory/declarer-dispatch">{declarerDispatchNumber(d.seq)}</Link></td>
                    <td className="t-name">{d.declarerName}</td>
                    <td className="t-sub">{d.reference || "—"}</td>
                    <td className="num">{fmt(d.totalQuantity)}</td>
                    <td><StatusBadge status={d.status} tone={d.status === "approved" ? "approved" : "pending"} label={d.status === "approved" ? "Approved" : "Pending"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {payOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setPayOpen(false); }}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>Pay Driver — {driver.name}</h3>
              <button type="button" className="close" onClick={() => setPayOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="review-block" style={{ marginBottom: 12 }}>
                <div className="review-line"><span className="rl">Driver</span><span className="rv">{driver.name}{driver.driverNo ? ` (${driver.driverNo})` : ""}</span></div>
                {totals.filter((t) => t.outstanding > 0).map((t) => (
                  <div key={t.currency} className="review-line"><span className="rl">Outstanding{currencies.length > 1 ? ` (${t.currency})` : ""}</span><span className="rv num" style={{ color: "var(--crit)" }}>{money(t.outstanding, t.currency)}</span></div>
                ))}
              </div>
              <div className="t-sub" style={{ marginBottom: 8 }}>A payment is recorded against one transport obligation at a time, in that obligation&apos;s own currency. Choose which one to pay:</div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Transport #</th><th>Dispatch</th><th className="num">Outstanding</th><th></th></tr></thead>
                  <tbody>
                    {openObligations.map((r) => (
                      <tr key={r.id}>
                        <td style={{ fontFamily: "var(--mono)" }}>{transportNumber(r.seq)}</td>
                        <td className="t-sub">{r.dispatchSeq != null ? declarerDispatchNumber(r.dispatchSeq) : r.sourceLabel}</td>
                        <td className="num" style={{ color: "var(--crit)", fontWeight: 650 }}>{money(r.outstanding, r.currency as "CDF" | "USD")}</td>
                        <td><RecordTransportPaymentForm transportId={r.id} transportSeq={r.seq} transporterName={r.transporterName} driverName={r.driverName} driverNo={r.driverNo} transportCost={r.amount} paidSoFar={r.paid} currency={r.currency as "CDF" | "USD"} outstanding={transportRoom(r)} tz={tz} buttonLabel="Pay" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setPayOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
      {viewingTransport && <TransportDetailModal transportId={viewingTransport} canPay={canPay} canEdit={canEditTransport} tz={tz} onClose={() => setViewingTransport(null)} />}
    </>
  );
}
