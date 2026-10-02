"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchExpenseRecord } from "@/app/actions";
import { todayInZone } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// "New Expense" (2026-10-01 "Branch Manager screen redesign") — Date, Expense Category, Amount, for
// the manager's OWN branch. The branch is never sent: createBranchExpenseRecord resolves it from the
// authenticated user's assignment. Recordkeeping only — nothing financial reads the saved row.
export default function BranchExpenseForm({ categories, tz, autoOpen = false }: { categories: { id: string; name: string }[]; tz: string; autoOpen?: boolean }) {
  const router = useRouter();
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
          <div className="modal modal-ws" role="dialog" aria-label="New Branch Expense">
            <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>New Branch Expense</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="notice" style={{ marginBottom: 14 }}><Icon name="info" className="ico" size={16} /><div>Record keeping only — a branch expense never changes the branch balance or the company&apos;s cash.</div></div>
              <div className="fg" style={{ maxWidth: 200 }}><label className="field-label">Date</label>
                <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /></div>
              <div className="fg"><label className="field-label">Expense Category</label>
                <select className="field" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Select category…</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select></div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Amount</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 140 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value === "USD" ? "USD" : "CDF")}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
              </div>
              <label className="field-label">Notes / Description (optional)</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {error && <p role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save Expense"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
