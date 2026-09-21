import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { fmtDateInput, warehouseDisplayName } from "@/lib/format";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import RecordGoodsReceivedForm from "@/components/suppliers/RecordGoodsReceivedForm";
import GoodsReceivedTable, { type GoodsReceiptRow } from "@/components/suppliers/GoodsReceivedTable";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function GoodsReceivedPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Goods Received" />;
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
  const [receipts, allSuppliers, allDeclarers, branches, products, linkablePurchases] = await Promise.all([
    prisma.goodsReceipt.findMany({
      where: branchWhere(access),
      orderBy: [{ date: "desc" }, { id: "desc" }],
      include: { supplier: true, declarer: true, branch: true, createdBy: true, receipts: { include: { product: true } }, purchases: { select: { id: true } } },
      take: 300,
    }),
    // Fetched unfiltered — see the note by the head-actions form below.
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    // Same unfiltered/Active split as suppliers above.
    prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    // Includes warehouse-type branches too — goods can be received directly into Central Stock
    // here. Warehouses stay unrestricted (shared central resource); regular branches are scoped
    // to this user's own.
    prisma.branch.findMany({ where: { active: true, OR: [{ type: "warehouse" }, branchIdWhere(access)] }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, type: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } }),
    // Candidates for "Link to Purchase" (2026-09-12 UI-consistency ticket, §5) — a declarer-routed
    // purchase is never eligible (see applyGoodsReceiptPurchaseLink's own comment in
    // app/actions.ts: mutually exclusive with GoodsReceipt linking). Fetched with its own real
    // Price/Declaration data so the form can display it read-only once linked, never re-derived.
    prisma.supplierPurchase.findMany({
      where: { voidedAt: null, declarerId: null },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      select: { id: true, supplierId: true, invoiceNumber: true, goodsReceiptId: true, date: true, currency: true, exchangeRate: true, lines: { select: { productId: true, productName: true, quantity: true, unitCost: true, declarationFee: true } } },
      take: 500,
    }),
  ]);
  const activeSuppliers = allSuppliers.filter((s) => s.status === "Active");
  const activeDeclarers = allDeclarers.filter((d) => d.status === "Active");
  // Display-only transform (2026-09-20 "Standardize Head Office Warehouse Display Name") — the
  // underlying Branch row/id/type are completely unchanged; only the `name` this dropdown/table
  // shows for the warehouse-type entry becomes "Central Stock".
  const branchOptions = branches.map((b) => ({ id: b.id, name: warehouseDisplayName(b.name, b.type) }));

  const rows: GoodsReceiptRow[] = receipts.map((r) => ({
    id: r.id, date: fmtDateInput(r.date), supplierId: r.supplierId, supplierName: r.supplier.name, branchId: r.branchId, branchName: warehouseDisplayName(r.branch.name, r.branch.type),
    note: r.note, attachment: r.attachment, createdByName: r.createdBy?.name ?? "—", status: r.status, locked: r.locked,
    hasLinkedPurchase: r.purchases.length > 0, linkedPurchaseId: r.purchases[0]?.id ?? null, declarerId: r.declarerId, declarerName: r.declarer?.name ?? null,
    lines: r.receipts.map((l) => ({ productId: l.productId, productName: l.product.name, quantity: l.quantity })),
  }));

  const purchaseOptions = linkablePurchases.map((p) => ({
    id: p.id, supplierId: p.supplierId, invoiceNumber: p.invoiceNumber, date: fmtDateInput(p.date), goodsReceiptId: p.goodsReceiptId, currency: p.currency, exchangeRate: p.exchangeRate,
    lines: p.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee })),
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Goods Received</div><div className="page-sub">Stock delivered from suppliers into branches and Central Stock</div></div>
        <div className="head-actions">{canCreate && <RecordGoodsReceivedForm suppliers={activeSuppliers} declarers={activeDeclarers} branches={branchOptions} products={products} purchases={purchaseOptions} canCreateProduct={canCreateProduct} tz={tz} />}</div>
      </div>
      <SupplierTabs />
      {/* Unfiltered (allSuppliers/allDeclarers) — a receipt already tied to a since-deactivated
          supplier/declarer still needs it in its own edit dropdown. */}
      <GoodsReceivedTable rows={rows} suppliers={allSuppliers} declarers={allDeclarers} branches={branchOptions} products={products} purchases={purchaseOptions} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canExport={canExport} canCreateProduct={canCreateProduct} tz={tz} />
    </>
  );
}
