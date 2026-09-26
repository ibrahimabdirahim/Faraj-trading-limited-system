"use client";
import Icon from "@/components/shared/Icon";
import PaymentsTypeSwitch from "./PaymentsTypeSwitch";
import DriversListPanel, { type DriverListEntry } from "./DriversListPanel";
import TransportPayableTable from "./TransportPayableTable";
import type { TransportPayableRow, TransportOpeningBalanceRow, TransportSourceOption } from "@/lib/transport";

// The Transport page's ONE content area (2026-09-25 redesign): the SAME segmented switch the
// Payments page uses (PaymentsTypeSwitch, brand variant), exactly TWO tabs, Drivers List as the
// default — Drivers List | Transport Transactions. Only the active panel is rendered
// (unmountInactive), so the two are never stacked and the inactive one fetches nothing.
//
// ONE source of truth: both panels are handed the SAME `rows` (getTransportPayableRows) — the
// Drivers List is those rows folded per driver/currency (foldTransportByDriver); the Transactions
// tab is the rows themselves, every obligation with its own linked payments — never a second
// query, never a second record, never a second formula.
export default function TransportWorkspace({ rows, drivers, openingBalances, sources, canCreate, canDelete, canExport, canManageDrivers, tz }: {
  rows: TransportPayableRow[]; drivers: DriverListEntry[]; openingBalances: TransportOpeningBalanceRow[]; sources: TransportSourceOption[];
  canCreate: boolean; canDelete: boolean; canExport?: boolean; canManageDrivers?: boolean; tz: string;
}) {
  return (
    <PaymentsTypeSwitch
      idPrefix="transport" label="Transport views" variant="brand" unmountInactive
      tabs={[
        { key: "drivers", label: "Drivers List", icon: <Icon name="user" size={16} />, action: null, panel: <DriversListPanel drivers={drivers} rows={rows} canManageDrivers={canManageDrivers} /> },
        { key: "transactions", label: "Transport Transactions", icon: <Icon name="truck" size={16} />, action: null, panel: <TransportPayableTable rows={rows} drivers={drivers} openingBalances={openingBalances} sources={sources} canCreate={canCreate} canDelete={canDelete} canExport={canExport} tz={tz} /> },
      ]}
    />
  );
}
