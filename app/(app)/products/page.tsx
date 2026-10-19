import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getProductStockLevels, getCentralBranch, getWarehouseStockRowsForWarehouses, getLatestPurchasePriceByProduct } from "@/lib/distribution";
import { getConfiguredTimezone } from "@/lib/timezone";
import ToastButton from "@/components/shared/ToastButton";
import PageHeader from "@/components/shared/PageHeader";
import SummaryCard from "@/components/shared/SummaryCard";
import Icon from "@/components/shared/Icon";
import AddProductForm from "@/components/products/AddProductForm";
import ProductsTable from "@/components/products/ProductsTable";
import LowStockCard from "@/components/products/LowStockCard";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function ProductsPage() {
  const { user, allowed } = await checkPageAccess("products", "view");
  if (!allowed) return <AccessDenied module="Products" />;
  const [canCreateProduct, canEditProduct, canExport, tz, canDeleteProduct] = await Promise.all([
    hasPermission(user.id, "products", "create"),
    hasPermission(user.id, "products", "edit"),
    hasPermission(user.id, "products", "export"),
    getConfiguredTimezone(),
    hasPermission(user.id, "products", "delete"),
  ]);

  // Independent queries, run in parallel — previously sequential, stacking their latencies on
  // top of each other for no reason (none depends on another's result).
  const [products, categories, stockLevels, central, latestPurchase] = await Promise.all([
    // Only category.name / updatedBy.name are ever read below (never a second field of either) —
    // select instead of a bare `include: { category: true, updatedBy: true }`, which pulled every
    // column of the full related User row (incl. passwordHash) per product.
    prisma.product.findMany({ orderBy: { createdAt: "desc" }, include: { category: { select: { name: true } }, updatedBy: { select: { name: true } } } }),
    prisma.category.findMany({ orderBy: { name: "asc" } }),
    // Real, database-backed Low Stock — live Central Stock (via the one canonical
    // getProductStockLevels/lib/distribution.ts engine) at or below each product's own
    // minimumStock, never the manually-set Product.status field (that's a separate, user-set
    // label — see ProductsTable's own Status column/filter, still untouched).
    getProductStockLevels(),
    getCentralBranch(),
    // Supplier Price = the product's latest non-voided Supplier Purchase line (the ONE canonical
    // "what did we last pay" lookup) — a catalogue reference only, never the inventory value.
    getLatestPurchasePriceByProduct(),
  ]);
  // Inventory Unit Cost / Available Quantity / Inventory Value (2026-09-25): the SAME Central
  // Stock valuation rows the Warehouse Stock report shows — Central Stock Price (quantity-weighted
  // moving average, lib/stockCosting.ts) × live Central Stock quantity, one loader call for the
  // whole catalogue. Never Supplier Price × quantity, never Base Cost × quantity — those are the
  // two wrong "inventory values" this column exists to replace. No Central Branch → no valuation.
  const valuationByProduct = central ? ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []) : [];
  const valuation = new Map(valuationByProduct.map((r) => [r.productId, r]));
  const lowStockRows = stockLevels.filter((r) => r.status !== "Normal");
  // Distinguishes "0 products are currently low" from "no product has a reorder level configured
  // at all" (computeStockStatus/lib/stockStatus.ts never flags a product with no threshold,
  // regardless of actual stock) — without this, a catalogue where nobody has ever set a
  // minimumStock would show the same "0 · nothing to reorder" as a genuinely well-stocked one,
  // which reads as "your stock is fine" when the truth is "reordering isn't configured yet".
  const anyThresholdConfigured = stockLevels.some((r) => r.minimumStock > 0);

  return (
    <>
      <PageHeader
        title="Products"
        actions={<>
          <ToastButton title="Import Excel" label="Import Excel" icon="download" notImplemented />
          {canCreateProduct && <AddProductForm categories={categories.map((c) => ({ id: c.id, name: c.name }))} />}
        </>}
      />

      <div className="grid mini-stats">
        <SummaryCard icon={<Icon name="box" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total products" compact={false}>
          <div className="kpi-val">{products.length}<span className="unit">{products.length ? "in catalogue" : "None added yet"}</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="report" size={15} />} iconBg="var(--surface-2)" iconColor="var(--cdf)" label="Categories" compact={false}>
          <div className="kpi-val">{categories.length}<span className="unit">defined</span></div>
        </SummaryCard>
        <LowStockCard rows={lowStockRows} anyThresholdConfigured={anyThresholdConfigured} />
        <SummaryCard icon={<Icon name="coins" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Base currencies" compact={false}>
          <div className="kpi-val" style={{ fontSize: 17 }}>CDF · USD<span className="unit">dual tracking</span></div>
        </SummaryCard>
      </div>

      <ProductsTable
        products={products.map((p) => {
          const v = valuation.get(p.id) ?? null;
          const sp = latestPurchase.get(p.id) ?? null;
          return {
            id: p.id, name: p.name, categoryId: p.categoryId, categoryName: p.category?.name ?? null,
            baseCost: p.baseCost, currency: p.currency as "CDF" | "USD", unit: p.unit, barcode: p.barcode, status: p.status,
            updatedAt: p.updatedAt, updatedByName: p.updatedBy?.name ?? null,
            openingQuantity: p.openingQuantity, minimumStock: p.minimumStock,
            supplierPrice: sp ? { unitCost: sp.unitCost, currency: sp.currency as "CDF" | "USD" } : null,
            valuation: v ? { unitCost: v.unitCost, currency: v.costCurrency as "CDF" | "USD", available: v.available, inventoryValue: v.stockValue, goodsUnitCost: v.goodsUnitCost, goodsValue: v.goodsValue, dispatchTransportValue: v.dispatchTransportValue, costed: v.costed } : null,
          };
        })}
        categories={categories.map((c) => ({ id: c.id, name: c.name }))}
        canEdit={canEditProduct}
        canDelete={canDeleteProduct}
        canExport={canExport}
        tz={tz}
      />
    </>
  );
}
