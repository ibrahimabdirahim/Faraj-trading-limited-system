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
import CurrencySelect from "@/components/shared/CurrencySelect";
import type { CurrencyCode } from "@/lib/currencyOptions";
import { centralLandedValue, centralFallback, centralTotal, centralUnitPrice } from "@/lib/centralStockDisplay";
import { filterCentralRows } from "@/lib/inventoryExport";
import InventoryDownloadMenu, { type DownloadScope } from "@/components/inventory/InventoryDownloadMenu";
import { getCentralStockExport } from "@/app/actions";
import { fmt, money, unitMoney } from "@/lib/format";
import { useSortableRows } from "@/lib/useSortableRows";

type Option = { id: string; name: string };
// Central Stock rows (lib/distribution.ts WarehouseStockRow): the table shows Product, Quantity, Landed Stock Value and Status (2026-10-29).
// stockValueCdf/stockValueUsd are the loader's own figures — every inflow converted at ITS source's recorded historical rate, never
// today's — and rateGapCdf/rateGapUsd flag a currency whose value is not backed by such a rate (shown as "—", see lib/centralStockDisplay.ts).
// `unitCost`/`costCurrency` stay on the row for Set New Price (the actions column).
type StockRow = {
  productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; costed?: boolean;
  stockValueCdf: number; stockValueUsd: number; rateGapCdf: boolean; rateGapUsd: boolean;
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
  warehouses, stockByWarehouse, productCatalog, categories, canEdit, canSetPrice = false, tz, canDelete = false, defaultCurrency = "CDF",
}: {
  warehouses: Option[]; stockByWarehouse: Record<string, StockRow[]>;
  productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean;
  // Set New Price (2026-10-07) — inventory "edit" (the same grant as a Stock Adjustment).
  canSetPrice?: boolean; tz: string;
  canDelete?: boolean; // products:delete (2026-10-19) — Delete Product on a Central Stock row
  // DISPLAY CURRENCY (2026-10-29): the initial selection is the company's Primary currency (Settings → primaryCurrency). View state only —
  // never persisted or sent anywhere. It picks the Landed Stock Value in that currency from the loader's historically-converted figures
  // (lib/centralStockDisplay.ts; "—" where no recorded historical rate backs it). Independent of Declarer Stock's own selector.
  defaultCurrency?: CurrencyCode;
}) {
  const warehouseId = warehouses[0]?.id ?? "";
  const [q, setQ] = useState("");
  const [currency, setCurrency] = useState<CurrencyCode>(defaultCurrency);
  const [viewing, setViewing] = useState<ProductRow | null>(null);
  const [pricing, setPricing] = useState<StockRow | null>(null);
  const productById = useMemo(() => new Map(productCatalog.map((p) => [p.id, p])), [productCatalog]);

  const rows = useMemo(() => {
    // The same predicate the Download export applies (lib/inventoryExport.ts filterCentralRows).
    return filterCentralRows(stockByWarehouse[warehouseId] ?? [], q);
  }, [stockByWarehouse, warehouseId, q]);

  // Same header-click sort toggle every other table in this app uses (SuppliersTable's own
  // Outstanding Balance column, StockAdjustmentsTable's own Quantity column) — no default sort
  // (sortKey null), first click on Quantity sorts descending (highest first), a second click
  // reverses to ascending (lowest first) — see useSortableRows' own toggleSort.
  const sorters = useMemo(() => ({
    ...SORTERS,
    product: (r: StockRow) => r.productName,
    // The displayed amount in the chosen currency (an unavailable value sorts as missing).
    stockValue: (r: StockRow) => centralLandedValue(r, currency) ?? undefined,
    price: (r: StockRow) => centralUnitPrice(r, currency) ?? undefined,
    status: (r: StockRow) => productById.get(r.productId)?.status,
  }), [productById, currency]);
  const { sorted: rows_, sortKey, sortDir, toggleSort } = useSortableRows(rows, sorters);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));

  // The summary total = the Landed Stock Value column summed in the SAME currency; products with no recorded historical rate are left out and counted.
  const { total, unvalued, fallback } = useMemo(() => centralTotal(rows, currency), [rows, currency]);

  const downloadScopes: DownloadScope[] = [
    ...(q.trim() ? [{ id: "filtered", label: `Filtered results — “${q.trim()}” (${rows.length})`, fetchSheet: () => getCentralStockExport({ currency, search: q }) }] : []),
    { id: "all", label: `All Central Stock (${currency})`, fetchSheet: () => getCentralStockExport({ currency }) },
  ];

  if (warehouses.length === 0) {
    return <EmptyState icon="inventory" title="No Central Stock location configured" description="Create a branch with Type: Warehouse in Settings → Branches first." />;
  }

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Central Stock</h3></div>
        <div className="card-head-actions">
          <CurrencySelect value={currency} onChange={setCurrency} id="central-stock-currency" />
        </div>
      </div>
      <div style={{ display: "flex", gap: 10, padding: "0 18px 12px", flexWrap: "wrap", alignItems: "center" }}>
        <SearchInput value={q} onChange={setQ} placeholder="Search product…" width={220} />
        {/* Download: the COMPLETE Central Stock in the selected currency, built on the server; with a search active, the filtered list is offered as well — each option says which it is. */}
        <InventoryDownloadMenu menuLabel="Download" scopes={downloadScopes} />
        <div style={{ marginLeft: "auto", fontSize: 12, color: "var(--muted)" }}>
          Total ({currency}): <b style={{ color: "var(--text)" }}>{money(total, currency)}</b>{fallback > 0 && <> · <span data-testid="central-fallback-note" title={`${fallback} product${fallback === 1 ? "" : "s"} include a cost with no saved exchange rate — that part is valued at the active Finance → Exchange Rate (fallback), marked ≈`}>{fallback} valued at the Finance rate (fallback) ≈</span></>}{unvalued > 0 && <> · <span title={`${unvalued} product${unvalued === 1 ? "" : "s"} with no saved exchange rate into ${currency} and no active Finance exchange rate — shown as "—" and not counted`}>{unvalued} of {rows.length} not valued in {currency}</span></>}
        </div>
      </div>
      {rows_.length === 0 ? (
        <EmptyState icon="search" title="No matching products" />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {h("Product", "product")}
              <SortableHeader label="Quantity" sortKey="quantity" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              {h(`Price per Product (${currency})`, "price", "num")}{h(`Landed Stock Value (${currency})`, "stockValue", "num")}{h("Status", "status")}<th></th>
            </tr></thead>
            <tbody>
              {rows_.map((r) => {
                const product = productById.get(r.productId);
                const value = centralLandedValue(r, currency);
                const price = centralUnitPrice(r, currency);
                const viaFinance = centralFallback(r, currency);
                return (
                  <tr key={r.productId}>
                    <td className="t-name">{r.productName}</td>
                    <td className="num">{fmt(r.available)} {r.unit}</td>
                    <td className="num">
                      {price == null
                        ? <span className="t-sub" title={r.costed === false ? "No recorded cost for this product yet" : `No saved exchange rate to express this product's cost in ${currency} (nothing is estimated)`}>—</span>
                        : <>{unitMoney(price, currency)}{viaFinance && centralLandedValue(r, currency) != null && r.costCurrency !== currency ? <span title="Includes a cost valued at the active Finance exchange rate (no saved rate)"> ≈</span> : null}</>}
                    </td>
                    <td className="num" style={{ fontWeight: 640 }}>
                      {value == null
                        ? <span className="t-sub" title={`No recorded historical exchange rate for this product's cost — its value can't be expressed in ${currency} (nothing is estimated)`}>—</span>
                        : <>{money(value, currency)}{viaFinance ? <span title="Includes a cost valued at the active Finance exchange rate (no saved rate) — Finance-rate fallback"> ≈</span> : null}</>}
                    </td>
                    <td>{product && <StatusBadge status={product.status} tone={product.status === "Active" ? "approved" : product.status === "Low" ? "pending" : "missing"} />}</td>
                    <td style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                      {product && <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewing(product)}><Icon name="eye" size={15} /></button>}
                      {canSetPrice && product && r.available > 0 && <button className="icon-btn" title="Set New Price" aria-label="Set New Price" onClick={() => setPricing(r)}><Icon name="coins" size={15} /></button>}
                      {canEdit && product && <EditProductForm product={product} categories={categories} tz={tz} />}
                      {/* Download THIS product only (its Central Stock figures, never a declarer's), in the selected currency. Download All stays beside the search box. */}
                      <InventoryDownloadMenu variant="icon" scopes={[{ id: r.productId, label: `${r.productName} — Central Stock (${currency})`, fetchSheet: () => getCentralStockExport({ currency, productId: r.productId }) }]} />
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
