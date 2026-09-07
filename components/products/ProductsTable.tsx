"use client";
import { useMemo, useState } from "react";
import { money, timeAgo } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import StatusBadge from "@/components/shared/StatusBadge";
import SortableHeader from "@/components/shared/SortableHeader";
import ExportToolbar from "@/components/shared/ExportToolbar";
import { useUrlFilters } from "@/lib/useUrlFilters";
import { useSortableRows } from "@/lib/useSortableRows";
import AddProductForm from "@/components/products/AddProductForm";
import EditProductForm from "@/components/products/EditProductForm";
import DeleteProductButton from "@/components/products/DeleteProductButton";
import ProductDetailModal from "@/components/products/ProductDetailModal";

export type ProductRow = {
  id: string; name: string; categoryId: string | null; categoryName: string | null;
  baseCost: number; currency: "CDF" | "USD"; unit: string; barcode: string | null; status: string;
  updatedAt: Date | null; updatedByName: string | null;
  // See Product.openingQuantity's own schema comment. hasInventoryActivity gates whether
  // openingQuantity can still be edited (see EditProductForm.tsx) — true the moment any real
  // StockReceipt/StockMovement exists for this product, never reset back to false afterward.
  openingQuantity: number; hasInventoryActivity: boolean;
  // Reorder level — see Product.minimumStock's own schema comment.
  minimumStock: number;
};

const FILTER_DEFAULTS = { q: "", category: "all", status: "all" };
// Module-level, not inline in the component — useSortableRows depends on this reference staying
// stable across renders (see its own comment for why).
const SORTERS = { name: (p: ProductRow) => p.name, baseCost: (p: ProductRow) => p.baseCost };

export default function ProductsTable({
  products, categories, canEdit, canDelete, canExport,
}: {
  products: ProductRow[];
  categories: { id: string; name: string }[];
  canEdit: boolean;
  canDelete: boolean;
  canExport?: boolean;
}) {
  const [{ q, category, status }, setFilter, resetFilters] = useUrlFilters(FILTER_DEFAULTS);
  const [viewing, setViewing] = useState<ProductRow | null>(null);

  const filtered = useMemo(() => products.filter((p) => {
    if (q && !`${p.name} ${p.barcode ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (category !== "all" && p.categoryName !== category) return false;
    if (status !== "all" && p.status !== status) return false;
    return true;
  }), [products, q, category, status]);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows<ProductRow, "name" | "baseCost">(filtered, SORTERS);

  const active = !!(q || category !== "all" || status !== "all");
  const exportColumns = ["Product", "Category", "Base Cost", "Currency", "Unit", "Barcode", "Status"];
  const exportRows = sorted.map((p) => [p.name, p.categoryName ?? "—", p.baseCost, p.currency, p.unit, p.barcode || "—", p.status]);

  if (products.length === 0) {
    return (
      <EmptyState icon="box" title="No products yet" description="Head Office adds the catalogue and sets each item's base cost. Import your existing list from Excel, or add products one by one." action={<AddProductForm categories={categories} />} />
    );
  }

  return (
    <>
      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ minWidth: 200 }}>
            <label className="field-label">Search</label>
            <SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Product name, barcode…" />
          </div>
          <div className="fg" style={{ minWidth: 160 }}>
            <label className="field-label">Category</label>
            <EntityFilter value={category} onChange={(v) => setFilter("category", v)} allLabel="All categories" options={categories.map((c) => ({ value: c.name, label: c.name }))} />
          </div>
          <div className="fg" style={{ minWidth: 140 }}>
            <label className="field-label">Status</label>
            <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "Active", label: "Active" }, { value: "Low", label: "Low" }, { value: "Inactive", label: "Inactive" }]} />
          </div>
          {active && <button className="btn" onClick={resetFilters}>Clear filters</button>}
          {canExport && sorted.length > 0 && <ExportToolbar filename="products" title="Products" columns={exportColumns} rows={exportRows} />}
        </div>
      </div>

      {sorted.length === 0 ? (
        <EmptyState icon="search" title="No products match your filters" description="Try a different search term or clear the filters." action={<button className="btn" onClick={resetFilters}>Clear filters</button>} />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr>
              <SortableHeader label="Product" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Category</th>
              <SortableHeader label="Base cost" sortKey="baseCost" activeKey={sortKey} dir={sortDir} onSort={(k) => toggleSort(k as never)} />
              <th>Unit</th><th>Barcode</th><th>Status</th><th></th>
            </tr></thead>
            <tbody>
              {sorted.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="t-name">{p.name}</div>
                    {p.updatedAt && <div className="t-sub">Edited by {p.updatedByName} · {timeAgo(p.updatedAt)}</div>}
                  </td>
                  <td><span className="prod-cat">{p.categoryName ?? "—"}</span></td>
                  <td className="num" style={{ fontWeight: 600 }}>{money(p.baseCost, p.currency)}</td>
                  <td className="dot-unit">{p.unit}</td>
                  <td className="dot-unit num">{p.barcode || "—"}</td>
                  <td><StatusBadge status={p.status} tone={p.status === "Active" ? "approved" : p.status === "Low" ? "pending" : "missing"} /></td>
                  <td style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                    <button className="icon-btn" title="View stock details" aria-label="View stock details" onClick={() => setViewing(p)}><Icon name="eye" size={15} /></button>
                    {canEdit && <EditProductForm product={p} categories={categories} />}
                    <DeleteProductButton product={{ id: p.id, name: p.name, categoryId: p.categoryId, baseCost: p.baseCost, currency: p.currency, unit: p.unit, barcode: p.barcode, status: p.status }} visible={canDelete} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* key={viewing.id} forces a fresh instance (fresh initial loading state) if `viewing`
          ever changes directly from one product to another without the modal closing first. */}
      {viewing && <ProductDetailModal key={viewing.id} productId={viewing.id} productName={viewing.name} onClose={() => setViewing(null)} />}
    </>
  );
}
