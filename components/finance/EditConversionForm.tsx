"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { updateCurrencyConversion } from "@/app/actions";
import { fmtDateInput, fmtDate, fmtTime } from "@/lib/format";
import type { CurrencyConversionRow } from "@/lib/metrics";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const today = () => new Date().toISOString().slice(0, 10);

export default function EditConversionForm({ conversion }: { conversion: CurrencyConversionRow }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [date, setDate] = useState(fmtDateInput(conversion.date));
  const [cdfAmount, setCdfAmount] = useState(String(conversion.cdfAmount));
  const [exchangeRate, setExchangeRate] = useState(String(conversion.exchangeRate));
  const [usdAmount, setUsdAmount] = useState(String(conversion.usdAmount));
  const [notes, setNotes] = useState(conversion.notes);

  async function save() {
    setError(null);
    setSaving(true);
    const res = await updateCurrencyConversion({
      id: conversion.id, date, cdfAmount: parseNum(cdfAmount), exchangeRate: parseNum(exchangeRate), usdAmount: parseNum(usdAmount), notes,
    });
    setSaving(false);
    if (res.ok) {
      setOpen(false);
      toast("Conversion updated", "Available Cash has been recalculated");
      router.refresh();
    } else setError(res.error ?? "Could not save changes.");
  }

  return (
    <>
      <button className="icon-btn" title="Edit conversion" aria-label="Edit conversion" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head"><Icon name="edit" size={20} stroke={2} /><h3>Edit Conversion</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {conversion.updatedAt && (
                <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Last edited by <b>{conversion.updatedByName}</b> on {fmtDate(conversion.updatedAt)} at {fmtTime(conversion.updatedAt)}.</div>
                </div>
              )}
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Conversion date</label>
                <input type="date" className="field num" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">CDF Amount Exchanged</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={cdfAmount} onChange={(e) => setCdfAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Exchange Rate</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2700" /></div></div>
              </div>

              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">USD Amount Received</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={usdAmount} onChange={(e) => setUsdAmount(e.target.value)} placeholder="0" /></div></div>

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
