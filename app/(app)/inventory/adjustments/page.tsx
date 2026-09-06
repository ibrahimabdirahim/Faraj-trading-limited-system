import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getBranchAccess, branchWhere } from "@/lib/branchAccess";
import { fmtDateInput } from "@/lib/format";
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

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const movements = await prisma.stockMovement.findMany({
    where: { type: "adjustment", ...branchWhere(access) },
    orderBy: { date: "desc" },
    include: { branch: true, product: true },
    take: 1000,
  });

  const rows: StockAdjustmentRow[] = movements.map((m) => ({
    // fmtDateInput (local calendar-date getters), NOT m.date.toISOString().slice(0, 10) (UTC) —
    // a UTC-based read-back lands on the WRONG calendar day whenever the server's local timezone
    // isn't UTC (matches the same fix applied elsewhere, e.g. branches/accounts/payments/page.tsx).
    id: m.id, date: fmtDateInput(m.date), branchName: m.branch.name, productName: m.product?.name ?? "—",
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
