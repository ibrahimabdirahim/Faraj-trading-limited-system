"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { restoreMonthlyBranchProfit, type DeletedMonthlyBranchProfitRow } from "@/app/actions";
import { money } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function RowActions({ row }: { row: DeletedMonthlyBranchProfitRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function doRestore() {
    setBusy(true);
    try {
      const res = await restoreMonthlyBranchProfit(row.id);
      if (res.ok) { toast("Profit entry restored", `${row.branchName} · ${MONTH_NAMES[row.month - 1]} ${row.year}`); router.refresh(); }
      else toast("Could not restore", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not restore", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button className="icon-btn" title="Restore" aria-label="Restore" disabled={busy} onClick={doRestore}><Icon name="transfer" size={15} /></button>
    </div>
  );
}

// Restore-only — a submitted Monthly Branch Profit entry feeds the running Balance After chain
// for every later month, so it's only ever soft-deleted (see deleteMonthlyBranchProfit's own
// comment). No permanent-delete action here.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  branch: (r: DeletedMonthlyBranchProfitRow) => r.branchName, period: (r: DeletedMonthlyBranchProfitRow) => r.year * 100 + r.month,
  amount: (r: DeletedMonthlyBranchProfitRow) => r.amount, notes: (r: DeletedMonthlyBranchProfitRow) => r.notes,
  deleted: (r: DeletedMonthlyBranchProfitRow) => new Date(r.deletedAt).getTime(), deletedBy: (r: DeletedMonthlyBranchProfitRow) => r.deletedByName,
};

export default function MonthlyBranchProfitTrashTable({ rows, tz }: { rows: DeletedMonthlyBranchProfitRow[]; tz: string }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="trash" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>Trash is empty</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Deleted Monthly Branch Profit entries show up here, so Branch Performance history is never lost by mistake.</div>
      </div></div>
    );
  }

  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>{h("Branch", "branch")}{h("Period", "period")}{h("Net Profit", "amount")}{h("Notes", "notes")}{h("Deleted", "deleted")}{h("Deleted By", "deletedBy")}<th></th></tr></thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td className="t-name">{r.branchName}</td>
              <td className="t-sub">{MONTH_NAMES[r.month - 1]} {r.year}</td>
              <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
              <td className="t-sub">{r.notes || "—"}</td>
              <td className="t-sub">{formatLocalDate(r.deletedAt, tz)}</td>
              <td className="t-sub">{r.deletedByName}</td>
              <td><RowActions row={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
