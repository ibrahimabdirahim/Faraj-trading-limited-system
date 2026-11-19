"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useEffect, useState } from "react";
import { fmt } from "@/lib/format";
import { declarerPurchasePriceIn, declarerLandedCostIn, declarerReferencePrice, declarerReferencePriceIn } from "@/lib/inventoryExport";
import InventoryDownloadMenu from "@/components/inventory/InventoryDownloadMenu";
import { getDeclarerStockExport } from "@/app/actions";
import type { CurrencyCode } from "@/lib/currencyOptions";
import Icon from "@/components/shared/Icon";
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
  quantity: (r: Row) => r.quantity, unitCost: (r: Row) => r.unitCost, stockIn: (r: Row) => r.stockIn, stockOut: (r: Row) => r.stockOut,
  // Purchase Unit Price: the lowest supplier price still on hand (display order only; the cell shows the full range / each currency).
  reference: (r: Row) => declarerReferencePrice(r).unitCost,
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
                      {/* Simplified view (2026-11-18): the currency explanation is a small ⓘ, not a paragraph — the text stays in the page (tooltip). */}
          {group.rows.some((r) => r.layers.some((l) => l.remaining > 0 && l.currency !== currency)) && (
            <span className="fp-info" tabIndex={0} role="button" aria-label="Currency note"><span className="fp-info-dot">i</span>
              <span className="fp-tip fp-tip-wide" role="tooltip"><span className="fp-tip-line" data-testid="unit-price-conversion-note">Prices are shown in {currency}. A batch bought in the other currency is converted at the exchange rate saved on its own purchase; where none was saved the price shows — (⚠).</span></span>
            </span>
          )}
          </div>
          <div className="stock-scroll">
            <table className="decl-simple">
              <thead><tr>{h("Product", "product")}{h(`Purchase Unit Price (${currency})`, "purchase", "num")}{h(`Landed Unit Cost (${currency})`, "unitCost", "num")}{h(`Current Reference Price (${currency})`, "reference", "num")}{h("Stock In", "stockIn", "num")}{h("Stock Out", "stockOut", "num")}{h("Balance", "quantity", "num")}<th></th></tr></thead>
              <tbody>
                {sorted.map((r) => {
                  const product = productById.get(r.productId);
                  // Prices: the same helpers as before (saved rate, original purchase price vs landed cost). A product with no recorded cost shows "—" and a small ⚠ — never 0, never an invented price; its quantity still counts.
                  const pp = declarerPurchasePriceIn(r, currency), lc = declarerLandedCostIn(r, currency), rp = declarerReferencePriceIn(r, currency);
                  const warn = r.unknownCostQuantity > 0 ? `${fmt(r.unknownCostQuantity)} ${r.unit} with no recorded cost` : pp.unavailable || lc.unavailable ? `No saved exchange rate to show this price in ${currency}` : pp.text === "—" && lc.text === "—" ? "No price recorded" : null;
                  const mark = warn ? <span className="decl-warn" title={warn} aria-label={warn}> ⚠</span> : null;
                  return (
                    <tr key={r.productId}>
                      <td className="t-name">{r.productName}{r.deficit && <span className="decl-warn" title="More was dispatched than was received"> ⚠</span>}</td>
                      <td className="num" data-col="purchase-unit-price">{pp.text}{mark}</td>
                      <td className="num" data-col="landed-unit-cost">{lc.text}</td>
                      <td className="num" data-col="reference-price" style={rp.isSet ? undefined : { color: "var(--muted)" }} title={rp.isSet ? "Set with Set New Price — a reference only; purchase and landed costs are unchanged" : "No reference price set yet — showing the landed unit cost"}>{rp.text}</td>
                      <td className="num" data-col="stock-in">{fmt(r.stockIn)}</td>
                      <td className="num" data-col="stock-out">{fmt(r.stockOut)}</td>
                      <td className="num" data-col="balance" style={{ fontWeight: 700, color: r.deficit ? "var(--crit)" : undefined }}>{fmt(r.quantity)} <span className="unit">{r.unit}</span></td>
                      <td className="stock-actions"><div className="stock-actions-inner">
                        <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewingProductId(r.productId)}><Icon name="eye" size={15} /></button>
                        {canSetPrice && r.quantity > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick={() => setPricing(r)}><Icon name="coins" size={15} /></button>}
                        {canEdit && product && <EditProductForm product={product} categories={categories} tz={tz} declarerPricing={{ declarerId: group.declarerId, declarerName: group.declarerName, unitCost: declarerReferencePrice(r).unitCost, currency: declarerReferencePrice(r).currency, quantity: r.quantity }} />}
                        {/* Download THIS product only (this declarer's own row), in the currency selected on the card. Download All stays above the table. */}
                        <InventoryDownloadMenu variant="icon" scopes={[{ id: r.productId, label: `${r.productName} — ${group.declarerName} (${currency})`, fetchSheet: () => getDeclarerStockExport({ declarerId: group.declarerId, currency, productId: r.productId }) }]} />
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td>Total — {group.declarerName}</td><td></td><td></td><td></td>
                <td className="num">{fmt(group.rows.reduce((a, r) => a + r.stockIn, 0))}</td><td className="num">{fmt(group.rows.reduce((a, r) => a + r.stockOut, 0))}</td><td className="num">{fmt(group.totalQuantity)} units</td><td></td>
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
          quantity={pricing.quantity} currentUnitCost={declarerReferencePrice(pricing).unitCost} currency={declarerReferencePrice(pricing).currency} priceIsSet={declarerReferencePrice(pricing).isSet} onClose={() => setPricing(null)} />
      )}
    </div>
  );
}
