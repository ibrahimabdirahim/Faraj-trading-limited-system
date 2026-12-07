"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createOpeningCashBalance, updateOpeningCashBalance } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Existing = { id: string; amountUsd: number; amountCdf: number; effectiveDate: string; notes: string; exchangeRate?: number | null } | null;

// Unlike every other money input in the app, the opening balance may legitimately be negative
// (the company started with an outstanding liability rather than cash on hand) — so a leading
// "-" is preserved rather than stripped. Anything else non-numeric is still dropped, and only
// a leading minus counts (e.g. "12-3" is not treated as negative).
const parseNum = (s: string) => {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
};

export default function OpeningBalanceForm({ existing, tz }: { existing: Existing; tz: string }) {
  const router = useRouter();
  const editing = !!existing;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amountUsd, setAmountUsd] = useState(existing?.amountUsd ? String(existing.amountUsd) : "");
  const [amountCdf, setAmountCdf] = useState(existing?.amountCdf ? String(existing.amountCdf) : "");
  const [effectiveDate, setEffectiveDate] = useState(existing ? existing.effectiveDate : todayInZone(tz));
  const [notes, setNotes] = useState(existing?.notes ?? "");
  // Optional historical rate for the CDF opening (CDF per 1 USD). Blank = none recorded → that CDF stays unconverted in the USD reports. Never defaulted from today's rate.
  const [rate, setRate] = useState(existing?.exchangeRate ? String(existing.exchangeRate) : "");

  async function save() {
    setError(null);
    const usd = parseNum(amountUsd);
    const cdf = parseNum(amountCdf);
    setSaving(true);
    try {
      const rateNum = rate.trim() === "" ? null : Number(rate.replace(/,/g, ""));
      if (rateNum !== null && !(Number.isFinite(rateNum) && rateNum > 0)) { setError("Enter a valid exchange rate (CDF per 1 USD), or leave it blank."); setSaving(false); return; }
      const input = { amountUsd: usd, amountCdf: cdf, effectiveDate, notes, exchangeRate: rateNum };
      const res = editing ? await updateOpeningCashBalance({ id: existing.id, ...input }) : await createOpeningCashBalance(input);
      if (res.ok) {
        setOpen(false);
        toast(editing ? "Opening balance updated" : "Opening balance set", "Available Cash has been recalculated");
        router.refresh();
      } else setError(res.error ?? "Could not save the opening balance.");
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
    if (existing) { setAmountUsd(existing.amountUsd ? String(existing.amountUsd) : ""); setAmountCdf(existing.amountCdf ? String(existing.amountCdf) : ""); setEffectiveDate(existing.effectiveDate); setNotes(existing.notes ?? ""); setRate(existing.exchangeRate ? String(existing.exchangeRate) : ""); }
    setError(null); setOpen(true);
  };
  return (
    <>
      <button className={editing ? "icon-btn" : "btn btn-primary"} title={editing ? "Edit opening balance" : undefined} onClick={openForm}>
        {editing ? <Icon name="edit" size={15} /> : <><Icon name="plus" className="ico" size={16} />Set Opening Balance</>}
      </button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Opening Balance" : "Set Opening Cash Balance"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>Feeds Available Cash only — never counted as Cash Collected.</div>
              </div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                OPENING CASH — enter CDF, USD, or both. Type a minus sign (e.g. -164890000) if the company started with an outstanding liability instead of cash on hand.
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Opening Cash (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Opening Cash (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Exchange rate for the CDF opening (CDF per 1 USD) — optional</label>
                <input className="field num" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Leave blank if unknown — the CDF then stays unconverted in USD reports" /></div>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Effective date</label>
                <input type="date" className="field num" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} /></div>
              <label className="field-label">Notes (optional)</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Set opening balance"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
