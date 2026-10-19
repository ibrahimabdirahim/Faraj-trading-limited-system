"use client";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import SearchInput from "@/components/shared/SearchInput";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader, { makeSortableHeader } from "@/components/shared/SortableHeader";
import EditProductForm from "@/components/products/EditProductForm";
import DeleteProductButton from "@/components/products/DeleteProductButton";
import ProductDetailModal from "@/components/products/ProductDetailModal";
import SetStockPriceModal from "./SetStockPriceModal";
import type { ProductRow } from "@/components/products/ProductsTable";
import { fmt, unitMoney } from "@/lib/format";
import { useSortableRows } from "@/lib/useSortableRows";

type Option = { id: string; name: string };
// stockValueCdf/stockValueUsd (2026-09-20 "all stocks must show prices in both currencies") — the
// SAME real, historically-correct figures getWarehouseStockRowsForWarehouses already computes
// (lib/distribution.ts — purchase-sourced quantity converts via each purchase's own historical
// exchangeRate, never today's rate); this table simply wasn't reading them before. No new
// calculation here, only a wider local type + rendering both values.
type StockRow = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number; stockValueCdf: number; stockValueUsd: number;
  // 2026-10-01 breakdown of the same landed figures (lib/distribution.ts WarehouseStockRow).
  goodsUnitCost: number; goodsValue: number; goodsValueCdf: number; goodsValueUsd: number;
  dispatchTransportUnitCost: number; dispatchTransportValue: number; dispatchTransportValueCdf: number; dispatchTransportValueUsd: number;
};

// Module-level, not inline — useSortableRows depends on this staying stable across renders (same
// convention SuppliersTable.tsx's own SORTERS constant uses for Outstanding Balance). `available`
// is the real, signed, underlying quantity (never the formatted "739 Piece" string, and never
// Math.abs()'d) — a numeric comparator, never a string/locale one, so negative stock sorts
// correctly among positive stock instead of alphabetically.
const SORTERS = { quantity: (r: StockRow) => r.available };

// Central Stock view — Product/Category/Available/Unit Cost/Stock Value/Status/Actions. No
// selling price anywhere on this component, deliberately (see the module comment on
// setBranchPrice in app/actions.ts) — this is the cost side of inventory, not the branch's pricing
// decision. `warehouses` is always the ONE canonical Central Branch (see getCentralBranch's own
// comment in lib/distribution.ts, and app/(app)/inventory/page.tsx which now passes exactly that
// single branch) — surfaced to the user purely as "Central Stock", never as a warehouse concept or
// a pickable list (2026-09-12 "fix inventory central stock UI" — removed the selector and all
// "Head Office"/"warehouse" wording; the underlying Branch.type==="warehouse" record is unchanged
// at the database level, this is a user-facing terminology fix only).
//
// View/Edit reuse Products' own ProductDetailModal/EditProductForm verbatim (productCatalog is
// the same ProductRow shape app/(app)/products/page.tsx builds) — one canonical product
// view/edit implementation, never a second Inventory-specific one. There is deliberately no
// delete action here — see the Products page for why (product deletion was removed entirely).
export default function WarehouseStockTable({
  warehouses, stockByWarehouse, productCatalog, categories, canEdit, canSetPrice = false, tz, canDelete = false,
}: {
  warehouses: Option[]; stockByWarehouse: Record<string, StockRow[]>;
  productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean;
  // Set New Price (2026-10-07) — inventory "edit" (the same grant as a Stock Adjustment).
  canSetPrice?: boolean; tz: string;
  canDelete?: boolean; // products:delete (2026-10-19) — Delete Product on a Central Stock row
}) {
  const warehouseId = warehouses[0]?.id ?? "";
  const [q, setQ] = useState("");
  const [viewing, setViewing] = useState<ProductRow | null>(null);
  const [pricing, setPricing] = useState<StockRow | null>(null);
  const productById = useMemo(() => new Map(productCatalog.map((p) => [p.id, p])), [productCatalog]);

  const rows = useMemo(() => {
    const all = stockByWarehouse[warehouseId] ?? [];
    return q ? all.filter((r) => r.productName.toLowerCase().includes(q.toLowerCase())) : all;
  }, [stockByWarehouse, warehouseId, q]);

  // Same header-click sort toggle every other table in this app uses (SuppliersTable's own
  // Outstanding Balance column, StockAdjustmentsTable's own Quantity column) — no default sort
  // (sortKey null), first click on Quantity sorts descending (highest first), a second click
  // reverses to ascending (lowest first) — see useSortableRows' own toggleSort.
  const sorters = useMemo(() => ({
    ...SORTERS,
    product: (r: StockRow) => r.productName, category: (r: StockRow) => productById.get(r.productId)?.categoryName,
    unitCost: (r: StockRow) => r.unitCost, stockValue: (r: StockRow) => r.stockValueCdf,
    goodsUnitCost: (r: StockRow) => r.goodsUnitCost, goodsValue: (r: StockRow) => r.goodsValueCdf, dispatchTransport: (r: StockRow) => r.dispatchTransportValueCdf,
    status: (r: StockRow) => productById.get(r.productId)?.status,
  }), [productById]);
  const { sorted: rows_, sortKey, sortDir, toggleSort } = useSortableRows(rows, sorters);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  const totalValueByCurrency = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.costCurrency, (totals.get(r.costCurrency) ?? 0) + r.stockValue);
    return totals;
  }, [rows]);

  if (warehouses.length === 0) {
    return <EmptyState icon="inventory" title="No Central Stock location configured" description="Create a branch with Type: Warehouse in Settings → Branches first." />;
  }

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Central Stock</h3></div>
      </div>
      <div style={{ display: "flex", gap: 10, padding: "0 18px 12px", flexWrap: "wrap", alignItems: "center" }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search product…" width={220} />
        <div style={{ marginLeft: "auto", fontSize: 12, color: "var(--muted)" }}>
          Total: <b style={{ color: "var(--text)" }}>
            {[...totalValueByCurrency.entries()].map(([cur, v]) => `${cur === "USD" ? "$" : ""}${fmt(v, cur === "USD" ? 2 : 0)}${cur === "CDF" ? " CDF" : ""}`).join(" · ") || "0 CDF"}
          </b>
        </div>
      </div>
      {rows_.length === 0 ? (
        <EmptyState icon="search" title="No matching products" />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {h("Product", "product")}{h("Category", "category")}
              <SortableHeader label="Quantity" sortKey="quantity" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h("Goods Unit Cost", "goodsUnitCost", "num")}{h("Goods Value", "goodsValue", "num")}{h("Dispatch Transport", "dispatchTransport", "num")}
              {h("Landed Unit Cost", "unitCost", "num")}{h("Landed Stock Value", "stockValue", "num")}{h("Status", "status")}<th></th>
            </tr></thead>
            <tbody>
              {rows_.map((r) => {
                const product = productById.get(r.productId);
                return (
                  <tr key={r.productId}>
                    <td className="t-name">{r.productName}</td>
                    <td><span className="prod-cat">{product?.categoryName ?? "—"}</span></td>
                    <td className="num">{fmt(r.available)} {r.unit}</td>
                    {/* Goods (snapshot: supplier price + declaration + purchase transport) and the
                        dispatch's own transport, shown apart; Landed = the two together — the same
                        figures as before, now broken down (2026-10-01). */}
                    <td className="num t-sub">{unitMoney(r.goodsUnitCost, r.costCurrency as "CDF" | "USD")}</td>
                    <td className="num">
                      <div>{fmt(r.goodsValueCdf)} FC</div>
                      <div className="t-sub">${fmt(r.goodsValueUsd, 2)}</div>
                    </td>
                    <td className="num">
                      {r.dispatchTransportValue ? (<><div>{fmt(r.dispatchTransportValueCdf)} FC</div><div className="t-sub">${fmt(r.dispatchTransportValueUsd, 2)}</div></>) : <span className="t-sub">—</span>}
                    </td>
                    <td className="num t-sub">{unitMoney(r.unitCost, r.costCurrency as "CDF" | "USD")}</td>
                    <td className="num" style={{ fontWeight: 640 }}>
                      <div>{fmt(r.stockValueCdf)} FC</div>
                      <div className="t-sub">${fmt(r.stockValueUsd, 2)}</div>
                    </td>
                    <td>{product && <StatusBadge status={product.status} tone={product.status === "Active" ? "approved" : product.status === "Low" ? "pending" : "missing"} />}</td>
                    <td style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                      {product && <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewing(product)}><Icon name="eye" size={15} /></button>}
                      {canSetPrice && product && r.available > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick={() => setPricing(r)}><Icon name="coins" size={15} /></button>}
                      {canEdit && product && <EditProductForm product={product} categories={categories} tz={tz} />}
                      {canDelete && product && <DeleteProductButton product={{ id: product.id, name: product.name, status: product.status }} canMarkInactive={canEdit} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ padding: "6px 18px 14px", fontSize: 11, color: "var(--muted)", display: "flex", alignItems: "center", gap: 5 }}>
        <Icon name="info" size={12} />Branch selling prices are set by each branch separately and never shown here.
      </div>
      {viewing && <ProductDetailModal key={viewing.id} productId={viewing.id} productName={viewing.name} supplierPrice={viewing.supplierPrice} valuation={viewing.valuation} onClose={() => setViewing(null)} />}
      {pricing && (
        <SetStockPriceModal scope="central" productId={pricing.productId} productName={pricing.productName} unit={pricing.unit} quantity={pricing.available}
          currentUnitCost={pricing.unitCost} currency={pricing.costCurrency as "CDF" | "USD"} onClose={() => setPricing(null)} />
      )}
    </div>
  );
}
