"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchPayment, updateBranchPayment, getBranchGoodsBalanceForForm } from "@/app/actions";
import { fmt } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type Payment = {
  id: string; branchId: string; date: string; amountCdf: number; amountUsd: number;
  method: string; referenceNumber: string; notes: string;
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank", "Mobile Money"];

// A branch paying back what it owes for dispatched goods — a credit, so it ADDS to the
// outstanding balance (negative = owed, see foldBranchGoodsBalance in lib/metrics.ts and
// app/actions.ts's approveBranchPayment). Shows the live balance the moment a branch is picked,
// from the exact same canonical function the rest of Branch Accounts uses.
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
  const [method, setMethod] = useState(payment?.method ?? "Cash");
  const [referenceNumber, setReferenceNumber] = useState(payment?.referenceNumber ?? "");
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number } | null>(null);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForForm(branchId)
      .then((b) => { if (!cancelled) setBalanceData({ branchId, ...b }); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;
  const cdfVal = parseNum(amountCdf);
  const usdVal = parseNum(amountUsd);
  // Payment is a credit to the branch — see foldBranchGoodsBalance in lib/metrics.ts. "Exceeds"
  // mirrors checkNotOverpayingBranch in app/actions.ts: paying more than what's owed would push
  // the balance past zero into credit.
  const afterCdf = balance ? balance.balanceCdf + cdfVal : null;
  const afterUsd = balance ? balance.balanceUsd + usdVal : null;
  const exceedsCdf = balance !== null && cdfVal > 0 && balance.balanceCdf + cdfVal > 0;
  const exceedsUsd = balance !== null && usdVal > 0 && balance.balanceUsd + usdVal > 0;

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(today()); setAmountCdf(""); setAmountUsd(""); setMethod("Cash"); setReferenceNumber(""); setNotes("");
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    setSaving(true);
    try {
      const input = { branchId, date, amountCdf: cdfVal, amountUsd: usdVal, method, referenceNumber, notes };
      const res = editing ? await updateBranchPayment({ id: payment.id, ...input }) : await createBranchPayment(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Payment updated" : "Payment recorded", "Approve it to reduce the outstanding balance");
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
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Payment" : "Branch Payment"}</h3>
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

              <div style={{ marginTop: 4, marginBottom: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>CURRENT OUTSTANDING BALANCE</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>CDF</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>{balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}</div>
                  </div>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>USD</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>{balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}</div>
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>PAYMENT AMOUNT</div>
              <div className="field-row" style={{ marginBottom: 4 }}>
                <div className="fg"><label className="field-label">Amount Paid (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Paid (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>

              {balance && (cdfVal > 0 || usdVal > 0) && (
                <div className="review-block" style={{ marginTop: 10 }}>
                  {cdfVal > 0 && <div className="review-line"><span className="rl">New Outstanding (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>}
                  {usdVal > 0 && <div className="review-line"><span className="rl">New Outstanding (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>}
                </div>
              )}
              {(exceedsCdf || exceedsUsd) && (
                <div className="notice" style={{ borderColor: "var(--crit)", marginTop: 8 }}>
                  <Icon name="alert" className="ico" size={18} style={{ color: "var(--crit)" }} />
                  <div>Payment exceeds the current branch outstanding balance.</div>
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
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
