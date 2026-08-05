"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { updateCurrencyConversion } from "@/app/actions";
import { fmtDateInput, fmtDate, fmtTime } from "@/lib/format";
import type { CurrencyConversionRow, ConversionType } from "@/lib/metrics";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const today = () => new Date().toISOString().slice(0, 10);

export default function EditConversionForm({ conversion }: { conversion: CurrencyConversionRow }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [date, setDate] = useState(fmtDateInput(conversion.date));
  const [type, setType] = useState<ConversionType>(conversion.type);
  const [amount, setAmount] = useState(String(conversion.amount));
  const [exchangeRate, setExchangeRate] = useState(String(conversion.exchangeRate));
  const [convertedAmount, setConvertedAmount] = useState(String(conversion.convertedAmount));
  const [notes, setNotes] = useState(conversion.notes);

  const sourceCurrency = type === "CDF_TO_USD" ? "CDF" : "USD";
  const destCurrency = type === "CDF_TO_USD" ? "USD" : "CDF";
  const sourcePrefix = type === "CDF_TO_USD" ? "FC" : "$";
  const destPrefix = type === "CDF_TO_USD" ? "$" : "FC";

  async function save() {
    setError(null);
    setSaving(true);
    try {
      const res = await updateCurrencyConversion({
        id: conversion.id, date, type, amount: parseNum(amount), exchangeRate: parseNum(exchangeRate), convertedAmount: parseNum(convertedAmount), notes,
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

  return (
    <>
      <button className="icon-btn" title="Edit conversion" aria-label="Edit conversion" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="edit" size={20} stroke={2} /><h3>Edit Conversion</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {conversion.updatedAt && (
                <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Last edited by <b>{conversion.updatedByName}</b> on {fmtDate(conversion.updatedAt)} at {fmtTime(conversion.updatedAt)}.</div>
                </div>
              )}

              <label className="field-label">Conversion type</label>
              <div className="choice-row" style={{ marginBottom: 16 }}>
                <div className={`choice ${type === "CDF_TO_USD" ? "sel" : ""}`} onClick={() => setType("CDF_TO_USD")}>CDF → USD</div>
                <div className={`choice ${type === "USD_TO_CDF" ? "sel" : ""}`} onClick={() => setType("USD_TO_CDF")}>USD → CDF</div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Amount to Convert ({sourceCurrency})</label>
                  <div className="cur-input"><span className="pre">{sourcePrefix}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Converted Amount ({destCurrency})</label>
                <div className="cur-input"><span className="pre">{destPrefix}</span><input className="num" inputMode="numeric" value={convertedAmount} onChange={(e) => setConvertedAmount(e.target.value)} placeholder="0" /></div></div>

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
