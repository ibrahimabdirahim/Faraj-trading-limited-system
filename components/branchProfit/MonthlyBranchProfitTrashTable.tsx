"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { restoreMonthlyBranchProfit, type DeletedMonthlyBranchProfitRow } from "@/app/actions";
import { fmtDate, money } from "@/lib/format";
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

// Restore-only — same convention as DeclarationsTrashTable: a submitted Monthly Branch Profit
// entry feeds the running Balance After chain for every later month, so it's only ever
// soft-deleted (see deleteMonthlyBranchProfit's own comment). No permanent-delete action here.
export default function MonthlyBranchProfitTrashTable({ rows }: { rows: DeletedMonthlyBranchProfitRow[] }) {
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
        <thead><tr><th>Branch</th><th>Period</th><th>Net Profit</th><th>Notes</th><th>Deleted</th><th>Deleted By</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="t-name">{r.branchName}</td>
              <td className="t-sub">{MONTH_NAMES[r.month - 1]} {r.year}</td>
              <td className="num">{money(r.amount, r.currency as "CDF" | "USD")}</td>
              <td className="t-sub">{r.notes || "—"}</td>
              <td className="t-sub">{fmtDate(r.deletedAt)}</td>
              <td className="t-sub">{r.deletedByName}</td>
              <td><RowActions row={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
