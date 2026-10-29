import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getTransportPayableRows, getTransportOpeningBalances, getTransportSourceOptions, getDriverOtherPayments } from "@/lib/transport";
import { getDrivers } from "@/lib/drivers";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import TransportWorkspace from "@/components/suppliers/TransportWorkspace";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// The "Transport" screen. Layout (2026-10-01 simplification): page head → ONE content area with two
// card-style tabs, Drivers List (default) | Transport Transactions (TransportWorkspace.tsx), the latter
// being the single saved-payment table (pending and approved together). The Transport Balance Summary
// panel and its Export Summary button were removed from this page; the underlying canonical
// calculations (foldTransportTotals, the Transport Report, the Dashboard) are untouched. Everything
// shown comes from the ONE getTransportPayableRows read below. Gated under "suppliers" — see
// createTransport/createTransportPayment's own comment on why Transport actions live there.
export default async function TransportPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Transport" />;
  const [canCreate, canEdit, canApprove, canDelete, canExport, canManageDrivers, rows, openingBalances, sources, driverRows, otherPayments, tz] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "approve"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "export"),
    // Add/Edit Driver on the Drivers List tab — the Managed Drivers module's own gate (inventory:edit).
    hasPermission(user.id, "inventory", "edit"),
    getTransportPayableRows(),
    getTransportOpeningBalances(),
    getTransportSourceOptions(),
    // The Drivers List tab: one driver query (no transport read of its own — the tab folds the
    // SAME `rows` above per driver, see DriversListPanel), so no second transport query.
    getDrivers(),
    // Payments to a driver that belong to no dispatch ("Other", 2026-10-29) — their own records, folded into the driver balance.
    getDriverOtherPayments(),
    getConfiguredTimezone(),
  ]);
  const drivers = driverRows.map((d) => ({ id: d.id, name: d.name, driverNo: d.driverNo, status: d.status, notes: d.notes, openingBalance: d.openingBalance }));

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Transport</div></div>
      </div>
      <SupplierTabs />
      <TransportWorkspace rows={rows} drivers={drivers} otherPayments={otherPayments} openingBalances={openingBalances} sources={sources} canCreate={canCreate} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} canManageDrivers={canManageDrivers} tz={tz} />
    </>
  );
}
