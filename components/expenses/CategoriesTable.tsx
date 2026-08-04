"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { archiveExpenseCategory, reactivateExpenseCategory, deleteExpenseCategory } from "@/app/actions";
import { fmtDate } from "@/lib/format";
import NewCategoryForm from "./NewCategoryForm";

export type CategoryRow = {
  id: string; name: string; code: string | null; description: string; icon: string | null; color: string | null;
  status: string; createdByName: string; createdAt: Date; expenseCount: number;
};

function RowActions({ row, canEdit, canDelete }: { row: CategoryRow; canEdit: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  async function doArchive() {
    setBusy(true);
    try {
      await archiveExpenseCategory(row.id);
      toast("Category archived", row.name); router.refresh();
    } catch {
      toast("Could not archive", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }
  async function doReactivate() {
    setBusy(true);
    try {
      await reactivateExpenseCategory(row.id);
      toast("Category reactivated", row.name); router.refresh();
    } catch {
      toast("Could not reactivate", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {canEdit && <NewCategoryForm category={row} trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>} />}
      {canEdit && (row.status === "Active" ? (
        <button className="icon-btn" title="Archive" aria-label="Archive" disabled={busy} onClick={doArchive}><Icon name="lock" size={15} /></button>
      ) : (
        <button className="icon-btn" title="Reactivate" aria-label="Reactivate" disabled={busy} onClick={doReactivate}><Icon name="unlock" size={15} /></button>
      ))}
      {canDelete && row.expenseCount === 0 && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete "${row.name}"?`}
          description="This category has no expense history, so it can be permanently deleted."
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteExpenseCategory(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Category deleted", row.name); router.refresh(); }}
        />
      )}
    </div>
  );
}

export default function CategoriesTable({ categories, canEdit, canDelete }: { categories: CategoryRow[]; canEdit: boolean; canDelete: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");

  const filtered = useMemo(() => categories.filter((c) => {
    if (q && !c.name.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && c.status !== status) return false;
    return true;
  }), [categories, q, status]);

  if (categories.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="coins" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>No categories yet</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Create categories like Rent, Salaries, and Utilities to organize Head Office expenses.</div>
      </div></div>
    );
  }

  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 200 }}>
            <label className="field-label">Search</label>
            <input className="field" placeholder="Category name…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <select className="field" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">Any status</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          </div>
        </div>
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Category</th><th>Code</th><th>Description</th><th>Status</th><th>Expenses</th><th>Created By</th><th>Created</th><th></th></tr></thead>
          <tbody>
            {filtered.map((c) => (
              <tr key={c.id}>
                <td>
                  <div className="t-name" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {c.icon && <Icon name={c.icon} size={15} style={c.color ? { color: c.color } : undefined} />}
                    {c.name}
                  </div>
                </td>
                <td className="t-sub">{c.code || "—"}</td>
                <td className="t-sub">{c.description || "—"}</td>
                <td><span className={`status ${c.status === "Active" ? "approved" : "missing"}`}><i />{c.status}</span></td>
                <td className="num">{c.expenseCount}</td>
                <td className="t-sub">{c.createdByName}</td>
                <td className="num">{fmtDate(c.createdAt)}</td>
                <td><RowActions row={c} canEdit={canEdit} canDelete={canDelete} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
