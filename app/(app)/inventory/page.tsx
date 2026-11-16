import { prisma } from "@/lib/db";
import { getBranchMetrics } from "@/lib/metrics";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getBranchStockRowsForBranches, getLatestPurchasePriceByProduct } from "@/lib/distribution";
import { getDeclarerStockByDeclarer } from "@/lib/declarers";
import { getActiveDrivers } from "@/lib/drivers";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { compact, fmt, timeAgo, warehouseDisplayName } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";
import Icon from "@/components/shared/Icon";
import Link from "next/link";
import StockAdjustmentForm from "@/components/inventory/StockAdjustmentForm";
import WarehouseStockTable from "@/components/inventory/WarehouseStockTable";
import BranchStockTable from "@/components/inventory/BranchStockTable";
import DeclarerStockTable from "@/components/inventory/DeclarerStockTable";
import { getCurrentExchangeRate } from "@/lib/currencySettlement";
import { getSettings } from "@/lib/settings";
import DeclarerDispatchForm from "@/components/suppliers/DeclarerDispatchForm";
import AddProductForm from "@/components/products/AddProductForm";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import SummaryCard from "@/components/shared/SummaryCard";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;
  // Every permission check below is independent — batched into one Promise.all instead of
  // stacking sequential round-trips.
  // Same permission Products → Edit Product already requires — the Inventory table's own Edit
  // action reuses that exact component/action (EditProductForm/updateProduct), never a second
  // Inventory-specific edit permission.
  // Selling price is a strictly separate permission from inventory itself — see the module
  // comment on setBranchPrice in app/actions.ts. canViewBranchPricing gates the column entirely
  // (e.g. the Warehouse Manager role has no grant on this module at all); canEditBranchPricing
  // further narrows to WHICH branches, resolved into editableBranchIds below.
  const [canAdjustStock, canCreateProduct, canEditProduct, canViewBranchPricing, canEditBranchPricing, canRecordTransport, tz, currentRateRow, canDeleteProduct] = await Promise.all([
    hasPermission(user.id, "inventory", "edit"),
    hasPermission(user.id, "products", "create"),
    hasPermission(user.id, "products", "edit"),
    hasPermission(user.id, "branch-pricing", "view"),
    hasPermission(user.id, "branch-pricing", "edit"),
    // The Declarer Dispatch form's Transport section — same "suppliers: create" gate as its other
    // two entry points (/inventory/declarer-dispatch and that page's row edit); see createTransport.
    hasPermission(user.id, "suppliers", "create"),
    getConfiguredTimezone(),
    getCurrentExchangeRate(),
    hasPermission(user.id, "products", "delete"),
  ]);

  // Branches (not warehouses — a warehouse is the shared central resource every branch draws
  // from, not "another branch's data", so warehouse visibility stays unrestricted) are scoped
  // to this user's authorized branches everywhere below — the same rule as every other
  // branch-scoped module (see lib/branchAccess.ts).
  const access = await getBranchAccess(user.id, user.roleRef?.key);

  const [metrics, valuations, movements, allBranches, allProducts, centralBranch, regularBranches, categories, declarerStockGroups, activeDeclarers, activeDrivers] = await withPerf("navigation:inventory", () => Promise.all([
    getBranchMetrics(access.allBranches ? undefined : access.branchIds),
    // A null branchId is the warehouse's own valuation (see inventoryTable's `v.branchId ?? "wh"`
    // convention in lib/reports.ts) — always visible, same as every other warehouse figure.
    prisma.inventoryValuation.findMany({ where: access.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: access.branchIds } }] }, orderBy: { periodEnding: "desc" } }),
    prisma.stockMovement.findMany({ where: branchWhere(access), orderBy: { date: "desc" }, take: 12, include: { product: true, branch: true } }),
    prisma.branch.findMany({ where: { active: true, OR: [{ type: "warehouse" }, branchIdWhere(access)] }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true, name: true, unit: true, barcode: true, status: true, baseCost: true, currency: true,
        openingQuantity: true, minimumStock: true, categoryId: true, category: { select: { name: true } },
        updatedAt: true, updatedBy: { select: { name: true } },
      },
    }),
    // ONE canonical Central Stock location (see getCentralBranch's own comment) — the Inventory
    // page's Central Stock table shows exactly this, never a pickable list of every
    // Branch.type==="warehouse" row (2026-09-12 "fix inventory central stock UI" — a second,
    // unused/empty legacy warehouse-type branch was previously surfacing as a confusing selector).
    getCentralBranch(),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    // For the Central Stock table's own Edit action (EditProductForm) and the header's Add
    // Product form — the exact same category list Products already uses.
    prisma.category.findMany({ orderBy: { name: "asc" } }),
    // Declarer Stock — goods purchased through a declarer, not yet dispatched into Central Stock
    // (2026-09-11 inventory-flow redesign; regrouped per-declarer 2026-09-14 — see
    // getDeclarerStockByDeclarer's own comment for why each declarer's stock must stay separate,
    // never merged into one shared per-product pool). A completely separate figure from Central
    // Stock, never combined into one number.
    getDeclarerStockByDeclarer(),
    prisma.declarer.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getActiveDrivers(),
  ]));
  const warehouses = centralBranch ? [centralBranch] : [];

  const [warehouseStockMap, branchStockMap, latestPurchase] = await withPerf("navigation:inventory", () => Promise.all([
    getWarehouseStockRowsForWarehouses(warehouses.map((w) => w.id)),
    getBranchStockRowsForBranches(regularBranches.map((b) => b.id)),
    // Supplier Price for the reused ProductDetailModal — same canonical lookup as the Products page.
    getLatestPurchasePriceByProduct(),
  ]));
  // Valuation for the reused ProductDetailModal: the very Central Stock rows this page's own
  // Central Stock table renders (same loader call, no second computation).
  const centralValuation = new Map((centralBranch ? warehouseStockMap.get(centralBranch.id) ?? [] : []).map((r) => [r.productId, r]));
  const warehouseStockByWarehouse = Object.fromEntries(warehouses.map((w) => [w.id, warehouseStockMap.get(w.id) ?? []]));
  const branchStockByBranch = Object.fromEntries(regularBranches.map((b) => [b.id, branchStockMap.get(b.id) ?? []]));

  // Full Product rows for the Central Stock table's own View/Edit actions — same shape Products'
  // own table builds, so EditProductForm/ProductDetailModal (reused as-is, no second
  // implementation) work identically here.
  const productCatalog = allProducts.map((p) => {
    const v = centralValuation.get(p.id) ?? null;
    const sp = latestPurchase.get(p.id) ?? null;
    return {
      id: p.id, name: p.name, categoryId: p.categoryId, categoryName: p.category?.name ?? null,
      baseCost: p.baseCost, currency: p.currency as "CDF" | "USD", unit: p.unit, barcode: p.barcode, status: p.status,
      updatedAt: p.updatedAt, updatedByName: p.updatedBy?.name ?? null,
      openingQuantity: p.openingQuantity, minimumStock: p.minimumStock,
      supplierPrice: sp ? { unitCost: sp.unitCost, currency: sp.currency as "CDF" | "USD" } : null,
      valuation: v ? { unitCost: v.unitCost, currency: v.costCurrency as "CDF" | "USD", available: v.available, inventoryValue: v.stockValue, goodsUnitCost: v.goodsUnitCost, goodsValue: v.goodsValue, dispatchTransportValue: v.dispatchTransportValue, costed: v.costed } : null,
    };
  });

  // Same branch-access rule as everywhere else — an admin-tier role or allBranches can edit
  // any branch's prices; everyone else, only branches they're individually assigned to.
  const editableBranchIds = !canEditBranchPricing ? [] : access.allBranches ? regularBranches.map((b) => b.id) : access.branchIds;

  // StockAdjustmentForm's own branch dropdown legitimately includes the warehouse (a stock
  // adjustment can correct Central Stock itself, not just a branch's) — displayed via
  // warehouseDisplayName rather than the raw stored name (2026-09-20 "Standardize Head Office
  // Warehouse Display Name"), keyed off centralBranch.id (the same stable identifier
  // getCentralBranch's own comment establishes), never a name string comparison.
  const adjustmentBranches = allBranches.map((b) => ({ id: b.id, name: warehouseDisplayName(b.name, b.id === centralBranch?.id ? "warehouse" : "branch") }));

  // A plain unit count summed across every declarer's own group — dimensionally safe to add
  // (quantity, never a currency value), so this can never disagree with what the per-declarer
  // sections below add up to; never a second "all declarers" calculation.
  const declarerStockTotalQuantity = declarerStockGroups.reduce((a, g) => a + g.totalQuantity, 0);
  // The company's Primary currency (Settings) — the Declarer Stock card's initial display currency.
  const settings = await getSettings();

  const latestMonthly: Record<string, number> = {};
  let warehouse = 0;
  for (const v of valuations) { const k = v.branchId ?? "wh"; if (v.periodType === "monthly" && latestMonthly[k] === undefined) { latestMonthly[k] = v.valueUsd; if (v.branchId === null) warehouse = v.valueUsd; } }
  const totalUsd = Object.values(latestMonthly).reduce((a, b) => a + b, 0);
  const branchTotal = metrics.reduce((a, b) => a + (b.monthlyValUsd ?? 0), 0);
  const maxBranch = Math.max(1, ...metrics.map((b) => b.monthlyValUsd ?? 0));

  return (
    <>
      <PageHeader
        title="Inventory"
        actions={<>{canAdjustStock && <StockAdjustmentForm branches={adjustmentBranches} products={allProducts} canCreateProduct={canCreateProduct} />}{canAdjustStock && <DeclarerDispatchForm declarers={activeDeclarers} drivers={activeDrivers} canRecordTransport={canRecordTransport} currentRate={currentRateRow?.rate ?? null} tz={tz} />}<Link href="/inventory/adjustments" className="btn"><Icon name="history" className="ico" size={15} />Adjustment History</Link><Link href="/inventory/valuations" className="btn"><Icon name="history" className="ico" size={15} />Valuation History</Link>{canCreateProduct && <AddProductForm categories={categories.map((c) => ({ id: c.id, name: c.name }))} />}</>}
      />

      <div className="grid mini-stats">
        <SummaryCard icon={<Icon name="finance" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total inventory value" compact={false}>
          <div className="kpi-val">{totalUsd ? "$" + compact(totalUsd) : "—"}<span className="unit">central + branches</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="file" size={15} />} iconBg="var(--info-soft)" iconColor="var(--info)" label="Declarer Stock" compact={false}>
          <div className="kpi-val">{fmt(declarerStockTotalQuantity)}<span className="unit">units awaiting dispatch</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="box" size={15} />} iconBg="var(--surface-2)" iconColor="var(--cdf)" label="Central Stock" compact={false}>
          <div className="kpi-val">{warehouse ? "$" + compact(warehouse) : "—"}<span className="unit">on hand, at cost</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="branch" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Branch stock" compact={false}>
          <div className="kpi-val">{branchTotal ? "$" + compact(branchTotal) : "—"}<span className="unit">{regularBranches.length} branch{regularBranches.length === 1 ? "" : "es"}</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="transfer" size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Movements logged" compact={false}>
          <div className="kpi-val">{movements.length}<span className="unit">recent</span></div>
        </SummaryCard>
      </div>

      <div style={{ marginTop: 16 }}>
        <DeclarerStockTable
          groups={declarerStockGroups} asOf={new Date().toISOString()}
          productCatalog={productCatalog} categories={categories.map((c) => ({ id: c.id, name: c.name }))} canEdit={canEditProduct} canSetPrice={canAdjustStock}
          tz={tz}
          defaultCurrency={settings.primaryCurrency}
          adjustment={canAdjustStock ? { declarers: activeDeclarers.map((d) => ({ id: d.id, name: d.name })), products: allProducts } : undefined}
        />
      </div>
      <div style={{ marginTop: 16 }}>
        <WarehouseStockTable
          warehouses={warehouses} stockByWarehouse={warehouseStockByWarehouse}
          productCatalog={productCatalog} categories={categories.map((c) => ({ id: c.id, name: c.name }))} canEdit={canEditProduct} canSetPrice={canAdjustStock}
          tz={tz} canDelete={canDeleteProduct} defaultCurrency={settings.primaryCurrency}
        />
      </div>
      <div style={{ marginTop: 16 }}>
        <BranchStockTable branches={regularBranches} stockByBranch={branchStockByBranch} canViewPricing={canViewBranchPricing} editableBranchIds={editableBranchIds} />
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.5fr 1fr", gap: 16, marginTop: 16 }}>
        <div className="card">
          <div className="card-head"><div><h3>Stock value by branch</h3><div className="sub">Latest monthly valuation — USD</div></div></div>
          <div style={{ padding: "8px 18px 18px" }}>
            {metrics.map((b) => (
              <div key={b.id} style={{ display: "flex", alignItems: "center", gap: 14, padding: "9px 0", borderTop: "1px solid var(--border)" }}>
                <div style={{ width: 70, fontWeight: 600, fontSize: 13 }}>{b.name}</div>
                <div style={{ flex: 1, height: 8, borderRadius: 5, background: "var(--surface-2)", overflow: "hidden" }}><i style={{ display: "block", height: "100%", width: `${((b.monthlyValUsd ?? 0) / maxBranch) * 100}%`, borderRadius: 5, background: "linear-gradient(90deg,var(--brand),var(--brand-2))" }} /></div>
                <div className="num" style={{ fontWeight: 660, width: 70, textAlign: "right" }}>{b.monthlyValUsd ? "$" + compact(b.monthlyValUsd) : "—"}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><div><h3>Recent movements</h3></div></div>
          <div className="feed" style={{ paddingBottom: 14 }}>
            {movements.length ? movements.map((m) => (
              // "+" when this row's own branch is the recipient (toName matches), "−" when it's
              // the sending side of a transfer — direction-aware, since "transfer" movements
              // exist in both directions, not just "receipt" (always inbound). Compares against
              // the RAW m.branch.name (never warehouseDisplayName's transformed value) — toName is
              // a plain-text snapshot of that same raw name taken at creation time, so the
              // equality check must stay on the same untransformed values; only the rendered text
              // below uses the display name.
              <div className="feed-item stock" key={m.id}><div className="feed-dot" /><div><div className="feed-txt"><b>{m.toName === m.branch.name ? "+" : "−"}{fmt(m.quantity)}</b> {m.product?.name ?? "stock"} · {warehouseDisplayName(m.branch.name, m.branch.type)}</div><div className="feed-time">{timeAgo(m.date)}</div></div></div>
            )) : <div className="empty" style={{ padding: "40px 20px" }}><Icon name="inventory" className="ico" size={38} stroke={1.5} /><div>Stock movements appear here as you record receipts and transfers.</div></div>}
          </div>
        </div>
      </div>
    </>
  );
}
