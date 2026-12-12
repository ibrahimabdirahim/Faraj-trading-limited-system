"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import PaidByBranchField from "@/components/shared/PaidByBranchField";
import { createCompanyExpense, updateCompanyExpense, getCompanyExpenseDetailAction, getBranchGoodsBalanceForExpenseForm, getExpenseRateForDateAction } from "@/app/actions";
import { EXPENSE_NOTES_MAX, EXPENSE_DESCRIPTION_MAX } from "@/lib/expenseLimits";
import type { CompanyExpenseType } from "@/app/actions";
import AddExpenseCategoryDialog from "./AddExpenseCategoryDialog";
import { resizeToDataUrl } from "@/lib/image";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { fmt, fmtDate, todayInZone } from "@/lib/format";
import { computeBranchExpenseEffect, convertOneWay } from "@/lib/currencySettlementMath";
import DateFieldError from "@/components/shared/DateFieldError";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const PAYMENT_METHODS = ["Cash", "Bank", "Mobile Money"];
// The Category select's last option — never a real category id, so choosing it can only open the Add Category dialog.
const ADD_CATEGORY = "__add_category__";
// A function of `tz`, not a module-level constant — "today" must be resolved in the COMPANY
// timezone (see lib/format.ts's todayInZone), which this module has no way to know until the
// component itself receives it as a prop (2026-09-16 "Trace One Wrong Date Against Audit Log").
const emptyForm = (tz: string) => ({ date: todayInZone(tz), categoryId: "", branchId: "", paidByBranchId: "", description: "", currency: "CDF", amount: "", exchangeRate: "", paymentMethod: "Cash", receiptImage: "", notes: "", balanceEffect: "increase" });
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

// ONE form, two expense types (2026-09-27 "Separate Expense Settlement and General Expense") — `type`
// decides which:
//   • "settlement" — EXPENSE SETTLEMENT, charged to a branch: Expense Information (date, category,
//     searchable branch) → Current Outstanding Balance (live, from the ONE canonical reader) → Amount
//     (one amount in one currency + the REQUIRED exchange rate and its equivalent) → Payment →
//     Settlement Summary (the branch-balance impact and projected balance, an estimate until approved)
//     → Notes. Once approved it INCREASES the selected branch's outstanding balance (the same
//     computeBranchExpenseEffect the server's detail context uses, so the preview can never disagree
//     with approval) and has NO cash effect — it is never deducted from Available Cash and never
//     appears in Cash Flow.
//   • "general" — GENERAL EXPENSE, paid by the company: Expense Information (date, category, optional
//     description) → Amount (currency, amount, OPTIONAL rate + equivalent, informational) → Payment →
//     Cash Impact summary → Notes. No branch, no balance, no branch impact. Once approved it is
//     deducted from Available Cash in its own currency and appears in the company Cash Flow — never
//     any branch's balance.
// The server re-validates every figure per type and never trusts a preview. Neither variant has the
// removed Vendor / Head Office / Expense Scope fields; the type is fixed once a record exists.
export default function NewExpenseForm({
  type, categories, branches, expenseId, trigger, open: controlledOpen, onOpenChange, tz,
}: {
  type: CompanyExpenseType; categories: Category[]; branches: Branch[]; expenseId?: string; trigger?: React.ReactNode; tz: string;
  // Optional controlled-open mode (2026-09-09) — for a caller whose own trigger element lives
  // inside something that unmounts as part of the SAME click that's supposed to open this modal
  // (e.g. ExpenseRowActions' "More" dropdown, which closes itself via router-state the instant an
  // item inside it is clicked). Passing `open`/`onOpenChange` lets the PARENT (which never unmounts)
  // hold the boolean; the uncontrolled/trigger-click path is how the page's own button works.
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const general = type === "general";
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
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number } | null>(null);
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

  // The Finance rate in force on the CHOSEN DATE (never today's for a back-dated expense). A new expense is prefilled with it and follows the date while the
  // field is still ours; a rate the user typed is never overwritten. An existing expense keeps ITS OWN saved rate (loaded below) — the date's rate is only shown.
  const [dateRate, setDateRate] = useState<{ date: string; rate: number | null; day: string | null } | null>(null);
  const autoRate = useRef("");
  useEffect(() => {
    if (!open || !f.date) return;
    let cancelled = false;
    const date = f.date;
    getExpenseRateForDateAction(date)
      .then((r) => {
        if (cancelled) return;
        setDateRate({ date, rate: r.rate, day: r.day });
        if (expenseId) return;
        const next = r.rate ? String(r.rate) : "";
        setF((p) => {
          if (p.exchangeRate && p.exchangeRate !== autoRate.current) return p;
          autoRate.current = next;
          return { ...p, exchangeRate: next };
        });
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, expenseId, f.date]);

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
          paidByBranchId: d.paidByBranchId ?? "",
          // A general expense whose description is just its category name (the auto default) opens blank.
          description: d.affectsBranchBalance || d.description === d.categoryName ? "" : d.description,
          currency: d.currency, amount: String(d.amount), exchangeRate: d.exchangeRate ? String(d.exchangeRate) : "",
          paymentMethod: d.paymentMethod, receiptImage: d.receiptImage ?? "", notes: d.notes, balanceEffect: d.balanceEffect,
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

  // Settlement only: the selected branch's live outstanding balance — refetched whenever the branch
  // changes, from the same canonical reader every Branch Accounts screen uses. Informational only:
  // the server re-reads the authoritative balance when the expense is approved.
  useEffect(() => {
    if (!open || general || !f.branchId) return;
    let cancelled = false;
    const branchId = f.branchId;
    getBranchGoodsBalanceForExpenseForm(branchId)
      .then((b) => {
        if (cancelled) return;
        if (!b.ok) { setBalanceError({ branchId, message: b.error }); return; }
        setBalanceData({ branchId, balanceCdf: b.balanceCdf, balanceUsd: b.balanceUsd });
      })
      .catch((err) => {
        if (isNextRedirectError(err)) throw err;
        if (isStaleActionError(err)) return reloadForStaleAction();
        if (!cancelled) setBalanceError({ branchId, message: "Could not load this branch's balance. You can still save the expense; the server will use the real balance on approval." });
      });
    return () => { cancelled = true; };
  }, [open, general, f.branchId]);

  function reset() {
    setF({ ...emptyForm(tz), categoryId: categoryList[0]?.id ?? "" }); setVersion(null); setAddingCategory(false); setLoaded(false); setLoadError(null);
    setBalanceData(null); setBalanceError(null); setError(null); setDateRate(null); autoRate.current = "";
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
  const balance = !general && balanceData?.branchId === f.branchId ? balanceData : null;
  const balanceFailed = !general && balanceError?.branchId === f.branchId ? balanceError.message : null;
  const balanceLoading = !general && !!f.branchId && !balance && !balanceFailed;
  const amount = parseNum(f.amount), rateVal = parseNum(f.exchangeRate);
  const currency: "CDF" | "USD" = f.currency === "USD" ? "USD" : "CDF";
  const otherCurrency: "CDF" | "USD" = currency === "USD" ? "CDF" : "USD";
  // The equivalent in the other currency at the ENTERED rate — null (shown as "—") whenever the
  // rate is missing/invalid, never a guess.
  const equivalent = amount > 0 ? convertOneWay(amount, currency, rateVal > 0 ? rateVal : null) : null;
  // Settlement: THE canonical effect (computeBranchExpenseEffect — the same function the server's
  // detail context uses): the branch owes MORE. Only computed once the balance and a valid rate are known.
  const effect = !general && balance && amount > 0 && rateVal > 0 ? computeBranchExpenseEffect(balance.balanceCdf, balance.balanceUsd, amount, currency, rateVal) : null;

  function validate(): string | null {
    if (!f.categoryId) return "Category is required.";
    if (!f.date) return "Date is required.";
    if (!general && !f.branchId) return "Select the branch this expense belongs to.";
    if (general && f.description.trim().length > EXPENSE_DESCRIPTION_MAX) return `Description can't be longer than ${EXPENSE_DESCRIPTION_MAX} characters.`;
    if (!(amount > 0)) return "Enter an amount greater than zero.";
    if (!general && !(rateVal > 0)) return "Enter the exchange rate — a branch expense affects the branch's balance in both currencies.";
    if (general && f.exchangeRate.trim() && !(rateVal > 0)) return "Exchange rate must be a positive number, or leave it blank.";
    if (general && f.paidByBranchId && !(rateVal > 0)) return "Enter the exchange rate — an expense paid by a branch reduces the branch's balance in both currencies.";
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
        type, date: f.date, categoryId: f.categoryId,
        branchId: general ? "" : f.branchId, currency, amount, exchangeRate: general ? (rateVal > 0 ? rateVal : null) : rateVal,
        description: general ? f.description.trim() : "",
        paymentMethod: f.paymentMethod, receiptImage: f.receiptImage, notes: f.notes, balanceEffect: f.balanceEffect,
        paidByBranchId: general ? f.paidByBranchId : "",
      };
      const res = editing ? await updateCompanyExpense({ ...input, id: expenseId!, version: version! }) : await createCompanyExpense(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Expense updated" : (general ? "General Expense created as draft" : "Expense Settlement created as draft"), general ? "Submit it for approval — Available Cash changes only once it is approved" : "Submit it for approval — the branch's balance changes only once it is approved");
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
  const title = editing ? (general ? "Edit General Expense" : "Edit Expense Settlement") : (general ? "New General Expense" : "New Expense Settlement");

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : !isControlled ? (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />{general ? "New General Expense" : "New Expense Settlement"}</button>
      ) : null}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws" data-compact={general ? "" : undefined} role="dialog" aria-modal="true" aria-labelledby="expense-form-title">
            <div className="modal-head"><Icon name={general ? "finance" : "coins"} size={20} stroke={2} />
              <div className="ws-title"><h3 id="expense-form-title">{title}</h3><div className="ws-subtitle">{general ? (f.paidByBranchId ? `Paid with ${branches.find((b) => b.id === f.paidByBranchId)?.name ?? "the branch"}'s money — reduces that branch's outstanding balance once approved; Available Cash does not change` : "Paid by the company — reduces Available Cash and appears in Cash Flow once approved") : "Charged to a branch — increases what the branch owes once approved; no cash effect"}</div></div>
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
                    <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name={general ? "finance" : "branch"} size={18} /></span><div><h4>Expense Information</h4></div></div>
                    <div className="field-row">
                      <div className="fg"><label className="field-label" htmlFor="exp-date">Date</label>
                        <input id="exp-date" type="date" className="field num" value={f.date} max={todayInZone(tz)} onChange={(e) => set("date", e.target.value)} /><DateFieldError error={error} /></div>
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
                    {general ? (
                      <div className="fg" style={{ marginTop: 12 }}><label className="field-label" htmlFor="exp-description">Description (optional)</label>
                        <input id="exp-description" className="field" maxLength={EXPENSE_DESCRIPTION_MAX} value={f.description} onChange={(e) => { set("description", e.target.value); setError(null); }} placeholder="e.g. Office electricity — blank uses the category name" /></div>
                    ) : (
                      <div className="fg" style={{ marginTop: 12 }}><label className="field-label">Branch</label>
                        <BranchCombobox branches={branches} value={f.branchId} onChange={(id) => { set("branchId", id); setError(null); }} /></div>
                    )}
                    {/* Effect on the category balance (2026-10-06) — Expense Settlement form only. A General Expense has NO such control (2026-12-03): it never changes a category balance by choice. */}
                    {!general && (
                      <div className="fg" style={{ marginTop: 12, maxWidth: 420 }}><label className="field-label" htmlFor="exp-effect">Effect on category balance</label>
                        <select id="exp-effect" className="field" value={f.balanceEffect} onChange={(e) => { set("balanceEffect", e.target.value); setError(null); }}>
                          <option value="increase">Increase — adds to the category balance</option>
                          <option value="decrease">Decrease — reduces the category balance</option>
                        </select>
                        <div className="t-sub" style={{ marginTop: 5 }}>Affects only the Expenses Report running balance — never cash or branch balances.</div>
                        <div className="t-sub" style={{ marginTop: 5 }}>In the Expenses Report statement an Expense Settlement always subtracts from the running balance.</div>
                      </div>
                    )}
                  </section>

                  {!general && f.branchId && (
                    <section className="ws-balance" aria-live="polite">
                      <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Current Outstanding Balance</h4><p>{branch?.name ?? "This branch"} — before this expense (positive = owes Faraj)</p></div></div>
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
                    <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="download" size={18} /></span><div><h4>Amount</h4><p>{general ? "One currency — the rate only shows its equivalent" : "One currency — the rate gives its equivalent for the branch’s balance"}</p></div></div>
                    <div className="field-row" style={{ marginBottom: 10 }}>
                      <div className="fg" style={{ maxWidth: 150 }}><label className="field-label" htmlFor="exp-currency">Currency</label>
                        <select id="exp-currency" className="field" value={f.currency} onChange={(e) => { set("currency", e.target.value); setError(null); }}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                      <div className="fg"><label className="field-label" htmlFor="exp-amount">Amount ({currency})</label>
                        <div className="cur-input"><span className="pre">{sym}</span><input id="exp-amount" className="num" inputMode="decimal" value={f.amount} onChange={(e) => { set("amount", e.target.value); setError(null); }} placeholder="0" /></div></div>
                    </div>
                    <div className="field-row">
                      <div className="fg"><label className="field-label" htmlFor="exp-rate">Exchange Rate (FC per $1){general ? (f.paidByBranchId ? " — required when paid by a branch" : " — defaults to the Finance rate on the expense date") : ""}</label>
                        <div className="cur-input"><span className="pre">FC/$</span><input id="exp-rate" className="num" inputMode="decimal" value={f.exchangeRate} onChange={(e) => { set("exchangeRate", e.target.value); setError(null); }} placeholder="e.g. 2290" /></div>
                        {dateRate?.date === f.date && <div className="t-sub" style={{ fontSize: 11.5, marginTop: 4 }} data-testid="expense-date-rate">{dateRate.rate
                          ? `Finance rate on ${fmtDate(f.date)}: ${fmt(dateRate.rate)}${editing ? " — the saved rate is kept unless you change it" : ""}`
                          : `Finance had no exchange rate on ${fmtDate(f.date)}${editing ? "" : " — enter one, or the expense is reported as Missing Rate"}`}</div>}</div>
                      <div className="fg"><label className="field-label">Equivalent in {otherCurrency}</label>
                        <div className="field num" style={{ display: "flex", alignItems: "center", color: equivalent == null ? "var(--muted)" : undefined }} aria-live="polite">
                          {equivalent == null ? (amount > 0 && !general ? "— enter the rate" : "—") : showMoney(equivalent, otherCurrency)}
                        </div></div>
                    </div>
                  </section>

                  <section className="ws-section">
                    <div className="ws-section-head"><span className="ws-section-ico tone-info"><Icon name="camera" size={18} /></span><div><h4>{general ? "Payment Information" : "Payment"}</h4></div></div>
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

                  {/* Payment Source (2026-12-03): the shared branch selector — a branch selected = that branch's own money pays it; none = company cash. */}
                  {general && (
                    <section className="ws-section">
                      <div className="ws-section-head"><span className="ws-section-ico tone-warn"><Icon name="coins" size={18} /></span><div><h4>Payment Source</h4></div></div>
                      <PaidByBranchField branches={branches} value={f.paidByBranchId} onChange={(id) => { set("paidByBranchId", id); setError(null); }} />
                    </section>
                  )}

                  {/* Settlement Summary — every figure comes from the same inputs above and the same
                      canonical effect the server applies. Nothing is shown until the amount and rate
                      are valid, so a missing rate can never produce a misleading total. */}
                  {!general && f.branchId && amount > 0 && (
                    <section className="ws-section" aria-live="polite">
                      <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="report" size={18} /></span><div><h4>Settlement Summary</h4><p>Once approved</p></div></div>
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
                        <div>Projection only — the balance moves when this expense is <b>approved</b>, recalculated from the real records. An Expense Settlement never affects Available Cash.</div></div>
                    </section>
                  )}

                  {/* Cash Impact — a General Expense's only accounting effect: its own amount leaves
                      Available Cash in its own currency once approved. Never converted, never a branch. */}
                  {general && amount > 0 && (
                    <section className="ws-section" aria-live="polite">
                      <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="report" size={18} /></span><div><h4>Cash Impact</h4><p>Once approved</p></div></div>
                      <div className="review-block">
                        <div className="review-line"><span className="rl">Expense Amount ({currency})</span><span className="rv num">{showMoney(amount, currency)}</span></div>
                        <div className="review-line"><span className="rl">Exchange Rate</span><span className="rv num">{rateVal > 0 ? `1 USD = ${fmt(rateVal)} CDF` : "—"}</span></div>
                        <div className="review-line"><span className="rl">Equivalent in {otherCurrency}</span><span className="rv num">{equivalent == null ? "—" : showMoney(equivalent, otherCurrency)}</span></div>
                        <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Available Cash Impact ({currency})</span><span className="rv num" style={{ fontWeight: 700 }}>{f.paidByBranchId ? "None — paid by the selected branch" : `−${showMoney(amount, currency)}`}</span></div>
                        <div className="review-line"><span className="rl">Branch Balance Impact</span><span className="rv">None — a General Expense never affects a branch</span></div>
                      </div>
                      <div className="notice" style={{ margin: "10px 0 0" }}><Icon name="info" className="ico" size={16} />
                        <div>The {otherCurrency} equivalent is informational only — Available Cash moves in {currency} once <b>approved</b>.</div></div>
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
