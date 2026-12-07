"use client";
import { useEffect, useState } from "react";
import PaymentChargesField from "@/components/shared/PaymentChargesField";
import { defaultChargeCurrency, paymentCurrencies, type ChargeCurrency } from "@/lib/paymentChargesMath";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchPayment, updateBranchPayment, createBranchCashGiven, updateBranchCashGiven, getBranchGoodsBalanceForForm } from "@/app/actions";
import { fmt, fmtDate, todayInZone } from "@/lib/format";
import { computeBranchPaymentEffect, computeBranchCashGivenEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";
import FormWorkspace from "@/components/shared/FormWorkspace";

type Branch = { id: string; name: string };
type Payment = {
  id: string; version: number; branchId: string; date: string; amountCdf: number; amountUsd: number;
  exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string;
  charges?: number; chargesCurrency?: string; // optional bank / transaction charges (2026-10-30)
  // Set when the saved record moves the balance differently from a new one; an edit keeps it (2026-11-30).
  keptTreatmentNote?: string;
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank", "Mobile Money"];

// Shows the branch's live signed Outstanding Balance the moment a branch is picked, from the
// exact same canonical function the rest of Branch Accounts uses.
//
// 2026-09-06 redesign: Amount Paid CDF and Amount Paid USD are BOTH always-visible, always-real
// portions of the SAME single payment (never a currency toggle, never one representing the
// other) — the Rate is always required, and each amount ALSO cross-converts into the other
// currency, with the two currencies' effects summed (applyCurrencySettlementDirection's "both"
// direction).
//
// 2026-09-14 final correction: which way a payment moves the balance is no longer a user choice
// (the earlier "Branch paying us" / "We're paying branch back" radio, removed) —
// computeBranchPaymentEffect (lib/currencySettlementMath.ts) always REDUCES what the branch owes
// (2026-09-21): the balance is signed, positive = owes Faraj, so a payment walks it down toward zero and,
// if larger than the debt, through it into a credit. This is the exact same function
// createBranchPayment calls server-side to decide and persist flowDirection. An edit keeps the saved
// row's own direction (2026-11-30); where that differs from a new record the form says so (keptTreatmentNote).
// `mode="give-cash"` (2026-09-21) reuses this exact form for the OPPOSITE transaction — Faraj
// handing cash to the branch (createBranchCashGiven): same fields, same validation, same balance
// lookup, but the preview INCREASES what the branch owes (computeBranchCashGivenEffect) and every
// label says "Give Cash", never "Payment". Create-only: a Give Cash record is never edited here.
// `autoOpen` (2026-10-01, Branch Manager "Make Payment"): the dashboard tile lands on the page with
// ?new=1 and this SAME form opens at once — no second click. `submitLabel` (2026-10-02) is the
// context's own name for the one Branch Payment transaction: Admin receives it ("Receive Payment",
// the default — the Admin page passes nothing), the Branch Manager makes it ("Make Payment"). It is
// wording only: the same action, validation, permissions, audit entry and accounting either way.
export default function RecordBranchPaymentForm({ branches, payment, tz, mode = "payment", autoOpen = false, submitLabel = "Cash Collection" }: { branches: Branch[]; payment?: Payment; tz: string; mode?: "payment" | "give-cash"; autoOpen?: boolean; submitLabel?: string }) {
  const router = useRouter();
  const giveCash = mode === "give-cash";
  const editing = !!payment; // a pending Branch Payment OR a pending Give Cash record (2026-11-02: Give Cash now has an approval step)
  const [open, setOpen] = useState(autoOpen); // seeded from the page's own ?new=1 — opens at mount
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(payment?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(payment?.date ?? todayInZone(tz));
  const [amountCdf, setAmountCdf] = useState(payment ? String(payment.amountCdf) : "");
  const [amountUsd, setAmountUsd] = useState(payment ? String(payment.amountUsd) : "");
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [charges, setCharges] = useState(payment?.charges ? String(payment.charges) : "");
  const [chargesCurrencyPick, setChargesCurrencyPick] = useState<ChargeCurrency>(payment?.chargesCurrency === "USD" ? "USD" : "CDF");
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null } | null>(null);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForForm(branchId)
      .then((b) => {
        if (cancelled) return;
        setBalanceData({ branchId, ...b });
        // Prefill only — a convenience default from the company-wide exchange rate timeline,
        // never forced. Only applies once, when no rate has been typed/loaded yet (editing an
        // existing payment keeps ITS OWN historical rate, never silently replaced by today's).
        if (!editing && !exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);
  const chargeCurrencies = paymentCurrencies(cdfVal, usdVal);
  const chargesCurrency: ChargeCurrency = chargeCurrencies.includes(chargesCurrencyPick) ? chargesCurrencyPick : defaultChargeCurrency(cdfVal, usdVal);

  // THE canonical calculation (2026-09-14 final fix) — the SAME function createBranchPayment/
  // updateBranchPayment call server-side, so this preview can never disagree with what actually
  // gets saved. The current outstanding balance is informational only; a payment is never capped
  // by it, so overshooting simply crosses zero into the opposite sign — never clamped, never
  // Math.abs()'d. See computeBranchPaymentEffect's own comment for the full sign rule.
  const effect = !balance ? null
    : giveCash ? computeBranchCashGivenEffect(balance.balanceCdf, balance.balanceUsd, cdfVal, usdVal, rateVal || null)
    : computeBranchPaymentEffect(balance.balanceCdf, balance.balanceUsd, cdfVal, usdVal, rateVal || null);
  const afterCdf = effect?.afterCdf ?? null;
  const afterUsd = effect?.afterUsd ?? null;

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(todayInZone(tz)); setAmountCdf(""); setAmountUsd(""); setExchangeRate("");
    setMethod("Cash"); setReferenceNumber(""); setNotes(""); setCharges("");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    setSaving(true);
    try {
      const input = { branchId, date, amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal, method, referenceNumber, notes, charges: parseNum(charges), chargesCurrency };
      const res: { ok: boolean; error?: string; note?: string | null } = giveCash ? (editing ? await updateBranchCashGiven({ id: payment.id, version: payment.version, ...input }) : await createBranchCashGiven(input))
        : editing ? await updateBranchPayment({ id: payment.id, version: payment.version, ...input }) : await createBranchPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        // res.note (see createBranchPayment/updateBranchPayment) explains when this payment
        // did NOT roll into that day's Daily Report reporting — e.g. a manually-typed or already
        // -approved report already exists for this branch/date. Surfaced instead of the default
        // message so that's never a silent, confusing gap between Branch Payment and Daily Reports.
        if (giveCash) toast(editing ? "Give Cash updated" : "Give Cash recorded", "Approve it to increase the branch's outstanding balance and reduce Available Cash");
        else toast(editing ? "Payment updated" : "Payment recorded", res.note ?? "Approve it to reduce the outstanding balance");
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
    if (payment) { setBranchId(payment.branchId); setDate(payment.date); setAmountCdf(String(payment.amountCdf)); setAmountUsd(String(payment.amountUsd)); setExchangeRate(payment.exchangeRate ? String(payment.exchangeRate) : ""); setMethod(payment.method); setReferenceNumber(payment.referenceNumber); setNotes(payment.notes); setCharges(payment.charges ? String(payment.charges) : ""); setChargesCurrencyPick(payment.chargesCurrency === "USD" ? "USD" : "CDF"); }
    setError(null); setOpen(true);
  };
  return (
    <>
      {editing ? (
        <button className="icon-btn" title={giveCash ? "Edit Give Cash" : "Edit payment"} aria-label={giveCash ? "Edit Give Cash" : "Edit payment"} onClick={openForm}><Icon name="edit" size={15} /></button>
      ) : (
        <button className={giveCash ? "btn" : "btn btn-primary"} onClick={openForm}><Icon name={giveCash ? "upload" : "plus"} className="ico" size={16} />{giveCash ? "Give Cash" : "Cash Collection"}</button>
      )}
      {open && (
        <FormWorkspace
          icon={giveCash ? "upload" : "download"}
          title={giveCash ? (editing ? "Edit Give Cash" : "Give Cash") : editing ? "Edit Cash Collection" : submitLabel}
          meta={<><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(date)}</b><span>{tz}</span></div></>}
          onClose={() => setOpen(false)}
          bodyClassName="txf"
          footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : giveCash ? (editing ? "Save changes" : "Give Cash") : editing ? "Save changes" : submitLabel}</button></>}
        >
          <section className="txf-section">
            <div className="txf-section-head"><h4>Branch &amp; Date</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Branch</label>
                <select className="field" value={branchId} disabled={branches.length <= 1} onChange={(e) => setBranchId(e.target.value)}>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div className="fg"><label className="field-label">{giveCash ? "Give Cash date" : "Payment date"}</label>
                <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
            </div>
          </section>

          {/* Same canonical values as before (getBranchGoodsBalanceForForm) — figure tiles on the transaction-form design. */}
          {balance && (
            <section className="txf-section">
              <div className="txf-section-head"><h4>Outstanding Balance</h4></div>
              <div className="txf-help">Before this {giveCash ? "give cash" : "payment"}</div>
              <div className="txf-stats">
                <div className="txf-stat"><span>CDF</span><b className="num">{balanceLoading ? "…" : fmt(balance.balanceCdf)}</b></div>
                <div className="txf-stat"><span>USD</span><b className="num">${balanceLoading ? "…" : fmt(balance.balanceUsd, 2)}</b></div>
              </div>
            </section>
          )}

          <section className="txf-section">
            <div className="txf-section-head"><h4>Payment Details</h4></div>
            <div className="txf-help">CDF, USD, or both in the same {giveCash ? "transaction" : "payment"}</div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">{giveCash ? "Amount Given (CDF)" : "Amount Received (CDF)"}</label>
                <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">{giveCash ? "Amount Given (USD)" : "Amount Received (USD)"}</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2290" /></div></div>
            </div>

            {/* Both currencies' effects are shown live, always — never hidden, never combined
                into a single blended number (see §12/§13). A payment greater than the
                outstanding balance is always allowed (matches Supplier Payment's own rule) —
                the projected balance can and should go negative to show that clearly. */}
            {payment?.keptTreatmentNote && <div className="t-sub" style={{ marginBottom: 8 }} data-testid="kept-treatment-note">{payment.keptTreatmentNote}</div>}
            {balance && (cdfVal > 0 || usdVal > 0) && rateVal > 0 && (
              <div className="review-block">
                <div className="review-line"><span className="rl">{giveCash ? "Balance After Give Cash (CDF)" : "Balance After Payment (CDF)"}</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                <div className="review-line"><span className="rl">{giveCash ? "Balance After Give Cash (USD)" : "Balance After Payment (USD)"}</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
              </div>
            )}

            <PaymentChargesField branchPaid={!giveCash} charges={charges} onCharges={setCharges} currency={chargesCurrency} onCurrency={setChargesCurrencyPick} currencies={chargeCurrencies} principal={{ cdf: cdfVal, usd: usdVal }} />
            <div className="field-row txf-grid txf-grid-2">
              <div className="fg"><label className="field-label">Payment method</label>
                <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
              <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} placeholder="Enter reference number (optional)" /></div>
            </div>
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Notes</h4></div>
            <textarea className="field" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any comment about this payment…" />
          </section>
          {error && <p className="txf-error">{error}</p>}
        </FormWorkspace>
      )}
    </>
  );
}
