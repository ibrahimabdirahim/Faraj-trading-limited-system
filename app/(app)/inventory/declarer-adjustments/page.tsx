import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { fmtDateInput } from "@/lib/format";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import DeclarerStockAdjustmentsTable, { type DeclarerStockAdjustmentRow } from "@/components/inventory/DeclarerStockAdjustmentsTable";
import { lastPurchasePrice } from "@/lib/lastPurchasePrice";

export const dynamic = "force-dynamic";

// Read-only history of every Declarer Stock Adjustment (2026-11-02) — the immutable record of who changed which declarer's stock of which product, by how much,
// from what to what, why and when. Same inventory:view gate as the Inventory page itself.
export default async function DeclarerStockAdjustmentsPage() {
  const { allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;
  const adjustments = await prisma.declarerStockAdjustment.findMany({
    orderBy: [{ date: "desc" }, { seq: "desc" }],
    include: { declarer: { select: { name: true } }, product: { select: { name: true, unit: true } }, createdBy: { select: { name: true } } },
    take: 2000,
  });
  // Each adjustment valued at the product's most recent purchase price on or before its date (this declarer's own, else the company's) — display only (lib/lastPurchasePrice.ts).
  const priceLines = adjustments.length === 0 ? [] : await prisma.supplierPurchaseLine.findMany({
    where: { productId: { in: [...new Set(adjustments.map((a) => a.productId))] }, unitCost: { gt: 0 }, purchase: { voidedAt: null } },
    select: { productId: true, unitCost: true, purchase: { select: { declarerId: true, date: true, createdAt: true, currency: true, exchangeRate: true } } },
  });
  const points = priceLines.map((l) => ({ productId: l.productId as string, unitCost: l.unitCost, ...l.purchase }));
  const priceOf = (a: (typeof adjustments)[number]) => lastPurchasePrice(points, a.productId, a.date, a.declarerId);
  const rows: DeclarerStockAdjustmentRow[] = adjustments.map((a) => ({
    unitPrice: priceOf(a)?.unitCost ?? null, priceCurrency: priceOf(a)?.currency ?? null,
    id: a.id, seq: a.seq, date: fmtDateInput(a.date), declarerName: a.declarer.name, productName: a.product.name, unit: a.product.unit,
    quantity: a.quantity, quantityBefore: a.quantityBefore, quantityAfter: a.quantityAfter, reason: a.reason, notes: a.notes, createdByName: a.createdBy?.name ?? "—",
  }));
  return (
    <>
      <PageHeader title="Declarer Stock Adjustment History" actions={<Link href="/inventory" className="btn"><Icon name="history" className="ico" size={15} />Back to Inventory</Link>} />
      <DeclarerStockAdjustmentsTable rows={rows} canExport />
    </>
  );
}
