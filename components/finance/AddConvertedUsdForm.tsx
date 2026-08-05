"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCurrencyConversion } from "@/app/actions";
import type { ConversionType } from "@/lib/metrics";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const today = () => new Date().toISOString().slice(0, 10);

export default function AddConvertedUsdForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [date, setDate] = useState(today());
  const [type, setType] = useState<ConversionType>("CDF_TO_USD");
  const [amount, setAmount] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [convertedAmount, setConvertedAmount] = useState("");
  const [convertedTouched, setConvertedTouched] = useState(false);
  const [notes, setNotes] = useState("");

  const sourceCurrency = type === "CDF_TO_USD" ? "CDF" : "USD";
  const destCurrency = type === "CDF_TO_USD" ? "USD" : "CDF";
  const sourcePrefix = type === "CDF_TO_USD" ? "FC" : "$";
  const destPrefix = type === "CDF_TO_USD" ? "$" : "FC";

  // Suggests the converted amount from amount × or ÷ rate (depending on direction), purely as
  // a convenience default — the user can always override it, and once they type into the
  // Converted Amount field directly this stops re-syncing (see convertedTouched), so their
  // entered value is never silently replaced.
  function recompute(amountStr: string, rateStr: string, t: ConversionType) {
    if (convertedTouched) return;
    const a = parseNum(amountStr), rate = parseNum(rateStr);
    if (!a || !rate) { setConvertedAmount(""); return; }
    const result = t === "CDF_TO_USD" ? a / rate : a * rate;
    setConvertedAmount(result.toFixed(2));
  }

  function selectType(t: ConversionType) {
    setType(t);
    setConvertedTouched(false);
    recompute(amount, exchangeRate, t);
  }

  function reset() {
    setDate(today()); setType("CDF_TO_USD"); setAmount(""); setExchangeRate(""); setConvertedAmount(""); setConvertedTouched(false); setNotes(""); setError(null);
  }

  async function save() {
    setError(null);
    setSaving(true);
    try {
      const res = await createCurrencyConversion({
        date, type, amount: parseNum(amount), exchangeRate: parseNum(exchangeRate), convertedAmount: parseNum(convertedAmount), notes,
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
                <div>Record a physical currency exchange completed outside the system. This is saved as <b>pending</b> — once approved, the entered amount will be deducted from the source currency and the converted amount added to the destination currency in Available Cash.</div>
              </div>

              <label className="field-label">Conversion type</label>
              <div className="choice-row" style={{ marginBottom: 16 }}>
                <div className={`choice ${type === "CDF_TO_USD" ? "sel" : ""}`} onClick={() => selectType("CDF_TO_USD")}>CDF → USD</div>
                <div className={`choice ${type === "USD_TO_CDF" ? "sel" : ""}`} onClick={() => selectType("USD_TO_CDF")}>USD → CDF</div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Amount to Convert ({sourceCurrency})</label>
                  <div className="cur-input"><span className="pre">{sourcePrefix}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => { setAmount(e.target.value); recompute(e.target.value, exchangeRate, type); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); recompute(amount, e.target.value, type); }} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Converted Amount ({destCurrency})</label>
                <div className="cur-input"><span className="pre">{destPrefix}</span><input className="num" inputMode="numeric" value={convertedAmount} onChange={(e) => { setConvertedAmount(e.target.value); setConvertedTouched(true); }} placeholder="0" /></div>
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
