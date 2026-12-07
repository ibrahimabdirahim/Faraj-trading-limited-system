"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createSupplierPayment, updateSupplierPayment, getCurrentExchangeRateForForm } from "@/app/actions";
import { editedBranchTreatment, BRANCH_MONEY_NOTE, COMPANY_CASH_KEPT_NOTE } from "@/lib/paymentTreatment";
import { fmt, todayInZone } from "@/lib/format";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
import { SUPPLIER_RECEIVE_CASH, supplierPaymentAccountSign } from "@/lib/accountSigns";
import SupplierSelect from "./SupplierSelect";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";
import PaymentChargesField from "@/components/shared/PaymentChargesField";
import { defaultChargeCurrency, paymentCurrencies, type ChargeCurrency } from "@/lib/paymentChargesMath";

type SupplierOption = { id: string; name: string; balanceCdf: number; balanceUsd: number };
type BranchOption = { id: string; name: string };
type Payment = {
  id: string; version: number; supplierId: string; date: string; amountUsd: number; amountCdf: number;
  exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId: string | null; affectsBranchBalance: boolean;
  kind?: string; // "receive_cash" when the row being edited is a Receive Cash
  charges?: number; chargesCurrency?: string; // optional bank / transaction charges (2026-10-30)
};

// Strips anything that isn't a digit or a decimal point — a "-" typed by the user is silently
// dropped here, so a negative amount can never actually reach the server in the first place.
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank Transfer", "Mobile Money", "Cheque", "Other"];

// 2026-09-06 redesign: Amount Paid USD and Amount Paid CDF are BOTH always-visible, always-real
// portions of the SAME single payment (never a currency toggle, never one representing the
// other) — the Rate is always required, and each amount ALSO cross-converts into the other
// currency, with the two currencies' effects summed. This is the "both" settlement direction —
// see applyCurrencySettlementDirection's own comment for the shared formula this form's live
// preview and the server both call, so they can never disagree. Mirrors RecordBranchPaymentForm
// exactly (§16 — no different logic between Branch and Supplier Payment).
// `mode="receive-cash"` (2026-09-21) reuses this exact form for Receive Cash — the supplier
// handing cash TO Faraj (SupplierPayment.kind "receive_cash"). Same fields, validation and balance
// lookup. On the supplier account it is the OPPOSITE sign of a payment (Payment = +, Receive Cash
// = −, the same direction as a purchase) and the opposite cash direction (Available Cash goes UP),
// and every label says so — it is never presented as a payment made. Editing an existing Receive Cash row keeps its kind.
export default function PaySupplierForm({ suppliers, branches, payment, tz, mode = "pay" }: { suppliers: SupplierOption[]; branches: BranchOption[]; payment?: Payment; tz: string; mode?: "pay" | "receive-cash" }) {
  const router = useRouter();
  const editing = !!payment;
  const receiveCash = mode === "receive-cash" || payment?.kind === "receive_cash";
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(payment?.supplierId ?? suppliers[0]?.id ?? "");
  const [date, setDate] = useState(payment?.date ?? todayInZone(tz));
  const [amountUsd, setAmountUsd] = useState(payment?.amountUsd ? String(payment.amountUsd) : "");
  const [amountCdf, setAmountCdf] = useState(payment?.amountCdf ? String(payment.amountCdf) : "");
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [branchId, setBranchId] = useState(payment?.branchId ?? "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [charges, setCharges] = useState(payment?.charges ? String(payment.charges) : "");
  const [chargesCurrencyPick, setChargesCurrencyPick] = useState<ChargeCurrency>(payment?.chargesCurrency === "USD" ? "USD" : "CDF");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // Prefill only — a convenience default from the company-wide exchange rate timeline, never
    // forced. Only applies once, when no rate has been typed/loaded yet (editing an existing
    // payment keeps ITS OWN historical rate, never silently replaced by today's).
    if (!editing && !exchangeRate) {
      getCurrentExchangeRateForForm()
        .then((r) => { if (!cancelled && r.currentRate) setExchangeRate(String(r.currentRate)); })
        .catch((err) => { if (isNextRedirectError(err)) throw err; });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const selectedSupplier = useMemo(() => suppliers.find((s) => s.id === supplierId), [suppliers, supplierId]);
  const usdVal = parseNum(amountUsd), cdfVal = parseNum(amountCdf), rateVal = parseNum(exchangeRate);
  // Charges ride on the payment's own currencies (never on a Receive Cash); the pick falls back to the default when its currency has no amount.
  const chargeCurrencies = paymentCurrencies(cdfVal, usdVal);
  const chargesCurrency: ChargeCurrency = chargeCurrencies.includes(chargesCurrencyPick) ? chargesCurrencyPick : defaultChargeCurrency(cdfVal, usdVal);
  // Both amounts are real portions of the SAME payment, each also converting into the other
  // currency via the shared rate — see applyCurrencySettlementDirection's "both" comment. Degrades
  // correctly to a single-currency dual effect when either amount is 0.
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, "both", rateVal || null);
  // A payment always settles against the outstanding balance (foldOpeningBalance's
  // opening − purchased + paid + settled) — never blocked or clamped for exceeding it, so this
  // can and should go positive (a genuine overpayment/credit position — Anandai).
  // Supplier account convention (see foldOpeningBalance): Payment = +, Receive Cash = −.
  const effectSign = supplierPaymentAccountSign(receiveCash ? SUPPLIER_RECEIVE_CASH : "payment");
  const afterCdf = selectedSupplier ? selectedSupplier.balanceCdf + effectSign * applied.cdf : null;
  const afterUsd = selectedSupplier ? selectedSupplier.balanceUsd + effectSign * applied.usd : null;

  function reset() {
    setSupplierId(suppliers[0]?.id ?? ""); setDate(todayInZone(tz)); setAmountUsd(""); setAmountCdf("");
    setExchangeRate(""); setBranchId(""); setMethod("Cash"); setReferenceNumber(""); setNotes(""); setCharges("");
  }

  async function save() {
    setError(null);
    const usd = parseNum(amountUsd);
    const cdf = parseNum(amountCdf);
    if (!supplierId) { setError("Supplier is required."); return; }
    if (usd <= 0 && cdf <= 0) { setError("Enter a USD amount, a CDF amount, or both — at least one must be greater than zero."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    setSaving(true);
    try {
      const input = { supplierId, date, amountUsd: usd, amountCdf: cdf, exchangeRate: rateVal, method, referenceNumber, notes, branchId: branchId || undefined, charges: receiveCash ? 0 : parseNum(charges), chargesCurrency, kind: receiveCash ? ("receive_cash" as const) : ("payment" as const) };
      const res = editing ? await updateSupplierPayment({ id: payment.id, version: payment.version, ...input }) : await createSupplierPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(receiveCash ? (editing ? "Receive Cash updated" : "Cash received") : editing ? "Payment updated" : "Payment recorded", selectedSupplier?.name);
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

  // Every open starts from the saved record (2026-12-07). The component stays mounted in its row, so values abandoned with Cancel, or loaded before the record changed, must never be saved back.
  const openForm = () => {
    if (payment) { setSupplierId(payment.supplierId); setDate(payment.date); setAmountUsd(payment.amountUsd ? String(payment.amountUsd) : ""); setAmountCdf(payment.amountCdf ? String(payment.amountCdf) : ""); setExchangeRate(payment.exchangeRate ? String(payment.exchangeRate) : ""); setBranchId(payment.branchId ?? ""); setMethod(payment.method); setReferenceNumber(payment.referenceNumber); setNotes(payment.notes); setCharges(payment.charges ? String(payment.charges) : ""); setChargesCurrencyPick(payment.chargesCurrency === "USD" ? "USD" : "CDF"); }
    setError(null); setOpen(true);
  };
  return (
    <>
      {editing ? (
        <button className="icon-btn" title="Edit payment" aria-label="Edit payment" onClick={openForm}><Icon name="edit" size={15} /></button>
      ) : (
        <button className={receiveCash ? "btn" : "btn btn-primary"} onClick={openForm}><Icon name={receiveCash ? "download" : "plus"} className="ico" size={16} />{receiveCash ? "Receive Cash" : "Pay supplier"}</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name={receiveCash ? "download" : "coins"} size={20} stroke={2} /><h3>{receiveCash ? (editing ? "Edit Receive Cash" : "Receive Cash") : editing ? "Edit Payment" : "Pay Supplier"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Supplier</label>
                  <SupplierSelect suppliers={suppliers} value={supplierId} onChange={setSupplierId} placeholder="No suppliers yet" />
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">{receiveCash ? "Receive Cash date" : "Payment date"}</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>
              {selectedSupplier && (
                <div className="notice" style={{ margin: "0 0 16px" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Outstanding balance: <b>{fmt(selectedSupplier.balanceCdf)} FC</b>{selectedSupplier.balanceUsd ? <> · <b>${fmt(selectedSupplier.balanceUsd)}</b></> : ""}</div>
                </div>
              )}
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                {receiveCash ? "AMOUNT RECEIVED — enter USD, CDF, or both" : "AMOUNT PAID — enter USD, CDF, or both in the same payment"}
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">{receiveCash ? "Amount Received (CDF)" : "Amount Paid (CDF)"}</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">{receiveCash ? "Amount Received (USD)" : "Amount Paid (USD)"}</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2290" /></div></div>
                <div />
              </div>

              {/* A payment greater than the outstanding balance is always allowed (see
                  createSupplierPayment in app/actions.ts) — the projected balance below can and
                  should go negative to show that clearly, never clamped/absolute-valued. */}
              {selectedSupplier && (cdfVal > 0 || usdVal > 0) && rateVal > 0 && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">{receiveCash ? "Balance After Receive Cash (CDF)" : "Balance After Payment (CDF)"}</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                  <div className="review-line"><span className="rl">{receiveCash ? "Balance After Receive Cash (USD)" : "Balance After Payment (USD)"}</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                </div>
              )}

              {!receiveCash && <PaymentChargesField branchPaid={!!branchId && (!payment || editedBranchTreatment(payment, branchId))} charges={charges} onCharges={setCharges} currency={chargesCurrency} onCurrency={setChargesCurrencyPick} currencies={chargeCurrencies} principal={{ cdf: cdfVal, usd: usdVal }} />}
              <div className="field-row">
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Branch (optional)</label>
                <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">No specific branch</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
                  {branchId && !receiveCash && <div className="t-sub" style={{ marginTop: 6 }} data-testid="branch-attribution-note">{!payment || editedBranchTreatment(payment, branchId) ? BRANCH_MONEY_NOTE : COMPANY_CASH_KEPT_NOTE}</div>}
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : receiveCash ? "Receive Cash" : "Pay supplier"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
