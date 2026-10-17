"use client";
import { useEffect, useMemo, useState } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Pagination from "@/components/shared/Pagination";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { useLoadMore } from "@/lib/useLoadMore";
import { getBranchGoodsSettlementsPage, getBranchGoodsSettlementsExportData } from "@/app/actions";
import { fmtDate, fmt, fmtQty, branchGoodsSettlementNumber } from "@/lib/format";
import BranchGoodsSettlementRowActions, { type BranchGoodsSettlementRow } from "./BranchGoodsSettlementRowActions";

const PAGE_SIZE = 300;

type Branch = { id: string; name: string };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "", from: "", to: "" };
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via `new Date(r.date)` (see
// lib/format.ts's fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = {
  seq: (r: BranchGoodsSettlementRow) => r.seq, date: (r: BranchGoodsSettlementRow) => r.date, branch: (r: BranchGoodsSettlementRow) => r.branchName,
  goods: (r: BranchGoodsSettlementRow) => r.lines.map((l) => l.productName.trim().toLowerCase()).sort().join(", "),
  cdf: (r: BranchGoodsSettlementRow) => r.amountCdf, usd: (r: BranchGoodsSettlementRow) => r.amountUsd, rate: (r: BranchGoodsSettlementRow) => r.exchangeRate,
  status: (r: BranchGoodsSettlementRow) => r.status,
};

// Compact "Product ×Qty" summary of what a settlement actually returns (purely descriptive —
// never the settlement's own financial effect, which is always amountCdf/amountUsd) — mirrors
// getBranchGoodsSettlementsExportData's own goodsSummary field (app/actions.ts) so the on-screen
// table and its "export everything" path always agree.
function goodsSummaryOf(r: { lines: { productName: string; quantity: number }[] }): string {
  return r.lines.length > 0 ? r.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ") : "—";
}

export default function BranchGoodsSettlementsTable({
  rows: initialRows, branches, canEdit, canApprove, canDelete, canExport, tz, lockPrices = false,
}: {
  rows: BranchGoodsSettlementRow[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; tz: string;
  lockPrices?: boolean; // Branch Manager pages — passed through to each row's edit form
}) {
  // useLoadMore gives "Load more" pagination past the page's own capped initial query, same
  // established pattern as GoodsSettlementsTable/BranchDispatchesTable.
  const [{ q, status, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<BranchGoodsSettlementRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getBranchGoodsSettlementsPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || status || from || to ? { q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined } : null,
  });


  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.branchName} ${r.notes}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, status, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Totals over the currently visible (filtered/sorted) rows — an instant fallback while the
  // accurate server-verified total (below) is in flight, same convention every other paginated
  // table in this app follows.
  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + r.amountCdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + r.amountUsd, 0), [sorted]);

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getBranchGoodsSettlementsExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, status, from, to]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  // CDF Settled/USD Settled/Rate as explicit real-amount columns — both are the settlement's OWN
  // actual amounts (never one converted into the other), mirroring GoodsSettlementsTable's own
  // export shape exactly.
  const exportColumns = ["Reference", "Date", "Branch", "Goods Returned", "CDF Settled", "USD Settled", "Rate", "Status", "Notes"];
  const exportRows = sorted.map((r) => [branchGoodsSettlementNumber(r.seq), fmtDate(r.date), r.branchName, goodsSummaryOf(r), r.amountCdf || "—", r.amountUsd || "—", r.exchangeRate ?? "—", STATUS_LABEL[r.status] ?? r.status, r.notes || "—"]);
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching GoodsSettlementsTable/BranchDispatchesTable.
  const fetchAllExportRows = () => getBranchGoodsSettlementsExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined }).then((data) =>
    data.rows.map((r) => [branchGoodsSettlementNumber(r.seq), fmtDate(r.date), r.branchName, r.goodsSummary, r.amountCdf || "—", r.amountUsd || "—", r.exchangeRate ?? "—", STATUS_LABEL[r.status] ?? r.status, r.notes || "—"])
  );

  if (rows.length === 0) {
    return <EmptyState icon="truck" title="No goods settlements yet" description="Record a Goods Settlement when a branch settles what it owes with physical goods returned to Central Stock." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {["", "draft", "submitted", "approved", "rejected", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setFilter("status", s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search branch, notes…" width={260} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        {canExport && sorted.length > 0 && <ExportToolbar filename="branch-goods-settlements" title="Branch Goods Settlements" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No settlements match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              {h("Reference", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Branch", "branch")}
              {h("Goods Returned", "goods")}
              <SortableHeader label="CDF Settled" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="USD Settled" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}
              {h("Status", "status")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{branchGoodsSettlementNumber(r.seq)}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-sub">{r.branchName}</td>
                  <td className="t-sub">{goodsSummaryOf(r)}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{r.amountCdf > 0 ? `${fmt(r.amountCdf)} FC` : "—"}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{r.amountUsd > 0 ? `$${fmt(r.amountUsd, 2)}` : "—"}</td>
                  <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                  <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                  <td><BranchGoodsSettlementRowActions row={r} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} lockPrices={lockPrices} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL SETTLED</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : "—"}</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td colSpan={2}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
