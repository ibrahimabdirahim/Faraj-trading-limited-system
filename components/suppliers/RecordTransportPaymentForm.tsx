"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createTransportPayment } from "@/app/actions";
import { todayInZone, money } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// TransportPayment has no pending/approved lifecycle — immediately effective on creation, unlike
// Supplier/Declarer/Branch/Customer Payment (see TransportPayment's own schema comment). The
// payment currency is fixed to the Transport's own currency (server-validated in
// createTransportPayment) — never a separate currency picker here, so a payment can never
// silently record against the wrong currency.
export default function RecordTransportPaymentForm({ transportId, transporterName, currency, outstanding, tz }: {
  transportId: string; transporterName: string; currency: "CDF" | "USD"; outstanding: number; tz: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState(outstanding > 0 ? String(outstanding) : "");
  const [date, setDate] = useState(todayInZone(tz));
  const [method, setMethod] = useState("Cash");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [notes, setNotes] = useState("");

  function reset() {
    setAmount(outstanding > 0 ? String(outstanding) : ""); setDate(todayInZone(tz)); setMethod("Cash"); setReferenceNumber(""); setNotes("");
  }

  async function save() {
    setError(null);
    const amountNum = parseNum(amount);
    if (amountNum <= 0) { setError("Payment amount must be greater than zero."); return; }
    setSaving(true);
    try {
      const res = await createTransportPayment({ transportId, amount: amountNum, currency, date, method, referenceNumber: referenceNumber || undefined, notes: notes || undefined });
      if (!res.ok) { setError(res.error ?? "Could not record payment."); return; }
      setOpen(false);
      reset();
      toast("Transport payment recorded", transporterName || undefined);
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
      <button type="button" className="btn" onClick={() => setOpen(true)}>Record Transport Payment</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 440 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>Record Transport Payment</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>{transporterName} — Outstanding: <b>{money(outstanding, currency)}</b></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Amount paid</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Payment date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Record payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
