"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCurrencyConversion } from "@/app/actions";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const today = () => new Date().toISOString().slice(0, 10);

export default function AddConvertedUsdForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [date, setDate] = useState(today());
  const [cdfAmount, setCdfAmount] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [usdAmount, setUsdAmount] = useState("");
  const [usdTouched, setUsdTouched] = useState(false);
  const [notes, setNotes] = useState("");

  // Suggests the USD received from CDF ÷ rate, purely as a convenience default — the user can
  // always override it, and once they type into the USD field directly this stops re-syncing
  // (see setUsdTouched), so their entered value is never silently replaced.
  function recompute(cdfStr: string, rateStr: string) {
    if (usdTouched) return;
    const cdf = parseNum(cdfStr), rate = parseNum(rateStr);
    setUsdAmount(cdf && rate ? (cdf / rate).toFixed(2) : "");
  }

  function reset() {
    setDate(today()); setCdfAmount(""); setExchangeRate(""); setUsdAmount(""); setUsdTouched(false); setNotes(""); setError(null);
  }

  async function save() {
    setError(null);
    setSaving(true);
    const res = await createCurrencyConversion({
      date, cdfAmount: parseNum(cdfAmount), exchangeRate: parseNum(exchangeRate), usdAmount: parseNum(usdAmount), notes,
    });
    setSaving(false);
    if (res.ok) {
      setOpen(false);
      reset();
      toast("USD conversion recorded", "Available Cash has been updated");
      router.refresh();
    } else setError(res.error ?? "Could not save this conversion.");
  }

  return (
    <>
      <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={16} />Add Converted USD</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>Add Converted USD</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>Record a physical CDF → USD exchange completed outside the system. Only the exact amounts entered here move — the rest of your CDF cash is left untouched.</div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">CDF Amount Exchanged</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={cdfAmount} onChange={(e) => { setCdfAmount(e.target.value); recompute(e.target.value, exchangeRate); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); recompute(cdfAmount, e.target.value); }} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">USD Amount Received</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={usdAmount} onChange={(e) => { setUsdAmount(e.target.value); setUsdTouched(true); }} placeholder="0" /></div>
                {!usdTouched && cdfAmount && exchangeRate && <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>Suggested from CDF ÷ rate — edit if the actual amount received differs.</div>}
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
