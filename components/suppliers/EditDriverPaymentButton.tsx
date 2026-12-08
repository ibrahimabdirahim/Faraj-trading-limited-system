"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import DateFieldError from "@/components/shared/DateFieldError";
import PaymentChargesField from "@/components/shared/PaymentChargesField";
import PaidByBranchField from "@/components/shared/PaidByBranchField";
import TransportRateField from "./TransportRateField";
import { toast } from "@/lib/toast";
import { todayInZone } from "@/lib/format";
import { updateDriverPayment } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { DriverOtherPaymentRow } from "@/lib/transport";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// Edits a PENDING "Other" driver payment (updateDriverPayment re-checks status, version and permission itself;
// an approved one is locked and must be unapproved first). The driver is fixed — to pay a different driver, delete and re-enter.
export default function EditDriverPaymentButton({ payment, tz }: { payment: DriverOtherPaymentRow; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState(String(payment.amount));
  const [currency, setCurrency] = useState<"CDF" | "USD">(payment.currency);
  const [date, setDate] = useState(payment.date);
  const [method, setMethod] = useState(payment.method);
  const [referenceNumber, setReferenceNumber] = useState(payment.referenceNumber);
  const [notes, setNotes] = useState(payment.notes);
  const [charges, setCharges] = useState(payment.charges ? String(payment.charges) : "");
  const [branchId, setBranchId] = useState(payment.branchId ?? "");
  const [rate, setRate] = useState(payment.exchangeRate ? String(payment.exchangeRate) : "");

  async function save() {
    setError(null);
    const amountNum = parseNum(amount);
    if (!(amountNum > 0)) { setError("Payment amount must be greater than zero."); return; }
    if (!notes.trim()) { setError("Enter the payment details (what this payment is for)."); return; }
    const exchangeRate = rate.trim() ? parseNum(rate) : undefined; // blank keeps what was saved
    setSaving(true);
    try {
      const res = await updateDriverPayment({ id: payment.id, version: payment.version, amount: amountNum, currency, date, method, referenceNumber: referenceNumber || undefined, notes, charges: parseNum(charges), exchangeRate, branchId: branchId || null });
      if (!res.ok) { setError(res.error ?? "Could not save changes."); return; }
      setOpen(false);
      toast("Driver payment updated", payment.driverName);
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  // Every open starts from the saved record (2026-12-07). The component stays mounted in its row, so values abandoned with Cancel, or loaded before the record changed, must never be saved back.
  const openForm = () => {
    setAmount(String(payment.amount)); setCurrency(payment.currency); setDate(payment.date); setMethod(payment.method); setReferenceNumber(payment.referenceNumber); setNotes(payment.notes); setCharges(payment.charges ? String(payment.charges) : ""); setBranchId(payment.branchId ?? ""); setRate(payment.exchangeRate ? String(payment.exchangeRate) : "");
    setError(null); setOpen(true);
  };
  return (
    <>
      <button type="button" className="icon-btn" title="Edit" aria-label="Edit" onClick={openForm}><Icon name="edit" size={15} /></button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>Edit driver payment — {payment.driverName}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Amount *</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div></div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value as "CDF" | "USD")}><option>CDF</option><option>USD</option></select></div>
              </div>
              <TransportRateField value={rate} onChange={setRate} prefill={false} amount={parseNum(amount)} currency={currency} />
              <PaymentChargesField branchPaid={!!branchId} charges={charges} onCharges={setCharges} currency={currency} currencies={[currency]} principal={{ cdf: currency === "CDF" ? parseNum(amount) : 0, usd: currency === "USD" ? parseNum(amount) : 0 }} />
              <div className="field-row">
                <div className="fg"><label className="field-label">Payment Date *</label><input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg"><label className="field-label">Payment Method *</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
              </div>
              <div className="fg"><label className="field-label">Reference</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              {/* Same place as the Supplier Payment form's Branch field: after the method / reference row, before Notes. */}
              <PaidByBranchField value={branchId} onChange={setBranchId} />
              <label className="field-label">Payment details *</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What this payment is for" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save Changes"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
