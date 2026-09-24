"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import FormWorkspace from "@/components/shared/FormWorkspace";
import { toast } from "@/lib/toast";
import { applyProfitAdjustments } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { fmt, money, todayInZone } from "@/lib/format";
import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";
import { MONTH_NAMES } from "@/lib/branchPerformanceReport";
import { PROFIT_ADJUSTMENT_TYPE_LABELS, signedAdjustmentAmount, type ProfitAdjustmentType } from "@/lib/profitAdjustmentMath";

type Branch = { id: string; name: string };
type ApplyTo = "all" | "selected";

function currentMonthYear(tz: string): { month: number; year: number } {
  const [y, m] = todayInZone(tz).split("-").map(Number);
  return { month: m, year: y };
}
// Positive magnitude only — the Adjustment Type decides the direction (a Deduction is stored
// negative by the server). A typed minus sign is deliberately ignored rather than silently
// flipping the type.
const parseAmount = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// One key per form OPENING, regenerated after a successful apply — the server stores it as the
// submission's batchId and derives each row's unique submitKey from it, so re-sending this same
// form (double-click, retry, refresh, second tab) can only replay, never duplicate.
export function newSubmitKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

// "Apply Profit Deduction / Addition" — the full-screen workspace form (components/shared/
// FormWorkspace) that creates management Profit Adjustments for one reporting month: the same
// amount for every branch (Apply To: All branches), or a different amount per branch (edit any
// line, or Selected branches). Two steps: the form, then a confirmation summary ("September 2026
// · All 9 branches · Deduction −10,000,000 CDF per branch · Total −90,000,000 CDF") before the
// one server call. Purely a management-reporting entry: it never creates a payment, expense,
// Daily Report or any ledger row — see applyProfitAdjustments in app/actions.ts.
export default function ProfitAdjustmentForm({ branches, tz, label = "Profit Adjustments", icon = "transfer", primary = false, initialType = "deduction", initialMonth, initialYear }: {
  branches: Branch[]; tz: string; label?: string; icon?: string; primary?: boolean; initialType?: ProfitAdjustmentType; initialMonth?: number; initialYear?: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"form" | "review">("form");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitKey, setSubmitKey] = useState(() => newSubmitKey());
  const defaults = useMemo(() => ({ ...currentMonthYear(tz), ...(initialMonth ? { month: initialMonth } : {}), ...(initialYear ? { year: initialYear } : {}) }), [tz, initialMonth, initialYear]);
  const [f, setF] = useState({ month: defaults.month, year: defaults.year, type: initialType as ProfitAdjustmentType, applyTo: "all" as ApplyTo, amount: "", currency: "CDF", reason: "" });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  // Per-branch overrides (only lines the user actually edited) and the selected set.
  const [lineAmounts, setLineAmounts] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set(branches.map((b) => b.id)));

  // The month's canonical Branch Performance rows — recorded profit + existing adjustments per
  // branch — fetched from the same permission-checked endpoint the page's table uses, purely
  // read-only context so a repeat adjustment is obvious before it's applied.
  const [perf, setPerf] = useState<Map<string, BranchMonthlyPerformanceRow>>(new Map());
  const [perfLoading, setPerfLoading] = useState(false);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      setPerfLoading(true);
      try {
        const res = await fetch(`/api/monthly-performance-data?month=${f.month}&year=${f.year}`);
        const body: { rows: BranchMonthlyPerformanceRow[] } | null = res.ok ? await res.json() : null;
        if (!cancelled) setPerf(new Map((body?.rows ?? []).map((r) => [r.branchId, r])));
      } finally {
        if (!cancelled) setPerfLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, f.month, f.year]);

  function reset() {
    setF({ month: defaults.month, year: defaults.year, type: initialType, applyTo: "all", amount: "", currency: "CDF", reason: "" });
    setLineAmounts({});
    setSelected(new Set(branches.map((b) => b.id)));
    setStep("form");
    setError(null);
    setSubmitKey(newSubmitKey());
  }
  function close() { setOpen(false); setStep("form"); setError(null); }

  const baseAmount = parseAmount(f.amount);
  const included = branches.filter((b) => f.applyTo === "all" || selected.has(b.id));
  const lineAmount = (id: string) => (lineAmounts[id] !== undefined ? parseAmount(lineAmounts[id]) : baseAmount);
  const lines = included.map((b) => ({ branchId: b.id, name: b.name, amount: lineAmount(b.id) }));
  const sameAmount = lines.length > 0 && lines.every((l) => l.amount === lines[0].amount);
  const signedTotal = lines.reduce((a, l) => a + signedAdjustmentAmount(f.type, l.amount), 0);
  const alreadyAdjusted = lines.filter((l) => (perf.get(l.branchId)?.adjustmentCount ?? 0) > 0);
  const cur = f.currency as "CDF" | "USD";
  const signed = (n: number) => `${n > 0 ? "+" : ""}${money(n, cur)}`;

  function addAllSameAmount() {
    setLineAmounts({});
    setSelected(new Set(branches.map((b) => b.id)));
    set("applyTo", "all");
  }
  function toggle(id: string) {
    setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  function review() {
    setError(null);
    if (lines.length === 0) { setError("Select at least one branch."); return; }
    if (lines.some((l) => l.amount <= 0)) { setError("Enter a positive amount for every included branch — the Adjustment Type decides the direction."); return; }
    if (!f.reason.trim()) { setError("Enter a reason for this adjustment."); return; }
    setStep("review");
  }

  async function apply() {
    setSaving(true);
    setError(null);
    try {
      const res = await applyProfitAdjustments({
        month: f.month, year: f.year, type: f.type, currency: f.currency, reason: f.reason, submitKey,
        lines: lines.map((l) => ({ branchId: l.branchId, amount: l.amount })),
      });
      if (res.ok) {
        toast(res.replayed ? "Adjustment already applied" : `${PROFIT_ADJUSTMENT_TYPE_LABELS[f.type]} applied`, `${MONTH_NAMES[f.month - 1]} ${f.year} — ${lines.length} branch${lines.length === 1 ? "" : "es"}, total ${signed(signedTotal)}`);
        setOpen(false);
        reset();
        router.refresh();
      } else setError(res.error ?? "Could not apply this adjustment.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const typeLabel = PROFIT_ADJUSTMENT_TYPE_LABELS[f.type];
  const years = Array.from({ length: 6 }, (_, i) => defaults.year - 4 + i);

  return (
    <>
      <button type="button" className={primary ? "btn btn-primary" : "btn"} onClick={() => { reset(); setOpen(true); }}>
        <Icon name={icon} className="ico" size={15} />{label}
      </button>
      {open && (
        <FormWorkspace
          icon="transfer"
          title={step === "review" ? `Confirm ${typeLabel}` : `Apply Profit ${typeLabel}`}
          subtitle="Management adjustment to recorded monthly branch profit — never a cash or ledger transaction"
          meta={<><Icon name="history" size={16} /><div><b>{MONTH_NAMES[f.month - 1]} {f.year}</b><span>{tz}</span></div></>}
          onClose={close}
          onBack={step === "review" ? () => setStep("form") : undefined}
          footer={step === "review" ? (
            <>
              <button type="button" className="btn" onClick={() => setStep("form")} disabled={saving}>Cancel</button>
              <div className="spacer" />
              <button type="button" className="btn btn-primary" onClick={apply} disabled={saving}><Icon name="check" className="ico" size={15} />{saving ? "Applying…" : "Confirm & Apply"}</button>
            </>
          ) : (
            <>
              <button type="button" className="btn" onClick={close}>Cancel</button>
              <div className="spacer" />
              <span className="t-sub">{lines.length} branch{lines.length === 1 ? "" : "es"} · total {signed(signedTotal)}</span>
              <button type="button" className="btn btn-primary" onClick={review}><Icon name="check" className="ico" size={15} />Apply {typeLabel === "Deduction" ? "Deduction" : "Adjustments"}</button>
            </>
          )}
        >
          {error && <div className="notice" style={{ marginBottom: 14 }}><Icon name="alert" className="ico" size={18} /><div>{error}</div></div>}

          {step === "form" ? (
            <>
              <section className="ws-section">
                <div className="ws-section-head">
                  <span className="ws-section-ico tone-info"><Icon name="history" size={20} /></span>
                  <div><h4>Reporting Month & Type</h4><p>The adjustment belongs to the month you choose here, whatever today&apos;s date is.</p></div>
                </div>
                <div className="field-row">
                  <div className="fg"><label className="field-label">Month</label>
                    <select className="field" value={f.month} onChange={(e) => set("month", Number(e.target.value))}>
                      {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                    </select>
                  </div>
                  <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Year</label>
                    <select className="field" value={f.year} onChange={(e) => set("year", Number(e.target.value))}>
                      {years.map((y) => <option key={y} value={y}>{y}</option>)}
                    </select>
                  </div>
                  <div className="fg"><label className="field-label">Adjustment Type</label>
                    <select className="field" value={f.type} onChange={(e) => set("type", e.target.value as ProfitAdjustmentType)}>
                      <option value="deduction">Deduction — reduces reported profit</option>
                      <option value="addition">Addition — increases reported profit</option>
                    </select>
                  </div>
                </div>
              </section>

              <section className="ws-section">
                <div className="ws-section-head">
                  <span className="ws-section-ico tone-good"><Icon name="coins" size={20} /></span>
                  <div><h4>Amount</h4><p>Enter the amount per branch. A Deduction is stored as a negative adjustment; an Addition as positive.</p></div>
                </div>
                <div className="field-row">
                  <div className="fg"><label className="field-label">Apply To</label>
                    <select className="field" value={f.applyTo} onChange={(e) => set("applyTo", e.target.value as ApplyTo)}>
                      <option value="all">All branches ({branches.length})</option>
                      <option value="selected">Selected branches</option>
                    </select>
                  </div>
                  <div className="fg"><label className="field-label">Amount (per branch)</label>
                    <input className="field num" inputMode="decimal" value={f.amount} onChange={(e) => set("amount", e.target.value)} placeholder="10,000,000" />
                  </div>
                  <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Currency</label>
                    <select className="field" value={f.currency} onChange={(e) => set("currency", e.target.value)}><option value="CDF">CDF</option><option value="USD">USD</option></select>
                  </div>
                </div>
                <label className="field-label">Reason</label>
                <input className="field" value={f.reason} maxLength={300} onChange={(e) => set("reason", e.target.value)} placeholder="Monthly Head Office Allocation" />
              </section>

              <section className="ws-section">
                <div className="ws-section-head">
                  <span className="ws-section-ico tone-warn"><Icon name="branch" size={20} /></span>
                  <div><h4>Branches</h4><p>Adjust any branch individually before applying. Recorded profit and existing adjustments for {MONTH_NAMES[f.month - 1]} {f.year} are shown for context only.</p></div>
                  <button type="button" className="btn" style={{ marginLeft: "auto" }} onClick={addAllSameAmount}><Icon name="plus" className="ico" size={14} />Add All Branches (Same Amount)</button>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead><tr>
                      {f.applyTo === "selected" && <th style={{ width: 36 }}></th>}
                      <th>Branch</th><th className="num">Recorded Profit/Loss</th><th className="num">Existing Adjustments</th><th className="num" style={{ width: 200 }}>Amount ({f.currency})</th><th className="num">Adjustment</th>
                    </tr></thead>
                    <tbody>
                      {branches.map((b) => {
                        const p = perf.get(b.id);
                        const isIn = f.applyTo === "all" || selected.has(b.id);
                        const amt = lineAmount(b.id);
                        return (
                          <tr key={b.id} style={{ opacity: isIn ? 1 : 0.5 }}>
                            {f.applyTo === "selected" && <td><input type="checkbox" checked={selected.has(b.id)} onChange={() => toggle(b.id)} aria-label={`Include ${b.name}`} /></td>}
                            <td className="t-name">{b.name}</td>
                            <td className="num">{perfLoading ? "…" : p?.monthlyProfit ? <span style={{ color: p.monthlyProfit.amount < 0 ? "var(--crit)" : undefined }}>{money(p.monthlyProfit.amount, p.monthlyProfit.currency as "CDF" | "USD")}</span> : <span className="t-sub">Not submitted</span>}</td>
                            <td className="num">{perfLoading ? "…" : p && p.adjustmentCount > 0 ? <span style={{ color: "var(--warn)" }}>{p.adjustmentCount} · {fmt(p.adjustmentCdf)} CDF · ${fmt(p.adjustmentUsd)}</span> : <span className="t-sub">None</span>}</td>
                            <td className="num">
                              <input className="field num" inputMode="decimal" disabled={!isIn} value={lineAmounts[b.id] ?? (baseAmount ? String(baseAmount) : "")} placeholder={f.amount || "0"}
                                onChange={(e) => setLineAmounts((m) => ({ ...m, [b.id]: e.target.value }))} aria-label={`${b.name} amount`} />
                            </td>
                            <td className="num" style={{ color: isIn && amt > 0 ? (f.type === "deduction" ? "var(--crit)" : "var(--good)") : "var(--muted)" }}>
                              {isIn && amt > 0 ? signed(signedAdjustmentAmount(f.type, amt)) : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="report-totals-row"><tr>
                      {f.applyTo === "selected" && <td></td>}
                      <td>TOTAL — {lines.length} branch{lines.length === 1 ? "" : "es"}</td><td></td><td></td><td></td>
                      <td className="num" style={{ color: signedTotal < 0 ? "var(--crit)" : undefined }}>{signed(signedTotal)}</td>
                    </tr></tfoot>
                  </table>
                </div>
              </section>
            </>
          ) : (
            <>
              <section className="ws-section">
                <div className="ws-section-head">
                  <span className="ws-section-ico tone-info"><Icon name="checkCircle" size={20} /></span>
                  <div><h4>Confirmation Summary</h4><p>Review before applying. Recorded profits are never changed — only the management Adjusted Profit and Balance After.</p></div>
                </div>
                <div className="review-block">
                  <div className="review-line"><span className="rl">Month</span><span className="rv">{MONTH_NAMES[f.month - 1]} {f.year}</span></div>
                  <div className="review-line"><span className="rl">Type</span><span className="rv">{typeLabel}</span></div>
                  <div className="review-line"><span className="rl">Branches</span><span className="rv">{f.applyTo === "all" ? `All ${lines.length} branches` : `${lines.length} of ${branches.length} branches`}</span></div>
                  <div className="review-line"><span className="rl">{typeLabel} per branch</span><span className="rv" style={{ color: f.type === "deduction" ? "var(--crit)" : "var(--good)" }}>{sameAmount ? signed(signedAdjustmentAmount(f.type, lines[0]?.amount ?? 0)) : "Varies per branch (see list)"}</span></div>
                  <div className="review-line"><span className="rl">Total adjustment</span><span className="rv" style={{ color: signedTotal < 0 ? "var(--crit)" : "var(--good)" }}>{signed(signedTotal)}</span></div>
                  <div className="review-line"><span className="rl">Reason</span><span className="rv">{f.reason.trim()}</span></div>
                </div>
                {alreadyAdjusted.length > 0 && (
                  <div className="notice" style={{ marginTop: 12 }}><Icon name="alert" className="ico" size={18} />
                    <div>{alreadyAdjusted.length} branch{alreadyAdjusted.length === 1 ? " already has" : "es already have"} an adjustment for {MONTH_NAMES[f.month - 1]} {f.year} ({alreadyAdjusted.map((l) => l.name).join(", ")}). This will be applied as an <b>additional</b> adjustment, not a replacement.</div>
                  </div>
                )}
              </section>
              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="branch" size={20} /></span><div><h4>Per-branch effect</h4><p>Recorded → Adjustment → Adjusted, for {MONTH_NAMES[f.month - 1]} {f.year}.</p></div></div>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Branch</th><th className="num">Recorded Profit/Loss</th><th className="num">This adjustment</th><th className="num">Adjusted Profit/Loss (after this)</th></tr></thead>
                    <tbody>
                      {lines.map((l) => {
                        const p = perf.get(l.branchId);
                        const a = signedAdjustmentAmount(f.type, l.amount);
                        // Recorded + already-existing adjustments (from the canonical row) + this one,
                        // in this form's currency — the same arithmetic the table will show once applied.
                        const existingAdjusted = p ? (cur === "USD" ? p.adjustedProfitUsd : p.adjustedProfitCdf) : 0;
                        const recordedInCur = p?.monthlyProfit && p.monthlyProfit.currency === cur ? p.monthlyProfit.amount : null;
                        const after = existingAdjusted + a;
                        return (
                          <tr key={l.branchId}>
                            <td className="t-name">{l.name}</td>
                            <td className="num">{recordedInCur === null ? <span className="t-sub">{p?.monthlyProfit ? money(p.monthlyProfit.amount, p.monthlyProfit.currency as "CDF" | "USD") : "Not submitted"}</span> : <span style={{ color: recordedInCur < 0 ? "var(--crit)" : undefined }}>{money(recordedInCur, cur)}</span>}</td>
                            <td className="num" style={{ color: a < 0 ? "var(--crit)" : "var(--good)" }}>{signed(a)}</td>
                            <td className="num" style={{ color: after < 0 ? "var(--crit)" : undefined }}><b>{money(after, cur)}</b></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </FormWorkspace>
      )}
    </>
  );
}
