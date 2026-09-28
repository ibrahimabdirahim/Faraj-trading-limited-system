"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createExpenseCategory, updateExpenseCategory } from "@/app/actions";
import { EXPENSE_CATEGORY_NAME_MAX, categoryNameError, findDuplicateCategory } from "@/lib/expenseCategoryName";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// A curated subset of components/shared/Icon.tsx's existing names — not every icon makes
// sense for an expense category, so this keeps the picker short and relevant rather than
// dumping all ~50 names into one dropdown.
const ICON_OPTIONS = ["coins", "finance", "building", "truck", "box", "inventory", "file", "chart", "users", "printer"];

type Category = { id: string; name: string; code: string | null; description: string; icon: string | null; color: string | null };
const EMPTY = { name: "", code: "", description: "", icon: "", color: "" };

// existing (2026-09-28 "Expense Category Management") — the same duplicate-name pre-check
// AddExpenseCategoryDialog already gives a faster message with, here for both Add and Edit. The
// server (createExpenseCategory/updateExpenseCategory) re-checks against the live table regardless
// — this is never trusted as the actual guarantee, only a quicker error before the round trip.
export default function NewCategoryForm({ category, existing = [], trigger }: { category?: Category; existing?: { id: string; name: string }[]; trigger?: React.ReactNode }) {
  const router = useRouter();
  const editing = !!category;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(category ? { name: category.name, code: category.code ?? "", description: category.description, icon: category.icon ?? "", color: category.color ?? "" } : EMPTY);
  const set = (k: keyof typeof EMPTY, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setError(null);
    const others = editing ? existing.filter((c) => c.id !== category.id) : existing;
    const problem = categoryNameError(f.name) ?? (findDuplicateCategory(others, f.name) ? (editing ? "Another category already has this name." : "A category with this name already exists.") : null);
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      const res = editing ? await updateExpenseCategory({ ...f, id: category.id }) : await createExpenseCategory(f);
      if (res.ok) {
        setOpen(false);
        if (!editing) setF(EMPTY);
        toast(editing ? "Category updated" : "Category created", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not save this category.");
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
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create category"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
