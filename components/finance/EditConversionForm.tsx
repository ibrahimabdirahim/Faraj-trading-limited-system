"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { updateCurrencyConversion } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import type { CurrencyConversionRow, ConversionType } from "@/lib/metrics";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// 2026-09-17 "Currency Exchange — both sides" — direction is editable here exactly like every
// other field on this form (only reachable for a pending, unlocked conversion — see
// CurrencyConversionHistory's own gating), same toggle as AddConvertedUsdForm.
export default function EditConversionForm({ conversion, tz }: { conversion: CurrencyConversionRow; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [type, setType] = useState<ConversionType>(conversion.type);
  const [date, setDate] = useState(conversion.date);
  const [amount, setAmount] = useState(String(conversion.amount));
  const [exchangeRate, setExchangeRate] = useState(String(conversion.exchangeRate));
  const [convertedAmount, setConvertedAmount] = useState(String(conversion.convertedAmount));
  const [notes, setNotes] = useState(conversion.notes);
  const [convertedTouched, setConvertedTouched] = useState(false);

  // Same suggestion as AddConvertedUsdForm: changing the direction, amount or rate recalculates the converted amount, unless the user has typed one. Without this the old figure was saved against the new amount.
  function recompute(t: ConversionType, amountStr: string, rateStr: string) {
    if (convertedTouched) return;
    const a = parseNum(amountStr), rate = parseNum(rateStr);
    if (!a || !rate) { setConvertedAmount(""); return; }
    setConvertedAmount(t === "USD_TO_CDF" ? String(Math.round(a * rate)) : (a / rate).toFixed(2));
  }

  async function save() {
    setError(null);
    setSaving(true);
    try {
      const res = await updateCurrencyConversion({
        id: conversion.id, version: conversion.version, date, type, amount: parseNum(amount), exchangeRate: parseNum(exchangeRate), convertedAmount: parseNum(convertedAmount), notes,
      });
      if (res.ok) {
        setOpen(false);
        toast("Conversion updated", "Still pending approval");
        router.refresh();
      } else setError(res.error ?? "Could not save changes.");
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
    setType(conversion.type); setDate(conversion.date); setAmount(String(conversion.amount)); setExchangeRate(String(conversion.exchangeRate)); setConvertedAmount(String(conversion.convertedAmount)); setNotes(conversion.notes); setConvertedTouched(false);
    setError(null); setOpen(true);
  };
  return (
    <>
      <button className="icon-btn" title="Edit conversion" aria-label="Edit conversion" onClick={openForm}><Icon name="edit" size={15} /></button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="edit" size={20} stroke={2} /><h3>Edit Conversion</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {conversion.updatedAt && (
                <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Last edited by <b>{conversion.updatedByName}</b> on {formatLocalDate(conversion.updatedAt, tz)} at {formatLocalTime(conversion.updatedAt, tz, { withZone: true })}.</div>
                </div>
              )}

              <div className="fg" style={{ marginBottom: 16 }}>
                <label className="field-label">Direction</label>
                <div className="choice-row">
                  <div className={`choice ${type === "CDF_TO_USD" ? "sel" : ""}`} onClick={() => { if (type === "CDF_TO_USD") return; setType("CDF_TO_USD"); setConvertedTouched(false); recompute("CDF_TO_USD", amount, exchangeRate); }}>CDF → USD</div>
                  <div className={`choice ${type === "USD_TO_CDF" ? "sel" : ""}`} onClick={() => { if (type === "USD_TO_CDF") return; setType("USD_TO_CDF"); setConvertedTouched(false); recompute("USD_TO_CDF", amount, exchangeRate); }}>USD → CDF</div>
                </div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Amount to Convert ({type === "USD_TO_CDF" ? "USD" : "CDF"})</label>
                  <div className="cur-input"><span className="pre">{type === "USD_TO_CDF" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => { setAmount(e.target.value); recompute(type, e.target.value, exchangeRate); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); recompute(type, amount, e.target.value); }} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Converted Amount ({type === "USD_TO_CDF" ? "CDF" : "USD"})</label>
                <div className="cur-input"><span className="pre">{type === "USD_TO_CDF" ? "FC" : "$"}</span><input className="num" inputMode="numeric" value={convertedAmount} onChange={(e) => { setConvertedAmount(e.target.value); setConvertedTouched(true); }} placeholder="0" /></div></div>

              <label className="field-label">Notes (optional)</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save changes"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
