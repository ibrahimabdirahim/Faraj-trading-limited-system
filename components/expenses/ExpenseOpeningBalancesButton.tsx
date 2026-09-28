"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import EmptyState from "@/components/shared/EmptyState";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { deleteExpenseOpeningBalance } from "@/app/actions";
import { fmt, fmtDate, money } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import ExpenseOpeningBalanceForm, { type ExpenseOpeningBalanceRow } from "./ExpenseOpeningBalanceForm";

type Category = { id: string; name: string };
type Branch = { id: string; name: string };
export type ExpenseOpeningBalanceListRow = ExpenseOpeningBalanceRow & { categoryName: string; branchName: string };

function RowActions({ row, categories, branches, canEdit, canDelete, onSaved, tz, companyWideOnly }: {
  row: ExpenseOpeningBalanceListRow; categories: Category[]; branches: Branch[]; canEdit: boolean; canDelete: boolean;
  onSaved: () => void; tz: string; companyWideOnly: boolean;
}) {
  const router = useRouter();
  const [showDelete, setShowDelete] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {canEdit && (
        <ExpenseOpeningBalanceForm
          categories={categories} branches={branches} existing={row} onSaved={onSaved} tz={tz} companyWideOnly={companyWideOnly}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {canDelete && <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setShowDelete(true)}><Icon name="trash" size={15} /></button>}
      {showDelete && (
        <ConfirmDeleteModal
          title={`Delete this opening balance?`}
          description={`"${row.categoryName}" · ${row.branchName} · ${money(row.amount, row.currency as "CDF" | "USD")} will be permanently removed. This can't be undone.`}
          onClose={() => setShowDelete(false)}
          onConfirm={(password) => deleteExpenseOpeningBalance(row.id, password)}
          onSuccess={() => { setShowDelete(false); toast("Opening balance deleted", row.categoryName); onSaved(); router.refresh(); }}
        />
      )}
    </div>
  );
}

// Compact secondary action on the Expenses page (2026-09-09) — opens a modal on the SAME page,
// never a separate page/route, per this feature's own spec. The list + add/edit both live inside
// THIS one always-mounted modal, so ExpenseOpeningBalanceForm's own trigger buttons (rendered as
// plain children here, never inside something that closes itself on the same click) can safely
// use their own simple self-managed open state — no controlled-open plumbing needed, unlike the
// Expense Edit fix this component's sibling required (see NewExpenseForm's own comment for why
// that one case was different: its trigger lived inside a dropdown that unmounted on click).
export default function ExpenseOpeningBalancesButton({
  rows, categories, branches, canCreate, canEdit, canDelete, tz,
  title = "Expense Opening Balances", companyWideOnly = false,
}: {
  rows: ExpenseOpeningBalanceListRow[]; categories: Category[]; branches: Branch[];
  canCreate: boolean; canEdit: boolean; canDelete: boolean; tz: string;
  // 2026-09-28 "General Expense: Add Edit and Opening Balance" — the General Expense tab renders
  // this with title="General Expense Opening Balances" and companyWideOnly, which the caller also
  // enforces by only ever passing branchId-null rows here (this component trusts `rows` as given,
  // same as ExpensesTable trusts its own `rows` prop — it never re-filters by branch itself).
  title?: string; companyWideOnly?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  // Re-fetches this page's server data (rows/categories/branches together) after any add/edit/
  // delete — the same router.refresh() every other list+form pair in this app relies on; this
  // modal's own `open` state survives it because it's client-side state on a component that
  // isn't unmounted by the refresh, exactly like NewExpenseForm staying open through a save.
  function refresh() {
    try { router.refresh(); } catch (err) { if (isNextRedirectError(err)) throw err; if (isStaleActionError(err)) reloadForStaleAction(); }
  }

  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}><Icon name="coins" className="ico" size={15} />{title}</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 760 }}>
            <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{title}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <p style={{ fontSize: 12.5, color: "var(--muted)", margin: 0 }}>
                  {companyWideOnly
                    ? "Set the starting General Expense balance for a category — this is folded into the Expenses Report as an Opening Balance, never as a normal expense transaction (it never touches Available Cash or Cash Flow a second time)."
                    : "Set the starting expense balance for a category/branch/currency — this is folded into the Expenses Report as Opening Balance, never as a normal expense transaction."}
                </p>
                {canCreate && <ExpenseOpeningBalanceForm categories={categories} branches={branches} onSaved={refresh} tz={tz} companyWideOnly={companyWideOnly} />}
              </div>
              {rows.length === 0 ? (
                <EmptyState icon="coins" title="No opening balances yet" description={companyWideOnly ? "Add one to give a General Expense category a real starting figure instead of assuming it began at zero." : "Add one to give a category/branch a real starting figure instead of assuming it began at zero."} />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Category</th>{!companyWideOnly && <th>Branch</th>}<th>Currency</th><th>Opening Balance</th><th>Effective Date</th><th>Notes</th><th></th></tr></thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.id}>
                          <td className="t-name">{r.categoryName}</td>
                          {!companyWideOnly && <td className="t-sub">{r.branchName}</td>}
                          <td className="t-sub">{r.currency}</td>
                          <td className="num" style={{ fontWeight: 600 }}>{r.currency === "USD" ? `$${fmt(r.amount, 2)}` : `${fmt(r.amount)} FC`}</td>
                          <td className="num">{fmtDate(r.effectiveDate)}</td>
                          <td className="t-sub">{r.notes || "—"}</td>
                          <td><RowActions row={r} categories={categories} branches={branches} canEdit={canEdit} canDelete={canDelete} onSaved={refresh} tz={tz} companyWideOnly={companyWideOnly} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}
