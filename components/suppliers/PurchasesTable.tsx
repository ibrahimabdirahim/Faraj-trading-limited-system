"use client";
import { useEffect, useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import Pagination from "@/components/shared/Pagination";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useLoadMore } from "@/lib/useLoadMore";
import { useSortableRows } from "@/lib/useSortableRows";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { deleteSupplierPurchase, voidSupplierPurchase, getSupplierPurchasesPage, getSupplierPurchasesExportData } from "@/app/actions";
import { fmt, fmtDate, todayInZone } from "@/lib/format";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
import RecordPurchaseForm from "./RecordPurchaseForm";
import RecordTransportForm from "./RecordTransportForm";
import type { ExistingTransport } from "./TransportSection";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

const FILTER_DEFAULTS = { q: "", from: "", to: "" };

type Supplier = { id: string; name: string };
type Declarer = { id: string; name: string };
type GoodsReceiptOption = { id: string; supplierId: string; date: string; branchName: string; declarerId?: string | null };

export type PurchaseRow = {
  id: string; version: number; supplierId: string; supplierName: string; date: string; invoiceNumber: string;
  totalAmount: number; currency: string; exchangeRate: number | null; notes: string; createdByName: string;
  dueDate: string | null; attachment: string | null; goodsReceiptId: string | null; declarerId: string | null; declarerName: string | null;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number; declarationFee: number; transportCost?: number }[];
  supplierHasBalance: boolean;
  voided: boolean; voidReason: string;
  transports: ExistingTransport[];
};

const PAGE_SIZE = 300;
// r.date is a "YYYY-MM-DD" string — sorted/compared as a STRING (lexicographic order on
// zero-padded ISO dates is chronological order), never via a Date object (see lib/format.ts's
// fmtDate comment for why that shifts by a day for some browser timezones). Module-level, not
// inline — useSortableRows depends on this staying stable across renders.
// Every sorter reads the row's UNDERLYING value (see sortRows) — never the formatted cell. The USD /
// CDF Amount columns sort by the same real dual-currency effect the cells display (purchaseEffectOf).
const SORTERS = {
  date: (r: PurchaseRow) => r.date, supplier: (r: PurchaseRow) => r.supplierName, declarer: (r: PurchaseRow) => r.declarerName,
  invoice: (r: PurchaseRow) => r.invoiceNumber, dueDate: (r: PurchaseRow) => r.dueDate,
  amount: (r: PurchaseRow) => purchaseEffectOf(r).usd, cdf: (r: PurchaseRow) => purchaseEffectOf(r).cdf,
  rate: (r: PurchaseRow) => r.exchangeRate, user: (r: PurchaseRow) => r.createdByName,
};

// A purchase's REAL dual-currency effect (2026-09-09) — via its own stored exchangeRate (never
// today's), the exact same shared applyCurrencySettlementDirection "both" formula
// settlePurchases (lib/metrics.ts) and the Statement of Account now use, never a second formula.
// Replaces the old "native amount + informational Equivalent string" pair — both real numeric
// columns now, matching PaymentsTable/GoodsSettlementsTable's own dual-currency shape.
function purchaseEffectOf(r: { totalAmount: number; currency: string; exchangeRate: number | null }): { usd: number; cdf: number } {
  return applyCurrencySettlementDirection(r.currency === "CDF" ? r.totalAmount : 0, r.currency === "USD" ? r.totalAmount : 0, "both", r.exchangeRate);
}

function isOverdue(row: PurchaseRow, tz: string): boolean {
  // "Today" here is a genuine live/current-moment comparison (is this due date overdue AS OF
  // RIGHT NOW, for whoever is looking at this) — correctly computed in the COMPANY timezone via
  // todayInZone(tz), never the browser's own ambient reading (see that function's own comment for
  // the real, previously-shipped bug this replaced) — unlike row.dueDate itself, which is a
  // STORED business date and must never be touched with a Date object (see SORTERS above).
  return !!row.dueDate && row.dueDate < todayInZone(tz) && row.supplierHasBalance;
}

// A single "Delete Purchase" action per row, regardless of whether the purchase is still live
// or already voided — the two-icon Void/Delete split this used to be was the actual root cause
// of "delete doesn't work": a live purchase's only destructive-looking icon was Void, which
// reverses its financial effect but deliberately keeps the row visible (marked "Voided") for
// audit history, not removes it — from the user's side that reads as "nothing happened."
// Underneath, this still respects the same safety rule as before: a purchase that already
// affected the supplier's balance is reversed via voidSupplierPurchase (financial effect undone,
// record + reason kept, same as ever), never hard-deleted outright; only an already-voided
// purchase (zero live financial effect) is actually removed from the database, via
// deleteSupplierPurchase. Either way the row disappears from THIS table once it succeeds — see
// PurchasesTable's handleDeleted, a client-side state update (not router.refresh()) so the page
// itself never flashes/reloads, which was the other half of the reported bug.
async function unifiedDeletePurchase(row: PurchaseRow, password: string) {
  if (row.voided) return deleteSupplierPurchase(row.id, password);
  return voidSupplierPurchase(row.id, "Deleted via Purchases page", password);
}

function RowActions({ row, suppliers, declarers, goodsReceipts, canEdit, canDelete, canCreateTransport, products, canCreateProduct, onDeleted, tz }: {
  row: PurchaseRow; suppliers: Supplier[]; declarers: Declarer[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean; canCreateTransport: boolean;
  products: ProductOption[]; canCreateProduct: boolean; tz: string;
  // Updates this table's own client-side row state directly instead of router.refresh() — see
  // PurchasesTable's own comment on why: a full route refresh re-suspends this page under
  // app/(app)/suppliers/loading.tsx, which was the actual cause of "the whole page
  // disappears/reloads" reported against this exact delete flow.
  onDeleted: (id: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {!row.voided && canEdit && (
        <RecordPurchaseForm
          suppliers={suppliers} declarers={declarers} goodsReceipts={goodsReceipts} products={products} canCreateProduct={canCreateProduct} tz={tz}
          purchase={{
            id: row.id, version: row.version, supplierId: row.supplierId, date: row.date, invoiceNumber: row.invoiceNumber,
            totalAmount: row.totalAmount, currency: row.currency, exchangeRate: row.exchangeRate, notes: row.notes,
            dueDate: row.dueDate, attachment: row.attachment, goodsReceiptId: row.goodsReceiptId, declarerId: row.declarerId,
            lines: row.lines, transports: row.transports,
          }}
          canRecordTransport={canCreateTransport}
        />
      )}
      {!row.voided && canCreateTransport && (
        <RecordTransportForm
          purchaseId={row.id} defaultCurrency={row.currency as "CDF" | "USD"} tz={tz}
          lines={row.lines} sourceCurrency={row.currency as "CDF" | "USD"} sourceExchangeRate={row.exchangeRate}
        />
      )}
      {canDelete && <button type="button" className="icon-btn" title="Delete purchase" aria-label="Delete purchase" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete Purchase?"
          description={row.voided
            ? "Permanently removes this voided purchase and its lines. This cannot be undone."
            : "This purchase will be voided: its stock and balance effects are reversed and the record stays visible as Voided for audit. Delete it again to remove it permanently."}
          confirmLabel="Delete Purchase"
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => unifiedDeletePurchase(row, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Purchase deleted successfully", row.supplierName); onDeleted(row.id); }}
        />
      )}
    </div>
  );
}

export default function PurchasesTable({ rows: initialRows, suppliers, declarers = [], goodsReceipts, canEdit, canDelete, canExport, canCreateTransport = false, products, canCreateProduct, tz }: {
  rows: PurchaseRow[]; suppliers: Supplier[]; declarers?: Declarer[]; goodsReceipts: GoodsReceiptOption[]; canEdit: boolean; canDelete: boolean; canExport?: boolean; canCreateTransport?: boolean;
  products: ProductOption[]; canCreateProduct: boolean; tz: string;
}) {
  const [{ q, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<PurchaseRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getSupplierPurchasesPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || from || to ? { q: q || undefined, from: from || undefined, to: to || undefined } : null,
  });

  // Update this table's own client-side row state directly instead of router.refresh() after a
  // delete — a full route refresh re-suspends this page under the shared
  // app/(app)/suppliers/loading.tsx skeleton (header + table replaced entirely) while the
  // server re-fetches, which is what "the whole purchases page disappears/reloads" actually
  // was. The mutation itself already happened server-side (and already calls revalidatePath, so
  // a later real navigation still sees fresh data) — this just keeps the currently-mounted page,
  // its filters, and scroll position untouched, removing only the deleted row.
  function handleDeleted(id: string) {
    setItems((prev) => prev.filter((r) => r.id !== id));
  }

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.supplierName} ${r.invoiceNumber}`.toLowerCase().includes(q.toLowerCase())) return false;
    // Plain string comparison — never round-tripped through Date (see SORTERS' comment above).
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // Totals must reflect the COMPLETE filtered dataset, not just whatever page(s) have been
  // "Load more"-d into the browser — a client-side sum over `sorted` alone silently under-reports
  // the instant a supplier/branch's real record count passes one page. Re-queried server-side
  // whenever the active filters change (debounced, same pattern as AuditLogTable), starting from
  // a same-shape client-side estimate over what's already loaded so the totals row is never blank
  // while the accurate server figure is in flight.
  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    // Fetches on mount too (not just on later filter changes) — the very first render's totals,
    // before any filter is touched, must be just as accurate as any other state.
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getSupplierPurchasesExportData({ q: q || undefined, from: from || undefined, to: to || undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, from, to]);
  const clientTotalCdf = useMemo(() => sorted.filter((r) => !r.voided).reduce((a, r) => a + purchaseEffectOf(r).cdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.filter((r) => !r.voided).reduce((a, r) => a + purchaseEffectOf(r).usd, 0), [sorted]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  const exportColumns = ["Date", "Supplier", "Declarer", "Invoice #", "Due Date", "USD Amount", "CDF Amount", "Exchange Rate", "Recorded By"];
  const exportRows = sorted.map((r) => {
    const eff = purchaseEffectOf(r);
    return [fmtDate(r.date), r.supplierName, r.declarerName ?? "—", r.invoiceNumber || "—", r.dueDate ? fmtDate(r.dueDate) : "—", eff.usd, eff.cdf, r.exchangeRate ?? "—", r.createdByName];
  });
  // Never exports just `sorted` (whatever's currently loaded) — fetches the complete filtered
  // dataset fresh, on every export click, so CSV/Excel/PDF always match the real total.
  const fetchAllExportRows = async () => {
    const data = await getSupplierPurchasesExportData({ q: q || undefined, from: from || undefined, to: to || undefined });
    return data.rows.map((r) => [fmtDate(r.date), r.supplierName, r.declarerName ?? "—", r.invoiceNumber || "—", r.dueDate ? fmtDate(r.dueDate) : "—", r.usdAmount, r.cdfAmount, r.exchangeRate ?? "—", r.createdByName]);
  };

  if (rows.length === 0) {
    return <EmptyState icon="finance" title="No purchases yet" description="Record an invoice to start tracking what's owed to each supplier." />;
  }
  const active = !!(q || from || to);
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search supplier or invoice #…" />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Start date</label>
            <input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">End date</label>
            <input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} />
          </div>
          {active && <button type="button" className="btn" onClick={resetFilters}><Icon name="x" size={14} className="ico" />Reset filters</button>}
          {canExport && <ExportToolbar filename="supplier-purchases" title="Supplier Purchases" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="finance" title="No purchases match these filters" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Supplier", "supplier")}{h("Declarer", "declarer")}{h("Invoice #", "invoice")}{h("Due Date", "dueDate")}
              <SortableHeader label="USD Amount" sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("CDF Amount", "cdf")}{h("Rate", "rate")}{h("Recorded By", "user")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = purchaseEffectOf(r);
                return (
                  <tr key={r.id}>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td className="t-name">
                      {r.supplierName}
                      {r.attachment && <Icon name="file" size={12} style={{ marginLeft: 5, color: "var(--muted)" }} />}
                      {r.voided && (
                        <span className="status blocked" style={{ marginLeft: 6 }} title={`Voided: ${r.voidReason}`}>
                          <i />Voided
                        </span>
                      )}
                      {isOverdue(r, tz) && (
                        <span className="status blocked" style={{ marginLeft: 6 }} title="This supplier has an outstanding balance past this invoice's due date — payments aren't tracked per invoice, so this is an approximation.">
                          <i />Overdue
                        </span>
                      )}
                    </td>
                    <td className="t-sub">{r.declarerName ?? "—"}</td>
                    <td className="t-sub">{r.invoiceNumber || "—"}</td>
                    <td className="t-sub">{r.dueDate ? fmtDate(r.dueDate) : "—"}</td>
                    <td className="num">{eff.usd > 0 ? `$${fmt(eff.usd, 2)}` : "—"}</td>
                    <td className="num">{eff.cdf > 0 ? `${fmt(eff.cdf)} FC` : "—"}</td>
                    <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                    <td className="t-sub">{r.createdByName}</td>
                    <td><RowActions row={r} suppliers={suppliers} declarers={declarers} goodsReceipts={goodsReceipts} canEdit={canEdit} canDelete={canDelete} canCreateTransport={canCreateTransport} products={products} canCreateProduct={canCreateProduct} onDeleted={handleDeleted} tz={tz} /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={5}>TOTAL PURCHASE VALUE</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : "—"}</td>
              <td colSpan={3}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
