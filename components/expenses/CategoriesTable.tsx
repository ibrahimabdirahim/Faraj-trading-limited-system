"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { archiveExpenseCategory, reactivateExpenseCategory, deleteExpenseCategory, getExpenseCategoryDetailAction } from "@/app/actions";
import { formatLocalDate } from "@/lib/timezone";
import { money } from "@/lib/format";
import CurrencySelect from "@/components/shared/CurrencySelect";
import type { CurrencyCode } from "@/lib/currencyOptions";
import type { CategoryDisplayAmount } from "@/lib/expenses";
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
  // The same balance in each display currency (undefined = no opening balance and no approved expense → 0): the table shows ONE of them (2026-11-18).
  display?: { CDF: CategoryDisplayAmount; USD: CategoryDisplayAmount };
};

// Category Details (View): the category's complete description is the focus of the dialog (it is deliberately not a table column). The row's own values show
// immediately; the dialog then loads the category's CURRENT saved values from the database (getExpenseCategoryDetailAction) every time it opens, so an edit made
// elsewhere is never shown stale. Nothing here is sample or hardcoded text.
type CategoryDetail = Pick<CategoryRow, "id" | "name" | "code" | "description" | "status" | "createdByName" | "createdAt" | "balances">;
function CategoryDetailModal({ row, tz, onClose }: { row: CategoryRow; tz: string; onClose: () => void }) {
  const [d, setD] = useState<CategoryDetail>(row);
  const [state, setState] = useState<"loading" | "ready" | "gone" | "error">("loading");
  useEffect(() => {
    let live = true;
    getExpenseCategoryDetailAction(row.id)
      .then((fresh) => { if (!live) return; if (fresh) { setD(fresh); setState("ready"); } else setState("gone"); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; if (live) setState("error"); });
    return () => { live = false; };
  }, [row.id]);
  const meta = (label: string, value: React.ReactNode) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", textTransform: "uppercase", marginBottom: 3 }}>{label}</div>
      <div style={{ fontSize: 13.5, fontWeight: 600, overflowWrap: "anywhere" }}>{value}</div>
    </div>
  );
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 640 }} role="dialog" aria-modal="true" aria-label="Category details">
        <div className="modal-head"><Icon name="eye" size={20} stroke={2} /><h3>Category Details</h3><button type="button" className="close" aria-label="Close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
            <div style={{ fontSize: 18, fontWeight: 700, overflowWrap: "anywhere" }}>{d.name}</div>
            <div className="t-sub" style={{ fontFamily: "var(--mono)" }}>{d.code || "No code"}</div>
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", textTransform: "uppercase", marginBottom: 6 }}>Description</div>
          {/* The main focus: roomy, every paragraph and line break preserved, scrolls only when the text is longer than the viewport allows — never truncated. */}
          <div data-testid="category-description" style={{ minHeight: 140, maxHeight: "46vh", overflowY: "auto", padding: "12px 14px", border: "1px solid var(--border)", borderRadius: 12, background: "var(--surface-2)", fontSize: 14, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {d.description.trim() ? d.description : <span style={{ color: "var(--muted)" }}>No description has been entered for this category.</span>}
          </div>
          {state === "loading" && <div className="t-sub" style={{ marginTop: 6 }}>Loading the latest saved details…</div>}
          {state === "error" && <div style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 6 }}>Could not refresh from the server — showing the details loaded with the page.</div>}
          {state === "gone" && <div style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 6 }}>This category no longer exists — showing the details loaded with the page.</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 14, marginTop: 16 }}>
            {meta("Status", <StatusBadge status={d.status} tone={d.status === "Active" ? "approved" : "missing"} />)}
            {/* One line per currency — CDF and USD are never added together. */}
            {meta("Balance", d.balances.length === 0 ? money(0, "CDF") : d.balances.map((b) => <div key={b.currency}>{money(b.amount, b.currency)}</div>))}
            {meta("Created By", d.createdByName)}
            {meta("Created", formatLocalDate(d.createdAt, tz))}
          </div>
        </div>
        <div className="modal-foot"><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

// Confirmation before the existing archive / reactivate action runs. Only the category's status changes — its expenses, balances and history are untouched.
function StatusConfirmModal({ row, busy, onConfirm, onClose }: { row: CategoryRow; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const deactivating = row.status === "Active";
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal" style={{ maxWidth: 420 }} role="dialog" aria-modal="true" aria-label={deactivating ? "Deactivate category" : "Activate category"}>
        <div className="modal-head"><Icon name={deactivating ? "lock" : "unlock"} size={20} stroke={2} /><h3>{deactivating ? `Deactivate "${row.name}"?` : `Activate "${row.name}"?`}</h3><button type="button" className="close" aria-label="Close" disabled={busy} onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 13 }}>
            {deactivating
              ? "The category will become Inactive and will no longer be offered for new expenses."
              : "The category will become Active and can be used for new expenses again."}
            {" "}Existing expense records, balances and history are not changed.
          </p>
        </div>
        <div className="modal-foot"><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>{busy ? "Saving…" : deactivating ? "Deactivate" : "Activate"}</button></div>
      </div>
    </div>
  );
}

function RowActions({ row, allCategories, canEdit, canDelete, tz }: { row: CategoryRow; allCategories: CategoryRow[]; canEdit: boolean; canDelete: boolean; tz: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showView, setShowView] = useState(false);
  const [showStatus, setShowStatus] = useState(false);

  async function doArchive() {
    setBusy(true);
    try {
      await archiveExpenseCategory(row.id);
      toast("Category deactivated", row.name); setShowStatus(false); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not deactivate", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }
  async function doReactivate() {
    setBusy(true);
    try {
      await reactivateExpenseCategory(row.id);
      toast("Category activated", row.name); setShowStatus(false); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not activate", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  // Order: View Details · Edit Category · Activate/Deactivate (· Delete, existing, only for a category with no history and only with delete permission).
  return (
    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", alignItems: "center", flexWrap: "nowrap", whiteSpace: "nowrap" }}>
      <button type="button" className="icon-btn" title="View Details" aria-label="View Details" onClick={() => setShowView(true)}><Icon name="eye" size={15} /></button>
      {canEdit && <NewCategoryForm category={row} existing={allCategories} openingBalances={row.openingBalances} tz={tz} trigger={<button type="button" className="icon-btn" title="Edit Category" aria-label="Edit Category"><Icon name="edit" size={15} /></button>} />}
      {canEdit && <button type="button" className="icon-btn" title="Activate/Deactivate" aria-label={row.status === "Active" ? "Deactivate category" : "Activate category"} disabled={busy} onClick={() => setShowStatus(true)}><Icon name={row.status === "Active" ? "lock" : "unlock"} size={15} /></button>}
      {canDelete && row.expenseCount === 0 && row.openingBalanceCount === 0 && <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}
      {showView && <CategoryDetailModal row={row} tz={tz} onClose={() => setShowView(false)} />}
      {showStatus && <StatusConfirmModal row={row} busy={busy} onConfirm={row.status === "Active" ? doArchive : doReactivate} onClose={() => setShowStatus(false)} />}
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
const BASE_SORTERS = {
  name: (c: CategoryRow) => c.name, code: (c: CategoryRow) => c.code, status: (c: CategoryRow) => c.status,
  user: (c: CategoryRow) => c.createdByName, created: (c: CategoryRow) => new Date(c.createdAt).getTime(),
};
// The Balance column sorts by the amount in the currency being shown (one stable map per currency, as useSortableRows requires).
const SORTERS: Record<CurrencyCode, typeof BASE_SORTERS & { balance: (c: CategoryRow) => number }> = {
  CDF: { ...BASE_SORTERS, balance: (c) => c.display?.CDF.amount ?? 0 },
  USD: { ...BASE_SORTERS, balance: (c) => c.display?.USD.amount ?? 0 },
};

// ONE amount per category in the selected currency. Converted amounts use the saved rate of each expense, else the Finance rate in force on its date (≈, tooltip); a part that has neither is NEVER invented — a category whose
// whole balance could not be converted reads "Not converted", a partly converted one keeps its figure with a ⚠ naming the native amount left out.
function BalanceCell({ c, currency }: { c: CategoryRow; currency: CurrencyCode }) {
  const d = c.display?.[currency];
  if (!d) return <>{money(0, currency)}</>;
  if (d.notConverted !== 0 && d.amount === 0) return <span style={{ color: "var(--muted)" }} title={`${money(d.notConverted, d.notConvertedCurrency)} has no saved exchange rate and Finance had no rate on its date`}>Not converted</span>;
  return (
    <>
      {money(d.amount, currency)}
      {d.estimated && <span className="fp-approx" title="Includes an amount with no saved rate, converted at the Finance exchange rate in force on its date"> ≈</span>}
      {d.notConverted !== 0 && <span className="fp-warn" title={`${money(d.notConverted, d.notConvertedCurrency)} not converted (missing exchange rate) — not in this figure`}> ⚠</span>}
    </>
  );
}

export default function CategoriesTable({ categories, canEdit, canDelete, tz, defaultCurrency = "CDF" }: { categories: CategoryRow[]; canEdit: boolean; canDelete: boolean; tz: string; defaultCurrency?: CurrencyCode }) {
  const [{ q, status }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  // View state only (the shared CurrencySelect); starts at the company's Primary currency.
  const [currency, setCurrency] = useState<CurrencyCode>(defaultCurrency);

  const filtered = useMemo(() => categories.filter((c) => {
    if (q && !c.name.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && c.status !== status) return false;
    return true;
  }), [categories, q, status]);

  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS[currency]);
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
          <div className="fg" style={{ minWidth: 120 }}>
            <label className="field-label">Balance currency</label>
            <CurrencySelect value={currency} onChange={setCurrency} id="expense-categories-currency" />
          </div>
        </div>
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr>{h("Category", "name")}{h("Code", "code")}{h("Status", "status")}{h(`Balance (${currency})`, "balance", "num")}{h("Created By", "user")}{h("Created", "created")}<th style={{ textAlign: "right" }}>Actions</th></tr></thead>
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
                <td><StatusBadge status={c.status} tone={c.status === "Active" ? "approved" : "missing"} /></td>
                {/* ONE amount in the selected currency (2026-11-18); the category's full per-currency balance stays in its Details view. */}
                <td className="num" data-col="balance"><BalanceCell c={c} currency={currency} /></td>
                <td className="t-sub">{c.createdByName}</td>
                <td className="num">{formatLocalDate(c.createdAt, tz)}</td>
                <td style={{ whiteSpace: "nowrap" }}><RowActions row={c} allCategories={categories} canEdit={canEdit} canDelete={canDelete} tz={tz} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
