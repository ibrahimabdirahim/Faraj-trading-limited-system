"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createTransportPayment, updateTransportPayment, getTransportDriverOptionsAction } from "@/app/actions";
import { todayInZone, money } from "@/lib/format";
import { transportPaymentAmountError, transportNumber } from "@/lib/transport";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";
import PaymentChargesField from "@/components/shared/PaymentChargesField";
import PaidByBranchField from "@/components/shared/PaidByBranchField";
import TransportRateField from "./TransportRateField";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// A saved Transport Payment follows the Supplier Payments lifecycle (2026-10-01): it is saved as
// PENDING approval (no balance effect) and only counts once approved. With `payment` set this same
// form EDITS that pending payment (updateTransportPayment — the existing row, never a new one),
// exactly how PaySupplierForm doubles as Supplier Payments' edit form. The
// payment currency is fixed to the Transport's own currency (server-validated in
// createTransportPayment) — never a separate currency picker here, so a payment can never
// silently record against the wrong currency. Unlike Supplier/Branch Payment, a Transport Payment
// may NEVER exceed the remaining outstanding (transportPaymentAmountError, lib/transport.ts) — the
// SAME pure check createTransportPayment enforces server-side, run here first only so the user
// sees the rejection before ever submitting, never a second/looser rule.
// driverName/driverNo (2026-09-25, optional): the Managed Driver the obligation resolves to
// through its dispatch (lib/transport.ts resolveTransporterName) — shown so the payment clearly
// identifies WHO is being paid ("Pay Driver"); null/absent for a purchase's free-text transporter.
// buttonLabel lets the Driver Profile's compact rows say "Pay" — same form, same action.
export type EditableTransportPayment = { id: string; version: number; amount: number; date: string; method: string; referenceNumber: string; notes: string; charges?: number; branchId?: string | null; exchangeRate?: number | null };

export default function RecordTransportPaymentForm({ transportId, transportSeq, transporterName, driverName = null, driverNo = null, transportCost, paidSoFar, currency, outstanding, tz, buttonLabel = "Pay Transport", payment }: {
  transportId: string; transportSeq: number; transporterName: string; driverName?: string | null; driverNo?: string | null; transportCost: number; paidSoFar: number; currency: "CDF" | "USD";
  // Room left to pay (outstanding minus other saved payments) — the amount cap. In edit mode: room INCLUDING this payment's own amount. paidSoFar = APPROVED payments only.
  outstanding: number; tz: string; buttonLabel?: string; payment?: EditableTransportPayment;
}) {
  const editing = !!payment;
  // What is still owed on this transport (the same figure the driver balances use) and the part of it other pending payments have reserved.
  const owed = transportCost - paidSoFar;
  const reserved = Math.max(0, owed - outstanding);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState(payment ? String(payment.amount) : outstanding > 0 ? String(outstanding) : "");
  const [date, setDate] = useState(payment?.date ?? todayInZone(tz));
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [charges, setCharges] = useState(payment?.charges ? String(payment.charges) : "");
  const [branchId, setBranchId] = useState(payment?.branchId ?? "");
  const [rate, setRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  // Edit mode only: the registered drivers and whether this record's driver may be changed (decided by the server, which re-checks on save).
  const [drivers, setDrivers] = useState<Awaited<ReturnType<typeof getTransportDriverOptionsAction>> | null>(null);
  const [driverId, setDriverId] = useState("");
  function openEditor() {
    // Every open starts from the saved payment (2026-12-07): values abandoned with Cancel must never be saved back.
    if (payment) { setAmount(String(payment.amount)); setDate(payment.date); setMethod(payment.method); setReferenceNumber(payment.referenceNumber); setNotes(payment.notes); setCharges(payment.charges ? String(payment.charges) : ""); setBranchId(payment.branchId ?? ""); }
    setRate(payment?.exchangeRate ? String(payment.exchangeRate) : ""); // a new payment is prefilled from Finance afresh each time
    setError(null);
    setOpen(true);
    if (!payment) return;
    setDrivers(null); setDriverId("");
    getTransportDriverOptionsAction(transportId)
      .then((d) => { setDrivers(d); setDriverId(d.currentDriverId ?? ""); })
      .catch(() => setDrivers({ blocked: "Drivers could not be loaded. Close and open the form again to change the driver.", drivers: [], currentDriverId: null, dispatchNumber: null, transportNumbers: [] }));
  }
  const canPickDriver = !!drivers && !drivers.blocked;
  const driverChanged = canPickDriver && !!driverId && driverId !== (drivers.currentDriverId ?? "");
  const pickedName = driverChanged ? drivers.drivers.find((d) => d.id === driverId)?.name : undefined;

  function reset() {
    if (payment) return;
    setAmount(outstanding > 0 ? String(outstanding) : ""); setDate(todayInZone(tz)); setMethod("Cash"); setReferenceNumber(""); setNotes(""); setCharges(""); setBranchId("");
  }

  const amountNum = parseNum(amount);
  const chargesNum = parseNum(charges);
  // Client-side only — shown as the user types, never the sole guard (createTransportPayment
  // recomputes the true outstanding, inside the same advisory lock, before ever writing a row).
  const liveError = amount !== "" ? transportPaymentAmountError(amountNum, outstanding) : null;

  async function save() {
    setError(null);
    const validationError = transportPaymentAmountError(amountNum, outstanding);
    if (validationError) { setError(validationError); return; }
    const exchangeRate = rate.trim() ? parseNum(rate) : undefined; // blank: a new payment takes the Finance rate, an edit keeps what was saved
    setSaving(true);
    try {
      const res = payment
        ? await updateTransportPayment({ id: payment.id, version: payment.version, amount: amountNum, date, method, referenceNumber: referenceNumber || undefined, notes: notes || undefined, charges: chargesNum, exchangeRate, branchId: branchId || null, ...(driverChanged ? { driverId } : {}) })
        : await createTransportPayment({ transportId, amount: amountNum, currency, date, method, referenceNumber: referenceNumber || undefined, notes: notes || undefined, charges: chargesNum, exchangeRate, branchId: branchId || undefined });
      if (!res.ok) { setError(res.error ?? "Could not save payment."); return; }
      setOpen(false);
      reset();
      toast(editing ? "Transport payment updated" : "Transport payment saved", editing ? transporterName || undefined : `${transporterName || "Transport"} · pending approval`);
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {editing
        ? <button type="button" className="icon-btn" title="Edit" aria-label="Edit" onClick={openEditor}><Icon name="edit" size={15} /></button>
        : <button type="button" className="btn btn-primary" onClick={openEditor}>{buttonLabel}</button>}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Transport Payment" : driverName ? "Pay Driver" : "Pay Transport"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="review-block" style={{ marginBottom: 16 }}>
                <div className="review-line"><span className="rl">Transport obligation</span><span className="rv" style={{ fontFamily: "var(--mono)" }}>{transportNumber(transportSeq)}</span></div>
                {!editing && driverName && <div className="review-line"><span className="rl">Driver</span><span className="rv">{driverName}{driverNo ? <span className="t-sub" style={{ marginLeft: 6, fontFamily: "var(--mono)" }}>{driverNo}</span> : null}</span></div>}
                {editing && <div className="review-line"><span className="rl">Driver</span><span className="rv">{canPickDriver
                  ? <select className="field" value={driverId} onChange={(e) => setDriverId(e.target.value)} aria-label="Driver" data-testid="payment-driver">
                      {!drivers.currentDriverId && <option value="">{driverName ? `${driverName} (not linked)` : "Select driver…"}</option>}
                      {drivers.drivers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.driverNo ? ` (${d.driverNo})` : ""}</option>)}
                    </select>
                  : drivers ? (driverName || "—") : "Loading…"}</span></div>}
                {editing && canPickDriver && <div className="t-sub" style={{ fontSize: 12, padding: "4px 0" }} data-testid="payment-driver-note">This changes the driver on dispatch {drivers.dispatchNumber}, so it applies to all of its transport ({drivers.transportNumbers.join(", ")}) and their payments, including approved ones. Amounts and company totals do not change. “Other” driver payments and driver opening balances stay where they are.</div>}
                {editing && drivers?.blocked && <div className="t-sub" style={{ fontSize: 12, padding: "4px 0" }} data-testid="payment-driver-locked">{drivers.blocked}</div>}
                {pickedName
                  ? <div className="review-line"><span className="rl">Transporter</span><span className="rv">{pickedName}</span></div>
                  : <div className="review-line"><span className="rl">Transporter</span><span className="rv">{transporterName}</span></div>}
                <div className="review-line"><span className="rl">Transport cost</span><span className="rv num">{money(transportCost, currency)}</span></div>
                <div className="review-line"><span className="rl">Already paid</span><span className="rv num">{money(paidSoFar, currency)}</span></div>
                <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 4 }}>
                  <span className="rl" style={{ fontWeight: 700 }}>Remaining outstanding</span>
                  <span className="rv num" style={{ fontWeight: 700 }}>{money(owed, currency)}</span>
                </div>
                {reserved > 0 && <>
                  <div className="review-line" data-testid="payment-reserved"><span className="rl">Reserved by {editing ? "other " : ""}pending payments</span><span className="rv num">{money(reserved, currency)}</span></div>
                  <div className="review-line"><span className="rl">Available for this payment</span><span className="rv num">{money(outstanding, currency)}</span></div>
                </>}
                {editing && <div className="t-sub" style={{ fontSize: 12, paddingTop: 6 }} data-testid="payment-pending-note">This payment is pending, so it is not part of “Already paid” yet. It reduces the outstanding balance only once it is approved.</div>}
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Payment amount</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div>
                  {liveError && <p style={{ color: "var(--crit)", fontSize: 11.5, marginTop: 4 }}>{liveError}</p>}
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Payment date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>
              <div className="fg" style={{ maxWidth: 140, marginBottom: 10 }}><label className="field-label">Currency</label><input className="field" value={currency} disabled /></div>
              <TransportRateField value={rate} onChange={setRate} prefill={!editing} amount={amountNum} currency={currency} />
              <PaymentChargesField branchPaid={!!branchId} charges={charges} onCharges={setCharges} currency={currency} currencies={[currency]} principal={{ cdf: currency === "CDF" ? amountNum : 0, usd: currency === "USD" ? amountNum : 0 }} />
              <div className="field-row">
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              {/* Same place as the Supplier Payment form's Branch field: after the method / reference row, before Notes. */}
              <PaidByBranchField value={branchId} onChange={setBranchId} />
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || !!liveError} onClick={save}>{saving ? "Saving…" : editing ? "Save Changes" : "Save Payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
