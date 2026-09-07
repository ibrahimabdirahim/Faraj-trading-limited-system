import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getProductStockLevels } from "@/lib/distribution";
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
  const [canCreateProduct, canEditProduct, canDeleteProduct, canExport] = await Promise.all([
    hasPermission(user.id, "products", "create"),
    hasPermission(user.id, "products", "edit"),
    hasPermission(user.id, "products", "delete"),
    hasPermission(user.id, "products", "export"),
  ]);
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey);

  const products = await prisma.product.findMany({ orderBy: { createdAt: "desc" }, include: { category: true, updatedBy: true } });
  const categories = await prisma.category.findMany({ orderBy: { name: "asc" } });
  // Real, database-backed Low Stock — live Central Stock (via the one canonical
  // getProductStockLevels/lib/distribution.ts engine) at or below each product's own
  // minimumStock, never the manually-set Product.status field (that's a separate, user-set
  // label — see ProductsTable's own Status column/filter, still untouched).
  const stockLevels = await getProductStockLevels();
  const lowStockRows = stockLevels.filter((r) => r.status !== "Normal");
  // Distinguishes "0 products are currently low" from "no product has a reorder level configured
  // at all" (computeStockStatus/lib/stockStatus.ts never flags a product with no threshold,
  // regardless of actual stock) — without this, a catalogue where nobody has ever set a
  // minimumStock would show the same "0 · nothing to reorder" as a genuinely well-stocked one,
  // which reads as "your stock is fine" when the truth is "reordering isn't configured yet".
  const anyThresholdConfigured = stockLevels.some((r) => r.minimumStock > 0);

  // Which products already have real inventory history — gates whether Opening Quantity can
  // still be edited (see Product.openingQuantity's own schema comment and updateProduct in
  // app/actions.ts, which re-checks this same thing server-side). One pair of grouped queries
  // across every product, not N+1.
  const [receiptProductIds, movementProductIds] = await Promise.all([
    prisma.stockReceipt.groupBy({ by: ["productId"] }),
    prisma.stockMovement.groupBy({ by: ["productId"], where: { productId: { not: null } } }),
  ]);
  const productsWithActivity = new Set([...receiptProductIds.map((r) => r.productId), ...movementProductIds.map((m) => m.productId)]);

  return (
    <>
      <PageHeader
        title="Products"
        subtitle="Catalogue with base cost set by Head Office · selling price per branch"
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
        products={products.map((p) => ({
          id: p.id, name: p.name, categoryId: p.categoryId, categoryName: p.category?.name ?? null,
          baseCost: p.baseCost, currency: p.currency as "CDF" | "USD", unit: p.unit, barcode: p.barcode, status: p.status,
          updatedAt: p.updatedAt, updatedByName: p.updatedBy?.name ?? null,
          openingQuantity: p.openingQuantity, minimumStock: p.minimumStock, hasInventoryActivity: productsWithActivity.has(p.id),
        }))}
        categories={categories.map((c) => ({ id: c.id, name: c.name }))}
        canEdit={canEditProduct}
        canDelete={canDeleteProduct && isAdminTier}
        canExport={canExport}
      />
    </>
  );
}
