"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import EmptyState from "@/components/shared/EmptyState";
import Modal from "@/components/shared/Modal";
import { toast } from "@/lib/toast";
import { createBranchExpenseCategory, updateBranchExpenseCategory, setBranchExpenseCategoryStatus } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { BranchExpenseCategoryRow } from "@/lib/branchExpenseRecords";

// Branch Manager → Expense → Manage Categories (2026-10-02). The branch's OWN category list:
// create, rename, archive (with confirmation), restore; Active and Archived views. Every action
// goes through the own-branch server actions (app/actions.ts) — the branch is never sent from here.
// Archiving never deletes: history keeps the name each record was saved with.
type Row = { id: string; name: string; status: "Active" | "Archived"; recordCount: number };

export default function BranchCategoryManager({ categories, canManage }: { categories: BranchExpenseCategoryRow[]; canManage: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<"Active" | "Archived">("Active");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<Row | null>(null);
  const [editName, setEditName] = useState("");
  const [archiving, setArchiving] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows: Row[] = categories.map((c) => ({ id: c.id, name: c.name, status: c.status, recordCount: c.recordCount }));
  const shown = rows.filter((r) => r.status === view);
  const activeCount = rows.filter((r) => r.status === "Active").length, archivedCount = rows.length - activeCount;

  async function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, okTitle: string, okMsg: string, after: () => void) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const res = await fn();
      if (!res.ok) { setError(res.error); return; }
      toast(okTitle, okMsg); after(); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally { setBusy(false); }
  }
  const create = () => run(() => createBranchExpenseCategory({ name: newName }), "Category created", `"${newName.trim()}" is now available for your branch.`, () => { setNewName(""); setAdding(false); });
  const rename = () => editing && run(() => updateBranchExpenseCategory({ id: editing.id, name: editName }), "Category renamed", "Historical expenses keep the name they were saved with.", () => setEditing(null));
  const restore = (r: Row) => run(() => setBranchExpenseCategoryStatus({ id: r.id, status: "Active" }), "Category restored", `"${r.name}" can be used for new expenses again.`, () => {});

  return (
    <>
      <div className="bm-panel-head" style={{ marginBottom: 12, flexWrap: "wrap", gap: 10 }}>
        <div className="seg" role="tablist" aria-label="Category status">
          <button type="button" role="tab" aria-selected={view === "Active"} className={view === "Active" ? "on" : ""} onClick={() => setView("Active")}>Active ({activeCount})</button>
          <button type="button" role="tab" aria-selected={view === "Archived"} className={view === "Archived" ? "on" : ""} onClick={() => setView("Archived")}>Archived ({archivedCount})</button>
        </div>
        {canManage && !adding && <button type="button" className="btn btn-primary" onClick={() => { setError(null); setAdding(true); }}><Icon name="plus" className="ico" size={15} />Add Category</button>}
      </div>
      {canManage && adding && (
        <div className="card bx-cat-new" style={{ marginBottom: 12 }}>
          <label className="field-label" htmlFor="bxc-new">New category name</label>
          <div className="bx-cat-row">
            <input id="bxc-new" className="field" value={newName} maxLength={60} placeholder="e.g. Fuel, Repairs, Cleaning" autoFocus onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); create(); } }} />
            <button type="button" className="btn btn-primary" disabled={busy} onClick={create}>{busy ? "Saving…" : "Save category"}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => { setAdding(false); setNewName(""); setError(null); }}>Cancel</button>
          </div>
          <div className="t-sub" style={{ marginTop: 6 }}>Only for your branch. A name can&apos;t be used twice here — case and spacing don&apos;t matter.</div>
        </div>
      )}
      {error && <div className="notice" role="alert" style={{ marginBottom: 12, borderColor: "var(--crit)", background: "var(--crit-soft)" }}><Icon name="alert" className="ico" size={16} /><div>{error}</div></div>}
      {shown.length === 0 ? (
        view === "Active"
          ? <EmptyState icon="file" title="No active categories" description={canManage ? "Use Add Category to create the first one for your branch." : "No categories have been created for your branch yet."} />
          : <EmptyState icon="file" title="No archived categories" description="Categories you archive will be listed here; their historical expenses keep their names." />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Category Name</th><th className="num">Expenses</th><th>Status</th>{canManage && <th className="num">Actions</th>}</tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className="t-name">
                    {editing?.id === r.id ? (
                      <div className="bx-cat-row">
                        <input className="field" value={editName} maxLength={60} autoFocus onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); rename(); } }} aria-label="Category name" />
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={rename}>{busy ? "Saving…" : "Save"}</button>
                        <button type="button" className="btn" disabled={busy} onClick={() => { setEditing(null); setError(null); }}>Cancel</button>
                      </div>
                    ) : r.name}
                  </td>
                  <td className="num">{r.recordCount}</td>
                  <td><span className={`status ${r.status === "Active" ? "approved" : "missing"}`}><i />{r.status}</span></td>
                  {canManage && (
                    <td className="num">
                      {editing?.id !== r.id && (
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          {r.status === "Active" ? (
                            <>
                              <button type="button" className="icon-btn" title="Rename" aria-label={`Rename ${r.name}`} onClick={() => { setError(null); setEditing(r); setEditName(r.name); }}><Icon name="edit" size={15} /></button>
                              <button type="button" className="icon-btn" title="Archive" aria-label={`Archive ${r.name}`} onClick={() => { setError(null); setArchiving(r); }}><Icon name="trash" size={15} /></button>
                            </>
                          ) : (
                            <button type="button" className="btn" style={{ padding: "4px 10px", fontSize: 12 }} disabled={busy} onClick={() => restore(r)}><Icon name="history" className="ico" size={13} />Restore</button>
                          )}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {archiving && (
        <Modal icon="alert" title={`Archive "${archiving.name}"?`} onClose={() => { if (!busy) setArchiving(null); }}
          footer={<><button type="button" className="btn" disabled={busy} onClick={() => setArchiving(null)}>Cancel</button><div className="spacer" />
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => archiving && run(() => setBranchExpenseCategoryStatus({ id: archiving.id, status: "Archived" }), "Category archived", `"${archiving.name}" is no longer offered for new expenses.`, () => setArchiving(null))}>{busy ? "Archiving…" : "Archive"}</button></>}>
          <p style={{ margin: 0, fontSize: 13.5 }}>It will no longer be offered for new expenses. {archiving.recordCount > 0 ? `The ${archiving.recordCount} existing expense${archiving.recordCount === 1 ? "" : "s"} filed under it keep their category name.` : "Nothing is deleted."} You can restore it later from the Archived list.</p>
          {error && <p role="alert" className="bx-cat-error">{error}</p>}
        </Modal>
      )}
    </>
  );
}
