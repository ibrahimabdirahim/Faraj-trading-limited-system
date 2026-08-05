import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getSupplierIdsWithBalance } from "@/lib/metrics";
import { fmtDateInput } from "@/lib/format";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import RecordPurchaseForm from "@/components/suppliers/RecordPurchaseForm";
import PurchasesTable, { type PurchaseRow } from "@/components/suppliers/PurchasesTable";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

export default async function PurchasesPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Purchases" />;
  const [canCreate, canEdit, canDelete, canExport] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "export"),
  ]);

  const [purchases, allSuppliers, products, goodsReceipts, balanceSupplierIds] = await Promise.all([
    prisma.supplierPurchase.findMany({ orderBy: { date: "desc" }, include: { supplier: true, createdBy: true, lines: true }, take: 300 }),
    // Fetched unfiltered — a purchase already tied to a since-deactivated supplier still needs
    // that supplier to appear in its edit dropdown. Only the "record new" form below is narrowed
    // to Active suppliers (activeSuppliers); the table (and its per-row edit forms) gets every
    // supplier so an inactive one already on a record doesn't vanish from its own dropdown.
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
    prisma.goodsReceipt.findMany({ orderBy: { date: "desc" }, take: 300, select: { id: true, supplierId: true, date: true, branch: { select: { name: true } } } }),
    getSupplierIdsWithBalance(),
  ]);
  const activeSuppliers = allSuppliers.filter((s) => s.status === "Active");

  const rows: PurchaseRow[] = purchases.map((p) => ({
    id: p.id, supplierId: p.supplierId, supplierName: p.supplier.name, date: p.date, invoiceNumber: p.invoiceNumber,
    totalAmount: p.totalAmount, currency: p.currency, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    dueDate: p.dueDate, attachment: p.attachment, goodsReceiptId: p.goodsReceiptId,
    lines: p.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost })),
    supplierHasBalance: balanceSupplierIds.has(p.supplierId),
  }));

  const goodsReceiptOptions = goodsReceipts.map((g) => ({ id: g.id, supplierId: g.supplierId, date: fmtDateInput(g.date), branchName: g.branch.name }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Purchases</div><div className="page-sub">Supplier invoices &amp; outstanding balance</div></div>
        <div className="head-actions">{canCreate && <RecordPurchaseForm suppliers={activeSuppliers} products={products} goodsReceipts={goodsReceiptOptions} />}</div>
      </div>
      <SupplierTabs />
      <PurchasesTable rows={rows} suppliers={allSuppliers} products={products} goodsReceipts={goodsReceiptOptions} canEdit={canEdit} canDelete={canDelete} canExport={canExport} />
    </>
  );
}
