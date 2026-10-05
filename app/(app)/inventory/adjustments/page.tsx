import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getBranchAccess, branchWhere } from "@/lib/branchAccess";
import { getConfiguredTimezone, storedDateToBusinessDate } from "@/lib/timezone";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import StockAdjustmentsTable, { type StockAdjustmentRow } from "@/components/inventory/StockAdjustmentsTable";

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

  const rows: StockAdjustmentRow[] = movements.map((m) => ({
    // An adjustment's `date` is the INSTANT it was made (see storedDateToBusinessDate) — read in
    // the business timezone, never with UTC getters: one made at 00:30 CAT on the 6th is stored as
    // the 5th 22:30 UTC and must list, filter and export as the 6th.
    id: m.id, date: storedDateToBusinessDate(m.date, tz), branchName: m.branch.name, productName: m.product?.name ?? "—",
    quantity: m.quantity, value: m.value, currency: m.currency, exchangeRate: m.exchangeRate, note: m.note,
  }));

  return (
    <>
      <PageHeader
        title="Stock Adjustment History"
        subtitle="Every manual stock correction — physical count discrepancies, damaged or lost goods"
        actions={<Link href="/inventory" className="btn"><Icon name="history" className="ico" size={15} />Back to Inventory</Link>}
      />
      <StockAdjustmentsTable rows={rows} canExport />
    </>
  );
}
