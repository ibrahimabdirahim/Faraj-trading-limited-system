import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { fmtDateInput } from "@/lib/format";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import RecordGoodsReceivedForm from "@/components/suppliers/RecordGoodsReceivedForm";
import GoodsReceivedTable, { type GoodsReceiptRow } from "@/components/suppliers/GoodsReceivedTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function GoodsReceivedPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Goods Received" />;
  const [canCreate, canEdit, canDelete, canApprove, canExport, canCreateProduct] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "approve"),
    hasPermission(user.id, "suppliers", "export"),
    hasPermission(user.id, "products", "create"),
  ]);

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [receipts, allSuppliers, branches, products] = await Promise.all([
    prisma.goodsReceipt.findMany({
      where: branchWhere(access),
      orderBy: { date: "desc" },
      include: { supplier: true, branch: true, createdBy: true, receipts: { include: { product: true, declaration: { select: { declarationNumber: true } } } }, purchases: { select: { id: true } }, declaration: { select: { id: true, declarationNumber: true } } },
      take: 300,
    }),
    // Fetched unfiltered — see the note by the head-actions form below.
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    // Includes warehouse-type branches too — goods can be received directly into the Main
    // Warehouse here. Warehouses stay unrestricted (shared central resource); regular branches
    // are scoped to this user's own.
    prisma.branch.findMany({ where: { active: true, OR: [{ type: "warehouse" }, branchIdWhere(access)] }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } }),
  ]);
  const activeSuppliers = allSuppliers.filter((s) => s.status === "Active");

  const rows: GoodsReceiptRow[] = receipts.map((r) => ({
    id: r.id, date: fmtDateInput(r.date), supplierId: r.supplierId, supplierName: r.supplier.name, branchId: r.branchId, branchName: r.branch.name,
    note: r.note, attachment: r.attachment, createdByName: r.createdBy?.name ?? "—", status: r.status, locked: r.locked,
    hasLinkedPurchase: r.purchases.length > 0,
    declarationId: r.declarationId, declarationNumber: r.declaration?.declarationNumber ?? null,
    lines: r.receipts.map((l) => ({ productId: l.productId, productName: l.product.name, quantity: l.quantity, declarationId: l.declarationId, declarationNumber: l.declaration?.declarationNumber ?? null })),
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Goods Received</div><div className="page-sub">Stock delivered from suppliers into branches and the Main Warehouse</div></div>
        <div className="head-actions">{canCreate && <RecordGoodsReceivedForm suppliers={activeSuppliers} branches={branches} products={products} canCreateProduct={canCreateProduct} />}</div>
      </div>
      <SupplierTabs />
      {/* Unfiltered (allSuppliers) — a receipt already tied to a since-deactivated supplier
          still needs it in its own edit dropdown. */}
      <GoodsReceivedTable rows={rows} suppliers={allSuppliers} branches={branches} products={products} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canExport={canExport} canCreateProduct={canCreateProduct} />
    </>
  );
}
