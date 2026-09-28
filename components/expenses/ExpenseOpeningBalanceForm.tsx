"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { saveExpenseOpeningBalance } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };
export type ExpenseOpeningBalanceRow = {
  id: string; categoryId: string; branchId: string | null; currency: string; amount: number; effectiveDate: string; notes: string;
};

// Preserves a leading "-" (unlike a plain digit-strip regex) — an opening balance may
// legitimately be negative (a category can start already over-committed), same reasoning as
// validateOpeningBalanceAmounts (app/actions.ts) already documents for every other opening
// balance in this app.
const parseSignedNum = (s: string) => { const n = Number(String(s).replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : 0; };
// A function of `tz`, not a module-level constant — see NewExpenseForm.tsx's own emptyForm for
// why (2026-09-16 "Trace One Wrong Date Against Audit Log").
const emptyForm = (tz: string) => ({ categoryId: "", branchId: "", scope: "company", currency: "CDF", amount: "", effectiveDate: todayInZone(tz), notes: "" });
type OpeningBalanceFormState = ReturnType<typeof emptyForm>;

// Mirrors NewExpenseForm/NewCategoryForm's own trigger+modal shape exactly — a plain button
// rendered directly inside ExpenseOpeningBalancesButton's always-mounted list modal (never inside
// something that conditionally unmounts on the same click, which is what broke the Expense Edit
// flow this form's own sibling, NewExpenseForm, had to add controlled-open support for — no such
// risk here, so the simpler self-managed `open` state is safe and deliberate).
export default function ExpenseOpeningBalanceForm({ categories, branches, existing, trigger, onSaved, tz, companyWideOnly = false }: {
  categories: Category[]; branches: Branch[]; existing?: ExpenseOpeningBalanceRow; trigger?: React.ReactNode;
  // Called after a successful save — ExpenseOpeningBalancesButton uses this to refresh its own
  // list instead of router.refresh() (see that component's own comment for why).
  onSaved: () => void; tz: string;
  // 2026-09-28 "General Expense: Add Edit and Opening Balance" — the General Expense tab is
  // inherently company-wide (branchId null, same as a General Expense itself: see
  // CompanyExpense.branchId's own schema comment), so an opening balance entered from THERE must
  // never be attributable to a specific branch — that's the Expense Settlement side's own concern,
  // untouched by this ticket. Hides the Head Office/Branch scope choice entirely and always saves
  // branchId null; does not change the shared model, action, or the Branch-scoped path any other
  // caller of this same form still uses.
  companyWideOnly?: boolean;
}) {
  const router = useRouter();
  const editing = !!existing;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(existing
    ? { categoryId: existing.categoryId, branchId: existing.branchId ?? "", scope: existing.branchId ? "branch" : "company", currency: existing.currency, amount: String(existing.amount), effectiveDate: existing.effectiveDate, notes: existing.notes }
    : { ...emptyForm(tz), categoryId: categories[0]?.id ?? "" });
  const set = (k: keyof OpeningBalanceFormState, v: string) => setF((p) => ({ ...p, [k]: v }));

  function openModal() {
    setError(null);
    setF(existing
      ? { categoryId: existing.categoryId, branchId: existing.branchId ?? "", scope: existing.branchId ? "branch" : "company", currency: existing.currency, amount: String(existing.amount), effectiveDate: existing.effectiveDate, notes: existing.notes }
      : { ...emptyForm(tz), categoryId: categories[0]?.id ?? "" });
    setOpen(true);
  }

  async function save() {
    setError(null);
    if (!f.categoryId) { setError("Category is required."); return; }
    if (f.scope === "branch" && !f.branchId) { setError("Select which branch this opening balance belongs to, or switch to Head Office."); return; }
    if (!f.effectiveDate) { setError("Effective date is required."); return; }
    const amount = parseSignedNum(f.amount);
    setSaving(true);
    try {
      const res = await saveExpenseOpeningBalance({
        id: existing?.id, categoryId: f.categoryId, branchId: f.scope === "branch" ? f.branchId : "",
        currency: f.currency, amount, effectiveDate: f.effectiveDate, notes: f.notes,
      });
      if (res.ok) {
        setOpen(false);
        toast(editing ? "Opening balance updated" : "Opening balance saved", categories.find((c) => c.id === f.categoryId)?.name ?? "");
        onSaved();
        router.refresh();
      } else setError(res.error ?? "Could not save this opening balance.");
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
        <span onClick={openModal}>{trigger}</span>
      ) : (
        <button className="btn btn-primary" onClick={openModal}><Icon name="plus" className="ico" size={16} />Add Opening Balance</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{companyWideOnly ? (editing ? "Edit General Expense Opening Balance" : "General Expense Opening Balance") : (editing ? "Edit Expense Opening Balance" : "Expense Opening Balance")}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <label className="field-label">Category</label>
              <select className="field" value={f.categoryId} onChange={(e) => set("categoryId", e.target.value)}>
                <option value="">Select category…</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>

              {companyWideOnly ? (
                // General Expense is always company-wide (branchId null) — no Head Office/Branch
                // choice to make, matching NewExpenseForm's own general variant having no branch field.
                <>
                  <label className="field-label" style={{ marginTop: 10 }}>Scope</label>
                  <div className="field" style={{ color: "var(--muted)", display: "flex", alignItems: "center" }}>Head Office (General Expense is company-wide)</div>
                </>
              ) : (
                <>
                  {/* Same "Head Office vs Branch" scope pattern NewExpenseForm already uses — a
                      branchId=null opening balance is simply Head Office, exactly like CompanyExpense. */}
                  <label className="field-label" style={{ marginTop: 10 }}>Branch / Scope</label>
                  <div style={{ display: "flex", gap: 16, marginBottom: f.branchId || f.scope === "branch" ? 8 : 0 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                      <input type="radio" name="opening-balance-scope" checked={f.scope !== "branch"} onChange={() => { set("scope", "company"); set("branchId", ""); }} />
                      Head Office
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                      <input type="radio" name="opening-balance-scope" checked={f.scope === "branch"} onChange={() => set("scope", "branch")} />
                      Branch
                    </label>
                  </div>
                  {f.scope === "branch" ? (
                    <select className="field" value={f.branchId} onChange={(e) => set("branchId", e.target.value)}>
                      <option value="">Select branch…</option>
                      {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  ) : (
                    <div className="field" style={{ color: "var(--muted)", display: "flex", alignItems: "center" }}>Head Office</div>
                  )}
                </>
              )}

              <div className="field-row" style={{ marginTop: 10 }}>
                <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Currency</label>
                  <select className="field" value={f.currency} onChange={(e) => set("currency", e.target.value)}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                <div className="fg"><label className="field-label">Opening Balance</label>
                  <div className="cur-input"><span className="pre">{f.currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="decimal" value={f.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Effective Date</label>
                  <input type="date" className="field num" value={f.effectiveDate} onChange={(e) => set("effectiveDate", e.target.value)} /></div>
              </div>

              <label className="field-label" style={{ marginTop: 10 }}>Notes</label>
              <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. Opening expense balance" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save Opening Balance"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
