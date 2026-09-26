import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getTransportPayableRows, getTransportOpeningBalances, getTransportSourceOptions, foldTransportTotals } from "@/lib/transport";
import { getDrivers } from "@/lib/drivers";
import { money } from "@/lib/format";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import TransportWorkspace from "@/components/suppliers/TransportWorkspace";
import TransportBalanceSummary from "@/components/suppliers/TransportBalanceSummary";
import ExportToolbar from "@/components/shared/ExportToolbar";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// The "Transport" screen (2026-09-20 "Correct Transport Workflow"; 2026-09-22 Transport Opening
// Balance + connected payments; 2026-09-22 two-tab redesign; 2026-09-22 direct-workflow + balance
// summary redesign). Layout: page head (+ Export Summary) → the Transport Balance Summary panel
// (TransportBalanceSummary.tsx — Opening Balance + Transport Costs − Transport Payments =
// Outstanding, shown ONCE here, never per row) → ONE content area switched by two card-style tabs,
// Transport Obligations (default) | Transport Payments (TransportWorkspace.tsx). Every figure on
// the page comes from the ONE getTransportPayableRows read below plus foldTransportTotals — the
// summary panel, the Obligations tab's own tiles, and the Transport Report all fold the exact same
// rows, so none of them can ever disagree. Gated under "suppliers" — see createTransport/
// createTransportPayment's own comment on why Transport actions live there.
export default async function TransportPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Transport" />;
  const [canCreate, canDelete, canExport, canManageDrivers, rows, openingBalances, sources, driverRows, tz] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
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
    getConfiguredTimezone(),
  ]);
  const drivers = driverRows.map((d) => ({ id: d.id, name: d.name, driverNo: d.driverNo, status: d.status, notes: d.notes, openingBalance: d.openingBalance }));
  const totals = foldTransportTotals(rows, openingBalances);
  const summaryColumns = ["Currency", "Opening Balance", "Transport Costs", "Transport Payments", "Outstanding Balance"];
  const summaryRows = totals.map((t) => [t.currency, money(t.openingBalance, t.currency), money(t.transportCost, t.currency), money(t.paid, t.currency), money(t.outstanding, t.currency)]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Transport</div><div className="page-sub">Transport obligations, payments and outstanding balance</div></div>
        {canExport && <ExportToolbar filename="transport-balance-summary" title="Transport Balance Summary" columns={summaryColumns} rows={summaryRows} formats={["csv"]} singleLabel="Export Summary" />}
      </div>
      <SupplierTabs />
      <TransportBalanceSummary totals={totals} openingBalances={openingBalances} tz={tz} />
      <TransportWorkspace rows={rows} drivers={drivers} openingBalances={openingBalances} sources={sources} canCreate={canCreate} canDelete={canDelete} canExport={canExport} canManageDrivers={canManageDrivers} tz={tz} />
    </>
  );
}
