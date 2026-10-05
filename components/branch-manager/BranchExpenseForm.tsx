"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchExpenseRecord, createBranchExpenseCategory } from "@/app/actions";
import { fmtDate, todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// "New Expense" (2026-10-01 "Branch Manager screen redesign") — Date, Expense Category, Amount, for
// the manager's OWN branch. The branch is never sent: createBranchExpenseRecord resolves it from the
// authenticated user's assignment. Recordkeeping only — nothing financial reads the saved row.
// Categories (2026-10-02 "Independent Branch Manager expense categories"): `categories` is the
// branch's OWN active list (archived ones are never offered). "+ New category" opens an INLINE panel
// inside this same workspace — the date, amount, currency and notes already typed stay exactly as
// they are — and the created category is selected the moment it saves. The server re-checks that
// the category belongs to the session's branch and is active (createBranchExpenseRecord).
// Layout (2026-10-05): the same workspace sections as the Admin expense form (.ws-section — Expense
// Information / Amount / Notes, business date in the header). Presentation only: the fields, their
// validation and what is submitted are unchanged.
export default function BranchExpenseForm({ categories: initialCategories, tz, autoOpen = false }: { categories: { id: string; name: string }[]; tz: string; autoOpen?: boolean }) {
  const router = useRouter();
  const [categories, setCategories] = useState(initialCategories);
  const [catOpen, setCatOpen] = useState(false);
  const [catName, setCatName] = useState("");
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [open, setOpen] = useState(autoOpen); // seeded from the page's own ?new=1 — opens at mount
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false); // a second tap before the state re-renders is ignored too
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(todayInZone(tz));
  const [categoryId, setCategoryId] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"CDF" | "USD">("CDF");
  const [notes, setNotes] = useState("");

  function reset() { setDate(todayInZone(tz)); setCategoryId(""); setAmount(""); setCurrency("CDF"); setNotes(""); setError(null); }

  async function saveCategory() {
    if (catSaving) return;
    setCatError(null);
    const name = catName.replace(/\s+/g, " ").trim();
    if (!name) { setCatError("Enter a category name."); return; }
    setCatSaving(true);
    try {
      const res = await createBranchExpenseCategory({ name });
      if (!res.ok) { setCatError(res.error); return; }
      // Add to the list and select it — the rest of the expense form is untouched.
      setCategories((cs) => (cs.some((c) => c.id === res.id) ? cs : [...cs, { id: res.id, name: res.name }].sort((a, b) => a.name.localeCompare(b.name))));
      setCategoryId(res.id); setCatName(""); setCatOpen(false);
      toast("Category created", `"${res.name}" is now available for your branch.`);
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setCatError("Something went wrong. Please try again.");
    } finally {
      setCatSaving(false);
    }
  }

  async function save() {
    if (inFlight.current) return;
    setError(null);
    const amountNum = parseNum(amount);
    if (!date) { setError("Choose a date."); return; }
    if (!categoryId) { setError("Choose an expense category."); return; }
    if (!(amountNum > 0)) { setError("Amount must be greater than zero."); return; }
    inFlight.current = true; setSaving(true);
    try {
      const res = await createBranchExpenseRecord({ date, categoryId, amount: amountNum, currency, notes: notes || undefined });
      if (!res.ok) { setError(res.error ?? "Could not save the expense."); return; }
      setOpen(false); reset();
      toast(res.duplicate ? "Already saved" : "Expense recorded", "Saved to your branch's expense list (record keeping only)");
      // Drop the dashboard's `?new=1` so a browser refresh shows the list, not an empty form again,
      // then re-read the list with the new row.
      if (autoOpen) router.replace("/branch-manager/expense");
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      inFlight.current = false; setSaving(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={15} stroke={2.2} />New Expense</button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws" role="dialog" aria-modal="true" aria-labelledby="bxf-title">
            <div className="modal-head"><Icon name="file" size={20} stroke={2} />
              <div className="ws-title"><h3 id="bxf-title">New Branch Expense</h3><div className="ws-subtitle">Record keeping only — a branch expense never changes the branch balance or the company&apos;s cash</div></div>
              <div className="ws-meta"><Icon name="history" size={18} /><div><b>Business Date: {date ? fmtDate(date) : "—"}</b><span>{tz}</span></div></div>
              <button type="button" className="close" aria-label="Close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="branch" size={18} /></span><div><h4>Expense Information</h4><p>When it was spent and which of your branch&apos;s categories it belongs to</p></div></div>
                <div className="field-row">
                  <div className="fg"><label className="field-label" htmlFor="bxf-date">Date</label>
                    <input id="bxf-date" type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                  <div className="fg"><label className="field-label" htmlFor="bxf-category">Expense Category</label>
                    {categories.length === 0 && !catOpen ? (
                      <div className="bx-cat-empty"><Icon name="info" size={15} /><span>Your branch has no expense categories yet.</span>
                        <button type="button" className="btn btn-primary" onClick={() => { setCatError(null); setCatOpen(true); }}><Icon name="plus" className="ico" size={14} />Create the first category</button></div>
                    ) : (
                      <div className="bx-cat-row">
                        <select id="bxf-category" className="field" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} disabled={catOpen}>
                          <option value="">Select category…</option>
                          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        {!catOpen && <button type="button" className="btn" onClick={() => { setCatError(null); setCatOpen(true); }}><Icon name="plus" className="ico" size={14} />New category</button>}
                      </div>
                    )}
                  </div>
                </div>
                {catOpen && (
                  <div className="bx-cat-new" role="group" aria-label="New category">
                    <label className="field-label" htmlFor="bxf-catname">New category name</label>
                    <div className="bx-cat-row">
                      <input id="bxf-catname" className="field" value={catName} maxLength={60} placeholder="e.g. Fuel" autoFocus onChange={(e) => setCatName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveCategory(); } }} />
                      <button type="button" className="btn btn-primary" disabled={catSaving} onClick={saveCategory}>{catSaving ? "Saving…" : "Save category"}</button>
                      <button type="button" className="btn" disabled={catSaving} onClick={() => { setCatOpen(false); setCatName(""); setCatError(null); }}>Cancel</button>
                    </div>
                    {catError && <p role="alert" className="bx-cat-error">{catError}</p>}
                    <div className="t-sub" style={{ marginTop: 6 }}>Only for your branch. The same name can&apos;t be used twice here (case and spacing don&apos;t matter).</div>
                  </div>
                )}
              </section>

              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-good"><Icon name="download" size={18} /></span><div><h4>Amount</h4><p>One amount in one currency, exactly as it was spent — never converted</p></div></div>
                <div className="field-row" style={{ marginBottom: 0 }}>
                  <div className="fg" style={{ maxWidth: 150 }}><label className="field-label" htmlFor="bxf-currency">Currency</label>
                    <select id="bxf-currency" className="field" value={currency} onChange={(e) => setCurrency(e.target.value === "USD" ? "USD" : "CDF")}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                  <div className="fg"><label className="field-label" htmlFor="bxf-amount">Amount ({currency})</label>
                    <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input id="bxf-amount" className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                </div>
              </section>

              <section className="ws-section">
                <div className="ws-section-head"><span className="ws-section-ico tone-purple"><Icon name="edit" size={18} /></span><div><h4>Notes / Description</h4><p>Optional — what the expense was for</p></div></div>
                <textarea id="bxf-notes" className="field" rows={3} aria-label="Notes / Description (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any comment about this expense…" />
              </section>
              {error && <p role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save Expense"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
