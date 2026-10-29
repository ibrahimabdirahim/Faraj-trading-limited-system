"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { archiveExpenseCategory, reactivateExpenseCategory, deleteExpenseCategory } from "@/app/actions";
import { formatLocalDate } from "@/lib/timezone";
import { money } from "@/lib/format";
import NewCategoryForm from "./NewCategoryForm";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const FILTER_DEFAULTS = { q: "", status: "all" };

export type CategoryRow = {
  id: string; name: string; code: string | null; description: string; icon: string | null; color: string | null;
  status: string; createdByName: string; createdAt: Date; expenseCount: number; openingBalanceCount: number;
  // The category's own company-wide (branchId null) opening balances, one row per currency —
  // 2026-09-29 "Add Opening Balance and Currency to Expense Category Edit". Empty when none exist yet.
  openingBalances: { id: string; currency: string; amount: number; effectiveDate: string; notes: string }[];
  // The category's total balance, one line per currency (getExpenseCategoryTotals); empty = no opening balance and no approved expense.
  balances: { currency: "CDF" | "USD"; amount: number }[];
};

function RowActions({ row, allCategories, canEdit, canDelete, tz }: { row: CategoryRow; allCategories: CategoryRow[]; canEdit: boolean; canDelete: boolean; tz: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  async function doArchive() {
    setBusy(true);
    try {
      await archiveExpenseCategory(row.id);
      toast("Category archived", row.name); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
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
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not reactivate", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {canEdit && <NewCategoryForm category={row} existing={allCategories} openingBalances={row.openingBalances} tz={tz} trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>} />}
      {canEdit && (row.status === "Active" ? (
        <button className="icon-btn" title="Archive" aria-label="Archive" disabled={busy} onClick={doArchive}><Icon name="lock" size={15} /></button>
      ) : (
        <button className="icon-btn" title="Reactivate" aria-label="Reactivate" disabled={busy} onClick={doReactivate}><Icon name="unlock" size={15} /></button>
      ))}
      {canDelete && row.expenseCount === 0 && row.openingBalanceCount === 0 && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}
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

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  name: (c: CategoryRow) => c.name, code: (c: CategoryRow) => c.code, description: (c: CategoryRow) => c.description, status: (c: CategoryRow) => c.status,
  balance: (c: CategoryRow) => c.balances.find((b) => b.currency === "CDF")?.amount ?? c.balances[0]?.amount ?? 0, user: (c: CategoryRow) => c.createdByName, created: (c: CategoryRow) => new Date(c.createdAt).getTime(),
};

export default function CategoriesTable({ categories, canEdit, canDelete, tz }: { categories: CategoryRow[]; canEdit: boolean; canDelete: boolean; tz: string }) {
  const [{ q, status }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => categories.filter((c) => {
    if (q && !c.name.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && c.status !== status) return false;
    return true;
  }), [categories, q, status]);

  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (categories.length === 0) {
    return <EmptyState icon="coins" title="No categories yet" description="Create categories like Rent, Salaries, and Utilities to organize Head Office expenses." />;
  }

  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 200 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Category name…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "Active", label: "Active" }, { value: "Inactive", label: "Inactive" }]} />
          </div>
        </div>
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr>{h("Category", "name")}{h("Code", "code")}{h("Description", "description")}{h("Status", "status")}{h("Balance", "balance", "num")}{h("Created By", "user")}{h("Created", "created")}<th></th></tr></thead>
          <tbody>
            {sorted.map((c) => (
              <tr key={c.id}>
                <td>
                  <div className="t-name" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {c.icon && <Icon name={c.icon} size={15} style={c.color ? { color: c.color } : undefined} />}
                    {c.name}
                  </div>
                </td>
                <td className="t-sub">{c.code || "—"}</td>
                <td className="t-sub">{c.description || "—"}</td>
                <td><StatusBadge status={c.status} tone={c.status === "Active" ? "approved" : "missing"} /></td>
                {/* One line per currency — CDF and USD are never added together; a category with no opening balance and no approved expense reads 0. */}
                <td className="num">{c.balances.length === 0 ? money(0, "CDF") : c.balances.map((b) => <div key={b.currency}>{money(b.amount, b.currency)}</div>)}</td>
                <td className="t-sub">{c.createdByName}</td>
                <td className="num">{formatLocalDate(c.createdAt, tz)}</td>
                <td><RowActions row={c} allCategories={categories} canEdit={canEdit} canDelete={canDelete} tz={tz} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
