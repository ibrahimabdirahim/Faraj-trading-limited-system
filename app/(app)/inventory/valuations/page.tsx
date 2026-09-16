import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { fmtDateInput } from "@/lib/format";
import { getConfiguredTimezone } from "@/lib/timezone";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import ValuationHistoryTable, { type ValuationRow } from "@/components/inventory/ValuationHistoryTable";

export const dynamic = "force-dynamic";

// Read-only history of every InventoryValuation ever recorded — every field the entry form
// actually collects (valueCdf, remarks included, not just the valueUsd the Inventory page's
// "current" KPI reads) and every past period, not only the latest one per branch+periodType.
// The Inventory page's own "current valuation" figure (latestMonthly, derived from the exact same
// table) is untouched — this is a second, additive view over the same rows, never a replacement.
export default async function InventoryValuationsPage() {
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;

  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [valuations, tz] = await Promise.all([
    prisma.inventoryValuation.findMany({
      where: access.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: access.branchIds } }] },
      orderBy: { periodEnding: "desc" },
      include: { branch: { select: { name: true } } },
    }),
    getConfiguredTimezone(),
  ]);

  const rows: ValuationRow[] = valuations.map((v) => ({
    // fmtDateInput (local calendar-date getters), NOT v.periodEnding.toISOString().slice(0, 10)
    // (UTC) — the stored value is local-midnight (see createInventoryValuation's own
    // `new Date(input.periodEnding + "T00:00:00")`), so a UTC-based read-back lands on the WRONG
    // calendar day whenever the server's local timezone isn't UTC.
    id: v.id, periodEnding: fmtDateInput(v.periodEnding), periodType: v.periodType,
    branchName: v.branch?.name ?? "Warehouse", valueCdf: v.valueCdf, valueUsd: v.valueUsd, remarks: v.remarks,
    cashCdf: v.cashCdf, cashUsd: v.cashUsd, warehouseValue: v.warehouseValue, branchValue: v.branchValue,
    createdAt: v.createdAt,
  }));

  return (
    <>
      <PageHeader
        title="Inventory Valuation History"
        subtitle="Every saved valuation, every branch and period — not just the current figure"
        actions={<Link href="/inventory" className="btn"><Icon name="history" className="ico" size={15} />Back to Inventory</Link>}
      />
      <ValuationHistoryTable rows={rows} canExport tz={tz} />
    </>
  );
}
