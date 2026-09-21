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
import { getGoodsSettlementsPage, getGoodsSettlementsExportData } from "@/app/actions";
import { fmtDate, fmt, fmtQty, goodsSettlementNumber } from "@/lib/format";
import GoodsSettlementRowActions, { type GoodsSettlementRow } from "./GoodsSettlementRowActions";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

const PAGE_SIZE = 300;

type Supplier = { id: string; name: string };
type Branch = { id: string; name: string };

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_TONE = { draft: "missing", submitted: "pending", approved: "approved", rejected: "blocked", cancelled: "blocked" } as const;

const FILTER_DEFAULTS = { q: "", status: "", from: "", to: "" };
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via `new Date(r.date)` (see
// lib/format.ts's fmtDate comment for why that shifts by a day for some browser timezones).
const SORTERS = { date: (r: GoodsSettlementRow) => r.date, cdf: (r: GoodsSettlementRow) => settledAmountsOf(r).cdf, usd: (r: GoodsSettlementRow) => settledAmountsOf(r).usd };

// A settlement's REAL actual paid amounts (2026-09-08 dual-currency redesign — mirrors
// PaymentsTable's own r.amountCdf/r.amountUsd exactly, never a converted equivalent). Legacy rows
// created before the redesign carry amountCdf===amountUsd===0 (the column default), so those fall
// back to the old single-currency totalValue/currency reading — same fallback the server's own
// settleGoodsSettlements (lib/metrics.ts) and getGoodsSettlementsExportData (app/actions.ts) use.
function settledAmountsOf(r: { totalValue: number; currency: string; amountCdf: number; amountUsd: number }): { cdf: number; usd: number } {
  if (r.amountCdf === 0 && r.amountUsd === 0) return { cdf: r.currency === "CDF" ? r.totalValue : 0, usd: r.currency === "USD" ? r.totalValue : 0 };
  return { cdf: r.amountCdf, usd: r.amountUsd };
}

// Compact "Product ×Qty" summary of what a settlement actually covers (2026-09-09) — this list's
// own "Line Items" column previously showed only a bare count, so the goods themselves never
// appeared anywhere a user could see/export/print from this page, even though r.lines already
// carried the real productName/quantity for every row (used by GoodsSettlementDetailModal and
// the edit form already). Mirrors getGoodsSettlementsExportData's own goodsSummary field
// (app/actions.ts) so the on-screen table and its "export everything" path always agree.
function goodsSummaryOf(r: { lines: { productName: string; quantity: number }[] }): string {
  return r.lines.length > 0 ? r.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ") : "—";
}

export default function GoodsSettlementsTable({
  rows: initialRows, suppliers, branches, branchNames, canEdit, canApprove, canDelete, canExport, products, canCreateProduct, tz,
}: {
  rows: GoodsSettlementRow[]; suppliers: Supplier[]; branches: Branch[]; branchNames: Record<string, string>;
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean;
  products: ProductOption[]; canCreateProduct: boolean; tz: string;
}) {
  // useLoadMore both gives "Load more" pagination past the page's own capped initial query
  // (Phase 3 Item 9 — previously there was no way to see settlements beyond the first 300) and
  // already handles the delete-without-router.refresh() case this table needs (see
  // SuppliersTable's own comment: a full route refresh re-suspends this page under the shared
  // app/(app)/suppliers/loading.tsx skeleton, which produced "No settlements match these
  // filters" on delete) via its own render-time resync on a fresh `initialRows` reference.
  const [{ q, status, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, setItems: setRows, hasMore, loading, loadMore } = useLoadMore<GoodsSettlementRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getGoodsSettlementsPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || status || from || to ? { q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined } : null,
  });
  function handleDeleted(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }


  const filtered = useMemo(() => rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (q && !`${r.supplierName} ${branchNames[r.branchId] ?? ""} ${r.notes}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, status, q, branchNames, from, to]);

  // Branch is looked up from branchNames (a prop), so these sorters live in component scope.
  const sorters = useMemo(() => ({
    ...SORTERS,
    seq: (r: GoodsSettlementRow) => r.seq, supplier: (r: GoodsSettlementRow) => r.supplierName,
    branch: (r: GoodsSettlementRow) => branchNames[r.branchId], rate: (r: GoodsSettlementRow) => r.exchangeRate,
    status: (r: GoodsSettlementRow) => r.status,
  }), [branchNames]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, sorters, { key: "date", dir: "desc" });
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Totals over the currently visible (filtered/sorted) rows — an instant fallback while the
  // accurate server-verified total (below) is in flight. Now that this table paginates
  // (useLoadMore), "sum of what's loaded so far" is no longer necessarily the true full-dataset
  // total, exactly like PurchasesTable/PaymentsTable/GoodsReceivedTable.
  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + settledAmountsOf(r).cdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + settledAmountsOf(r).usd, 0), [sorted]);

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getGoodsSettlementsExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, status, from, to]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  // CDF Paid/USD Paid/Rate as explicit real-amount columns (2026-09-08 dual-currency redesign) —
  // both are the settlement's OWN actual amounts (never one converted into the other), mirroring
  // PaymentsTable's own export shape exactly.
  const exportColumns = ["Reference", "Date", "Supplier", "Branch", "Goods / Products", "CDF Paid", "USD Paid", "Rate", "Status", "Notes"];
  const exportRows = sorted.map((r) => { const { cdf, usd } = settledAmountsOf(r); return [goodsSettlementNumber(r.seq), fmtDate(r.date), r.supplierName, branchNames[r.branchId] ?? "—", goodsSummaryOf(r), cdf || "—", usd || "—", r.exchangeRate ?? "—", STATUS_LABEL[r.status] ?? r.status, r.notes || "—"]; });
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching AuditLogTable/PurchasesTable/PaymentsTable.
  const fetchAllExportRows = () => getGoodsSettlementsExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined }).then((data) =>
    data.rows.map((r) => [goodsSettlementNumber(r.seq), fmtDate(r.date), r.supplierName, r.branchName, r.goodsSummary, r.amountCdf || "—", r.amountUsd || "—", r.exchangeRate ?? "—", STATUS_LABEL[r.status] ?? r.status, r.notes || "—"])
  );

  if (rows.length === 0) {
    return <EmptyState icon="truck" title="No goods settlements yet" description="Record a Goods Settlement when a supplier takes physical goods instead of a cash payment." />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap", alignItems: "center" }}>
        {["", "draft", "submitted", "approved", "rejected", "cancelled"].map((s) => (
          <button key={s || "all"} className={`btn ${status === s ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setFilter("status", s)}>
            {s ? STATUS_LABEL[s] : "All"}
          </button>
        ))}
        <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search supplier, branch, notes…" width={260} />
        <input type="date" className="field" style={{ width: "auto" }} value={from} onChange={(e) => setFilter("from", e.target.value)} aria-label="Start date" />
        <span style={{ color: "var(--muted)", fontSize: 12.5 }}>to</span>
        <input type="date" className="field" style={{ width: "auto" }} value={to} onChange={(e) => setFilter("to", e.target.value)} aria-label="End date" />
        {canExport && sorted.length > 0 && <ExportToolbar filename="supplier-goods-settlements" title="Supplier Goods Settlements" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No settlements match these filters" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              {h("Reference", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Supplier", "supplier")}{h("Branch", "branch")}
              <SortableHeader label="CDF Paid" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="USD Paid" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}
              {h("Status", "status")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const { cdf, usd } = settledAmountsOf(r);
                return (
                <tr key={r.id}>
                  <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{goodsSettlementNumber(r.seq)}</td>
                  <td className="num">{fmtDate(r.date)}</td>
                  <td className="t-sub">{r.supplierName}</td>
                  <td className="t-sub">{branchNames[r.branchId] ?? "—"}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{cdf > 0 ? `${fmt(cdf)} FC` : "—"}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{usd > 0 ? `$${fmt(usd, 2)}` : "—"}</td>
                  <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                  <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                  <td><GoodsSettlementRowActions row={r} suppliers={suppliers} branches={branches} branchName={branchNames[r.branchId] ?? "—"} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} products={products} canCreateProduct={canCreateProduct} onDeleted={handleDeleted} tz={tz} /></td>
                </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL SETTLED</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : "—"}</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
