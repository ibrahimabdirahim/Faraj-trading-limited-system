"use client";
import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import { toast } from "@/lib/toast";
import { createDailyReport, getPendingDispatchesForBranchDate, confirmBranchGoodsDispatchReceipt, getBranchGoodsBalanceForForm, type StockReceiptDispatchRow } from "@/app/actions";
import { fmt, todayInZone, branchDispatchNumber } from "@/lib/format";
import { computeBranchPaymentEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string; manager: string };
type Expense = { description: string; amount: string; currency: string };

const STEP_LABELS = ["Setup", "Stock Receipts", "Branch Payment", "Expenses", "Review"];
const METHODS = ["Cash", "Bank", "Mobile Money"];
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

export default function ReportWizard({ branches, tz }: { branches: Branch[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);

  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [date, setDate] = useState(todayInZone(tz));
  const [note, setNote] = useState("");
  const [expenses, setExpenses] = useState<Expense[]>([{ description: "", amount: "", currency: "CDF" }]);

  // Step 2 — Stock Receipts: the admin-dispatched products actually awaiting this branch's
  // confirmation, replacing the old free-text "did this branch receive products today?" entry
  // (see getPendingDispatchesForBranchDate's own comment). Confirmation is applied immediately on
  // click (not batched into the final submit), so it survives even if the manager abandons the
  // rest of the wizard and Admin sees it in real time on the original dispatch.
  const [pendingDispatches, setPendingDispatches] = useState<StockReceiptDispatchRow[]>([]);
  // Tracks which branch/date the CURRENT pendingDispatches actually corresponds to — "loading" is
  // simply "the key I'm showing doesn't match the key I want" (avoids a synchronous setState at
  // the top of the fetch effect below, which React's own lint rule flags as a cascading-render
  // risk; see react-hooks/set-state-in-effect).
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  // Step 3 — Branch Payment: the exact same fields/canonical math as the standalone Branch
  // Payment form (RecordBranchPaymentForm) — see createLinkedBranchPaymentForReport's own comment
  // (app/actions.ts) for why the submission still goes through that identical validation without
  // reusing createBranchPayment's own permission gate. Blank/zero amounts are a valid "no payment
  // today" — never forced.
  const [amountCdf, setAmountCdf] = useState("");
  const [amountUsd, setAmountUsd] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [method, setMethod] = useState("Cash");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [paymentNotes, setPaymentNotes] = useState("");
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null } | null>(null);

  const reset = useCallback(() => {
    setStep(0); setBranchId(branches[0]?.id ?? ""); setDate(todayInZone(tz));
    setNote(""); setExpenses([{ description: "", amount: "", currency: "CDF" }]);
    setPendingDispatches([]); setPendingKey(null); setConfirmingId(null);
    setAmountCdf(""); setAmountUsd(""); setExchangeRate(""); setMethod("Cash"); setReferenceNumber(""); setPaymentNotes("");
    setBalanceData(null); setPaymentError(null);
  }, [branches, tz]);

  useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ branchId?: string }>).detail;
      reset();
      if (d?.branchId) setBranchId(d.branchId);
      setOpen(true);
    };
    window.addEventListener("faraj:new-report", handler);
    return () => window.removeEventListener("faraj:new-report", handler);
  }, [reset]);

  // Refetched whenever the branch or date changes (not just on open) — both are the context this
  // query is scoped to (see getPendingDispatchesForBranchDate).
  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    const key = `${branchId}|${date}`;
    getPendingDispatchesForBranchDate(branchId, date)
      .then((rows) => { if (!cancelled) { setPendingDispatches(rows); setPendingKey(key); } })
      .catch((err) => {
        if (cancelled || isNextRedirectError(err)) return;
        if (isStaleActionError(err)) { reloadForStaleAction(); return; }
        setPendingDispatches([]); setPendingKey(key);
      });
    return () => { cancelled = true; };
  }, [open, branchId, date]);

  // Same convention as RecordBranchPaymentForm's own balance fetch — the live signed Outstanding
  // Balance from the exact same canonical function, prefilling the exchange rate once as a
  // convenience default only.
  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForForm(branchId)
      .then((b) => {
        if (cancelled) return;
        setBalanceData({ branchId, ...b });
        if (!exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, branchId]);

  if (!open) return null;

  const branch = branches.find((b) => b.id === branchId);
  const expTotalCdf = expenses.filter((e) => e.currency === "CDF").reduce((a, e) => a + parseNum(e.amount), 0);
  const expTotalUsd = expenses.filter((e) => e.currency === "USD").reduce((a, e) => a + parseNum(e.amount), 0);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);
  const hasPayment = cdfVal > 0 || usdVal > 0;
  const effect = balance && hasPayment ? computeBranchPaymentEffect(balance.balanceCdf, balance.balanceUsd, cdfVal, usdVal, rateVal || null) : null;

  const unconfirmedDispatches = pendingDispatches.filter((d) => !d.receivedAt);
  const confirmedDispatches = pendingDispatches.filter((d) => d.receivedAt);
  const dispatchesLoading = pendingKey !== `${branchId}|${date}`;

  function validatePayment(): string | null {
    if (!hasPayment) return null; // no payment today — a valid, unblocked path
    if (rateVal <= 0) return "Enter the exchange rate.";
    return null;
  }

  async function confirmDispatch(id: string) {
    setConfirmingId(id);
    try {
      const res = await confirmBranchGoodsDispatchReceipt([id]);
      if (res.ok) {
        const rows = await getPendingDispatchesForBranchDate(branchId, date);
        setPendingDispatches(rows);
      } else {
        toast("Could not confirm", res.error || "Please try again", "err");
      }
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) { reloadForStaleAction(); return; }
      toast("Could not confirm", "Something went wrong. Please try again.", "err");
    } finally {
      setConfirmingId(null);
    }
  }

  async function submit() {
    setSaving(true);
    try {
      const res = await createDailyReport({
        branchId, date, note,
        payment: hasPayment ? { amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal, method, referenceNumber, notes: paymentNotes } : undefined,
        expenses: expenses.filter((e) => e.description && e.amount).map((e) => ({ description: e.description, amount: parseNum(e.amount), currency: e.currency })),
      });
      if (res.ok) {
        setOpen(false);
        toast("Report submitted", `${branch?.name} · ${date} saved — dashboard updated`);
        router.refresh();
      } else {
        toast("Could not save", res.error || "Please try again", "err");
      }
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not save", "Something went wrong. Please try again.", "err");
    } finally {
      setSaving(false);
    }
  }

  function next() {
    if (step === 2) {
      const err = validatePayment();
      if (err) { setPaymentError(err); return; }
      setPaymentError(null);
    }
    if (step === 4) { submit(); return; }
    setStep((s) => Math.min(4, s + 1));
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="modal">
        <div className="modal-head">
          <Icon name="report" size={20} stroke={2} />
          <h3>New Daily Report</h3>
          <button className="close" onClick={() => setOpen(false)} aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        {/* Pinned across every step (Setup → Stock Receipts → Branch Payment → Expenses → Review)
            so it's never ambiguous which branch this report belongs to. */}
        <div className="branch-badge">📍 Branch: <b>{branch?.name ?? "—"}</b></div>
        <div className="steps">
          {STEP_LABELS.map((l, i) => (
            <div key={l} className={`step ${i === step ? "on" : ""} ${i < step ? "done" : ""}`}>
              <div className="step-num">{i < step ? <Icon name="check" size={13} stroke={3} /> : i + 1}</div>{l}
            </div>
          ))}
        </div>
        <div className="modal-body">
          {step === 0 && (
            <>
              <label className="field-label">Which branch is this report for?</label>
              {/* branches is already narrowed to this user's authorized branches server-side
                  (see app/(app)/layout.tsx) — a single-branch user gets it auto-selected and
                  locked rather than a redundant one-option dropdown. */}
              <select className="field" style={{ marginBottom: 16 }} value={branchId} disabled={branches.length <= 1} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.manager}</option>)}
              </select>
              <div className="fg" style={{ marginBottom: 16 }}><label className="field-label">Report date</label><input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              <div className="notice" style={{ margin: "4px 0 0" }}><Icon name="info" className="ico" size={18} />
                <div>You&apos;re transcribing today&apos;s report from <b>{branch?.manager}</b>. Employees don&apos;t log in — you enter it here.</div></div>
            </>
          )}

          {step === 1 && (
            <>
              <label className="field-label">Stock Receipts</label>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>Products dispatched to this branch — confirm what actually arrived.</div>
              {dispatchesLoading ? (
                <div className="notice"><Icon name="info" className="ico" size={18} /><div>Loading dispatches…</div></div>
              ) : pendingDispatches.length === 0 ? (
                <div className="notice"><Icon name="info" className="ico" size={18} />
                  <div>No products were dispatched to this branch for this date. There is nothing to confirm.</div></div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {[...unconfirmedDispatches, ...confirmedDispatches].map((d) => (
                    <div key={d.id} className="card" style={{ padding: 14 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                        <div>
                          <div style={{ fontWeight: 650, fontFamily: "var(--mono)" }}>{branchDispatchNumber(d.seq)}</div>
                          <div style={{ fontSize: 12, color: "var(--muted)" }}>{d.date}{d.warehouseName ? ` · From ${d.warehouseName}` : ""}</div>
                        </div>
                        {d.receivedAt ? (
                          <StatusBadge status="approved" tone="approved" label={`✓ Received${d.receivedByName ? ` by ${d.receivedByName}` : ""}`} />
                        ) : (
                          <StatusBadge status="pending" tone="pending" label="Pending" />
                        )}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: d.receivedAt ? 0 : 10 }}>
                        {d.lines.map((l) => (
                          <div key={l.id} className="review-line">
                            <span className="rl">{l.productName}</span>
                            <span className="rv num">{fmt(l.quantity)}{d.receivedAt ? " · ✓ Received" : ""}</span>
                          </div>
                        ))}
                      </div>
                      {!d.receivedAt && (
                        <button className="btn btn-primary" style={{ width: "100%" }} disabled={confirmingId === d.id} onClick={() => confirmDispatch(d.id)}>
                          {confirmingId === d.id ? "Confirming…" : "Confirm Received"}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <label className="field-label">Branch Payment</label>
              {balance && (
                <div className="notice" style={{ margin: "0 0 16px" }}>
                  <Icon name="info" className="ico" size={18} />
                  <div>Outstanding balance: <b>{fmt(balance.balanceCdf)} CDF</b> · <b>${fmt(balance.balanceUsd, 2)}</b></div>
                </div>
              )}
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT RECEIVED — enter CDF, USD, or both; leave blank if there was no payment today
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount Received (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => { setAmountCdf(e.target.value); setPaymentError(null); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Received (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => { setAmountUsd(e.target.value); setPaymentError(null); }} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); setPaymentError(null); }} placeholder="e.g. 2290" /></div></div>
                <div />
              </div>
              {balance && hasPayment && rateVal > 0 && effect && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">Balance After Payment (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(effect.afterCdf)}</span></div>
                  <div className="review-line"><span className="rl">Balance After Payment (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(effect.afterUsd, 2)}</span></div>
                </div>
              )}
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Reference number</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={paymentNotes} onChange={(e) => setPaymentNotes(e.target.value)} placeholder="Optional payment note…" />
              {paymentError && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{paymentError}</p>}
            </>
          )}

          {step === 3 && (
            <>
              <label className="field-label">Expenses today</label>
              {expenses.map((ex, i) => (
                <div className="exp-line" key={i}>
                  <input className="field" placeholder="Expense description" value={ex.description} onChange={(e) => setExpenses((p) => p.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} />
                  <div className="cur-input"><span className="pre">{ex.currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" placeholder="0" value={ex.amount} onChange={(e) => setExpenses((p) => p.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} /></div>
                  <select className="field" style={{ padding: 8 }} value={ex.currency} onChange={(e) => setExpenses((p) => p.map((x, j) => j === i ? { ...x, currency: e.target.value } : x))}><option>CDF</option><option>USD</option></select>
                  <button className="rm-line" onClick={() => setExpenses((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                </div>
              ))}
              <button className="add-line" onClick={() => setExpenses((p) => [...p, { description: "", amount: "", currency: "CDF" }])}><Icon name="plus" size={15} stroke={2.2} />Add another expense</button>
              <label className="field-label" style={{ marginTop: 16 }}>Notes</label>
              <textarea className="field" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Any comment about today's report…" />
            </>
          )}

          {step === 4 && (
            <>
              <div style={{ fontWeight: 640, fontSize: 15, marginBottom: 14 }}>Review — {date}</div>

              <label className="field-label">Stock Receipts</label>
              <div className="review-block" style={{ marginBottom: 14 }}>
                {pendingDispatches.length === 0 ? (
                  <div className="review-line"><span className="rl">No dispatches for this date</span></div>
                ) : pendingDispatches.map((d) => (
                  <div key={d.id} className="review-line">
                    <span className="rl">{branchDispatchNumber(d.seq)}</span>
                    <span className="rv">{d.receivedAt ? "✓ Received" : "Not yet confirmed"}</span>
                  </div>
                ))}
              </div>

              <label className="field-label">Branch Payment</label>
              <div className="review-block" style={{ marginBottom: 14 }}>
                {hasPayment ? (
                  <>
                    <div className="review-line"><span className="rl">CDF</span><span className="rv num">{fmt(cdfVal)}</span></div>
                    <div className="review-line"><span className="rl">USD</span><span className="rv num">${fmt(usdVal, 2)}</span></div>
                    <div className="review-line"><span className="rl">Rate</span><span className="rv num">{fmt(rateVal)}</span></div>
                    <div className="review-line"><span className="rl">Method</span><span className="rv">{method}</span></div>
                  </>
                ) : (
                  <div className="review-line"><span className="rl">No payment recorded today</span></div>
                )}
              </div>

              <label className="field-label">Expenses</label>
              <div className="review-block">
                <div className="review-line"><span className="rl">Total</span><span className="rv num">{fmt(expTotalCdf)} FC{expTotalUsd ? ` + $${fmt(expTotalUsd)}` : ""} · {expenses.filter((e) => e.description && e.amount).length} item(s)</span></div>
              </div>

              <div className="notice" style={{ background: "var(--good-soft)", borderColor: "color-mix(in srgb,var(--good) 30%,transparent)", margin: "14px 0 0" }}>
                <Icon name="checkCircle" className="ico" size={18} /><div>On submit this report is saved as <b>pending</b>. Approve it from Daily Reports to lock it.</div></div>
            </>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={() => setStep((s) => Math.max(0, s - 1))} style={{ visibility: step === 0 ? "hidden" : "visible" }}>Back</button>
          <div className="spacer" />
          <span style={{ fontSize: 12, color: "var(--muted)" }}>Step {step + 1} of 5</span>
          <button className="btn btn-primary" onClick={next} disabled={saving}>{step === 4 ? (saving ? "Saving…" : "Submit report") : "Continue"}</button>
        </div>
      </div>
    </div>
  );
}
