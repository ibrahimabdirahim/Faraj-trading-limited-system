"use client";
import { useState } from "react";
import Link from "next/link";
import { fmt, unitMoney } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EditProductForm from "@/components/products/EditProductForm";
import ProductDetailModal from "@/components/products/ProductDetailModal";
import type { ProductRow } from "@/components/products/ProductsTable";

export type DeclarerStockRow = {
  productId: string; productName: string; category: string | null; unit: string; quantity: number;
  unitCost: number; currency: string; stockValue: number; status: string; deficit: boolean;
};

type Option = { id: string; name: string };

// Read-only stock quantity — Declarer Stock has no direct edit action of its own (it's entirely
// derived from Purchase lines minus approved Declarer Dispatch lines, see getAllDeclarerStockRows
// in lib/declarers.ts); the only way to change the QUANTITY is a new Purchase (routed through a
// declarer) or a Declarer Dispatch (see the header action below). View/Edit here act on the
// PRODUCT record itself (reusing ProductDetailModal/EditProductForm verbatim — one canonical
// product view/edit, never a second one), same as WarehouseStockTable's own pattern.
//
// Standardized 2026-09-13 to the SAME column shape as Central/Branch Stock
// (Product/Category/Quantity/Unit Cost/Stock Value/Status/Actions — see WarehouseStockTable) —
// deliberately its own separate card/table from Central Stock, never combined into one number
// (§13 of the 2026-09-11 spec): goods here have NOT yet cleared customs into Faraj's own
// warehouse.
export default function DeclarerStockTable({
  rows, totalQuantity, totalValueByCurrency, productCatalog, categories, canEdit,
}: {
  rows: DeclarerStockRow[]; totalQuantity: number; totalValueByCurrency: Map<string, number>;
  productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean;
}) {
  const [viewing, setViewing] = useState<ProductRow | null>(null);
  const productById = new Map(productCatalog.map((p) => [p.id, p]));

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Declarer Stock</h3><div className="sub">Goods purchased but not yet dispatched from the declarer into Central Stock</div></div>
        <Link href="/inventory/declarer-dispatch" className="btn"><Icon name="transfer" className="ico" size={15} />Declarer Dispatch →</Link>
      </div>
      {rows.length === 0 ? (
        <div className="empty" style={{ padding: "30px 20px" }}>
          <Icon name="inventory" className="ico" size={34} stroke={1.5} />
          <div>No Declarer Stock right now — every purchase either has no declarer, or has been fully dispatched to Central Stock.</div>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Product</th><th>Category</th><th className="num">Quantity</th><th className="num">Unit Cost</th><th className="num">Stock Value</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const product = productById.get(r.productId);
                return (
                  <tr key={r.productId}>
                    <td className="t-name">{r.productName}</td>
                    <td><span className="prod-cat">{r.category ?? "—"}</span></td>
                    <td className="num" style={r.deficit ? { color: "var(--crit)", fontWeight: 700 } : undefined}>{fmt(r.quantity)} {r.unit}{r.deficit ? " (Deficit)" : ""}</td>
                    <td className="num t-sub">{unitMoney(r.unitCost, r.currency as "CDF" | "USD")}</td>
                    <td className="num" style={{ fontWeight: 640 }}>{fmt(r.stockValue)} {r.currency}</td>
                    <td>{r.deficit ? <StatusBadge status="Deficit" tone="missing" /> : <StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : r.status === "Low" ? "pending" : "missing"} />}</td>
                    <td style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                      {product && <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewing(product)}><Icon name="eye" size={15} /></button>}
                      {canEdit && product && <EditProductForm product={product} categories={categories} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={2}>TOTAL</td><td className="num">{fmt(totalQuantity)} units</td><td></td>
              <td className="num">{[...totalValueByCurrency.entries()].map(([cur, v]) => `${fmt(v)} ${cur}`).join(" · ") || "—"}</td>
              <td colSpan={2}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      {viewing && <ProductDetailModal key={viewing.id} productId={viewing.id} productName={viewing.name} onClose={() => setViewing(null)} />}
    </div>
  );
}
