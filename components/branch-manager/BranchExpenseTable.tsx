import Link from "next/link";
import EmptyState from "@/components/shared/EmptyState";
import Icon from "@/components/shared/Icon";
import { fmtDate, money } from "@/lib/format";
import { sumBranchExpenseRecords, type BranchExpenseRecordRow } from "@/lib/branchExpenseRecords";

// Date · Expense Category · Amount · Description · Actions (2026-10-01 "Branch Manager screen
// redesign"; Description/View columns 2026-10-02 "Complete Branch Expense"). The rows are the
// branch's own BranchExpenseRecord rows — recordkeeping only: no status, no payment, no cash
// column, because the record is none of those; the footer sums are display totals of this list,
// never a balance. "View" opens the record's own details page (own branch only, see that page).
// Desktop: the table; ≤640px: the SAME rows as a card list (.bm-exp-cards) — one render pass, no
// second fetch, nothing hidden: every card carries every field.
export default function BranchExpenseTable({ rows, filtered = false }: { rows: BranchExpenseRecordRow[]; filtered?: boolean }) {
  if (rows.length === 0) {
    return filtered
      ? <EmptyState icon="search" title="No expenses match" description="Try a different search or widen the date range." />
      : <EmptyState icon="file" title="No branch expenses recorded" description="Use New Expense to record what your branch spent. These records never change the branch balance." />;
  }
  const totals = sumBranchExpenseRecords(rows);
  const totalCells = <>{totals.cdf > 0 && <div>{money(totals.cdf, "CDF")}</div>}{totals.usd > 0 && <div>{money(totals.usd, "USD")}</div>}{totals.cdf === 0 && totals.usd === 0 && "—"}</>;
  const href = (r: BranchExpenseRecordRow) => `/branch-manager/expense/${r.id}`;
  return (
    <>
      <div className="card table-wrap bm-desktop-only">
        <table className="bm-exp-table">
          <thead><tr><th>Date</th><th>Expense Category</th><th className="num">Amount</th><th>Description</th><th className="num">Actions</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><span className="num">{fmtDate(r.date)}</span></td>
                <td><span className="prod-cat">{r.categoryName}</span></td>
                <td className="num" style={{ fontWeight: 600 }}>{money(r.amount, r.currency)}</td>
                <td className="t-sub">{r.notes || "—"}</td>
                <td className="num"><Link href={href(r)} className="icon-btn" title="View expense" aria-label={`View expense of ${fmtDate(r.date)}, ${r.categoryName}`}><Icon name="eye" size={15} /></Link></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="report-totals-row">
              <td colSpan={2}>TOTAL (this list)</td>
              <td className="num">{totalCells}</td>
              <td colSpan={2} className="t-sub">Recorded expenses — informational, not a balance</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="bm-exp-cards">
        {rows.map((r) => (
          <Link key={r.id} href={href(r)} className="card bm-exp-card">
            <div className="bm-exp-card-main">
              <div className="bm-exp-card-cat">{r.categoryName}</div>
              <div className="bm-exp-card-date num">{fmtDate(r.date)}</div>
              {r.notes && <div className="bm-exp-card-notes">{r.notes}</div>}
            </div>
            <div className="bm-exp-card-amt num">{money(r.amount, r.currency)}</div>
            <Icon name="chevronDown" size={14} className="bm-exp-card-chev" />
          </Link>
        ))}
        <div className="card bm-exp-card bm-exp-total"><div className="bm-exp-card-main"><div className="bm-exp-card-cat">TOTAL (this list)</div><div className="bm-exp-card-notes">Informational, not a balance</div></div><div className="bm-exp-card-amt num">{totalCells}</div></div>
      </div>
    </>
  );
}
