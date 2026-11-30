import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getBranchAccess, branchWhere } from "@/lib/branchAccess";
import { getConfiguredTimezone, storedDateToBusinessDate } from "@/lib/timezone";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import StockAdjustmentsTable, { type StockAdjustmentRow } from "@/components/inventory/StockAdjustmentsTable";
import { lastPurchasePrice } from "@/lib/lastPurchasePrice";
import { parseBusinessDate } from "@/lib/format";

export const dynamic = "force-dynamic";

// Read-only history of every Stock Adjustment — see StockAdjustmentsTable's own comment for why
// this page exists (no list/report view existed for this feature before). Export gated on the
// same "inventory:view" the page itself requires (no dedicated "inventory:export" permission is
// granted to any role today — see lib/permissionTypes.ts — so this mirrors the simplest existing
// convention: whoever can see this data can export what they see).
export default async function StockAdjustmentsPage() {
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;

  const [access, tz] = await Promise.all([getBranchAccess(user.id, user.roleRef?.key), getConfiguredTimezone()]);
  const movements = await prisma.stockMovement.findMany({
    where: { type: "adjustment", ...branchWhere(access) },
    orderBy: { date: "desc" },
    include: { branch: true, product: true },
    take: 1000,
  });

  // A row saved without a value shows quantity × the product's most recent purchase price on or before the adjustment (lib/lastPurchasePrice.ts) — display only, nothing is stored.
  const unvalued = movements.filter((m) => m.value == null);
  const priceLines = unvalued.length === 0 ? [] : await prisma.supplierPurchaseLine.findMany({
    where: { productId: { in: [...new Set(unvalued.flatMap((m) => (m.productId ? [m.productId] : [])))] }, unitCost: { gt: 0 }, purchase: { voidedAt: null } },
    select: { productId: true, unitCost: true, purchase: { select: { declarerId: true, date: true, createdAt: true, currency: true, exchangeRate: true } } },
  });
  const points = priceLines.map((l) => ({ productId: l.productId as string, unitCost: l.unitCost, ...l.purchase }));

  const rows: StockAdjustmentRow[] = movements.map((m) => {
    const date = storedDateToBusinessDate(m.date, tz);
    const last = m.value == null && m.productId ? lastPurchasePrice(points, m.productId, parseBusinessDate(date)) : null;
    return {
    // An adjustment's `date` is the INSTANT it was made (see storedDateToBusinessDate) — read in
    // the business timezone, never with UTC getters: one made at 00:30 CAT on the 6th is stored as
    // the 5th 22:30 UTC and must list, filter and export as the 6th.
    id: m.id, date, branchName: m.branch.name, productName: m.product?.name ?? "—",
    quantity: m.quantity, note: m.note,
    value: last ? Math.abs(m.quantity) * last.unitCost : m.value, currency: last ? last.currency : m.currency, exchangeRate: last ? last.exchangeRate : m.exchangeRate,
    lastPurchaseUnitPrice: last?.unitCost ?? null,
    };
  });

  return (
    <>
      <PageHeader
        title="Stock Adjustment History"
        actions={<Link href="/inventory" className="btn"><Icon name="history" className="ico" size={15} />Back to Inventory</Link>}
      />
      <StockAdjustmentsTable rows={rows} canExport />
    </>
  );
}
