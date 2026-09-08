"use client";
import { useEffect, useMemo, useState } from "react";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import Pagination from "@/components/shared/Pagination";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import { useLoadMore } from "@/lib/useLoadMore";
import { getBranchGoodsDispatchesPage, getBranchGoodsDispatchesExportData } from "@/app/actions";
import { fmtDate, fmt, money, branchDispatchNumber } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import BranchDispatchRowActions, { type BranchDispatchRow } from "./BranchDispatchRowActions";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

const PAGE_SIZE = 300;

type Branch = { id: string; name: string };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "", from: "", to: "" };
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via `new Date(r.date)` (see
// lib/format.ts's fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = { date: (r: BranchDispatchRow) => r.date, value: (r: BranchDispatchRow) => r.totalValue };

export default function BranchDispatchesTable({
  rows: initialRows, branches, canEdit, canApprove, canDelete, canExport, products, canCreateProduct,
}: {
  rows: BranchDispatchRow[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean;
  products: ProductOption[]; canCreateProduct: boolean;
}) {
  // useLoadMore gives "Load more" pagination past the page's own capped initial query (previously
  // there was no way to see dispatches beyond the first 300) and also handles the delete-without-
  // router.refresh() case this table needs via its own render-time resync on a fresh
  // `initialRows` reference.
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<BranchDispatchRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getBranchGoodsDispatchesPage,
  });
  const [{ q, status, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);

  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.branchName} ${r.notes}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, status, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<BranchDispatchRow, "date" | "value">(filtered, SORTERS, { key: "date", dir: "desc" });

  // Totals over the currently visible (filtered/sorted) rows — an instant fallback while the
  // accurate server-verified total (below) is in flight. Now that this table paginates
  // (useLoadMore), "sum of what's loaded so far" is no longer necessarily the true full-dataset
  // total.
  const clientTotalCdf = useMemo(() => sorted.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.totalValue, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.filter((r) => r.currency === "USD").reduce((a, r) => a + r.totalValue, 0), [sorted]);

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getBranchGoodsDispatchesExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, status, from, to]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  // Exchange Rate/Equivalent are purely informational — the transaction's own snapshotted rate
  // (never today's current rate), "—" when none was recorded. Never rolled into totalCdf/totalUsd
  // above, which stay currency-separated exactly as before this column existed.
  const exportColumns = ["Reference", "Date", "Warehouse", "Branch", "Value", "Currency", "Exchange Rate", "Equivalent", "Line Items", "Status", "Notes"];
  const exportRows = sorted.map((r) => {
    const equivalent = r.exchangeRate ? convertOneWay(r.totalValue, r.currency as "CDF" | "USD", r.exchangeRate) : null;
    const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
    return [
      branchDispatchNumber(r.seq), fmtDate(r.date), r.warehouseName || "—", r.branchName, r.totalValue, r.currency,
      r.exchangeRate ?? "—", equivalent !== null ? `${otherCurrency} ${equivalent.toLocaleString()}` : "—",
      r.lines.length, STATUS_LABEL[r.status] ?? r.status, r.notes || "—",
    ];
  });
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching the Supplier tables' own established pattern.
  const fetchAllExportRows = () => getBranchGoodsDispatchesExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined }).then((data) =>
    data.rows.map((r) => {
      const equivalent = r.exchangeRate ? convertOneWay(r.totalValue, r.currency as "CDF" | "USD", r.exchangeRate) : null;
      const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
      return [
        branchDispatchNumber(r.seq), fmtDate(r.date), r.warehouseName || "—", r.branchName, r.totalValue, r.currency,
        r.exchangeRate ?? "—", equivalent !== null ? `${otherCurrency} ${equivalent.toLocaleString()}` : "—",
        r.lineCount, STATUS_LABEL[r.status] ?? r.status, r.notes || "—",
      ];
    })
  );

  if (rows.length === 0) {
    return <EmptyState icon="truck" title="No goods dispatched yet" description="Record a Goods Dispatch when the warehouse sends products to a branch." />;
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
        {canExport && sorted.length > 0 && <ExportToolbar filename="branch-goods-dispatch" title="Branch Goods Dispatch" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No dispatches match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <th>Reference</th>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Warehouse</th>
              <th>Branch</th>
              <SortableHeader label="Value" sortKey="value" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Rate</th><th>Equivalent</th>
              <th>Line Items</th><th>Status</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                // Purely informational — the transaction's own snapshotted rate (never today's
                // current rate), "—" when none was recorded. Never rolled into totalCdf/totalUsd
                // above, which stay currency-separated exactly as before this column existed.
                const equivalent = r.exchangeRate ? convertOneWay(r.totalValue, r.currency as "CDF" | "USD", r.exchangeRate) : null;
                const otherCurrency = r.currency === "USD" ? "CDF" : "USD";
                return (
                  <tr key={r.id}>
                    <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{branchDispatchNumber(r.seq)}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td className="t-sub">{r.warehouseName || "—"}</td>
                    <td className="t-sub">{r.branchName}</td>
                    {/* money() (2026-09-08 fix, replacing a hand-rolled $/FC concatenation that
                        always rounded to 0 decimals) shows USD's real cents when the decimal
                        unit price behind this total isn't a whole number — CDF still rounds to a
                        whole FC exactly as before, same established convention as everywhere
                        else in the app. */}
                    <td className="num" style={{ fontWeight: 600 }}>{money(r.totalValue, r.currency as "CDF" | "USD")}</td>
                    <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                    <td className="num">{equivalent !== null ? `${otherCurrency} ${fmt(equivalent, equivalent % 1 === 0 ? 0 : 2)}` : "—"}</td>
                    <td className="t-sub">{r.lines.length}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                    <td><BranchDispatchRowActions row={r} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} products={products} canCreateProduct={canCreateProduct} /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL DISPATCH VALUE</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : ""}{totalCdf > 0 && totalUsd > 0 ? " · " : ""}{totalUsd > 0 ? `$${fmt(totalUsd, totalUsd % 1 === 0 ? 0 : 2)}` : ""}{totalCdf === 0 && totalUsd === 0 ? "—" : ""}</td>
              <td colSpan={2}></td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
