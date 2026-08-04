import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import RecordGoodsReceivedForm from "@/components/suppliers/RecordGoodsReceivedForm";
import GoodsReceivedTable, { type GoodsReceiptRow } from "@/components/suppliers/GoodsReceivedTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function GoodsReceivedPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Goods Received" />;
  const [canCreate, canEdit, canDelete, canApprove] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "approve"),
  ]);

  const [receipts, suppliers, branches, products] = await Promise.all([
    prisma.goodsReceipt.findMany({
      orderBy: { date: "desc" },
      include: { supplier: true, branch: true, createdBy: true, receipts: { include: { product: true } } },
      take: 300,
    }),
    prisma.supplier.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    // Includes warehouse-type branches too — goods can be received directly into the Main
    // Warehouse here, then distributed onward via Product Distribution.
    prisma.branch.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
  ]);

  const rows: GoodsReceiptRow[] = receipts.map((r) => ({
    id: r.id, date: r.date, supplierName: r.supplier.name, branchName: r.branch.name, note: r.note,
    createdByName: r.createdBy?.name ?? "—", status: r.status, locked: r.locked,
    lines: r.receipts.map((l) => ({ productName: l.product.name, quantity: l.quantity })),
  }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Goods Received</div><div className="page-sub">Stock delivered from suppliers into branches and the Main Warehouse</div></div>
        <div className="head-actions">{canCreate && <RecordGoodsReceivedForm suppliers={suppliers} branches={branches} products={products} />}</div>
      </div>
      <SupplierTabs />
      <GoodsReceivedTable rows={rows} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} />
    </>
  );
}
