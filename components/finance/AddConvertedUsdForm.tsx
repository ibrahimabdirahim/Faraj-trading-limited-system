"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCurrencyConversion } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { todayInZone } from "@/lib/format";
import type { ConversionType } from "@/lib/metrics";
import DateFieldError from "@/components/shared/DateFieldError";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// 2026-09-17 "Currency Exchange — both sides" — both directions are now supported: CDF -> USD
// (Available CDF Cash is the source, Available USD Cash the destination) and its mirror, USD ->
// CDF. `exchangeRate` is always entered as CDF-per-1-USD regardless of direction (the app-wide
// convention — see applyCurrencySettlementDirection's own comment), so only which amount field is
// the source vs. the destination changes with `type`.
export default function AddConvertedUsdForm({ tz }: { tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [type, setType] = useState<ConversionType>("CDF_TO_USD");
  const [date, setDate] = useState(todayInZone(tz));
  const [amount, setAmount] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [convertedAmount, setConvertedAmount] = useState("");
  const [convertedTouched, setConvertedTouched] = useState(false);
  const [notes, setNotes] = useState("");

  // Suggests the converted amount, purely as a convenience default — the user can always
  // override it, and once they type into the Converted Amount field directly this stops
  // re-syncing (see convertedTouched), so their entered value is never silently replaced.
  // Rounded to match this app's own display convention for whichever currency is the
  // destination — CDF is never fractional (Math.round), USD keeps 2 decimals — so a suggested
  // value never carries stray floating-point digits into a real accounting record.
  function recompute(t: ConversionType, amountStr: string, rateStr: string) {
    if (convertedTouched) return;
    const a = parseNum(amountStr), rate = parseNum(rateStr);
    if (!a || !rate) { setConvertedAmount(""); return; }
    setConvertedAmount(t === "USD_TO_CDF" ? String(Math.round(a * rate)) : (a / rate).toFixed(2));
  }

  function reset() {
    setType("CDF_TO_USD"); setDate(todayInZone(tz)); setAmount(""); setExchangeRate(""); setConvertedAmount(""); setConvertedTouched(false); setNotes(""); setError(null);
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

  const sourceCcy = type === "USD_TO_CDF" ? "USD" : "CDF";
  const destCcy = type === "USD_TO_CDF" ? "CDF" : "USD";
  const sourcePrefix = type === "USD_TO_CDF" ? "$" : "FC";
  const destPrefix = type === "USD_TO_CDF" ? "FC" : "$";

  return (
    <>
      <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={16} />Add Currency Conversion</button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>Add Currency Conversion</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>Record a physical currency exchange completed outside the system. This is saved as <b>pending</b> — once approved, the entered amount will be deducted from Available {sourceCcy} Cash and the converted amount added to Available {destCcy} Cash.</div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}>
                <label className="field-label">Direction</label>
                <div className="choice-row">
                  <div className={`choice ${type === "CDF_TO_USD" ? "sel" : ""}`} onClick={() => { setType("CDF_TO_USD"); setConvertedTouched(false); recompute("CDF_TO_USD", amount, exchangeRate); }}>CDF → USD</div>
                  <div className={`choice ${type === "USD_TO_CDF" ? "sel" : ""}`} onClick={() => { setType("USD_TO_CDF"); setConvertedTouched(false); recompute("USD_TO_CDF", amount, exchangeRate); }}>USD → CDF</div>
                </div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Amount to Convert ({sourceCcy})</label>
                  <div className="cur-input"><span className="pre">{sourcePrefix}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => { setAmount(e.target.value); recompute(type, e.target.value, exchangeRate); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); recompute(type, amount, e.target.value); }} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Converted Amount ({destCcy})</label>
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
