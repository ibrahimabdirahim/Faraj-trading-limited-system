"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { restoreReport, permanentlyDeleteReport } from "@/app/actions";
import { fmt, fmtDate, reportNumber } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export type TrashedReportRow = {
  id: string;
  date: string;
  branchName: string;
  branchManager: string;
  cashCdf: number;
  cashUsd: number;
  deletedAt: Date;
  deletedByName: string;
};

function RowActions({ row }: { row: TrashedReportRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const number = reportNumber(row.branchName, row.date);

  async function doRestore() {
    setBusy(true);
    try {
      const res = await restoreReport(row.id);
      if (res.ok) { toast("Report restored", `${row.branchName} · ${fmtDate(row.date)}`); router.refresh(); }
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
    <>
      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
        <button className="icon-btn" title="Restore" aria-label="Restore" disabled={busy} onClick={doRestore}><Icon name="transfer" size={15} /></button>
        <button className="icon-btn" title="Delete permanently" aria-label="Delete permanently" disabled={busy} onClick={() => setConfirmPurge(true)}><Icon name="trash" size={15} /></button>
      </div>

      {confirmPurge && (
        <ConfirmDeleteModal
          title={`Permanently delete ${number}?`}
          description="This cannot be undone — the report and its expense lines are removed for good."
          confirmLabel="Delete permanently"
          onClose={() => setConfirmPurge(false)}
          onConfirm={(password) => permanentlyDeleteReport(row.id, password)}
          onSuccess={() => { setConfirmPurge(false); toast("Permanently deleted", `${row.branchName} · ${fmtDate(row.date)}`); router.refresh(); }}
        />
      )}
    </>
  );
}

// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  number: (r: TrashedReportRow) => reportNumber(r.branchName, r.date), date: (r: TrashedReportRow) => r.date, branch: (r: TrashedReportRow) => r.branchName,
  cashCdf: (r: TrashedReportRow) => r.cashCdf, cashUsd: (r: TrashedReportRow) => r.cashUsd,
  deleted: (r: TrashedReportRow) => new Date(r.deletedAt).getTime(), deletedBy: (r: TrashedReportRow) => r.deletedByName,
};

export default function TrashTable({ rows }: { rows: TrashedReportRow[] }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return (
      <div className="card"><div className="empty">
        <Icon name="trash" className="ico" size={44} stroke={1.5} />
        <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>Trash is empty</div>
        <div style={{ margin: "4px auto 0", maxWidth: 360 }}>Deleted daily reports show up here, so nothing is lost by mistake.</div>
      </div></div>
    );
  }

  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>{h("Report #", "number")}{h("Date", "date")}{h("Branch", "branch")}{h("Cash CDF", "cashCdf")}{h("Cash USD", "cashUsd")}{h("Deleted", "deleted")}{h("Deleted By", "deletedBy")}<th></th></tr></thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{reportNumber(r.branchName, r.date)}</td>
              <td className="num">{fmtDate(r.date)}</td>
              <td><div className="t-name">{r.branchName}</div><div className="t-sub">{r.branchManager}</div></td>
              <td className="num">{fmt(r.cashCdf)}</td>
              <td className="num">{r.cashUsd ? "$" + fmt(r.cashUsd) : "—"}</td>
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
