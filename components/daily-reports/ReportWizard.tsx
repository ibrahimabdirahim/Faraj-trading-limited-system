"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import FormWorkspace from "@/components/shared/FormWorkspace";
import { toast } from "@/lib/toast";
import { createDailyReport, getDailyReportDispatchFormContext, getBranchGoodsBalanceForForm, type StockReceiptDispatchRow } from "@/app/actions";
import { branchDispatchNumber } from "@/lib/format";
import DispatchReceiptConfirm from "./DispatchReceiptConfirm";
import { fmt, fmtDate, money, todayInZone, unitMoney } from "@/lib/format";
import RecordBranchDispatchForm, { type DispatchFormHandle, type DispatchSummary } from "@/components/branches/accounts/RecordBranchDispatchForm";
import { computeBranchPaymentEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { BRANCH_EXPENSE_CATEGORIES } from "@/lib/branchExpenses";

type Branch = { id: string; name: string; manager: string };
type Expense = { category: string; description: string; amount: string; currency: string };

type DispatchContext = Awaited<ReturnType<typeof getDailyReportDispatchFormContext>>;

const STEP_LABELS = ["Setup", "Stock In", "Branch Payment", "Expenses", "Review"];
// Header subtitle per step — presentation only (2026-09-24 design system).
const STEP_SUBTITLES = ["Choose the branch and report date", "Record the goods dispatched to this branch", "Record the payment received from the branch", "Reporting-only branch expenses for the day", "Check everything before submitting"];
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
  const [expenses, setExpenses] = useState<Expense[]>([{ category: "Other", description: "", amount: "", currency: "CDF" }]);

  // Step 2 — Stock In: the EXACT Goods Dispatched form from Branches → Goods Dispatched
  // (RecordBranchDispatchForm, embedded) — never a second form. Continue calls its own submit(),
  // which saves through the same createBranchGoodsDispatch/updateBranchGoodsDispatch, so exactly
  // one BranchGoodsDispatch exists per wizard session no matter how often Back/Continue is used.
  // The context (products, permissions, this user's existing draft for this branch + date) is
  // keyed by branch|date, so "loading" is simply "the key I have isn't the key I want".
  const dispatchFormRef = useRef<DispatchFormHandle>(null);
  const [dispatchCtx, setDispatchCtx] = useState<{ key: string; ctx: DispatchContext } | null>(null);
  const [dispatchSummary, setDispatchSummary] = useState<DispatchSummary | null>(null);
  const [advancing, setAdvancing] = useState(false);
  // Users without "branches:create" (Branch Managers) don't get the dispatch form — they confirm
  // receipt of what Head Office dispatched instead (see DispatchReceiptConfirm).
  const [receiptRows, setReceiptRows] = useState<StockReceiptDispatchRow[]>([]);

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
    setNote(""); setExpenses([{ category: "Other", description: "", amount: "", currency: "CDF" }]);
    setDispatchCtx(null); setDispatchSummary(null); setAdvancing(false); setReceiptRows([]);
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

  // Refetched whenever the branch or date changes — the embedded form is keyed on both, so a
  // changed Step 1 always gets a fresh form bound to the new branch/date.
  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    const key = `${branchId}|${date}`;
    getDailyReportDispatchFormContext(branchId, date)
      .then((ctx) => { if (!cancelled) { setDispatchCtx({ key, ctx }); setDispatchSummary(null); } })
      .catch((err) => {
        if (cancelled || isNextRedirectError(err)) return;
        if (isStaleActionError(err)) { reloadForStaleAction(); return; }
        setDispatchCtx({ key, ctx: { canDispatch: false } });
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

  const dispatchKey = `${branchId}|${date}`;
  const dispatchContext = dispatchCtx?.key === dispatchKey ? dispatchCtx.ctx : null;

  function validatePayment(): string | null {
    if (!hasPayment) return null; // no payment today — a valid, unblocked path
    if (rateVal <= 0) return "Enter the exchange rate.";
    return null;
  }

  async function submit() {
    setSaving(true);
    try {
      const res = await createDailyReport({
        branchId, date, note,
        payment: hasPayment ? { amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal, method, referenceNumber, notes: paymentNotes } : undefined,
        // Any line with an amount counts; description is optional (the server's
        // normalizeBranchExpenseLines defaults it to the category) — never dropped for being blank.
        expenses: expenses.filter((e) => parseNum(e.amount) > 0).map((e) => ({ category: e.category, description: e.description, amount: parseNum(e.amount), currency: e.currency })),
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

  async function next() {
    if (advancing) return;
    if (step === 1) {
      if (!dispatchContext) return; // still loading
      if (dispatchContext.canDispatch) {
        setAdvancing(true);
        const ok = await dispatchFormRef.current?.submit().finally(() => setAdvancing(false));
        if (!ok) return;
      }
    }
    if (step === 2) {
      const err = validatePayment();
      if (err) { setPaymentError(err); return; }
      setPaymentError(null);
    }
    if (step === 4) { submit(); return; }
    setStep((s) => Math.min(4, s + 1));
  }

  return (
    // Full-screen workspace (2026-09-24) — the ONE shared FormWorkspace, same for Admin and Branch
    // Manager. Every step's content, the branch badge, the stepper and the footer are unchanged;
    // only the shell around them moved from a centered card to the workspace.
    <FormWorkspace
      icon="report" title="New Daily Report" subtitle={STEP_SUBTITLES[step]} onClose={() => setOpen(false)}
      meta={<><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(date)}</b><span>{tz}</span></div></>}
      header={
        <>
          {/* Pinned across every step (Setup → Stock In → Branch Payment → Expenses → Review)
              so it's never ambiguous which branch this report belongs to. */}
          <div className="branch-badge">📍 Branch: <b>{branch?.name ?? "—"}</b></div>
          <div className="steps">
            {STEP_LABELS.map((l, i) => (
              <div key={l} className={`step ${i === step ? "on" : ""} ${i < step ? "done" : ""}`}>
                <div className="step-num">{i < step ? <Icon name="check" size={13} stroke={3} /> : i + 1}</div>{l}
              </div>
            ))}
          </div>
        </>
      }
      footer={
        <>
          <button className="btn" onClick={() => setStep((s) => Math.max(0, s - 1))} style={{ visibility: step === 0 ? "hidden" : "visible" }}>Back</button>
          <div className="spacer" />
          <span style={{ fontSize: 12, color: "var(--muted)" }}>Step {step + 1} of 5</span>
          <button className="btn btn-primary" onClick={next} disabled={saving || advancing || (step === 1 && !dispatchContext)}>{step === 4 ? (saving ? "Submitting…" : "Submit Daily Report") : advancing ? "Saving…" : "Continue"}</button>
        </>
      }
    >
          {step === 0 && (
            <>
              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="branch" size={18} /></span><div><h4>Branch &amp; Date</h4><p>Which branch is this report for, and for which business date</p></div></div>
                <div className="field-row">
                  <div className="fg"><label className="field-label">Which branch is this report for?</label>
                    {/* branches is already narrowed to this user's authorized branches server-side
                        (see app/(app)/layout.tsx) — a single-branch user gets it auto-selected and
                        locked rather than a redundant one-option dropdown. */}
                    <select className="field" value={branchId} disabled={branches.length <= 1} onChange={(e) => setBranchId(e.target.value)}>
                      {branches.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.manager}</option>)}
                    </select>
                  </div>
                  <div className="fg"><label className="field-label">Report date</label><input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
                </div>
              </section>
              <div className="notice" style={{ margin: "4px 0 0" }}><Icon name="info" className="ico" size={18} />
                <div>You&apos;re transcribing today&apos;s report from <b>{branch?.manager}</b>. Employees don&apos;t log in — you enter it here.</div></div>
            </>
          )}

          {/* Kept mounted (hidden off-step) so what was typed — and the dispatch already saved —
              survives Back/Continue instead of a fresh form creating a second dispatch. */}
          <div style={{ display: step === 1 ? "block" : "none" }}>
            {!dispatchContext ? (
              <div className="notice"><Icon name="info" className="ico" size={18} /><div>Loading…</div></div>
            ) : !dispatchContext.canDispatch ? (
              <DispatchReceiptConfirm key={dispatchKey} branchId={branchId} date={date} onChange={setReceiptRows} />
            ) : (
              <RecordBranchDispatchForm
                key={dispatchKey} ref={dispatchFormRef}
                branches={branches.map((b) => ({ id: b.id, name: b.name }))}
                products={dispatchContext.products} canCreateProduct={dispatchContext.canCreateProduct}
                dispatch={dispatchContext.existing} tz={tz}
                embedded={{ branchId, date, onSaved: setDispatchSummary }}
              />
            )}
          </div>

          {step === 2 && (
            <>
              {/* Same values as before (the canonical fold via getBranchGoodsBalanceForForm) — now the
                  design system's financial band instead of an inline notice. */}
              {balance && (
                <section className="ws-balance">
                  <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Outstanding Balance</h4><p>Current outstanding balance for this branch (before this payment)</p></div></div>
                  <div className="ws-tile"><span>CDF</span><b className="num">{fmt(balance.balanceCdf)}</b></div>
                  <div className="ws-tile"><span>USD</span><b className="num">${fmt(balance.balanceUsd, 2)}</b></div>
                </section>
              )}
              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="download" size={18} /></span><div><h4>Payment Details</h4><p>Enter the amount received — CDF, USD, or both; leave blank if there was no payment today</p></div></div>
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
              </section>
              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="edit" size={18} /></span><div><h4>Notes</h4><p>Add any notes about this payment (optional)</p></div></div>
                <textarea className="field" rows={3} value={paymentNotes} onChange={(e) => setPaymentNotes(e.target.value)} placeholder="Optional payment note…" />
              </section>
              {paymentError && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{paymentError}</p>}
            </>
          )}

          {step === 3 && (
            <>
              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Expenses today</h4><p>Category · Amount · Currency for each expense line</p></div></div>
              <div className="notice" style={{ marginBottom: 12 }}>
                <Icon name="info" className="ico" size={16} />
                <div>Reporting only — these amounts do not affect the branch balance or cash balance.</div>
              </div>
              {/* Category · Amount · Currency · remove (2026-09-23): the free-text description input
                  was removed from this row — the category IS the description (the server's
                  normalizeBranchExpenseLines already defaults a blank description to the category
                  name, unchanged). `description` stays in the line state as "" so the submitted
                  payload shape and the server contract are exactly as before. */}
              {expenses.map((ex, i) => (
                <div className="exp-line exp-line-nodesc" key={i}>
                  <select className="field" style={{ padding: 8 }} value={ex.category} onChange={(e) => setExpenses((p) => p.map((x, j) => j === i ? { ...x, category: e.target.value } : x))}>{BRANCH_EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select>
                  <div className="cur-input"><span className="pre">{ex.currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" placeholder="0" value={ex.amount} onChange={(e) => setExpenses((p) => p.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} /></div>
                  <select className="field" style={{ padding: 8 }} value={ex.currency} onChange={(e) => setExpenses((p) => p.map((x, j) => j === i ? { ...x, currency: e.target.value } : x))}><option>CDF</option><option>USD</option></select>
                  <button className="rm-line" onClick={() => setExpenses((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                </div>
              ))}
              <button className="add-line" onClick={() => setExpenses((p) => [...p, { category: "Other", description: "", amount: "", currency: "CDF" }])}><Icon name="plus" size={15} stroke={2.2} />Add another expense</button>
              </section>
              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="edit" size={18} /></span><div><h4>Notes</h4><p>Any comment about today&apos;s report (optional)</p></div></div>
                <textarea className="field" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Any comment about today's report…" />
              </section>
            </>
          )}

          {step === 4 && (
            <>
              {/* The Goods Dispatched transaction saved in Step 2 — its own data, not a second summary. */}
              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-info"><Icon name="truck" size={18} /></span><div><h4>Goods Dispatched</h4><p>Review — {date}</p></div></div>
              <div className="review-block">
                {dispatchContext && !dispatchContext.canDispatch ? (
                  receiptRows.length === 0
                    ? <div className="review-line"><span className="rl">No dispatches for this date</span></div>
                    : receiptRows.map((d) => (
                      <div key={d.id} className="review-line"><span className="rl">{branchDispatchNumber(d.seq)}</span><span className="rv">{d.receivedAt ? "✓ Received" : "Not yet confirmed"}</span></div>
                    ))
                ) : !dispatchSummary ? (
                  <div className="review-line"><span className="rl">No goods dispatched recorded</span></div>
                ) : (
                  <>
                    {dispatchSummary.lines.map((l, i) => (
                      <div key={i} className="review-line">
                        <span className="rl">{l.productName} · {fmt(l.quantity)} × {unitMoney(l.unitPrice, dispatchSummary.currency as "CDF" | "USD")}</span>
                        <span className="rv num">{money(l.total, dispatchSummary.currency as "CDF" | "USD")}</span>
                      </div>
                    ))}
                    <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Total Goods Dispatched</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(dispatchSummary.totalValue)} {dispatchSummary.currency}</span></div>
                    {dispatchSummary.balanceAfterCdf !== null && <div className="review-line"><span className="rl">New Outstanding Balance (CDF)</span><span className="rv num">{fmt(dispatchSummary.balanceAfterCdf)}</span></div>}
                    {dispatchSummary.balanceAfterUsd !== null && <div className="review-line"><span className="rl">New Outstanding Balance (USD)</span><span className="rv num">${fmt(dispatchSummary.balanceAfterUsd, 2)}</span></div>}
                    {dispatchSummary.notes && <div className="review-line"><span className="rl">Notes</span><span className="rv">{dispatchSummary.notes}</span></div>}
                    <div className="review-line"><span className="rl">Status</span><span className="rv">Saved as draft — submit it for approval under Branches → Goods Dispatched</span></div>
                  </>
                )}
              </div>
              </section>

              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="download" size={18} /></span><div><h4>Branch Payment</h4><p>As entered in Step 3</p></div></div>
              <div className="review-block">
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
              </section>

              <section className="ws-section">
              <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Branch Expenses</h4><p>Reporting only</p></div></div>
              <div className="review-block">
                {expenses.filter((e) => parseNum(e.amount) > 0).map((e, i) => (
                  <div className="review-line" key={i}><span className="rl">{e.category}{e.description ? ` — ${e.description}` : ""}</span><span className="rv num">{e.currency === "USD" ? "$" : ""}{fmt(parseNum(e.amount))}{e.currency === "CDF" ? " FC" : ""}</span></div>
                ))}
                <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 4 }}>
                  <span className="rl" style={{ fontWeight: 700 }}>Total Branch Expenses</span>
                  <span className="rv num" style={{ fontWeight: 700 }}>{fmt(expTotalCdf)} FC{expTotalUsd ? ` + $${fmt(expTotalUsd)}` : ""}</span>
                </div>
              </div>
              <div className="notice" style={{ margin: "10px 0 0" }}>
                <Icon name="info" className="ico" size={16} />
                <div>Reporting only — does not affect branch balance or cash balance.</div>
              </div>
              </section>

              <div className="notice" style={{ background: "var(--good-soft)", borderColor: "color-mix(in srgb,var(--good) 30%,transparent)", margin: "14px 0 0" }}>
                <Icon name="checkCircle" className="ico" size={18} /><div>On submit this report is saved as <b>pending</b>. Approve it from Daily Reports to lock it.</div></div>
            </>
          )}
    </FormWorkspace>
  );
}
