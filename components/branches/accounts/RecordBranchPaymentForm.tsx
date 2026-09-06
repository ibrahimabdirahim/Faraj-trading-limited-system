"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchPayment, updateBranchPayment, getBranchGoodsBalanceForForm } from "@/app/actions";
import { fmt, fmtDateInput } from "@/lib/format";
import { applyCurrencySettlementDirection, type SettlementDirection } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type Payment = {
  id: string; version: number; branchId: string; date: string; amountCdf: number; amountUsd: number;
  settlementDirection: SettlementDirection; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string;
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank", "Mobile Money"];

// A branch paying back what it owes for dispatched goods — a credit, so it SUBTRACTS from the
// outstanding balance (positive = owed, see foldBranchGoodsBalance in lib/metrics.ts and
// app/actions.ts's approveBranchPayment). Shows the live balance the moment a branch is picked,
// from the exact same canonical function the rest of Branch Accounts uses. Mirrors
// PaySupplierForm's layout/pattern exactly, generalized to Branch Payment's bidirectional
// Currency Settlement (Supplier Payment only ever needed USD -> CDF) — see
// applyCurrencySettlementDirection in lib/currencySettlementMath.ts for the shared math both
// forms are built on.
export default function RecordBranchPaymentForm({ branches, payment }: { branches: Branch[]; payment?: Payment }) {
  const router = useRouter();
  const editing = !!payment;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(payment?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(payment?.date ?? today());
  const [amountCdf, setAmountCdf] = useState(payment ? String(payment.amountCdf) : "");
  const [amountUsd, setAmountUsd] = useState(payment ? String(payment.amountUsd) : "");
  // Which currency's amount (if any) converts into the OTHER currency and settles that balance
  // instead of its own — the Currency Settlement feature. "none" behaves exactly like a plain
  // same-currency payment.
  const [settlementDirection, setSettlementDirection] = useState<SettlementDirection>(payment?.settlementDirection ?? "none");
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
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
        // existing settled payment keeps ITS own snapshotted rate, never silently replaced).
        if (!editing && !exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);

  const convertedCdf = settlementDirection === "usd_to_cdf" && usdVal > 0 && rateVal > 0 ? usdVal * rateVal : 0;
  const convertedUsd = settlementDirection === "cdf_to_usd" && cdfVal > 0 && rateVal > 0 ? cdfVal / rateVal : 0;
  // Same fold the server uses (applyCurrencySettlementDirection) — one payment settles exactly
  // one currency's balance, never both, so this preview can never suggest a double deduction.
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, settlementDirection, rateVal || null);
  // Payment reduces what the branch owes — negative = owed, so this ADDS (moves the balance back
  // toward/through zero). See foldBranchGoodsBalance in lib/metrics.ts. The current outstanding
  // balance (shown below, ordinarily negative — the branch owes) is informational only; a
  // payment is never capped by it (matches Supplier Payment's own no-overpay-guard rule), so
  // paying more than what's owed is expected and simply produces a positive (in-credit) new balance.
  const afterCdf = balance ? balance.balanceCdf + applied.cdf : null;
  const afterUsd = balance ? balance.balanceUsd + applied.usd : null;

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(today()); setAmountCdf(""); setAmountUsd("");
    setSettlementDirection("none"); setExchangeRate("");
    setMethod("Cash"); setReferenceNumber(""); setNotes("");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    if (settlementDirection === "usd_to_cdf" && usdVal > 0 && rateVal <= 0) { setError("Enter the exchange rate used to convert the USD payment into CDF."); return; }
    if (settlementDirection === "cdf_to_usd" && cdfVal > 0 && rateVal <= 0) { setError("Enter the exchange rate used to convert the CDF payment into USD."); return; }
    setSaving(true);
    try {
      const direction: SettlementDirection =
        (settlementDirection === "usd_to_cdf" && usdVal > 0) || (settlementDirection === "cdf_to_usd" && cdfVal > 0) ? settlementDirection : "none";
      const input = {
        branchId, date, amountCdf: cdfVal, amountUsd: usdVal,
        settlementDirection: direction, exchangeRate: direction !== "none" ? rateVal : null,
        method, referenceNumber, notes,
      };
      const res = editing ? await updateBranchPayment({ id: payment.id, version: payment.version, ...input }) : await createBranchPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        // res.note (see createBranchPayment/updateBranchPayment) explains when this payment
        // did NOT roll into that day's Daily Report reporting — e.g. a manually-typed or already
        // -approved report already exists for this branch/date. Surfaced instead of the default
        // message so that's never a silent, confusing gap between Branch Payment and Daily Reports.
        toast(editing ? "Payment updated" : "Payment recorded", res.note ?? "Approve it to reduce the outstanding balance");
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
      {editing ? (
        <button className="icon-btn" title="Edit payment" aria-label="Edit payment" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Branch Payment</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Payment" : "Pay Branch"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Branch</label>
                  <select className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Payment date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              {balance && (
                <div className="notice" style={{ margin: "0 0 16px" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Outstanding balance: <b>{balanceLoading ? "…" : fmt(balance.balanceCdf)} CDF</b> · <b>${balanceLoading ? "…" : fmt(balance.balanceUsd, 2)}</b></div>
                </div>
              )}

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT PAID — enter CDF, USD, or both in the same payment
              </div>
              <div className="field-row" style={{ marginBottom: cdfVal > 0 || usdVal > 0 ? 10 : 16 }}>
                <div className="fg"><label className="field-label">Amount Paid (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Paid (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>

              {(usdVal > 0 || cdfVal > 0) && (
                <div style={{ marginBottom: 16 }}>
                  {usdVal > 0 && (
                    <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginBottom: 4, cursor: "pointer" }}>
                      <input
                        type="checkbox" checked={settlementDirection === "usd_to_cdf"}
                        onChange={(e) => setSettlementDirection(e.target.checked ? "usd_to_cdf" : "none")}
                      />
                      Convert this USD payment toward the outstanding CDF balance instead of treating it as a separate USD payment
                    </label>
                  )}
                  {cdfVal > 0 && (
                    <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginBottom: settlementDirection === "cdf_to_usd" ? 10 : 0, cursor: "pointer" }}>
                      <input
                        type="checkbox" checked={settlementDirection === "cdf_to_usd"}
                        onChange={(e) => setSettlementDirection(e.target.checked ? "cdf_to_usd" : "none")}
                      />
                      Convert this CDF payment toward the outstanding USD balance instead of treating it as a separate CDF payment
                    </label>
                  )}
                  {settlementDirection !== "none" && (
                    <div className="field-row" style={{ marginTop: 4 }}>
                      <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                        <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 3000" /></div></div>
                      <div className="fg"><label className="field-label">Converted Amount ({settlementDirection === "usd_to_cdf" ? "CDF" : "USD"})</label>
                        <div className="cur-input" style={{ opacity: 0.75 }}>
                          <span className="pre">{settlementDirection === "usd_to_cdf" ? "FC" : "$"}</span>
                          <input className="num" value={settlementDirection === "usd_to_cdf" ? (convertedCdf ? fmt(convertedCdf) : "0") : (convertedUsd ? fmt(convertedUsd, 2) : "0")} readOnly disabled />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {settlementDirection === "usd_to_cdf" && convertedCdf > 0 && (
                <div className="notice" style={{ margin: "0 0 16px", background: "var(--good-soft)", borderColor: "var(--good)" }}>
                  <Icon name="info" className="ico" size={18} style={{ color: "var(--good)" }} />
                  <div>
                    Settling <b>{fmt(applied.cdf)} CDF</b> of the outstanding balance
                    {cdfVal > 0 ? ` (${fmt(cdfVal)} CDF + ${fmt(convertedCdf)} CDF converted from $${fmt(usdVal, 2)})` : ` (converted from $${fmt(usdVal, 2)} @ 1 USD = ${fmt(rateVal)} CDF)`}.
                  </div>
                </div>
              )}
              {settlementDirection === "cdf_to_usd" && convertedUsd > 0 && (
                <div className="notice" style={{ margin: "0 0 16px", background: "var(--good-soft)", borderColor: "var(--good)" }}>
                  <Icon name="info" className="ico" size={18} style={{ color: "var(--good)" }} />
                  <div>
                    Settling <b>${fmt(applied.usd, 2)}</b> of the outstanding balance
                    {usdVal > 0 ? ` ($${fmt(usdVal, 2)} + $${fmt(convertedUsd, 2)} converted from ${fmt(cdfVal)} CDF)` : ` (converted from ${fmt(cdfVal)} CDF @ 1 USD = ${fmt(rateVal)} CDF)`}.
                  </div>
                </div>
              )}

              {/* A payment greater than the outstanding balance is always allowed (see
                  createBranchPayment in app/actions.ts, matching Supplier Payment's own rule) —
                  the projected balance below can and should go negative to show that clearly,
                  never clamped/absolute-valued. */}
              {balance && (applied.cdf !== 0 || applied.usd !== 0) && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  {/* Original amount + its converted equivalent — same convertedCdf/convertedUsd
                      already computed above for the inline Converted Amount field near Exchange
                      Rate, never a second conversion formula. Only the currency actually being
                      settled/converted shows here (the other side, if any, is a plain same-
                      currency payment with nothing to convert). */}
                  {settlementDirection === "usd_to_cdf" && usdVal > 0 && convertedCdf > 0 && (
                    <>
                      <div className="review-line"><span className="rl">Amount Paid (USD)</span><span className="rv num">${fmt(usdVal, 2)}</span></div>
                      <div className="review-line"><span className="rl">Converted Amount (CDF)</span><span className="rv num">{fmt(convertedCdf)} CDF</span></div>
                    </>
                  )}
                  {settlementDirection === "cdf_to_usd" && cdfVal > 0 && convertedUsd > 0 && (
                    <>
                      <div className="review-line"><span className="rl">Amount Paid (CDF)</span><span className="rv num">{fmt(cdfVal)} CDF</span></div>
                      <div className="review-line"><span className="rl">Converted Amount (USD)</span><span className="rv num">${fmt(convertedUsd, 2)}</span></div>
                    </>
                  )}
                  {applied.cdf !== 0 && <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>}
                  {applied.usd !== 0 && <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>}
                </div>
              )}

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Pay Branch"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
