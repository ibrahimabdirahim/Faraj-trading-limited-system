"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createTransportPayment, createDriverPayment } from "@/app/actions";
import { todayInZone, money, declarerDispatchNumber } from "@/lib/format";
import { transportPaymentAmountError, transportRoom, transportNumber, foldTransportByDriver, applyDriverOpeningBalance, foldDriverOtherPayments, type TransportPayableRow, type DriverOtherPaymentRow } from "@/lib/transport";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { DriverListEntry } from "./DriversListPanel";
import DateFieldError from "@/components/shared/DateFieldError";
import PaymentChargesField from "@/components/shared/PaymentChargesField";
import PaidByBranchField from "@/components/shared/PaidByBranchField";
import TransportRateField from "./TransportRateField";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// The page-level "+ Pay Transport" (2026-09-25 Transport page redesign): pick the DRIVER, see
// what they are still owed, pick which of their open obligations this payment settles, enter a
// full or partial amount — then the EXACT same createTransportPayment action the row-level Pay
// Transport uses, with the same transportPaymentAmountError rule. Never a second payment system:
// a Transport Payment still belongs to exactly one Transport obligation (there is no
// cross-obligation allocation rule in this app), the currency is that obligation's own, and the
// server re-checks the outstanding inside its lock before writing. Obligations with no Managed
// Driver (a purchase's free-text transporter, "Not assigned") are paid from their own row.
//
// 2026-10-29: (1) the Driver list shows EVERY saved driver (Active ones, plus an Inactive one that still has an open obligation),
// not only those with an outstanding balance; (2) the obligation list gains "Other — not linked to a dispatch": a payment to the
// driver that belongs to no Transport obligation (createDriverPayment → DriverPayment, its own record, so nothing is fabricated on
// the Transport side). It is saved pending like every payment; at APPROVAL it first reduces what is owed to the driver and any
// excess is recorded as an amount Faraj owes the driver. The preview below uses the same allocateDriverPayment as the server.
const OTHER = "__other__";
export default function PayTransportButton({ drivers, rows, otherPayments = [], tz }: { drivers: DriverListEntry[]; rows: TransportPayableRow[]; otherPayments?: DriverOtherPaymentRow[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [driverId, setDriverId] = useState("");
  const [transportId, setTransportId] = useState("");
  const [otherCurrency, setOtherCurrency] = useState<"CDF" | "USD">("CDF");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayInZone(tz));
  const [method, setMethod] = useState("Cash");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [charges, setCharges] = useState("");
  const [branchId, setBranchId] = useState("");
  const [rate, setRate] = useState("");

  // Payability is decided by real Transport obligations (a payment always belongs to exactly one
  // Transport row — see this file's own header comment); an opening balance alone with no
  // Transport at all has nothing to record a payment against.
  const byDriver = useMemo(() => foldTransportByDriver(rows), [rows]);
  const payable = useMemo(() => drivers.filter((d) => d.status === "Active" || rows.some((r) => r.driverId === d.id && transportRoom(r) > 0)), [drivers, rows]);
  const otherAmounts = useMemo(() => foldDriverOtherPayments(otherPayments), [otherPayments]);
  const openObligations = useMemo(() => rows.filter((r) => r.driverId === driverId && transportRoom(r) > 0), [rows, driverId]);
  const isOther = transportId === OTHER;
  const obligation = isOther ? null : (openObligations.find((r) => r.id === transportId) ?? null);
  // "Current Outstanding" DISPLAY includes the driver's own Opening Balance (applyDriverOpeningBalance,
  // the SAME formula the Drivers List/Driver Profile use) — informational only; the payment itself
  // is still capped at the selected obligation's own outstanding (transportPaymentAmountError below).
  const selectedDriver = drivers.find((d) => d.id === driverId) ?? null;
  const driverTotals = useMemo(
    () => selectedDriver ? applyDriverOpeningBalance(byDriver.filter((t) => t.driverId === driverId), selectedDriver.openingBalance, selectedDriver, otherAmounts) : [],
    [byDriver, driverId, selectedDriver, otherAmounts],
  );
  const currency = (isOther ? otherCurrency : obligation?.currency === "USD" ? "USD" : "CDF") as "CDF" | "USD";
  // Owed to the driver in the chosen currency (approved figures only; a pending payment moves nothing).
  const driverOwed = driverTotals.find((t) => t.currency === currency)?.outstanding ?? 0;

  function pickDriver(id: string) {
    setDriverId(id);
    const opens = rows.filter((r) => r.driverId === id && transportRoom(r) > 0);
    // Exactly one open obligation → preselect it; several → the user chooses which one.
    const first = opens.length === 1 ? opens[0] : null;
    // No open obligation → "Other" is the only way to pay this driver.
    setTransportId(first?.id ?? (id && opens.length === 0 ? OTHER : ""));
    setAmount(first ? String(transportRoom(first)) : "");
    const d = drivers.find((x) => x.id === id);
    const totals = d ? applyDriverOpeningBalance(byDriver.filter((t) => t.driverId === id), d.openingBalance, d, otherAmounts) : [];
    setOtherCurrency(totals.find((t) => t.outstanding > 0)?.currency ?? "CDF");
  }
  function pickObligation(id: string) {
    setTransportId(id);
    if (id === OTHER) setAmount("");
    const ob = openObligations.find((r) => r.id === id);
    setAmount(ob ? String(transportRoom(ob)) : "");
  }
  function reset() {
    setDriverId(""); setTransportId(""); setAmount(""); setDate(todayInZone(tz)); setMethod("Cash"); setReferenceNumber(""); setNotes(""); setCharges(""); setBranchId(""); setError(null);
  }

  const amountNum = parseNum(amount);
  const liveError = obligation && amount !== "" ? transportPaymentAmountError(amountNum, transportRoom(obligation)) : null;

  async function save() {
    setError(null);
    if (!driverId) { setError("Please select a driver."); return; }
    if (!isOther && !obligation) { setError("Please select which transport obligation this payment is for."); return; }
    if (isOther) {
      if (!(amountNum > 0)) { setError("Payment amount must be greater than zero."); return; }
      if (!notes.trim()) { setError("Enter the payment details (what this payment is for)."); return; }
    } else {
      const validationError = transportPaymentAmountError(amountNum, transportRoom(obligation!));
      if (validationError) { setError(validationError); return; }
    }
    const exchangeRate = rate.trim() ? parseNum(rate) : undefined; // blank = the Finance rate (applied server-side)
    setSaving(true);
    try {
      const res = isOther
        ? await createDriverPayment({ driverId, amount: amountNum, currency, date, method, referenceNumber: referenceNumber || undefined, notes, charges: parseNum(charges), exchangeRate, branchId: branchId || undefined })
        : await createTransportPayment({ transportId: obligation!.id, amount: amountNum, currency, date, method, referenceNumber: referenceNumber || undefined, notes: notes || undefined, charges: parseNum(charges), exchangeRate, branchId: branchId || undefined });
      if (!res.ok) { setError(res.error ?? "Could not record payment."); return; }
      setOpen(false);
      reset();
      toast(isOther ? "Driver payment recorded (pending approval)" : "Transport payment recorded", isOther ? (selectedDriver?.name ?? "") : obligation!.transporterName);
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
      <button type="button" className="btn btn-primary" onClick={() => { setRate(""); setOpen(true); }}><Icon name="plus" className="ico" size={16} />Pay Transport</button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>Pay Transport</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Driver *</label>
                  <select className="field" value={driverId} onChange={(e) => pickDriver(e.target.value)} disabled={payable.length === 0}>
                    <option value="">{payable.length === 0 ? "No saved drivers yet" : "Select driver…"}</option>
                    {payable.map((d) => <option key={d.id} value={d.id}>{d.name}{d.driverNo ? ` (${d.driverNo})` : ""}</option>)}
                  </select>
                </div>
                <div className="fg"><label className="field-label">Current Outstanding</label>
                  <div className="review-block" style={{ marginBottom: 0, padding: "2px 12px" }}>
                    {driverTotals.length === 0
                      ? <div className="review-line"><span className="rl">Select a driver</span><span className="rv">—</span></div>
                      : driverTotals.map((t) => <div key={t.currency} className="review-line"><span className="rl">{t.currency}{t.outstanding < 0 ? " · overpaid (driver credit)" : ""}</span><span className="rv num" style={{ color: "var(--crit)", fontWeight: 700 }}>{money(t.outstanding, t.currency)}</span></div>)}
                  </div>
                </div>
              </div>
              {driverId && (
                <div className="fg"><label className="field-label">Transport obligation *</label>
                  <select className="field" value={transportId} onChange={(e) => pickObligation(e.target.value)}>
                    {openObligations.length !== 1 && !isOther && <option value="">Select which transport this payment is for…</option>}
                    {openObligations.map((r) => <option key={r.id} value={r.id}>{transportNumber(r.seq)}{r.dispatchSeq != null ? ` · ${declarerDispatchNumber(r.dispatchSeq)}` : ""} · outstanding {money(r.outstanding, r.currency as "CDF" | "USD")}</option>)}
                    <option value={OTHER}>Other — not linked to a dispatch</option>
                  </select>
                  {isOther && (
                    <div className="t-sub" style={{ marginTop: 6 }}>
                      Not linked to a dispatch. After approval the whole amount is subtracted from this driver&apos;s balance; paying more than is owed leaves a negative balance (overpaid — driver credit).
                      {amountNum > 0 && <> Balance after in {currency}: <b>{money(driverOwed - amountNum, currency)}</b>{driverOwed - amountNum < 0 && <> (overpaid — driver credit)</>}.</>}
                    </div>
                  )}
                  {obligation && <div className="t-sub" style={{ marginTop: 6 }}>Transport {money(obligation.amount, currency)} · paid {money(obligation.paid, currency)} · outstanding {money(obligation.outstanding, currency)}</div>}
                </div>
              )}
              <div className="field-row">
                <div className="fg"><label className="field-label">Amount to Pay *</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" disabled={!obligation && !isOther} /></div>
                  {liveError && <p style={{ color: "var(--crit)", fontSize: 11.5, marginTop: 4 }}>{liveError}</p>}
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Currency</label>{isOther
                  ? <select className="field" value={otherCurrency} onChange={(e) => setOtherCurrency(e.target.value as "CDF" | "USD")}><option>CDF</option><option>USD</option></select>
                  : <input className="field" value={obligation ? currency : "—"} disabled title="Fixed to the obligation's own currency" />}</div>
              </div>
              <TransportRateField value={rate} onChange={setRate} prefill amount={amountNum} currency={currency} />
              <PaymentChargesField branchPaid={!!branchId} charges={charges} onCharges={setCharges} currency={currency} currencies={[currency]} principal={{ cdf: currency === "CDF" ? amountNum : 0, usd: currency === "USD" ? amountNum : 0 }} />
              <div className="field-row">
                <div className="fg"><label className="field-label">Payment Date *</label><input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg"><label className="field-label">Payment Method *</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
              </div>
              <div className="fg"><label className="field-label">Reference</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} placeholder="e.g. TRP-0012" /></div>
              {/* Same place as the Supplier Payment form's Branch field: after the method / reference row, before Notes. */}
              <PaidByBranchField value={branchId} onChange={setBranchId} />
              <label className="field-label">{isOther ? "Payment details *" : "Notes"}</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={isOther ? "What this payment is for" : "Optional notes"} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || (!obligation && !isOther) || !!liveError} onClick={save}>{saving ? "Saving…" : "Record Payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
