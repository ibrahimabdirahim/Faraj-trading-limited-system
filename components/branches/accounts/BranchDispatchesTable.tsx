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
import { getBranchGoodsDispatchesPage, getBranchGoodsDispatchesExportData } from "@/app/actions";
import { fmtDate, fmt, branchDispatchNumber } from "@/lib/format";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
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
const SORTERS = {
  seq: (r: BranchDispatchRow) => r.seq, date: (r: BranchDispatchRow) => r.date, warehouse: (r: BranchDispatchRow) => r.warehouseName, branch: (r: BranchDispatchRow) => r.branchName,
  cdf: (r: BranchDispatchRow) => dispatchEffectOf(r).cdf, usd: (r: BranchDispatchRow) => dispatchEffectOf(r).usd, rate: (r: BranchDispatchRow) => r.exchangeRate,
  status: (r: BranchDispatchRow) => r.status,
  // The receipt's underlying state, not the badge: when it was received (empty = not yet).
  receipt: (r: BranchDispatchRow) => r.receivedAt,
};

// A dispatch's REAL dual-currency effect (2026-09-09) — via its own stored exchangeRate (never
// today's), the exact same shared applyCurrencySettlementDirection "both" formula
// foldBranchGoodsBalance (lib/metrics.ts) uses for the balance math, never a second formula.
// Replaces the old "native amount + informational Equivalent string" pair with two real numeric
// columns, matching PurchasesTable/PaymentsTable/GoodsSettlementsTable's own dual-currency shape.
function dispatchEffectOf(r: { totalValue: number; currency: string; exchangeRate: number | null }): { usd: number; cdf: number } {
  return applyCurrencySettlementDirection(r.currency === "CDF" ? r.totalValue : 0, r.currency === "USD" ? r.totalValue : 0, "both", r.exchangeRate);
}
// Compact "Product ×Qty" summary — the goods a dispatch actually covers were previously only a
// bare "Line Items" count; mirrors getBranchGoodsDispatchesExportData's own goodsSummary field
// (app/actions.ts) so the on-screen table and its "export everything" path always agree.
function goodsSummaryOf(r: { lines: { productName: string; quantity: number }[] }): string {
  return r.lines.length > 0 ? r.lines.map((l) => `${l.productName} ×${l.quantity}`).join(", ") : "—";
}

export default function BranchDispatchesTable({
  rows: initialRows, branches, canEdit, canApprove, canDelete, canExport, products, canCreateProduct, tz,
}: {
  rows: BranchDispatchRow[]; branches: Branch[];
  canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean;
  products: ProductOption[]; canCreateProduct: boolean; tz: string;
}) {
  // useLoadMore gives "Load more" pagination past the page's own capped initial query (previously
  // there was no way to see dispatches beyond the first 300) and also handles the delete-without-
  // router.refresh() case this table needs via its own render-time resync on a fresh
  // `initialRows` reference.
  const [{ q, status, from, to }, setFilter] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, hasMore, loading, loadMore } = useLoadMore<BranchDispatchRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getBranchGoodsDispatchesPage,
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
  // accurate server-verified total (below) is in flight. Now that this table paginates
  // (useLoadMore), "sum of what's loaded so far" is no longer necessarily the true full-dataset
  // total. Sums the REAL dual-currency effect (dispatchEffectOf), not just the native amount —
  // matching foldBranchGoodsBalance's own balance math (2026-09-09; previously native-only).
  const clientTotalCdf = useMemo(() => sorted.reduce((a, r) => a + dispatchEffectOf(r).cdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.reduce((a, r) => a + dispatchEffectOf(r).usd, 0), [sorted]);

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

  // USD Amount/CDF Amount/Rate as explicit real-amount columns (2026-09-09) — both are the
  // dispatch's OWN actual dual-currency effect (never one converted into the other as a purely
  // informational display figure), mirroring PurchasesTable/GoodsSettlementsTable's own export
  // shape exactly.
  const exportColumns = ["Reference", "Date", "Warehouse", "Branch", "Goods / Products", "USD Amount", "CDF Amount", "Rate", "Status", "Notes"];
  const exportRows = sorted.map((r) => { const eff = dispatchEffectOf(r); return [branchDispatchNumber(r.seq), fmtDate(r.date), r.warehouseName || "—", r.branchName, goodsSummaryOf(r), eff.usd || "—", eff.cdf || "—", r.exchangeRate ?? "—", STATUS_LABEL[r.status] ?? r.status, r.notes || "—"]; });
  // Never exports just the currently-loaded page(s) — re-queries the complete filtered dataset
  // fresh on every export click, matching the Supplier tables' own established pattern.
  const fetchAllExportRows = () => getBranchGoodsDispatchesExportData({ q: q || undefined, status: status || undefined, from: from || undefined, to: to || undefined }).then((data) =>
    data.rows.map((r) => [branchDispatchNumber(r.seq), fmtDate(r.date), r.warehouseName || "—", r.branchName, r.goodsSummary, r.usdAmount || "—", r.cdfAmount || "—", r.exchangeRate ?? "—", STATUS_LABEL[r.status] ?? r.status, r.notes || "—"])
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
              {h("Reference", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Warehouse", "warehouse")}
              {h("Branch", "branch")}
              <SortableHeader label="USD Amount" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="CDF Amount" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}
              {h("Status", "status")}{h("Receipt", "receipt")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = dispatchEffectOf(r);
                return (
                  <tr key={r.id}>
                    <td className="t-name" style={{ fontFamily: "var(--mono)" }}>{branchDispatchNumber(r.seq)}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td className="t-sub">{r.warehouseName || "—"}</td>
                    <td className="t-sub">{r.branchName}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{eff.usd > 0 ? `$${fmt(eff.usd, eff.usd % 1 === 0 ? 0 : 2)}` : "—"}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{eff.cdf > 0 ? `${fmt(eff.cdf)} FC` : "—"}</td>
                    <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                    <td><StatusBadge status={r.status} tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "missing"} label={STATUS_LABEL[r.status] ?? r.status} /></td>
                    {/* Branch manager's own receipt acknowledgement — separate from Status above
                        (the admin's own approval lifecycle), see BranchDispatchRow.receivedAt's
                        own comment. Only ever meaningful once approved; a draft/submitted/
                        rejected/cancelled dispatch was never offered to the branch to confirm. */}
                    <td>{r.receivedAt ? <StatusBadge status="approved" tone="approved" label={`✓ Received${r.receivedByName ? ` by ${r.receivedByName}` : ""}`} /> : r.status === "approved" ? <StatusBadge status="pending" tone="pending" label="Awaiting branch" /> : "—"}</td>
                    <td><BranchDispatchRowActions row={r} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} products={products} canCreateProduct={canCreateProduct} tz={tz} /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={4}>TOTAL DISPATCH VALUE</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, totalUsd % 1 === 0 ? 0 : 2)}` : "—"}</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : "—"}</td>
              <td colSpan={4}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
