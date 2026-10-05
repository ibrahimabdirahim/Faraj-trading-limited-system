"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { saveTransportOpeningBalance } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// One row per currency (TransportOpeningBalance.currency is @unique — see its schema comment).
// `existing` present = editing that currency's own row, currency then fixed (never changes an
// already-established opening balance's currency); absent = creating a brand-new row, currency
// is the one open choice. "Amount owed to transporters" is stated explicitly as the plain-language
// direction (§12) — never a signed/"+/-" convention, since this figure is always a debt amount.
export default function TransportOpeningBalanceForm({ existing, defaultCurrency = "CDF", tz }: {
  tz: string;
  existing?: { currency: "CDF" | "USD"; amount: number; effectiveDate: string; notes: string };
  defaultCurrency?: "CDF" | "USD";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currency, setCurrency] = useState<"CDF" | "USD">(existing?.currency ?? defaultCurrency);
  const [amount, setAmount] = useState(existing ? String(existing.amount) : "");
  const [effectiveDate, setEffectiveDate] = useState(existing?.effectiveDate ?? todayInZone(tz));
  const [notes, setNotes] = useState(existing?.notes ?? "");

  async function save() {
    setError(null);
    const amountNum = parseNum(amount);
    if (amountNum < 0) { setError("Enter a valid amount (0 or more)."); return; }
    if (!effectiveDate) { setError("Effective date is required."); return; }
    setSaving(true);
    try {
      const res = await saveTransportOpeningBalance({ currency, amount: amountNum, effectiveDate, notes: notes || undefined });
      if (!res.ok) { setError(res.error ?? "Could not save the opening balance."); return; }
      setOpen(false);
      toast("Transport Opening Balance saved", `${currency} ${amountNum.toLocaleString()}`);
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
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        <Icon name="edit" size={14} className="ico" />{existing ? "Edit Opening Balance" : "Set Opening Balance"}
      </button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>Transport Opening Balance</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Currency</label>
                  {existing ? (
                    <input className="field" value={currency} disabled />
                  ) : (
                    <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value as "CDF" | "USD")}>
                      <option value="CDF">CDF</option><option value="USD">USD</option>
                    </select>
                  )}
                </div>
                <div className="fg"><label className="field-label">Amount owed to transporters</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row">
                <div className="fg" style={{ maxWidth: 180 }}><label className="field-label">Effective date</label>
                  <input type="date" className="field num" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes (optional)</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
