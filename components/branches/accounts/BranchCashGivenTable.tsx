"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { deleteBranchCashGiven } from "@/app/actions";
import { toast } from "@/lib/toast";
import { fmt, fmtDate, branchCashGivenNumber } from "@/lib/format";

export type BranchCashGivenRow = {
  id: string; seq: number; branchId: string; branchName: string; date: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; createdByName: string;
};

const SORTERS = {
  seq: (r: BranchCashGivenRow) => r.seq, date: (r: BranchCashGivenRow) => r.date, branch: (r: BranchCashGivenRow) => r.branchName,
  cdf: (r: BranchCashGivenRow) => r.amountCdf, usd: (r: BranchCashGivenRow) => r.amountUsd, rate: (r: BranchCashGivenRow) => r.exchangeRate,
  method: (r: BranchCashGivenRow) => r.method, reference: (r: BranchCashGivenRow) => r.referenceNumber, user: (r: BranchCashGivenRow) => r.createdByName,
};

// "Give Cash" records (BranchCashGiven) — cash Faraj handed TO a branch. Listed on the Branch
// Payment page in their OWN card, never mixed into the payments table, so a cash-out can never be
// read as a payment received. Each one increased that branch's outstanding balance and reduced
// Available Cash the moment it was saved; deleting one (password-protected) reverses both.
export default function BranchCashGivenTable({ rows, canDelete }: { rows: BranchCashGivenRow[]; canDelete: boolean }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState<BranchCashGivenRow | null>(null);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) return null;
  const totalCdf = rows.reduce((a, r) => a + r.amountCdf, 0);
  const totalUsd = rows.reduce((a, r) => a + r.amountUsd, 0);
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div className="card-head"><div><h3>Cash Given to Branches</h3><div className="sub">Cash Faraj handed to a branch — increases that branch&apos;s outstanding balance and reduces Available Cash. Not a payment.</div></div></div>
      <div className="table-wrap">
        <table>
          <thead><tr>
            {h("Give Cash #", "seq")}{h("Date", "date")}{h("Branch", "branch")}{h("CDF Given", "cdf", "num")}{h("USD Given", "usd", "num")}{h("Rate", "rate", "num")}
            {h("Method", "method")}{h("Reference", "reference")}{h("User", "user")}<th></th>
          </tr></thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id} title={r.notes || undefined}>
                <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{branchCashGivenNumber(r.seq)}</td>
                <td className="num">{fmtDate(r.date)}</td>
                <td className="t-name">{r.branchName}</td>
                <td className="num">{r.amountCdf > 0 ? `${fmt(r.amountCdf)} CDF` : "—"}</td>
                <td className="num">{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                <td className="num">{r.exchangeRate ?? "—"}</td>
                <td className="t-sub">{r.method}</td>
                <td className="t-sub">{r.referenceNumber || "—"}</td>
                <td className="t-sub">{r.createdByName}</td>
                <td>{canDelete && <button className="icon-btn" title="Delete" aria-label="Delete Give Cash" onClick={() => setDeleting(r)}><Icon name="trash" size={15} /></button>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="report-totals-row">
            <td colSpan={3}>TOTAL GIVEN</td>
            <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} CDF` : "—"}</td>
            <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
            <td colSpan={5}></td>
          </tr></tfoot>
        </table>
      </div>
      {deleting && (
        <ConfirmDeleteModal
          title="Delete this Give Cash record?"
          description={`This reverses it: ${deleting.branchName}'s outstanding balance goes back down by this amount and Available Cash goes back up. This can't be undone.`}
          onClose={() => setDeleting(null)}
          onConfirm={(password) => deleteBranchCashGiven(deleting.id, password)}
          onSuccess={() => { const name = deleting.branchName; setDeleting(null); toast("Give Cash deleted", name); router.refresh(); }}
        />
      )}
    </div>
  );
}
