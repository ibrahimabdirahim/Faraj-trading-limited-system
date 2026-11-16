"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useEffect, useState } from "react";
import { fmt, money } from "@/lib/format";
import { valuationCell, rateGapLabel, rateGapExplanation } from "@/lib/declarerStockCost";
import { declarerRowValueIn, declarerPurchasePriceIn, declarerLandedCostIn, declarerLayersTooltip } from "@/lib/inventoryExport";
import InventoryDownloadMenu from "@/components/inventory/InventoryDownloadMenu";
import { getDeclarerStockExport } from "@/app/actions";
import type { CurrencyCode } from "@/lib/currencyOptions";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EditProductForm from "@/components/products/EditProductForm";
import DeclarerStockDetailModal from "./DeclarerStockDetailModal";
import SetStockPriceModal from "./SetStockPriceModal";
import type { ProductRow } from "@/components/products/ProductsTable";
import type { DeclarerStockGroup } from "@/lib/declarers";

type Option = { id: string; name: string };

// 2026-09-14 "Declarer Stock — compact grouped view" — the full per-product table for ONE
// Declarer, opened from that declarer's own "View All" summary row (DeclarerStockTable.tsx),
// instead of every declarer's products being expanded on the main Inventory page at once. Same
// data, same columns, same canonical `group` (getDeclarerStockByDeclarer, lib/declarers.ts) this
// table already rendered inline before — only WHERE it renders moved, never a second calculation.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
type Row = DeclarerStockGroup["rows"][number];
const BASE_SORTERS = {
  product: (r: Row) => r.productName, category: (r: Row) => r.category,
  quantity: (r: Row) => r.quantity, unitCost: (r: Row) => r.unitCost,
  // Purchase Unit Price: the lowest supplier price still on hand (display order only; the cell shows the full range / each currency).
  purchase: (r: Row) => { const p = r.layers.filter((l) => l.remaining > 0 && l.costKnown && l.unitCost != null).map((l) => l.unitCost as number); return p.length ? Math.min(...p) : Number.NEGATIVE_INFINITY; },
  status: (r: Row) => (r.deficit ? "deficit" : r.status),
};
// One stable sorter map per display currency (module-level, as useSortableRows requires) — the
// Stock Value column sorts by the value in the currency being shown.
const SORTERS: Record<CurrencyCode, typeof BASE_SORTERS & { stockValue: (r: Row) => number }> = {
  CDF: { ...BASE_SORTERS, stockValue: (r: Row) => r.valueAtPurchaseRates.CDF ?? Number.NEGATIVE_INFINITY },
  USD: { ...BASE_SORTERS, stockValue: (r: Row) => r.valueAtPurchaseRates.USD ?? Number.NEGATIVE_INFINITY },
};

export default function DeclarerStockGroupModal({
  group, currency = "CDF", productCatalog, categories, canEdit, canSetPrice = false, onClose, tz,
}: {
  // The display currency selected on the Declarer Stock card (2026-10-19) — the Stock Value column
  // shows that currency only, per row and in the total, with the same exact/converted/"—" rules.
  group: DeclarerStockGroup; currency?: CurrencyCode; productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean; canSetPrice?: boolean; onClose: () => void; tz: string;
}) {
  const [viewingProductId, setViewingProductId] = useState<string | null>(null);
  // The page behind must not scroll while this window is open (same approach as shared/Modal.tsx).
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  const [pricing, setPricing] = useState<Row | null>(null);
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(group.rows, SORTERS[currency]);
  // One row in the selected currency: exact when its pool is in that currency; a nonzero pool in the
  // other currency through the RECORDED PURCHASE RATES of its own lines (row.valueAtPurchaseRates —
  // lib/declarerStockCost.ts landedCostInOtherCurrency), "—" when any of those lines has no usable
  // recorded rate; a zero pool is 0 in any currency. Never the company's current rate.
  const rowCell = (r: Row): { text: string; converted: boolean; missing: boolean; estimated?: boolean } => {
    // The rule itself lives in lib/inventoryExport.ts (declarerRowValueIn) so this dialog and the Download export share ONE copy.
    const v = declarerRowValueIn(r, currency);
    if (v.value == null) return { text: "—", converted: false, missing: true };
    return { text: money(v.value, currency), converted: v.basis === "converted", missing: false, ...(v.basis === "company-rate" ? { estimated: true } : {}) };
  };
  const totalCell = valuationCell(group.valueIn[currency], money);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const productById = new Map(productCatalog.map((p) => [p.id, p]));

  return (
    <div className="overlay overlay-stock" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-lg modal-stock" role="dialog" aria-modal="true" aria-label={`Declarer: ${group.declarerName}`}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>Declarer: {group.declarerName}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          {/* Download — the COMPLETE stock of this ONE declarer in the selected currency, built on the server from the same canonical rows as this table (never just what is scrolled into view). */}
          <div className="stock-tools">
            <InventoryDownloadMenu menuLabel="Download Inventory" scopes={[{ id: "all", label: `All stock — ${group.declarerName} (${currency})`, fetchSheet: () => getDeclarerStockExport({ declarerId: group.declarerId, currency }) }]} />
          </div>
          {group.rows.some((r) => r.layers.some((l) => l.remaining > 0 && l.currency !== currency)) && <div className="t-sub" data-testid="unit-price-conversion-note" style={{ margin: "0 0 8px", fontSize: 12 }}>Purchase Unit Price and Landed Unit Cost are shown in {currency}. Batches bought in the other currency are converted at each batch&apos;s own saved exchange rate; the recorded amounts are unchanged (hover a row or open View for the original prices).</div>}
          <div className="stock-scroll">
            <table>
              <thead><tr>{h("Product", "product")}{h("Category", "category")}{h("Quantity", "quantity", "num")}{h(`Purchase Unit Price (${currency})`, "purchase", "num")}{h(`Landed Unit Cost (${currency})`, "unitCost", "num")}{h(`Stock Value (${currency})`, "stockValue", "num")}{h("Status", "status")}<th></th></tr></thead>
              <tbody>
                {sorted.map((r) => {
                  const product = productById.get(r.productId);
                  return (
                    <tr key={r.productId}>
                      <td className="t-name">{r.productName}</td>
                      <td><span className="prod-cat">{r.category ?? "—"}</span></td>
                      <td className="num" style={r.deficit ? { color: "var(--crit)", fontWeight: 700 } : undefined}>{fmt(r.quantity)} {r.unit}{r.deficit ? " (Deficit)" : ""}</td>
                      {/* Declarer Unit Cost (FIFO, 2026-11-16) = the cost of the units still on hand, from their remaining purchase layers (lib/declarerFifo.ts) — server value; several layers show as a labelled weighted equivalent. */}
                      <td className="num" title={declarerLayersTooltip(r.layers) || undefined} data-col="purchase-unit-price">{declarerPurchasePriceIn(r, currency).text}</td>
                      <td className="num" title={declarerLayersTooltip(r.layers) || undefined} data-col="landed-unit-cost">{(() => { const l = declarerLandedCostIn(r, currency); return (() => { const note = l.note?.split(" · ").filter((x) => !/^converted at/.test(x)).join(" · "); return <>{l.text}{note && <div className="txf-cell-note">{note}</div>}</>; })(); })()}{r.priceSet && <div className="txf-cell-note">Price recorded {r.priceSet.date} (reference only)</div>}</td>
                      {(() => { const c = rowCell(r); return (
                        <td className="num" style={{ fontWeight: 640 }} title={c.estimated ? `${money(r.stockValue, r.currency as CurrencyCode)} at the current company exchange rate — ${rateGapExplanation(r.rateGap)}` : c.converted ? `${money(r.stockValue, r.currency as CurrencyCode)} converted at the exchange rate(s) recorded on its purchases` : c.missing ? `Priced in ${r.currency} — it can't be expressed in ${currency}: ${rateGapExplanation(r.rateGap)}` : undefined}>
                          {c.text}{c.estimated && <span className="valuation-note">estimated</span>}{c.missing && <span className="valuation-note">{rateGapLabel(r.rateGap)}</span>}
                        </td>
                      ); })()}
                      <td>{r.deficit ? <StatusBadge status="Deficit" tone="missing" /> : <StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : r.status === "Low" ? "pending" : "missing"} />}</td>
                      <td className="stock-actions"><div className="stock-actions-inner">
                        <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewingProductId(r.productId)}><Icon name="eye" size={15} /></button>
                        {canSetPrice && r.quantity > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick={() => setPricing(r)}><Icon name="coins" size={15} /></button>}
                        {canEdit && product && <EditProductForm product={product} categories={categories} tz={tz} declarerPricing={{ declarerId: group.declarerId, declarerName: group.declarerName, unitCost: r.unitCost, currency: r.currency as "CDF" | "USD", quantity: r.quantity }} />}
                        {/* Download THIS product only (this declarer's own row — its own unit cost), in the currency selected on the card. Download All stays above the table. */}
                        <InventoryDownloadMenu variant="icon" scopes={[{ id: r.productId, label: `${r.productName} — ${group.declarerName} (${currency})`, fetchSheet: () => getDeclarerStockExport({ declarerId: group.declarerId, currency, productId: r.productId }) }]} />
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td colSpan={2}>Total ({currency}) — {group.declarerName}</td><td className="num">{fmt(group.totalQuantity)} units</td><td></td><td></td>
                <td className="num" title={totalCell.note ?? undefined}>{totalCell.text}{group.rows.some((r) => r.unknownCostQuantity > 0) && <span className="valuation-note">{fmt(group.rows.reduce((a, r) => a + r.unknownCostQuantity, 0))} units not valued (no cost source)</span>}{group.rows.some((r) => r.deficitQuantity > 0) && <span className="valuation-note" style={{ color: "var(--crit)" }}>{fmt(group.rows.reduce((a, r) => a + r.deficitQuantity, 0))} units in deficit</span>}{!totalCell.missing && group.valueIn[currency].estimatedRows > 0 && <span className="valuation-note">incl. {money(group.valueIn[currency].estimated, currency)} estimated</span>}{totalCell.missing && <span className="valuation-note">no valuation in {currency}</span>}</td>
                <td colSpan={2}></td>
              </tr></tfoot>
            </table>
          </div>
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
      {viewingProductId && (
        <DeclarerStockDetailModal key={viewingProductId} declarerId={group.declarerId} productId={viewingProductId} currency={currency} onClose={() => setViewingProductId(null)} />
      )}
      {pricing && (
        <SetStockPriceModal scope="declarer" declarerId={group.declarerId} declarerName={group.declarerName} productId={pricing.productId} productName={pricing.productName} unit={pricing.unit}
          quantity={pricing.quantity} currentUnitCost={pricing.unitCost} currency={pricing.currency as "CDF" | "USD"} onClose={() => setPricing(null)} />
      )}
    </div>
  );
}
