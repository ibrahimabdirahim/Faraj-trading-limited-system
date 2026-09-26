"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCompanyExpense, updateCompanyExpense, getCompanyExpenseDetailAction, getBranchGoodsBalanceForExpenseForm } from "@/app/actions";
import { EXPENSE_NOTES_MAX } from "@/lib/expenseLimits";
import AddExpenseCategoryDialog from "./AddExpenseCategoryDialog";
import { resizeToDataUrl } from "@/lib/image";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { fmt, fmtDate, todayInZone } from "@/lib/format";
import { computeBranchExpenseEffect, convertOneWay } from "@/lib/currencySettlementMath";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const PAYMENT_METHODS = ["Cash", "Bank", "Mobile Money"];
// The Category select's last option — never a real category id, so choosing it can only open the Add Category dialog.
const ADD_CATEGORY = "__add_category__";
// A function of `tz`, not a module-level constant — "today" must be resolved in the COMPANY
// timezone (see lib/format.ts's todayInZone), which this module has no way to know until the
// component itself receives it as a prop (2026-09-16 "Trace One Wrong Date Against Audit Log").
const emptyForm = (tz: string) => ({ date: todayInZone(tz), categoryId: "", branchId: "", currency: "CDF", amount: "", exchangeRate: "", paymentMethod: "Cash", receiptImage: "", notes: "" });
type ExpenseFormState = ReturnType<typeof emptyForm>;

// Searchable branch picker (2026-09-27 "Expense Settlement" redesign) — a plain text input that
// filters the caller's AUTHORIZED branches (the list is already narrowed server-side, see
// app/(app)/finance/expenses/page.tsx) with a keyboard-navigable list underneath. The selected
// value is always a branch ID from that list — free text never submits, so the transaction can
// never be filed against a branch the user did not actually pick.
function BranchCombobox({ branches, value, onChange, disabled }: { branches: Branch[]; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const listId = useId();
  const selected = branches.find((b) => b.id === value) ?? null;
  // What the user has typed since the last pick (null = nothing: show the selected branch's name).
  // Derived, not synced in an effect, so an externally-set value (edit mode loading the branch
  // later) is reflected immediately.
  const [typed, setTyped] = useState<string | null>(null);
  const query = typed ?? selected?.name ?? "";
  const setQuery = (v: string | null) => setTyped(v);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const matches = q && q !== selected?.name.toLowerCase() ? branches.filter((b) => b.name.toLowerCase().includes(q)) : branches;

  function pick(b: Branch) { onChange(b.id); setQuery(null); setOpen(false); }
  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(matches.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Enter") { if (open && matches[active]) { e.preventDefault(); pick(matches[active]); } }
    else if (e.key === "Escape") { setOpen(false); setQuery(null); }
  }
  return (
    <div ref={wrapRef} style={{ position: "relative" }} onBlur={(e) => { if (!wrapRef.current?.contains(e.relatedTarget as Node)) { setOpen(false); setQuery(null); } }}>
      <div className="cur-input">
        <span className="pre"><Icon name="search" size={14} /></span>
        <input
          role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-label="Branch"
          placeholder={branches.length ? "Search branch…" : "No branches available"} disabled={disabled || branches.length === 0}
          value={query} onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); if (value) onChange(""); }}
          onFocus={() => setOpen(true)} onKeyDown={onKey}
        />
      </div>
      {open && matches.length > 0 && (
        <ul id={listId} role="listbox" className="card" style={{ position: "absolute", zIndex: 5, left: 0, right: 0, marginTop: 4, maxHeight: 220, overflowY: "auto", padding: 4, listStyle: "none" }}>
          {matches.map((b, i) => (
            <li key={b.id} role="option" aria-selected={b.id === value} tabIndex={-1}
              onMouseDown={(e) => { e.preventDefault(); pick(b); }} onMouseEnter={() => setActive(i)}
              style={{ padding: "8px 10px", borderRadius: 8, cursor: "pointer", fontSize: 13.5, background: i === active ? "var(--surface-2)" : undefined, fontWeight: b.id === value ? 700 : 500 }}>
              {b.name}
            </li>
          ))}
        </ul>
      )}
      {open && matches.length === 0 && <div className="card" style={{ position: "absolute", zIndex: 5, left: 0, right: 0, marginTop: 4, padding: "8px 10px", fontSize: 12.5, color: "var(--muted)" }}>No branch matches &ldquo;{query}&rdquo;.</div>}
    </div>
  );
}

// Expense form — redesigned 2026-09-27 ("Expense Settlement"), simplified the same day to BRANCH
// EXPENSES ONLY: no Description, no Vendor and no Expense Scope (Head Office) any more. Sections:
// Expense Information (date, category, searchable branch) → Current Outstanding Balance (live, from
// the ONE canonical reader) → Amount (one amount in one currency + the exchange rate that gives its
// equivalent in the other) → Payment (method, receipt) → Settlement Summary (the branch-balance
// impact and projected balance, an estimate until approved) → Notes.
//
// An approved expense INCREASES the selected branch's outstanding balance by its amount (and the
// equivalent in the other currency at the entered rate) — the same direction as Give Cash — through
// foldBranchGoodsBalance's `expenses` term. The projected balance here calls the SAME
// computeBranchExpenseEffect the server's detail context uses, so the preview can never disagree
// with what approval actually does; the server re-validates every figure and never trusts it. A branch
// expense has NO cash effect: it is not deducted from Available Cash and never appears in Cash Flow.
// Expenses saved before this simplification (Head Office ones, or with a typed
// description/vendor) are untouched and still listed; editing one here asks for a branch.
export default function NewExpenseForm({
  categories, branches, expenseId, trigger, open: controlledOpen, onOpenChange, tz,
}: {
  categories: Category[]; branches: Branch[]; expenseId?: string; trigger?: React.ReactNode; tz: string;
  // Optional controlled-open mode (2026-09-09) — for a caller whose own trigger element lives
  // inside something that unmounts as part of the SAME click that's supposed to open this modal
  // (e.g. ExpenseRowActions' "More" dropdown, which closes itself via router-state the instant an
  // item inside it is clicked). Rendering this form's trigger there meant its own `open` state —
  // local to THIS component — was discarded before it ever committed, since the dropdown's own
  // conditional render removed this component from the tree in the very same batch: the click
  // handler ran, but the component holding the result was already gone. Passing `open`/
  // `onOpenChange` instead lets the PARENT (which never unmounts) hold the boolean, exactly like
  // ExpenseRowActions' own showReject/showCancel/showDelete already do for its other modals — the
  // uncontrolled/trigger-click path below is untouched and still exactly how the page's own
  // "+ New Expense" button works.
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const editing = !!expenseId;
  const isControlled = controlledOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (v: boolean) => { if (isControlled) onOpenChange?.(v); else setInternalOpen(v); };
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<ExpenseFormState>(() => emptyForm(tz));
  const [version, setVersion] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const set = (k: keyof ExpenseFormState, v: string) => setF((p) => ({ ...p, [k]: v }));
  const loading = editing && open && !loaded && !loadError;
  // Keyed by the branchId it was fetched for, so a stale response can never be shown for a
  // different branch than the one now selected (the derived `balance` below discards it).
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null } | null>(null);
  const [balanceError, setBalanceError] = useState<{ branchId: string; message: string } | null>(null);
  // Own copy of the category list, seeded from the `categories` prop, so a category created from the
  // "+ Add Category" dialog is selectable immediately — with every other field left exactly as typed
  // — without a page refetch (same idiom as SupplierSelect's own inline "add new").
  const [categoryList, setCategoryList] = useState<Category[]>(categories);
  const [addingCategory, setAddingCategory] = useState(false);

  // Resets to a blank slate every time the modal opens (both trigger-click and controlled-prop
  // paths) — runs before the load effect below within the same commit (declaration order), so an
  // edit's fresh load() never has a stale previous edit's values to flash before overwriting them.
  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || !expenseId) return;
    let cancelled = false;
    async function load() {
      setLoadError(null);
      try {
        const d = await getCompanyExpenseDetailAction(expenseId!);
        if (cancelled || !d) return;
        setF({
          date: d.date, categoryId: d.categoryId,
          branchId: d.branchId ?? "",
          currency: d.currency, amount: String(d.amount), exchangeRate: d.exchangeRate ? String(d.exchangeRate) : "",
          paymentMethod: d.paymentMethod, receiptImage: d.receiptImage ?? "", notes: d.notes,
        });
        setVersion(d.version);
        setLoaded(true);
      } catch (err) {
        if (isNextRedirectError(err)) throw err;
        if (isStaleActionError(err)) return reloadForStaleAction();
        if (!cancelled) setLoadError("Could not load this expense.");
      }
    }
    load();
    return () => { cancelled = true; };
  }, [open, expenseId]);

  // The selected branch's live outstanding balance — refetched whenever the branch changes, from
  // the same canonical reader every Branch Accounts screen uses. Informational only: the server
  // re-reads the authoritative balance when the expense is approved.
  useEffect(() => {
    if (!open || !f.branchId) return;
    let cancelled = false;
    const branchId = f.branchId;
    getBranchGoodsBalanceForExpenseForm(branchId)
      .then((b) => {
        if (cancelled) return;
        if (!b.ok) { setBalanceError({ branchId, message: b.error }); return; }
        setBalanceData({ branchId, balanceCdf: b.balanceCdf, balanceUsd: b.balanceUsd, currentRate: b.currentRate });
        // Prefill only — a convenience default from the company-wide exchange rate timeline,
        // never forced. Only when no rate has been typed/loaded yet (editing keeps ITS OWN rate).
        setF((p) => (!p.exchangeRate && b.currentRate ? { ...p, exchangeRate: String(b.currentRate) } : p));
      })
      .catch((err) => {
        if (isNextRedirectError(err)) throw err;
        if (isStaleActionError(err)) return reloadForStaleAction();
        if (!cancelled) setBalanceError({ branchId, message: "Could not load this branch's balance. You can still save the expense; the server will use the real balance on approval." });
      });
    return () => { cancelled = true; };
  }, [open, f.branchId]);

  function reset() {
    setF({ ...emptyForm(tz), categoryId: categoryList[0]?.id ?? "" }); setVersion(null); setAddingCategory(false); setLoaded(false); setLoadError(null);
    setBalanceData(null); setBalanceError(null); setError(null);
  }

  // Called by the Add Category dialog with the category the server just created. Only `categoryId` changes —
  // the date, branch, amount, rate, payment method, receipt and notes are never touched.
  function onCategoryCreated(created: Category) {
    setCategoryList((p) => [...p, created].sort((a, b) => a.name.localeCompare(b.name)));
    set("categoryId", created.id);
    setAddingCategory(false);
    setError(null);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Invalid file", "Please choose an image file", "err"); return; }
    const dataUrl = await resizeToDataUrl(file);
    set("receiptImage", dataUrl);
  }

  const branch = branches.find((b) => b.id === f.branchId) ?? null;
  const balance = balanceData?.branchId === f.branchId ? balanceData : null;
  const balanceFailed = balanceError?.branchId === f.branchId ? balanceError.message : null;
  const balanceLoading = !!f.branchId && !balance && !balanceFailed;
  const amount = parseNum(f.amount), rateVal = parseNum(f.exchangeRate);
  const currency: "CDF" | "USD" = f.currency === "USD" ? "USD" : "CDF";
  const otherCurrency: "CDF" | "USD" = currency === "USD" ? "CDF" : "USD";
  // The equivalent in the other currency at the ENTERED rate — null (shown as "—") whenever the
  // rate is missing/invalid, never a guess.
  const equivalent = amount > 0 ? convertOneWay(amount, currency, rateVal > 0 ? rateVal : null) : null;
  // THE canonical effect (computeBranchExpenseEffect — the same function the server's detail
  // context uses): the branch owes MORE. Only computed once the balance and a valid rate are known.
  const effect = balance && amount > 0 && rateVal > 0 ? computeBranchExpenseEffect(balance.balanceCdf, balance.balanceUsd, amount, currency, rateVal) : null;

  function validate(): string | null {
    if (!f.categoryId) return "Category is required.";
    if (!f.date) return "Date is required.";
    if (!f.branchId) return "Select the branch this expense belongs to.";
    if (!(amount > 0)) return "Enter an amount greater than zero.";
    if (!(rateVal > 0)) return "Enter the exchange rate — a branch expense affects the branch's balance in both currencies.";
    if (f.notes.length > EXPENSE_NOTES_MAX) return `Notes can't be longer than ${EXPENSE_NOTES_MAX} characters.`;
    return null;
  }

  async function save() {
    setError(null);
    const problem = validate();
    if (problem) { setError(problem); return; }
    if (editing && version === null) { setError("Still loading this expense — please wait a moment and try again."); return; }
    setSaving(true);
    try {
      const input = {
        date: f.date, categoryId: f.categoryId,
        branchId: f.branchId, currency, amount, exchangeRate: rateVal,
        paymentMethod: f.paymentMethod, receiptImage: f.receiptImage, notes: f.notes,
      };
      const res = editing ? await updateCompanyExpense({ ...input, id: expenseId!, version: version! }) : await createCompanyExpense(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Expense updated" : "Expense created as draft", "Submit it for approval — the branch's balance changes only once it is approved");
        router.refresh();
      } else setError(res.error ?? "Could not save this expense.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const sym = currency === "USD" ? "$" : "FC";
  const showMoney = (n: number, cur: "CDF" | "USD") => (cur === "USD" ? `$${fmt(n, 2)}` : `${fmt(n)} FC`);

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : !isControlled ? (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Expense</button>
      ) : null}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws" role="dialog" aria-modal="true" aria-labelledby="expense-form-title">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} />
              <div className="ws-title"><h3 id="expense-form-title">{editing ? "Edit Expense" : "New Expense"}</h3><div className="ws-subtitle">An approved expense increases what the branch owes</div></div>
              <div className="ws-meta"><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(f.date)}</b><span>{tz}</span></div></div>
              <button className="close" aria-label="Close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {loadError ? (
                <div style={{ color: "var(--crit)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>{loadError}</div>
              ) : loading ? (
                <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
              ) : (
                <>
                  <section className="ws-section">
                    <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="branch" size={18} /></span><div><h4>Expense Information</h4><p>When it was paid, its category, and the branch it belongs to</p></div></div>
                    {/* Date + Category on one row, the branch picker full width beneath — three fields, no gaps.
                        A legacy Head Office expense opened for editing arrives with no branch and must pick one. */}
                    <div className="field-row">
                      <div className="fg"><label className="field-label" htmlFor="exp-date">Date</label>
                        <input id="exp-date" type="date" className="field num" value={f.date} onChange={(e) => set("date", e.target.value)} /></div>
                      <div className="fg"><label className="field-label" htmlFor="exp-category">Category</label>
                        {/* A native select, so it behaves on every device; the last option is the visually
                            distinct "+ Add Category" entry, which never becomes the value — it opens the dialog. */}
                        <select id="exp-category" className="field" value={f.categoryId} onChange={(e) => { if (e.target.value === ADD_CATEGORY) setAddingCategory(true); else set("categoryId", e.target.value); }}>
                          <option value="">Select category…</option>
                          {categoryList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          <option disabled>──────────</option>
                          <option value={ADD_CATEGORY} style={{ fontWeight: 700, color: "var(--brand)" }}>＋ Add Category</option>
                        </select>
                      </div>
                    </div>
                    <div className="fg" style={{ marginTop: 12 }}><label className="field-label">Branch</label>
                      <BranchCombobox branches={branches} value={f.branchId} onChange={(id) => { set("branchId", id); setError(null); }} /></div>
                  </section>

                  {f.branchId && (
                    <section className="ws-balance" aria-live="polite">
                      <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Current Outstanding Balance</h4><p>{branch?.name ?? "This branch"} — what it owes Faraj right now, before this expense (positive = owes)</p></div></div>
                      {balanceFailed ? (
                        <div style={{ gridColumn: "2 / -1", color: "var(--crit)", fontSize: 12.5 }}>{balanceFailed}</div>
                      ) : (
                        <>
                          <div className="ws-tile"><span>CDF</span><b className="num">{balanceLoading ? "…" : fmt(balance!.balanceCdf)}</b></div>
                          <div className="ws-tile"><span>USD</span><b className="num">{balanceLoading ? "…" : `$${fmt(balance!.balanceUsd, 2)}`}</b></div>
                        </>
                      )}
                    </section>
                  )}

                  <section className="ws-section">
                    <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="download" size={18} /></span><div><h4>Amount</h4><p>One amount in one currency — the exchange rate gives its equivalent in the other for the branch&apos;s balance</p></div></div>
                    <div className="field-row" style={{ marginBottom: 10 }}>
                      <div className="fg" style={{ maxWidth: 150 }}><label className="field-label" htmlFor="exp-currency">Currency</label>
                        <select id="exp-currency" className="field" value={f.currency} onChange={(e) => { set("currency", e.target.value); setError(null); }}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                      <div className="fg"><label className="field-label" htmlFor="exp-amount">Amount ({currency})</label>
                        <div className="cur-input"><span className="pre">{sym}</span><input id="exp-amount" className="num" inputMode="decimal" value={f.amount} onChange={(e) => { set("amount", e.target.value); setError(null); }} placeholder="0" /></div></div>
                    </div>
                    <div className="field-row">
                      <div className="fg"><label className="field-label" htmlFor="exp-rate">Exchange Rate (FC per $1)</label>
                        <div className="cur-input"><span className="pre">FC/$</span><input id="exp-rate" className="num" inputMode="decimal" value={f.exchangeRate} onChange={(e) => { set("exchangeRate", e.target.value); setError(null); }} placeholder="e.g. 2290" /></div></div>
                      <div className="fg"><label className="field-label">Equivalent in {otherCurrency}</label>
                        <div className="field num" style={{ display: "flex", alignItems: "center", color: equivalent == null ? "var(--muted)" : undefined }} aria-live="polite">
                          {equivalent == null ? (amount > 0 ? "— enter the rate" : "—") : showMoney(equivalent, otherCurrency)}
                        </div></div>
                    </div>
                  </section>

                  <section className="ws-section">
                    <div className="ws-section-head"><span className="ws-section-ico tone-info"><Icon name="camera" size={18} /></span><div><h4>Payment</h4><p>How it was paid, and the receipt if you have one</p></div></div>
                    <div className="field-row">
                      <div className="fg"><label className="field-label" htmlFor="exp-method">Payment Method</label>
                        <select id="exp-method" className="field" value={f.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value)}>
                          {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                        </select>
                      </div>
                      <div className="fg"><label className="field-label">Receipt / Invoice (optional)</label>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          {f.receiptImage && <img src={f.receiptImage} alt="Receipt" style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />}
                          <label className="btn" style={{ cursor: "pointer" }}>
                            <Icon name="camera" className="ico" size={15} />{f.receiptImage ? "Change image" : "Upload image"}
                            <input type="file" accept="image/*" hidden onChange={onFile} />
                          </label>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Settlement Summary — every figure comes from the same inputs above and the same
                      canonical effect the server applies. Nothing is shown until the amount and rate
                      are valid, so a missing rate can never produce a misleading total. */}
                  {f.branchId && amount > 0 && (
                    <section className="ws-section" aria-live="polite">
                      <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="report" size={18} /></span><div><h4>Settlement Summary</h4><p>Effect on {branch?.name ?? "the branch"}&apos;s outstanding balance once this expense is approved</p></div></div>
                      <div className="review-block">
                        <div className="review-line"><span className="rl">Branch</span><span className="rv">{branch?.name ?? "—"}</span></div>
                        <div className="review-line"><span className="rl">Current Outstanding (CDF / USD)</span><span className="rv num">{balance ? `${fmt(balance.balanceCdf)} FC / $${fmt(balance.balanceUsd, 2)}` : balanceLoading ? "…" : "—"}</span></div>
                        <div className="review-line"><span className="rl">Expense Amount ({currency})</span><span className="rv num">{showMoney(amount, currency)}</span></div>
                        <div className="review-line"><span className="rl">Exchange Rate</span><span className="rv num">{rateVal > 0 ? `1 USD = ${fmt(rateVal)} CDF` : "— required"}</span></div>
                        <div className="review-line"><span className="rl">Equivalent in {otherCurrency}</span><span className="rv num">{equivalent == null ? "—" : showMoney(equivalent, otherCurrency)}</span></div>
                        {effect ? (
                          <>
                            <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Balance Impact</span><span className="rv num" style={{ fontWeight: 700 }}>+{fmt(effect.appliedCdf)} FC · +${fmt(effect.appliedUsd, 2)}</span></div>
                            <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Projected Outstanding (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(effect.afterCdf)}</span></div>
                            <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Projected Outstanding (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(effect.afterUsd, 2)}</span></div>
                          </>
                        ) : (
                          <div className="review-line"><span className="rl">Projected Outstanding</span><span className="rv" style={{ color: "var(--muted)" }}>{balanceFailed ? "Balance unavailable" : rateVal > 0 ? "Loading balance…" : "Enter the exchange rate to see the projection"}</span></div>
                        )}
                      </div>
                      <div className="notice" style={{ margin: "10px 0 0" }}><Icon name="info" className="ico" size={16} />
                        <div>Projected figures are an estimate. The branch&apos;s balance changes only when this expense is <b>approved</b>, and the server recalculates it from the real records at that moment. A branch expense does not affect Available Cash or the company Cash Flow.</div></div>
                    </section>
                  )}

                  <section className="ws-section">
                    <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="edit" size={18} /></span><div><h4>Notes</h4><p>Optional — up to {EXPENSE_NOTES_MAX} characters</p></div></div>
                    <textarea id="exp-notes" className="field" rows={3} maxLength={EXPENSE_NOTES_MAX} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Any comment about this expense…" aria-describedby="exp-notes-count" />
                    <div id="exp-notes-count" style={{ fontSize: 11.5, color: "var(--muted)", textAlign: "right", marginTop: 4 }}>{f.notes.length} / {EXPENSE_NOTES_MAX}</div>
                  </section>
                  {error && <p role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
                </>
              )}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || loading} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create draft"}</button></div>
          </div>
        </div>
      )}
      {/* Add Category — a small dialog above the expense form (later in the DOM = on top), so the user never
          leaves it and nothing in the form is reset. */}
      {open && addingCategory && <AddExpenseCategoryDialog existing={categoryList} onCreated={onCategoryCreated} onClose={() => setAddingCategory(false)} />}
    </>
  );
}
