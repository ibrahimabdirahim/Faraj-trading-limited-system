"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCurrencyConversion } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { fmtDateInput } from "@/lib/format";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const today = () => fmtDateInput(new Date());

// Faraj Trading Limited only ever exchanges CDF → USD — Available CDF Cash is always the
// source, Available USD Cash always the destination. There is no direction to pick.
export default function AddConvertedUsdForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [convertedAmount, setConvertedAmount] = useState("");
  const [convertedTouched, setConvertedTouched] = useState(false);
  const [notes, setNotes] = useState("");

  // Suggests the converted amount from amount ÷ rate, purely as a convenience default — the
  // user can always override it, and once they type into the Converted Amount field directly
  // this stops re-syncing (see convertedTouched), so their entered value is never silently
  // replaced.
  function recompute(amountStr: string, rateStr: string) {
    if (convertedTouched) return;
    const a = parseNum(amountStr), rate = parseNum(rateStr);
    if (!a || !rate) { setConvertedAmount(""); return; }
    setConvertedAmount((a / rate).toFixed(2));
  }

  function reset() {
    setDate(today()); setAmount(""); setExchangeRate(""); setConvertedAmount(""); setConvertedTouched(false); setNotes(""); setError(null);
  }

  async function save() {
    setError(null);
    setSaving(true);
    try {
      const res = await createCurrencyConversion({
        date, amount: parseNum(amount), exchangeRate: parseNum(exchangeRate), convertedAmount: parseNum(convertedAmount), notes,
      });
      if (res.ok) {
        setOpen(false);
        reset();
        toast("Currency conversion recorded", "Pending approval — Available Cash will update once approved");
        router.refresh();
      } else setError(res.error ?? "Could not save this conversion.");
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
      <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={16} />Add Currency Conversion</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>Add Currency Conversion</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>Record a physical currency exchange completed outside the system. This is saved as <b>pending</b> — once approved, the entered amount will be deducted from Available CDF Cash and the converted amount added to Available USD Cash.</div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Amount to Convert (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => { setAmount(e.target.value); recompute(e.target.value, exchangeRate); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); recompute(amount, e.target.value); }} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Converted Amount (USD)</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={convertedAmount} onChange={(e) => { setConvertedAmount(e.target.value); setConvertedTouched(true); }} placeholder="0" /></div>
                {!convertedTouched && amount && exchangeRate && <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>Suggested from the amount and rate — edit if the actual amount received differs.</div>}
              </div>

              <label className="field-label">Notes (optional)</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. exchanged via XYZ bureau de change" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save conversion"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
