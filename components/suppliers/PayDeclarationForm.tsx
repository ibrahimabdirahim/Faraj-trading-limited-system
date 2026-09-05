"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarationPayment, updateDeclarationPayment } from "@/app/actions";
import { fmt, money, fmtDateInput } from "@/lib/format";
import { applyCurrencySettlementDirection, type SettlementDirection } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type DeclarationContext = { id: string; declarationNumber: string; currency: string; outstanding: number };
type Payment = {
  id: string; version: number; date: string; amountCdf: number; amountUsd: number;
  settlementDirection: SettlementDirection; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string;
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank", "Mobile Money"];

// Settles a Declaration's own Outstanding balance — a payment always reduces Available Cash by
// its own REAL amountCdf/amountUsd, unconverted (see createDeclarationPayment in app/actions.ts
// and getDeclarationPaymentsTotal in lib/metrics.ts); settlementDirection/exchangeRate only ever
// decide which currency's Outstanding this same payment settles. Same real-cash-vs-debt-
// settlement separation as Branch/Supplier Payment — mirrors RecordBranchPaymentForm's layout.
// A Declaration has exactly ONE target currency, so only the ONE settlement direction that could
// ever apply is offered (not both, unlike Branch Payment).
export default function PayDeclarationForm({ declaration, payment, trigger }: {
  declaration: DeclarationContext; payment?: Payment; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!payment;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(payment?.date ?? today());
  const [amountCdf, setAmountCdf] = useState(payment ? String(payment.amountCdf) : "");
  const [amountUsd, setAmountUsd] = useState(payment ? String(payment.amountUsd) : "");
  const [settle, setSettle] = useState(payment ? payment.settlementDirection !== "none" : false);
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");

  const cur = declaration.currency as "CDF" | "USD";
  // The only direction that ever makes sense for this declaration's own single target currency —
  // if the declaration is in CDF, only a USD payment can convert toward it (and vice versa).
  const direction: SettlementDirection = declaration.currency === "CDF" ? "usd_to_cdf" : "cdf_to_usd";
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);
  const settlementDirection: SettlementDirection = settle ? direction : "none";
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, settlementDirection, rateVal || null);
  const settledAmount = declaration.currency === "CDF" ? applied.cdf : applied.usd;
  const afterOutstanding = settledAmount ? declaration.outstanding - settledAmount : null;

  function reset() {
    setDate(today()); setAmountCdf(""); setAmountUsd(""); setSettle(false); setExchangeRate("");
    setMethod("Cash"); setReferenceNumber(""); setNotes("");
  }

  async function save() {
    setError(null);
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    if (settle && rateVal <= 0) { setError(`Enter the exchange rate used to convert this payment into the ${cur} declaration balance.`); return; }
    setSaving(true);
    try {
      const input = {
        declarationId: declaration.id, date, amountCdf: cdfVal, amountUsd: usdVal,
        settlementDirection, exchangeRate: settle ? rateVal : null,
        method, referenceNumber, notes,
      };
      const res = editing ? await updateDeclarationPayment({ id: payment.id, version: payment.version, ...input }) : await createDeclarationPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Payment updated" : "Payment recorded", "Approve it to reduce Outstanding and deduct Available Cash");
        router.refresh();
      } else setError(res.error ?? "Could not save payment.");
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Add Declaration Payment</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Payment" : "Pay"} — {declaration.declarationNumber}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ margin: "0 0 16px" }}>
                <Icon name="info" className="ico" size={18} />
                <div>Outstanding: <b>{money(declaration.outstanding, cur)}</b></div>
              </div>

              <div className="fg" style={{ maxWidth: 160, marginBottom: 16 }}><label className="field-label">Payment date</label>
                <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT PAID — enter CDF, USD, or both in the same payment
              </div>
              <div className="field-row" style={{ marginBottom: cdfVal > 0 || usdVal > 0 ? 10 : 16 }}>
                <div className="fg"><label className="field-label">Amount Paid (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Paid (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>

              {((direction === "usd_to_cdf" && usdVal > 0) || (direction === "cdf_to_usd" && cdfVal > 0)) && (
                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginBottom: settle ? 10 : 0, cursor: "pointer" }}>
                    <input type="checkbox" checked={settle} onChange={(e) => setSettle(e.target.checked)} />
                    {direction === "usd_to_cdf"
                      ? "Convert this USD payment toward the outstanding CDF declaration balance"
                      : "Convert this CDF payment toward the outstanding USD declaration balance"}
                  </label>
                  {settle && (
                    <div className="field-row">
                      <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                        <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2500" /></div></div>
                      <div className="fg"><label className="field-label">Settles ({cur})</label>
                        <div className="cur-input" style={{ opacity: 0.75 }}>
                          <span className="pre">{cur === "USD" ? "$" : "FC"}</span>
                          <input className="num" value={settledAmount ? fmt(settledAmount, cur === "USD" ? 2 : 0) : "0"} readOnly disabled />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {settledAmount > 0 && (
                <div className="notice" style={{ margin: "0 0 16px", background: "var(--good-soft)", borderColor: "var(--good)" }}>
                  <Icon name="info" className="ico" size={18} style={{ color: "var(--good)" }} />
                  <div>
                    Settling <b>{money(settledAmount, cur)}</b> of the outstanding declaration balance
                    {direction === "usd_to_cdf" ? ` (converted from $${fmt(usdVal, 2)} @ 1 USD = ${fmt(rateVal)} CDF)` : ` (converted from ${fmt(cdfVal)} CDF @ 1 USD = ${fmt(rateVal)} CDF)`}.
                    New Outstanding: <b>{money(afterOutstanding ?? declaration.outstanding, cur)}</b>.
                  </div>
                </div>
              )}

              <div className="field-row">
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
