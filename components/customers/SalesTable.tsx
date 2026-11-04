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
import { voidCustomerSale, getCustomerSalesPage, getCustomerSalesExportData } from "@/app/actions";
import { fmt, fmtDate } from "@/lib/format";
import { applyCurrencySettlementDirection } from "@/lib/currencySettlementMath";
import RecordSaleForm from "./RecordSaleForm";
import SaleDetailModal from "./SaleDetailModal";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";

const FILTER_DEFAULTS = { q: "", from: "", to: "" };

type Customer = { id: string; name: string; balanceCdf: number; balanceUsd: number; openingCdf?: number; openingUsd?: number };

export type SaleRow = {
  id: string; version: number; seq: number; customerId: string; customerName: string; date: string; referenceNumber: string;
  amountCdf: number; amountUsd: number; currency: string; exchangeRate: number | null; notes: string; createdByName: string;
  stockAccounted: boolean;
  branchId: string | null; branchName: string | null; // null = a company-wide (historical or all-branches) sale
  lines: { productId: string | null; productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number }[];
  voided: boolean; voidReason: string;
};

const PAGE_SIZE = 300;
const SORTERS = {
  seq: (r: SaleRow) => r.seq, date: (r: SaleRow) => r.date, customer: (r: SaleRow) => r.customerName,
  products: (r: SaleRow) => r.lines.map((l) => l.productName.trim().toLowerCase()).sort().join(", "),
  quantity: (r: SaleRow) => r.lines.reduce((a, l) => a + l.quantity, 0),
  // The same real dual-currency effect the USD / CDF cells display (saleEffectOf).
  usd: (r: SaleRow) => saleEffectOf(r).usd, cdf: (r: SaleRow) => saleEffectOf(r).cdf, rate: (r: SaleRow) => r.exchangeRate,
  status: (r: SaleRow) => (r.voided ? "voided" : "recorded"),
};

// A sale's REAL dual-currency effect via its own stored exchangeRate — same shared
// applyCurrencySettlementDirection "both" formula settleSales (lib/customers.ts) uses, never a
// second formula. A sale now carries genuine dual amounts directly (2026-09-13 redesign, same
// shape as CustomerPayment) — no more currency-conditional single-amount trick.
function saleEffectOf(r: { amountCdf: number; amountUsd: number; exchangeRate: number | null }): { usd: number; cdf: number } {
  return applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, "both", r.exchangeRate);
}

// §6/§15 of the Customers feature spec: Actions are View / Edit / Void — deliberately no separate
// hard "Delete" button (unlike PurchasesTable's own unified void-or-delete shortcut), since the
// spec never asks for one; deleteCustomerSale stays available server-side as a safety valve for
// an already-voided row, without a dedicated UI hook in this pass.
function RowActions({ row, customers, products, canCreateProduct, canEdit, canDelete, onVoided, tz, branches, allBranches }: {
  row: SaleRow; customers: Customer[]; products: ProductOption[]; canCreateProduct: boolean; canEdit: boolean; canDelete: boolean; branches: { id: string; name: string }[]; allBranches: boolean;
  onVoided: (id: string) => void; tz: string;
}) {
  const [showView, setShowView] = useState(false);
  const [confirmVoid, setConfirmVoid] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button type="button" className="icon-btn" title="View" aria-label="View" onClick={() => setShowView(true)}><Icon name="eye" size={15} /></button>
      {!row.voided && canEdit && (
        <RecordSaleForm
          customers={customers} products={products} canCreateProduct={canCreateProduct} tz={tz} branches={branches} allBranches={allBranches}
          sale={{ branchId: row.branchId,
            id: row.id, version: row.version, customerId: row.customerId, date: row.date, referenceNumber: row.referenceNumber,
            currency: row.currency, amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate, notes: row.notes, lines: row.lines, stockAccounted: row.stockAccounted,
          }}
        />
      )}
      {!row.voided && canDelete && <button type="button" className="icon-btn" title="Void sale" aria-label="Void sale" onClick={() => setConfirmVoid(true)}><Icon name="trash" size={15} /></button>}
      {confirmVoid && (
        <ConfirmDeleteModal
          title="Void this sale?"
          description="This reverses the sale's effect on the customer's balance and keeps the record for audit history. This cannot be undone."
          confirmLabel="Void Sale"
          onClose={() => setConfirmVoid(false)}
          onConfirm={(password) => voidCustomerSale(row.id, "Voided via Sales page", password)}
          onSuccess={() => { setConfirmVoid(false); toast("Sale voided", row.customerName); onVoided(row.id); }}
        />
      )}
      {showView && (
        <SaleDetailModal
          sale={{ id: row.id, seq: row.seq, customerName: row.customerName, date: row.date, referenceNumber: row.referenceNumber, currency: row.currency, amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate, lines: row.lines, voided: row.voided, voidReason: row.voidReason }}
          onClose={() => setShowView(false)}
        />
      )}
    </div>
  );
}

export default function SalesTable({ rows: initialRows, customers, canEdit, canDelete, canExport, products, canCreateProduct, tz, branches = [], allBranches = true }: {
  rows: SaleRow[]; customers: Customer[]; canEdit: boolean; canDelete: boolean; canExport?: boolean; branches?: { id: string; name: string }[]; allBranches?: boolean;
  products: ProductOption[]; canCreateProduct: boolean; tz: string;
}) {
  const [{ q, from, to }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const { items: rows, setItems, hasMore, loading, loadMore } = useLoadMore<SaleRow>({
    initialItems: initialRows, pageSize: PAGE_SIZE, fetchPage: getCustomerSalesPage,
    // Active filters go to the server too, so a search reaches rows not loaded into the browser yet.
    filters: q || from || to ? { q: q || undefined, from: from || undefined, to: to || undefined } : null,
  });

  function handleVoided(id: string) {
    setItems((prev) => prev.map((r) => (r.id === id ? { ...r, voided: true, voidReason: "Voided via Sales page" } : r)));
  }

  const filtered = useMemo(() => rows.filter((r) => {
    if (q && !`${r.customerName} ${r.referenceNumber}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  }), [rows, q, from, to]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS, { key: "date", dir: "desc" });

  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const [serverTotals, setServerTotals] = useState<{ totalCdf: number; totalUsd: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const data = await getCustomerSalesExportData({ q: q || undefined, from: from || undefined, to: to || undefined });
      if (!cancelled) setServerTotals({ totalCdf: data.totalCdf, totalUsd: data.totalUsd });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, from, to]);
  const clientTotalCdf = useMemo(() => sorted.filter((r) => !r.voided).reduce((a, r) => a + saleEffectOf(r).cdf, 0), [sorted]);
  const clientTotalUsd = useMemo(() => sorted.filter((r) => !r.voided).reduce((a, r) => a + saleEffectOf(r).usd, 0), [sorted]);
  const totalCdf = serverTotals?.totalCdf ?? clientTotalCdf;
  const totalUsd = serverTotals?.totalUsd ?? clientTotalUsd;

  const exportColumns = ["Date", "Customer", "Reference", "Products", "USD Amount", "CDF Amount", "Exchange Rate", "Recorded By"];
  const productSummary = (r: SaleRow) => r.lines.map((l) => `${l.productName} (${fmt(l.quantity)})`).join(", ") || "—";
  const exportRows = sorted.map((r) => {
    const eff = saleEffectOf(r);
    return [fmtDate(r.date), r.customerName, r.referenceNumber || "—", productSummary(r), eff.usd, eff.cdf, r.exchangeRate ?? "—", r.createdByName];
  });
  const fetchAllExportRows = async () => {
    const data = await getCustomerSalesExportData({ q: q || undefined, from: from || undefined, to: to || undefined });
    return data.rows.map((r) => [fmtDate(r.date), r.customerName, r.referenceNumber || "—", r.products, r.usdAmount, r.cdfAmount, r.exchangeRate ?? "—", r.createdByName]);
  };

  if (rows.length === 0) {
    return <EmptyState icon="finance" title="No sales yet" description="Record a sale to start tracking what each customer owes." />;
  }
  const active = !!(q || from || to);
  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 220 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search customer or reference…" />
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
          {canExport && <ExportToolbar filename="customer-sales" title="Customer Sales" columns={exportColumns} rows={exportRows} fetchRows={fetchAllExportRows} />}
        </div>
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="finance" title="No sales match these filters" action={<button type="button" className="btn" onClick={resetFilters}>Reset filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              {h("Sale #", "seq")}
              <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Customer", "customer")}{h("Products", "products")}{h("Quantity", "quantity", "num")}
              <SortableHeader label="USD Amount" sortKey="usd" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <SortableHeader label="CDF Amount" sortKey="cdf" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Rate", "rate")}{h("Status", "status")}<th></th>
            </tr></thead>
            <tbody>
              {sorted.map((r) => {
                const eff = saleEffectOf(r);
                const totalQty = r.lines.reduce((a, l) => a + l.quantity, 0);
                return (
                  <tr key={r.id}>
                    <td className="t-sub">#{1000 + r.seq}</td>
                    <td className="num">{fmtDate(r.date)}</td>
                    <td className="t-name">{r.customerName}{r.branchName && <div className="t-sub">{r.branchName}</div>}</td>
                    <td className="t-sub">{productSummary(r)}</td>
                    <td className="num">{fmt(totalQty)}</td>
                    <td className="num">{eff.usd > 0 ? `$${fmt(eff.usd, 2)}` : "—"}</td>
                    <td className="num">{eff.cdf > 0 ? `${fmt(eff.cdf)} FC` : "—"}</td>
                    <td className="num">{r.exchangeRate ? fmt(r.exchangeRate) : "—"}</td>
                    <td>{r.voided ? <span className="status blocked" title={r.voidReason}><i />Voided</span> : <span className="status approved"><i />Active</span>}</td>
                    <td><RowActions row={r} customers={customers} products={products} canCreateProduct={canCreateProduct} canEdit={canEdit} canDelete={canDelete} onVoided={handleVoided} tz={tz} branches={branches} allBranches={allBranches} /></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={5}>TOTAL SALES VALUE</td>
              <td className="num">{totalUsd > 0 ? `$${fmt(totalUsd, 2)}` : "—"}</td>
              <td className="num">{totalCdf > 0 ? `${fmt(totalCdf)} FC` : "—"}</td>
              <td colSpan={2}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      <Pagination hasMore={hasMore} loading={loading} onLoadMore={loadMore} />
    </>
  );
}
