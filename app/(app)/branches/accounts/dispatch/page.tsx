import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import RecordBranchDispatchForm from "@/components/branches/accounts/RecordBranchDispatchForm";
import BranchDispatchesTable from "@/components/branches/accounts/BranchDispatchesTable";
import type { BranchDispatchRow } from "@/components/branches/accounts/BranchDispatchRowActions";
import AccessDenied from "@/components/shared/AccessDenied";
import { fmtDateInput, warehouseDisplayName } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function BranchGoodsDispatchPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Goods Dispatched" />;
  // access is independent of the permission checks — batched into the same round-trip instead
  // of a trailing sequential single-await.
  const [canCreate, canEdit, canDelete, canApprove, canExport, canCreateProduct, tz, access] = await Promise.all([
    hasPermission(user.id, "branches", "create"),
    hasPermission(user.id, "branches", "edit"),
    hasPermission(user.id, "branches", "delete"),
    hasPermission(user.id, "branches", "approve"),
    hasPermission(user.id, "branches", "export"),
    hasPermission(user.id, "products", "create"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const [dispatches, branches, products, latestPurchaseLines] = await Promise.all([
    prisma.branchGoodsDispatch.findMany({ where: branchWhere(access), orderBy: { date: "desc" }, include: { branch: true, warehouse: true, lines: true, receivedBy: { select: { name: true } } }, take: 300 }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    // baseCost/currency feed RecordBranchDispatchForm's saved-price auto-fill (see that form's
    // own comment) — the only one of this page's consumers that needs them.
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true, baseCost: true, currency: true } }),
    // The REAL saved-price source for dispatch auto-fill (see RecordBranchDispatchForm's own
    // comment on lastPurchasePrice/lastPurchaseCurrency) — every product's own most recent,
    // non-voided Supplier Purchase line, one query, reduced in-memory to "latest per product"
    // below (ordered by the purchase's own date, newest first — a product bought multiple times,
    // possibly in different currencies, always resolves to its single most recent price, never an
    // average or an arbitrary pick). A purchase line with no recorded unitCost (>0) is never a
    // usable saved price, so those are excluded at the query level rather than surfacing a $0
    // default.
    prisma.supplierPurchaseLine.findMany({
      where: { productId: { not: null }, unitCost: { gt: 0 }, purchase: { voidedAt: null } },
      select: { productId: true, unitCost: true, purchase: { select: { currency: true, date: true } } },
      orderBy: { purchase: { date: "desc" } },
    }),
  ]);
  const latestPurchasePriceByProduct = new Map<string, { unitCost: number; currency: string }>();
  for (const l of latestPurchaseLines) {
    if (!l.productId || latestPurchasePriceByProduct.has(l.productId)) continue;
    latestPurchasePriceByProduct.set(l.productId, { unitCost: l.unitCost, currency: l.purchase.currency });
  }
  const productsWithPurchasePrice = products.map((p) => {
    const lp = latestPurchasePriceByProduct.get(p.id);
    return { ...p, lastPurchasePrice: lp?.unitCost, lastPurchaseCurrency: lp?.currency };
  });

  const rows: BranchDispatchRow[] = dispatches.map((d) => ({
    id: d.id, version: d.version, seq: d.seq, branchId: d.branchId, branchName: d.branch.name,
    warehouseId: d.warehouseId, warehouseName: d.warehouse ? warehouseDisplayName(d.warehouse.name, d.warehouse.type) : null,
    date: fmtDateInput(d.date), currency: d.currency, totalValue: d.totalValue, exchangeRate: d.exchangeRate, notes: d.notes, status: d.status,
    lines: d.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    receivedAt: d.receivedAt ? fmtDateInput(d.receivedAt) : null, receivedByName: d.receivedBy?.name ?? null,
  }));

  return (
    // .wide-page (app/globals.css) lets this page use the full workspace width next to the
    // sidebar instead of the 1360px reading-width cap every other page keeps — layout only, see
    // that rule's own comment; display:contents means this div changes nothing about how its
    // children lay out.
    <div className="wide-page">
      <div className="page-head">
        <div><div className="page-title">Goods Dispatched</div><div className="page-sub">Goods sent from the warehouse to a branch</div></div>
        <div className="head-actions">{canCreate && <RecordBranchDispatchForm branches={branches} products={productsWithPurchasePrice} canCreateProduct={canCreateProduct} tz={tz} />}</div>
      </div>
      <BranchAccountsTabs />
      {branches.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}>No branch assigned to your account — goods dispatches can&apos;t be recorded here.</div>
      )}
      <BranchDispatchesTable rows={rows} branches={branches} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} products={productsWithPurchasePrice} canCreateProduct={canCreateProduct} tz={tz} />
    </div>
  );
}
