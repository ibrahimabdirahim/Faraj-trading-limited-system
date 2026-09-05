"use client";
import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDailyReport, getProductOptionsForDailyReport } from "@/app/actions";
import { fmt, fmtDateInput } from "@/lib/format";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string; manager: string };
// productName is always the source of truth, typed or picked — never required to match the
// Products table (see DailyReportReceiptLine's schema comment). productId is an optional link
// to a registered product, set only via ProductQuickEntry (search/select/quick-create); it never
// causes a StockReceipt or a StockMovement — this is a Daily Report record only.
type Receipt = { productId: string | null; productName: string; quantity: string; supplier: string };
type Expense = { description: string; amount: string; currency: string };

const STEP_LABELS = ["Setup", "Stock In", "Cash", "Expenses", "Review"];
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const today = () => fmtDateInput(new Date());

export default function ReportWizard({ branches, canCreateProduct = false }: { branches: Branch[]; canCreateProduct?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);

  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [date, setDate] = useState(today());
  const [note, setNote] = useState("");
  const [cashCdf, setCashCdf] = useState("");
  const [cashUsd, setCashUsd] = useState("");
  const [expenses, setExpenses] = useState<Expense[]>([{ description: "", amount: "", currency: "CDF" }]);

  // Free-text rows only — no product picker, no lookup, no product creation; see Receipt's own
  // comment above and DailyReportReceiptLine's schema comment.
  const [hasStock, setHasStock] = useState(false);
  const [receipts, setReceipts] = useState<Receipt[]>([{ productId: null, productName: "", quantity: "", supplier: "" }]);
  const [stockError, setStockError] = useState<string | null>(null);
  // Fetched lazily only while the wizard is open (see getProductOptionsForDailyReport) — this
  // component mounts once in the root layout, so it has no page-loaded products prop to start
  // from like the other three ProductQuickEntry locations do.
  const [productList, setProductList] = useState<ProductOption[]>([]);

  const reset = useCallback(() => {
    setStep(0); setBranchId(branches[0]?.id ?? ""); setDate(today());
    setNote(""); setCashCdf(""); setCashUsd(""); setExpenses([{ description: "", amount: "", currency: "CDF" }]);
    setHasStock(false); setReceipts([{ productId: null, productName: "", quantity: "", supplier: "" }]);
    setStockError(null);
  }, [branches]);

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

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getProductOptionsForDailyReport().then((rows) => { if (!cancelled) setProductList(rows); }).catch((err) => {
      if (cancelled || isNextRedirectError(err)) return;
      if (isStaleActionError(err)) { reloadForStaleAction(); return; }
      setProductList([]);
    });
    return () => { cancelled = true; };
  }, [open]);

  if (!open) return null;

  const branch = branches.find((b) => b.id === branchId);
  const expTotalCdf = expenses.filter((e) => e.currency === "CDF").reduce((a, e) => a + parseNum(e.amount), 0);
  const expTotalUsd = expenses.filter((e) => e.currency === "USD").reduce((a, e) => a + parseNum(e.amount), 0);

  // Preserves a leading "-" (unlike the shared parseNum above, which strips signs — fine for
  // cash/expense amounts, wrong here since a negative quantity must fail validation rather than
  // silently become positive).
  const parseQty = (s: string) => { const n = Number(s.replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : 0; };
  const validReceiptRows = receipts.filter((r) => r.productName.trim() && parseQty(r.quantity) > 0);

  // A row counts as "started" the moment either field has content — a fully blank trailing row
  // (the ever-present "type here to add another") is never an error, matching every other
  // line-item form in this app. No product lookup here at all — see Receipt's own comment.
  function validateStockRows(): string | null {
    if (!hasStock) return null;
    for (const r of receipts) {
      const hasName = r.productName.trim().length > 0;
      const hasQtyText = r.quantity.trim().length > 0;
      if (!hasName && !hasQtyText) continue;
      if (!hasName) return "Enter a product or description for every row.";
      const qty = parseQty(r.quantity);
      if (!hasQtyText || qty <= 0) return "Quantity must be greater than 0 for every product row.";
    }
    return null;
  }

  async function submit() {
    setSaving(true);
    try {
      const res = await createDailyReport({
        branchId, date, cashCdf: parseNum(cashCdf), cashUsd: parseNum(cashUsd), note,
        receipts: hasStock ? validReceiptRows.map((r) => ({ productId: r.productId || undefined, productName: r.productName.trim(), quantity: parseQty(r.quantity), supplier: r.supplier })) : [],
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
    if (step === 1) {
      const err = validateStockRows();
      if (err) { setStockError(err); return; }
      setStockError(null);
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
        {/* Pinned across every step (Setup → Stock In → Cash → Expenses → Review) so it's
            never ambiguous which branch this report belongs to. */}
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
              <label className="field-label">Did this branch receive products today?</label>
              <div className="choice-row">
                <div className={`choice ${hasStock ? "sel" : ""}`} onClick={() => { setHasStock(true); setStockError(null); }}><div className="big">Yes, stock came in</div><div className="sm">Record what arrived</div></div>
                <div className={`choice ${!hasStock ? "sel" : ""}`} onClick={() => { setHasStock(false); setStockError(null); }}><div className="big">No products</div><div className="sm">Skip to cash</div></div>
              </div>
              {hasStock && (
                <div style={{ marginTop: 8 }}>
                  <div className="rcpt-row rcpt-head">
                    <div>PRODUCT / DESCRIPTION</div><div>QTY</div><div>SUPPLIER</div><div />
                  </div>
                  {/* Bounded height + its own scroll, independent of the modal body, so 10+ rows
                      never push the Continue/Back footer out of view (see globals.css). */}
                  <div className="rcpt-rows-scroll">
                    {receipts.map((r, i) => (
                      <div className="rcpt-row" key={i}>
                        <ProductQuickEntry
                          products={productList}
                          value={{ productId: r.productId, productName: r.productName }}
                          onChange={(v) => { setReceipts((p) => p.map((x, j) => j === i ? { ...x, productId: v.productId, productName: v.productName } : x)); setStockError(null); }}
                          onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                          canCreateProduct={canCreateProduct}
                          placeholder="e.g. Bunga, Cement, Diesel…"
                        />
                        <input
                          className="field num" placeholder="0" inputMode="numeric" value={r.quantity}
                          onChange={(e) => { setReceipts((p) => p.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x)); setStockError(null); }}
                        />
                        <input
                          className="field" placeholder="Optional" value={r.supplier}
                          onChange={(e) => setReceipts((p) => p.map((x, j) => j === i ? { ...x, supplier: e.target.value } : x))}
                        />
                        <button className="rm-line" onClick={() => { setReceipts((p) => p.filter((_, j) => j !== i)); setStockError(null); }}><Icon name="x" size={15} /></button>
                      </div>
                    ))}
                  </div>
                  <button className="add-line" onClick={() => setReceipts((p) => [...p, { productId: null, productName: "", quantity: "", supplier: "" }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
                  {stockError && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 8 }}>{stockError}</p>}
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <label className="field-label">Cash collected today — both currencies</label>
              <div className="field-row">
                <div className="fg"><div style={{ fontSize: 11, fontWeight: 700, color: "var(--cdf)", marginBottom: 6, letterSpacing: ".04em" }}>CDF</div>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={cashCdf} onChange={(e) => setCashCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><div style={{ fontSize: 11, fontWeight: 700, color: "var(--usd)", marginBottom: 6, letterSpacing: ".04em" }}>USD</div>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={cashUsd} onChange={(e) => setCashUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Any cash discrepancy or comment…" />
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
            </>
          )}

          {step === 4 && (
            <>
              <div style={{ fontWeight: 640, fontSize: 15, marginBottom: 14 }}>Review — {date}</div>
              <div className="review-block">
                <div className="review-line"><span className="rl">Cash — CDF</span><span className="rv num">{fmt(parseNum(cashCdf))} FC</span></div>
                <div className="review-line"><span className="rl">Cash — USD</span><span className="rv num">${fmt(parseNum(cashUsd))}</span></div>
                <div className="review-line"><span className="rl">Expenses</span><span className="rv num">{fmt(expTotalCdf)} FC{expTotalUsd ? ` + $${fmt(expTotalUsd)}` : ""} · {expenses.filter((e) => e.description && e.amount).length} item(s)</span></div>
              </div>
              {hasStock && validReceiptRows.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <label className="field-label">Products received (manual)</label>
                  {validReceiptRows.map((r, i) => (
                    <div key={i} className="review-line">
                      <span className="rl">{r.productName.trim()}{r.supplier ? ` — ${r.supplier}` : ""}</span>
                      <span className="rv num">{parseQty(r.quantity)}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="review-total"><span>Net cash</span><span className="num">{fmt(parseNum(cashCdf) - expTotalCdf)} FC + ${fmt(parseNum(cashUsd) - expTotalUsd)}</span></div>
              <div className="notice" style={{ background: "var(--good-soft)", borderColor: "color-mix(in srgb,var(--good) 30%,transparent)", margin: 0 }}>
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
