import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getSupplierIdsWithBalance } from "@/lib/metrics";
import { getPurchaseProductOptions } from "@/lib/distribution";
import { fmtDateInput } from "@/lib/format";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import RecordPurchaseForm from "@/components/suppliers/RecordPurchaseForm";
import PurchasesTable, { type PurchaseRow } from "@/components/suppliers/PurchasesTable";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function PurchasesPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Purchases" />;
  // Two independent batches merged into one — neither depended on the other's result.
  const [canCreate, canEdit, canDelete, canExport, canCreateProduct, tz, purchases, allSuppliers, allDeclarers, goodsReceipts, balanceSupplierIds, products] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "export"),
    hasPermission(user.id, "products", "create"),
    getConfiguredTimezone(),
    prisma.supplierPurchase.findMany({ orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, declarer: true, createdBy: true, lines: true, transports: { select: { id: true, transporterName: true, amount: true, currency: true, lineAllocated: true } } }, take: 300 }),
    // Fetched unfiltered — a purchase already tied to a since-deactivated supplier still needs
    // that supplier to appear in its edit dropdown. Only the "record new" form below is narrowed
    // to Active suppliers (activeSuppliers); the table (and its per-row edit forms) gets every
    // supplier so an inactive one already on a record doesn't vanish from its own dropdown.
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    // Same unfiltered/Active split as suppliers above.
    prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
    prisma.goodsReceipt.findMany({ orderBy: [{ date: "desc" }, { id: "desc" }], take: 300, select: { id: true, supplierId: true, date: true, declarerId: true, branch: { select: { name: true } } } }),
    getSupplierIdsWithBalance(),
    // Catalogue + each product's most recent eligible purchase price (owner decision, 2026-10-17):
    // picking a product on the Purchase form defaults its unit price to the last price actually paid.
    getPurchaseProductOptions(),
  ]);
  const activeSuppliers = allSuppliers.filter((s) => s.status === "Active");
  const activeDeclarers = allDeclarers.filter((d) => d.status === "Active");

  const rows: PurchaseRow[] = purchases.map((p) => ({
    id: p.id, version: p.version, supplierId: p.supplierId, supplierName: p.supplier.name, date: fmtDateInput(p.date), invoiceNumber: p.invoiceNumber,
    totalAmount: p.totalAmount, currency: p.currency, exchangeRate: p.exchangeRate, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    dueDate: p.dueDate ? fmtDateInput(p.dueDate) : null, attachment: p.attachment, goodsReceiptId: p.goodsReceiptId, declarerId: p.declarerId, declarerName: p.declarer?.name ?? null,
    lines: p.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: l.transportCost })),
    supplierHasBalance: balanceSupplierIds.has(p.supplierId),
    voided: !!p.voidedAt, voidReason: p.voidReason, transports: p.transports,
  }));

  const goodsReceiptOptions = goodsReceipts.map((g) => ({ id: g.id, supplierId: g.supplierId, date: fmtDateInput(g.date), branchName: g.branch.name, declarerId: g.declarerId }));

  return (
    // .wide-page (app/globals.css) lets this page use the full workspace width next to the
    // sidebar instead of the 1360px reading-width cap every other page keeps — layout only, see
    // that rule's own comment; display:contents means this div changes nothing about how its
    // children lay out.
    <div className="wide-page">
      <div className="page-head">
        <div><div className="page-title">Purchases</div><div className="page-sub">Supplier invoices &amp; outstanding balance</div></div>
        <div className="head-actions">{canCreate && <RecordPurchaseForm suppliers={activeSuppliers} declarers={activeDeclarers} goodsReceipts={goodsReceiptOptions} products={products} canCreateProduct={canCreateProduct} canRecordTransport={canCreate} tz={tz} />}</div>
      </div>
      <SupplierTabs />
      <PurchasesTable rows={rows} suppliers={allSuppliers} declarers={allDeclarers} goodsReceipts={goodsReceiptOptions} canEdit={canEdit} canDelete={canDelete} canExport={canExport} canCreateTransport={canCreate} products={products} canCreateProduct={canCreateProduct} tz={tz} />
    </div>
  );
}
