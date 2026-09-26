import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { getLatestPurchasePriceByProduct } from "@/lib/distribution";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import RecordGoodsSettlementForm from "@/components/suppliers/RecordGoodsSettlementForm";
import GoodsSettlementsTable from "@/components/suppliers/GoodsSettlementsTable";
import type { GoodsSettlementRow } from "@/components/suppliers/GoodsSettlementRowActions";
import AccessDenied from "@/components/shared/AccessDenied";
import { fmtDateInput } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function GoodsSettlementPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Goods Settlement" />;
  // access is independent of the permission checks — batched into the same round-trip instead
  // of a trailing sequential single-await.
  const [canCreate, canEdit, canDelete, canApprove, canExport, canCreateProduct, tz, access] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "approve"),
    hasPermission(user.id, "suppliers", "export"),
    hasPermission(user.id, "products", "create"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  // Goods Settlements are scoped to regular branches only (never warehouses) — the supplier
  // physically comes to the store, not the central warehouse.
  const [settlements, allSuppliers, branches, products, latestPurchasePriceByProduct] = await Promise.all([
    prisma.supplierGoodsSettlement.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, lines: true }, take: 300 }),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true, baseCost: true, currency: true } }),
    // The same real "what did we last pay for this" lookup Branch Goods Dispatch/Branch Goods
    // Settlement already use (2026-09-20) — so a supplier's own "Goods Taken" line can also
    // auto-fill Unit Value from the product's real last purchase price (falling back to
    // baseCost), never a second, parallel pricing rule.
    getLatestPurchasePriceByProduct(),
  ]);
  const activeSuppliers = allSuppliers.filter((s) => s.status === "Active");
  const branchNames = Object.fromEntries(branches.map((b) => [b.id, b.name]));
  const productsWithPurchasePrice = products.map((p) => {
    const lp = latestPurchasePriceByProduct.get(p.id);
    return { ...p, lastPurchasePrice: lp?.unitCost, lastPurchaseCurrency: lp?.currency };
  });

  const rows: GoodsSettlementRow[] = settlements.map((s) => ({
    id: s.id, version: s.version, seq: s.seq, supplierId: s.supplierId, supplierName: s.supplier.name, branchId: s.branchId,
    date: fmtDateInput(s.date), currency: s.currency, totalValue: s.totalValue, notes: s.notes, status: s.status,
    amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate, goodsAccounted: s.goodsAccounted,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, value: l.unitValue, lineTotal: l.lineTotal })),
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Goods Settlement</div><div className="page-sub">Settle a supplier&apos;s balance with physical goods instead of cash</div></div>
        <div className="head-actions">{canCreate && <RecordGoodsSettlementForm suppliers={activeSuppliers} branches={branches} products={productsWithPurchasePrice} canCreateProduct={canCreateProduct} tz={tz} />}</div>
      </div>
      <SupplierTabs />
      {branches.length === 0 && (
        <div className="notice" style={{ marginBottom: 16 }}>No branch assigned to your account — goods settlements can&apos;t be recorded here.</div>
      )}
      <GoodsSettlementsTable rows={rows} suppliers={allSuppliers} branches={branches} branchNames={branchNames} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} products={productsWithPurchasePrice} canCreateProduct={canCreateProduct} tz={tz} />
    </>
  );
}
