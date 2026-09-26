"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createExpenseCategory } from "@/app/actions";
import { EXPENSE_CATEGORY_NAME_MAX, categoryNameError, normalizeCategoryName, findDuplicateCategory } from "@/lib/expenseCategoryName";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// The small "Add Category" dialog the New Expense form opens from its Category select (2026-09-27) — a
// dialog above the expense form, so the user never leaves it and none of its fields are touched. It
// creates the category through the EXISTING createExpenseCategory action (server-enforced permission,
// validation and case/whitespace-insensitive duplicate check — the same rules the Categories page
// gets; the client pre-check below just gives the message sooner) and hands the created category to
// `onCreated`, which selects it. Enter saves; Cancel, ×, and the backdrop close it without creating anything.
export default function AddExpenseCategoryDialog({ existing, onCreated, onClose }: {
  existing: { id: string; name: string }[]; onCreated: (category: { id: string; name: string }) => void; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    const problem = categoryNameError(name) ?? (findDuplicateCategory(existing, name) ? "A category with this name already exists." : null);
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      const res = await createExpenseCategory({ name, code: "", description: "", icon: "", color: "" });
      if (res.ok && res.id) {
        const created = { id: res.id, name: res.name ?? normalizeCategoryName(name) };
        toast("Category added", created.name);
        onCreated(created);
      } else setError(res.error ?? "Could not create this category.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    // z-index 150: above the expense form's own overlay (100), below toasts (200).
    <div className="overlay" style={{ zIndex: 150 }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal" style={{ maxWidth: 420 }} role="dialog" aria-modal="true" aria-labelledby="add-category-title" onSubmit={save}>
        <div className="modal-head"><Icon name="plus" size={20} stroke={2} /><h3 id="add-category-title">Add Category</h3>
          <button type="button" className="close" aria-label="Close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <label className="field-label" htmlFor="new-category-name">Category Name</label>
          <input id="new-category-name" className="field" autoFocus maxLength={EXPENSE_CATEGORY_NAME_MAX} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="e.g. Rent" aria-invalid={!!error} aria-describedby={error ? "new-category-error" : undefined} />
          {error && <p id="new-category-error" role="alert" style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot"><button type="button" className="btn" onClick={onClose}>Cancel</button><div className="spacer" /><button type="submit" className="btn btn-primary" disabled={saving || !name.trim()}>{saving ? "Saving…" : "Save Category"}</button></div>
      </form>
    </div>
  );
}
