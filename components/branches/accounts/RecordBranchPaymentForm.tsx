"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchPayment, updateBranchPayment, getBranchGoodsBalanceForForm } from "@/app/actions";
import { fmt, fmtDateInput } from "@/lib/format";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type Payment = {
  id: string; version: number; branchId: string; date: string; amountCdf: number; amountUsd: number;
  exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string;
  flowDirection?: string;
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank", "Mobile Money"];

// A branch paying back what it owes for dispatched goods — a credit, so it SUBTRACTS from the
// outstanding balance (positive = owed, see foldBranchGoodsBalance in lib/metrics.ts and
// app/actions.ts's approveBranchPayment). Shows the live balance the moment a branch is picked,
// from the exact same canonical function the rest of Branch Accounts uses.
//
// 2026-09-06 redesign: Amount Paid CDF and Amount Paid USD are BOTH always-visible, always-real
// portions of the SAME single payment (never a currency toggle, never one representing the
// other) — the Rate is always required, and each amount ALSO cross-converts into the other
// currency, with the two currencies' effects summed. This is the "both" settlement direction —
// see applyCurrencySettlementDirection's own comment for the shared formula this form's live
// preview and the server both call, so they can never disagree. Mirrors PaySupplierForm exactly
// (§16 — no different logic between Branch and Supplier Payment).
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
  const [exchangeRate, setExchangeRate] = useState(payment?.exchangeRate ? String(payment.exchangeRate) : "");
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  // Which way the cash moved (2026-09-14 fix) — a FIXED fact recorded on this payment, never
  // inferred from the current balance. "branch_to_us" (default — the only case that ever existed
  // before this field) is the branch paying the company back for dispatched goods; "us_to_branch"
  // is the reverse real event (the company paying the branch back, e.g. paying down a credit the
  // branch had built up). See BranchPayment.flowDirection's own schema comment for why this must
  // be an explicit choice rather than inferred from the running balance's current sign.
  const [flowDirection, setFlowDirection] = useState<"branch_to_us" | "us_to_branch">(payment?.flowDirection === "us_to_branch" ? "us_to_branch" : "branch_to_us");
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

  // Both amounts are real portions of the SAME payment, each also converting into the other
  // currency via the shared rate — see applyCurrencySettlementDirection's "both" comment. Degrades
  // correctly to a single-currency dual effect when either amount is 0.
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, "both", rateVal || null);
  // branch_to_us ADDS (moves a negative "branch owes us" balance back toward/through zero) —
  // unchanged from before this field existed. us_to_branch SUBTRACTS instead, same direction as a
  // Goods Dispatch — see foldBranchGoodsBalance in lib/metrics.ts, the exact same sign this
  // preview must never disagree with. The current outstanding balance is informational only; a
  // payment is never capped by it, so overshooting simply produces a balance with the opposite sign.
  const flowSign = flowDirection === "us_to_branch" ? -1 : 1;
  // ALWAYS the real signed figure (2026-09-14 final correction) — negative = branch owes us,
  // positive = we owe branch, zero = settled, exactly matching foldBranchGoodsBalance
  // (lib/metrics.ts) and the Branch Statement report. A prior version of this preview dropped the
  // sign here when the balance crossed from positive to negative — reverted: the sign itself is
  // the ONE thing that tells the person recording this payment which direction the branch's
  // account now sits, and must never be softened or hidden, on this preview or anywhere else.
  const afterCdf = balance ? balance.balanceCdf + flowSign * applied.cdf : null;
  const afterUsd = balance ? balance.balanceUsd + flowSign * applied.usd : null;

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(today()); setAmountCdf(""); setAmountUsd(""); setExchangeRate("");
    setMethod("Cash"); setReferenceNumber(""); setNotes(""); setFlowDirection("branch_to_us");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    setSaving(true);
    try {
      const input = { branchId, date, amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal, method, referenceNumber, notes, flowDirection };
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

              {/* Explicit direction (2026-09-14 fix) — a fixed fact on this payment, never
                  inferred from whatever the balance happens to be. Default matches the only case
                  that ever existed before this field. */}
              <div style={{ display: "flex", gap: 16, marginBottom: 12 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                  <input type="radio" name="branch-payment-direction" checked={flowDirection === "branch_to_us"} onChange={() => setFlowDirection("branch_to_us")} />
                  Branch paying us
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                  <input type="radio" name="branch-payment-direction" checked={flowDirection === "us_to_branch"} onChange={() => setFlowDirection("us_to_branch")} />
                  We&apos;re paying branch back
                </label>
              </div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                {flowDirection === "us_to_branch" ? "AMOUNT PAID TO BRANCH — enter CDF, USD, or both in the same payment" : "AMOUNT PAID — enter CDF, USD, or both in the same payment"}
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount Paid (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Paid (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2290" /></div></div>
                <div />
              </div>

              {/* Both currencies' effects are shown live, always — never hidden, never combined
                  into a single blended number (see §12/§13). A payment greater than the
                  outstanding balance is always allowed (matches Supplier Payment's own rule) —
                  the projected balance can and should go negative to show that clearly. */}
              {balance && (cdfVal > 0 || usdVal > 0) && rateVal > 0 && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                  <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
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
