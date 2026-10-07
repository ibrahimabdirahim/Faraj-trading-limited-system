"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import { fmt, unitMoney } from "@/lib/format";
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
const SORTERS = {
  product: (r: DeclarerStockGroup["rows"][number]) => r.productName, category: (r: DeclarerStockGroup["rows"][number]) => r.category,
  quantity: (r: DeclarerStockGroup["rows"][number]) => r.quantity, unitCost: (r: DeclarerStockGroup["rows"][number]) => r.unitCost,
  stockValue: (r: DeclarerStockGroup["rows"][number]) => r.stockValueCdf,
  status: (r: DeclarerStockGroup["rows"][number]) => (r.deficit ? "deficit" : r.status),
};

export default function DeclarerStockGroupModal({
  group, productCatalog, categories, canEdit, canSetPrice = false, onClose, tz,
}: {
  group: DeclarerStockGroup; productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean; canSetPrice?: boolean; onClose: () => void; tz: string;
}) {
  const [viewingProductId, setViewingProductId] = useState<string | null>(null);
  const [pricing, setPricing] = useState<DeclarerStockGroup["rows"][number] | null>(null);
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(group.rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const productById = new Map(productCatalog.map((p) => [p.id, p]));

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-lg" style={{ maxWidth: 820 }}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>Declarer: {group.declarerName}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          <div className="table-wrap">
            <table>
              <thead><tr>{h("Product", "product")}{h("Category", "category")}{h("Quantity", "quantity", "num")}{h("Unit Cost", "unitCost", "num")}{h("Stock Value", "stockValue", "num")}{h("Status", "status")}<th></th></tr></thead>
              <tbody>
                {sorted.map((r) => {
                  const product = productById.get(r.productId);
                  return (
                    <tr key={r.productId}>
                      <td className="t-name">{r.productName}</td>
                      <td><span className="prod-cat">{r.category ?? "—"}</span></td>
                      <td className="num" style={r.deficit ? { color: "var(--crit)", fontWeight: 700 } : undefined}>{fmt(r.quantity)} {r.unit}{r.deficit ? " (Deficit)" : ""}</td>
                      {/* Declarer Unit Cost = this declarer's Average Landed Purchase Cost (lib/declarerStockCost.ts) — server value. */}
                      <td className="num t-sub">{unitMoney(r.unitCost, r.currency as "CDF" | "USD")}{r.priceSet && <div className="txf-cell-note">Price set {r.priceSet.date}</div>}</td>
                      <td className="num" style={{ fontWeight: 640 }}>
                        <div>{fmt(r.stockValueCdf)} FC</div>
                        <div className="t-sub">${fmt(r.stockValueUsd, 2)}</div>
                      </td>
                      <td>{r.deficit ? <StatusBadge status="Deficit" tone="missing" /> : <StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : r.status === "Low" ? "pending" : "missing"} />}</td>
                      <td style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                        <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewingProductId(r.productId)}><Icon name="eye" size={15} /></button>
                        {canSetPrice && r.quantity > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick={() => setPricing(r)}><Icon name="coins" size={15} /></button>}
                        {canEdit && product && <EditProductForm product={product} categories={categories} tz={tz} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr className="report-totals-row">
                <td colSpan={2}>Total — {group.declarerName}</td><td className="num">{fmt(group.totalQuantity)} units</td><td></td>
                <td className="num">{[...group.totalValueByCurrency.entries()].map(([cur, v]) => `${fmt(v)} ${cur}`).join(" · ") || "—"}</td>
                <td colSpan={2}></td>
              </tr></tfoot>
            </table>
          </div>
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
      {viewingProductId && (
        <DeclarerStockDetailModal key={viewingProductId} declarerId={group.declarerId} productId={viewingProductId} onClose={() => setViewingProductId(null)} />
      )}
      {pricing && (
        <SetStockPriceModal scope="declarer" declarerId={group.declarerId} declarerName={group.declarerName} productId={pricing.productId} productName={pricing.productName} unit={pricing.unit}
          quantity={pricing.quantity} currentUnitCost={pricing.unitCost} currency={pricing.currency as "CDF" | "USD"} onClose={() => setPricing(null)} />
      )}
    </div>
  );
}
