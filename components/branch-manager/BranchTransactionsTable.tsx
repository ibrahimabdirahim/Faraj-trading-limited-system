import Link from "next/link";
import { branchKindLabel } from "@/lib/branchKindLabel";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import { fmt, fmtDate } from "@/lib/format";
import type { BranchTransactionRow, BranchTransactionKind, BranchTransactionFilters } from "@/lib/branchManagerDashboard";
import { kindStyle } from "./LatestActivityPanel";
import TransactionCards from "./TransactionCards";

function chipHref(filters: Required<BranchTransactionFilters>, kind: string): string {
  const p = new URLSearchParams();
  if (filters.from) p.set("from", filters.from); if (filters.to) p.set("to", filters.to);
  if (filters.status) p.set("status", filters.status); if (filters.q) p.set("q", filters.q);
  if (kind) p.set("kind", kind);
  const qs = p.toString();
  return `/branch-manager/transactions${qs ? `?${qs}` : ""}`;
}

// Plain GET form + chip links — every filter lives in the URL (shareable, back-button friendly)
// and the page re-renders on the server with the same branch-scoped loader. No client state
// holds financial data. Desktop shows a table; ≤640px shows the same rows as cards.
export default function BranchTransactionsTable({ rows, filters, kinds, limit }: { rows: BranchTransactionRow[]; filters: Required<BranchTransactionFilters>; kinds: BranchTransactionKind[]; limit: number }) {
  const hasFilter = !!(filters.from || filters.to || filters.kind || filters.status || filters.q);
  return (
    <div className="bm-page">
      <form method="get" className="card bm-filters">
        {filters.kind && <input type="hidden" name="kind" value={filters.kind} />}
        <div className="bm-filters-top">
          <div className="bm-search"><Icon name="search" size={16} /><input className="field" name="q" placeholder="Search reference, type…" defaultValue={filters.q} aria-label="Search reference" /></div>
          <details className="bm-filter-more" open={!!(filters.from || filters.to || filters.status)}>
            <summary className="btn"><Icon name="filter" className="ico" size={14} />Filter</summary>
            <div className="bm-filter-fields">
              <div className="fg"><label className="field-label" htmlFor="tx-from">From</label><input id="tx-from" className="field" type="date" name="from" defaultValue={filters.from} /></div>
              <div className="fg"><label className="field-label" htmlFor="tx-to">To</label><input id="tx-to" className="field" type="date" name="to" defaultValue={filters.to} /></div>
              <div className="fg"><label className="field-label" htmlFor="tx-status">Status</label>
                <select id="tx-status" className="field" name="status" defaultValue={filters.status}><option value="">All statuses</option><option value="approved">Completed / Approved</option><option value="pending">Pending</option></select></div>
            </div>
          </details>
          <button type="submit" className="btn btn-primary">Apply</button>
          {hasFilter && <Link href="/branch-manager/transactions" className="btn">Clear</Link>}
        </div>
      </form>
      <nav className="bm-chips" aria-label="Transaction type">
        <Link href={chipHref(filters, "")} className={`bm-chip ${!filters.kind ? "active" : ""}`}>All</Link>
        {kinds.map((k) => <Link key={k} href={chipHref(filters, k)} className={`bm-chip ${filters.kind === k ? "active" : ""}`}>{k === "Goods Dispatch" ? "Dispatch" : k === "Goods Settlement" ? "Settlement" : k === "Branch-to-Branch Payment" ? "Branch-to-Branch" : branchKindLabel(k)}</Link>)}
      </nav>
      {rows.length === 0 ? (
        <EmptyState icon="transfer" title="No transactions found" description={hasFilter ? "No transactions match these filters." : "Transactions recorded for your branch will appear here."} />
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <TransactionCards rows={rows} />
          <div className="table-wrap bm-tx bm-desktop-only">
            <table>
              <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th className="num">Amount</th><th>Status</th><th>Recorded</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const s = kindStyle(r.kind);
                  return (
                    <tr key={`${r.kind}-${r.id}`}>
                      <td className="num">{fmtDate(r.date)}</td>
                      <td><span className={`bm-tx-ico tone-${s.tone}`}><Icon name={s.icon} size={12} /></span>{branchKindLabel(r.kind)}</td>
                      <td style={{ fontFamily: "var(--mono)" }}>{r.reference}</td>
                      <td className="num">{r.amountCdf ? `${fmt(r.amountCdf)} CDF` : ""}{r.amountCdf && r.amountUsd ? " + " : ""}{r.amountUsd ? `$${fmt(r.amountUsd, 2)}` : ""}{!r.amountCdf && !r.amountUsd ? "—" : ""}</td>
                      <td><StatusBadge status={r.statusTone} tone={r.statusTone} label={r.status} /></td>
                      <td className="t-sub">{r.relative}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length >= limit && <div className="bm-empty" style={{ padding: "10px 16px" }}>Showing the latest {limit} matching transactions. Narrow the date range to see older ones.</div>}
        </div>
      )}
    </div>
  );
}
