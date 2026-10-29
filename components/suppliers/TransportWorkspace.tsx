"use client";
import Icon from "@/components/shared/Icon";
import PaymentsTypeSwitch from "./PaymentsTypeSwitch";
import DriversListPanel, { type DriverListEntry } from "./DriversListPanel";
import SavedTransportPaymentsPanel from "./SavedTransportPaymentsPanel";
import type { TransportPayableRow, TransportOpeningBalanceRow, TransportSourceOption, DriverOtherPaymentRow } from "@/lib/transport";

// The Transport page's ONE content area (2026-09-25 redesign): the SAME segmented switch the
// Payments page uses (PaymentsTypeSwitch, brand variant), exactly TWO tabs, Drivers List as the
// default — Drivers List | Transport Transactions. Only the active panel is rendered
// (unmountInactive), so the two are never stacked and the inactive one fetches nothing.
//
// ONE source of truth: both panels are handed the SAME `rows` (getTransportPayableRows) — the
// Drivers List is those rows folded per driver/currency (foldTransportByDriver); the Transactions
// tab is those rows' SAVED PAYMENTS in one table (pending and approved together, 2026-10-01) — the
// obligations list was removed from this page (the Transport records and calculations are untouched;
// obligations are still recorded from the Purchase / Declarer Dispatch screens). Never a second
// query, never a second record, never a second formula.
export default function TransportWorkspace({ rows, drivers, otherPayments = [], canCreate, canEdit = false, canApprove = false, canDelete, canExport, canManageDrivers, tz }: {
  rows: TransportPayableRow[]; drivers: DriverListEntry[]; otherPayments?: DriverOtherPaymentRow[]; openingBalances: TransportOpeningBalanceRow[]; sources: TransportSourceOption[];
  canCreate: boolean; canEdit?: boolean; canApprove?: boolean; canDelete: boolean; canExport?: boolean; canManageDrivers?: boolean; tz: string;
}) {
  return (
    <PaymentsTypeSwitch
      idPrefix="transport" label="Transport views" variant="brand" unmountInactive
      tabs={[
        { key: "drivers", label: "Drivers List", icon: <Icon name="user" size={16} />, action: null, panel: <DriversListPanel drivers={drivers} rows={rows} otherPayments={otherPayments} canManageDrivers={canManageDrivers} /> },
        { key: "transactions", label: "Transport Transactions", icon: <Icon name="truck" size={16} />, action: null, panel: <SavedTransportPaymentsPanel rows={rows} drivers={drivers} otherPayments={otherPayments} canCreate={canCreate} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} canExport={canExport} tz={tz} /> },
      ]}
    />
  );
}
