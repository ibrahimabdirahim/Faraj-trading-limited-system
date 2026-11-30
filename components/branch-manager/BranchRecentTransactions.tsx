import Link from "next/link";
import { branchKindLabel } from "@/lib/branchKindLabel";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import { fmt, fmtDate } from "@/lib/format";
import type { Section, BranchTransactionRow } from "@/lib/branchManagerDashboard";
import { WidgetError } from "./WidgetErrorBoundary";
import { kindStyle } from "./LatestActivityPanel";
import TransactionCards from "./TransactionCards";

export default function BranchRecentTransactions({ transactions }: { transactions: Section<BranchTransactionRow[]> }) {
  return (
    <div className="card bm-panel">
      <div className="bm-panel-head"><h3>Recent Transactions</h3><Link href="/branch-manager/transactions" className="bm-link">View all →</Link></div>
      {!transactions.ok ? <WidgetError /> : transactions.data.length === 0 ? (
        <div className="bm-empty">No transactions found</div>
      ) : (
        <>
        <TransactionCards rows={transactions.data} />
        <div className="table-wrap bm-tx bm-desktop-only">
          <table>
            <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th className="num">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {transactions.data.map((r) => {
                const s = kindStyle(r.kind);
                return (
                  <tr key={`${r.kind}-${r.id}`}>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td><span className={`bm-tx-ico tone-${s.tone}`}><Icon name={s.icon} size={12} /></span>{branchKindLabel(r.kind)}</td>
                    <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{r.reference}</td>
                    <td className="num">{r.amountCdf ? `${fmt(r.amountCdf)} CDF` : ""}{r.amountCdf && r.amountUsd ? " + " : ""}{r.amountUsd ? `$${fmt(r.amountUsd, 2)}` : ""}{!r.amountCdf && !r.amountUsd ? "—" : ""}</td>
                    <td><StatusBadge status={r.statusTone} tone={r.statusTone} label={r.status} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
