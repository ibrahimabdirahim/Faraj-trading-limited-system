"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createExpenseCategory, updateExpenseCategory, saveExpenseOpeningBalance } from "@/app/actions";
import { EXPENSE_CATEGORY_NAME_MAX, categoryNameError, findDuplicateCategory } from "@/lib/expenseCategoryName";
import { money, todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// A curated subset of components/shared/Icon.tsx's existing names — not every icon makes
// sense for an expense category, so this keeps the picker short and relevant rather than
// dumping all ~50 names into one dropdown.
const ICON_OPTIONS = ["coins", "finance", "building", "truck", "box", "inventory", "file", "chart", "users", "printer"];

type Category = { id: string; name: string; code: string | null; description: string; icon: string | null; color: string | null };
// A category's own company-wide (branchId null) ExpenseOpeningBalance rows, one per currency —
// see ExpenseOpeningBalanceForm.tsx for the general-purpose (branch-aware) editor this reuses the
// SAME server action with; this form only ever manages the branchless one, matching a category's
// own "General Expense" scope.
type OpeningBalance = { id: string; currency: string; amount: number; effectiveDate: string; notes: string };
const EMPTY = { name: "", code: "", description: "", icon: "", color: "" };
const CURRENCIES = ["CDF", "USD"] as const;

// existing (2026-09-28 "Expense Category Management") — the same duplicate-name pre-check
// AddExpenseCategoryDialog already gives a faster message with, here for both Add and Edit. The
// server (createExpenseCategory/updateExpenseCategory) re-checks against the live table regardless
// — this is never trusted as the actual guarantee, only a quicker error before the round trip.
//
// openingBalances/tz (2026-09-29 "Add Opening Balance and Currency to Expense Category Edit") —
// EDIT-only (per the ticket's own scope: a brand-new category has no opening balance yet, and this
// section only appears once `category` is set). Reuses saveExpenseOpeningBalance unchanged: the
// currency dropdown selects WHICH of the category's (at most one per currency) rows is being
// viewed/edited; saving only ever touches that ONE row — the other currency's row, if any, is never
// read, deleted or recreated, so it is preserved by construction, never by a special case here.
export default function NewCategoryForm({ category, existing = [], openingBalances = [], tz, trigger }: {
  category?: Category; existing?: { id: string; name: string }[]; openingBalances?: OpeningBalance[]; tz?: string; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!category;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function initial() {
    const base = category ? { name: category.name, code: category.code ?? "", description: category.description, icon: category.icon ?? "", color: category.color ?? "" } : EMPTY;
    const obCurrency: typeof CURRENCIES[number] = (openingBalances[0]?.currency as typeof CURRENCIES[number]) ?? "CDF";
    // BOTH currencies' amounts are held at once (2026-09-29 review fix) — switching the dropdown
    // only changes which one is VISIBLE, never discards what was typed for the other. Save still
    // only ever writes the currently-selected currency (see save() below); nothing here changes
    // which row gets saved, only what the user sees while they're deciding.
    const obAmounts = Object.fromEntries(CURRENCIES.map((c) => [c, String(openingBalances.find((b) => b.currency === c)?.amount ?? "")])) as Record<typeof CURRENCIES[number], string>;
    return { ...base, obCurrency, obAmounts };
  }
  const [f, setF] = useState(initial);
  const set = (k: "name" | "code" | "description" | "icon" | "color", v: string) => setF((p) => ({ ...p, [k]: v }));
  const setObAmount = (v: string) => setF((p) => ({ ...p, obAmounts: { ...p.obAmounts, [p.obCurrency]: v } }));
  const setCurrency = (cur: typeof CURRENCIES[number]) => setF((p) => ({ ...p, obCurrency: cur }));
  // Freshly loads the category's OWN saved values (name, description, opening balance) every time
  // the modal opens — never stale from a previous open of the same row (mirrors NewExpenseForm's
  // own "resets to a blank slate every time the modal opens" comment, for the same reason: the row
  // prop can change between opens via router.refresh() without this component remounting).
  useEffect(() => {
    if (open) resetForm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  function resetForm() {
    setF(initial());
    setError(null);
  }

  async function save() {
    setError(null);
    const others = editing ? existing.filter((c) => c.id !== category.id) : existing;
    const problem = categoryNameError(f.name) ?? (findDuplicateCategory(others, f.name) ? (editing ? "Another category already has this name." : "A category with this name already exists.") : null);
    if (problem) { setError(problem); return; }
    // Opening balance is EDIT-only. Validated HERE, before either server call, so a genuinely
    // invalid amount (garbage text, not just "blank") is caught before the category is even saved —
    // never silently coerced to a zero balance (2026-09-29 review fix), and never left to fail only
    // after the category's own fields already went through.
    const existingOb = editing ? openingBalances.find((b) => b.currency === f.obCurrency) : undefined;
    const obAmountRaw = f.obAmounts[f.obCurrency];
    const amountEntered = obAmountRaw.trim() !== "";
    let obAmountValue: number | null = null;
    if (editing && (existingOb || amountEntered)) {
      const parsed = Number(obAmountRaw.replace(/[^0-9.-]/g, ""));
      if (!Number.isFinite(parsed)) { setError(`Enter a valid ${f.obCurrency} opening balance amount.`); return; }
      obAmountValue = parsed;
    }
    setSaving(true);
    try {
      const categoryFields = { name: f.name, code: f.code, description: f.description, icon: f.icon, color: f.color };
      const res = editing ? await updateExpenseCategory({ ...categoryFields, id: category.id }) : await createExpenseCategory(categoryFields);
      if (!res.ok) { setError(res.error ?? "Could not save this category."); return; }
      // Only the CURRENTLY SELECTED currency is saved (one currency per Save click, matching the
      // ticket's own described flow: enter CDF and save, then switch to USD and save again) — the
      // other currency's draft, if the user also typed one, stays visible and unsaved until they
      // switch to it and save; it is never silently discarded, just not committed by THIS click.
      if (obAmountValue !== null) {
        // Its OWN try/catch (2026-09-29 review fix): saveExpenseOpeningBalance's permission check
        // (requirePermission) THROWS rather than returning { ok: false } on a denial — e.g. a user
        // with "edit" but not "create" adding a brand-new currency's balance. Without this, that
        // throw fell into the outer catch below and showed a generic "Something went wrong",
        // silently losing the fact that the category itself already saved successfully.
        try {
          const obRes = await saveExpenseOpeningBalance({
            id: existingOb?.id, categoryId: category!.id, branchId: "", currency: f.obCurrency,
            amount: obAmountValue,
            effectiveDate: existingOb?.effectiveDate ?? todayInZone(tz ?? "UTC"),
            notes: existingOb?.notes ?? "",
          });
          if (!obRes.ok) {
            setError(`Category saved, but the opening balance could not be saved: ${obRes.error ?? "unknown error"}`);
            router.refresh();
            return;
          }
        } catch (obErr) {
          if (isNextRedirectError(obErr)) throw obErr;
          if (isStaleActionError(obErr)) return reloadForStaleAction();
          setError(`Category saved, but the opening balance could not be saved: ${obErr instanceof Error ? obErr.message : "something went wrong"}`);
          router.refresh();
          return;
        }
      }
      setOpen(false);
      if (!editing) resetForm();
      toast(editing ? "Category updated" : "Category created", f.name);
      router.refresh();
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Category</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{editing ? "Edit Category" : "New Category"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>CATEGORY DETAILS</div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Category Name</label>
                  <input className="field" maxLength={EXPENSE_CATEGORY_NAME_MAX} value={f.name} onChange={(e) => { set("name", e.target.value); setError(null); }} placeholder="e.g. Rent" /></div>
                <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Code (optional)</label>
                  <input className="field" value={f.code} onChange={(e) => set("code", e.target.value)} placeholder="e.g. RENT" /></div>
              </div>
              <label className="field-label">Description</label>
              <textarea className="field" rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} />
              <div className="field-row" style={{ marginTop: 10 }}>
                <div className="fg"><label className="field-label">Icon (optional)</label>
                  <select className="field" value={f.icon} onChange={(e) => set("icon", e.target.value)}>
                    <option value="">No icon</option>
                    {ICON_OPTIONS.map((i) => <option key={i} value={i}>{i}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Color (optional)</label>
                  <input className="field" value={f.color} onChange={(e) => set("color", e.target.value)} placeholder="#0E7C6B" /></div>
              </div>

              {/* Opening Balance (2026-09-29) — EDIT only, and always company-wide (branchId null,
                  same scope as a General Expense): this form has no branch picker at all. The
                  currency dropdown picks WHICH of this category's own rows (at most one per
                  currency) is loaded into the amount field below; saving only ever touches that one
                  row, so a balance already set in the other currency is never read, deleted or
                  recreated here — it survives untouched by construction. */}
              {editing && (
                <>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginTop: 14, marginBottom: 6, letterSpacing: ".04em" }}>OPENING BALANCE</div>
                  <div className="field-row">
                    <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Currency</label>
                      <select className="field" value={f.obCurrency} onChange={(e) => setCurrency(e.target.value as typeof CURRENCIES[number])}>
                        {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    <div className="fg"><label className="field-label">Opening Balance Amount</label>
                      <div className="cur-input"><span className="pre">{f.obCurrency === "USD" ? "$" : "FC"}</span>
                        <input className="num" inputMode="decimal" value={f.obAmounts[f.obCurrency]} onChange={(e) => setObAmount(e.target.value)} placeholder="0" /></div>
                    </div>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                    {openingBalances.find((b) => b.currency === f.obCurrency)
                      ? "Editing this category's existing " + f.obCurrency + " opening balance."
                      : "This category has no " + f.obCurrency + " opening balance yet — leave the amount blank to skip adding one."}
                    {" "}It only appears in the Expenses Report&apos;s balance section — it never affects Available Cash or Cash Flow, and is never a normal expense transaction.
                  </div>
                  {openingBalances.filter((b) => b.currency !== f.obCurrency).map((b) => (
                    <div key={b.currency} style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
                      {b.currency} also has an opening balance of {money(b.amount, b.currency as "CDF" | "USD")} — switch currency above to edit it; it is preserved either way.
                    </div>
                  ))}
                </>
              )}

              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create category"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
