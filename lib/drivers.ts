import { prisma } from "./db";
import { fmtDateInput } from "./format";
import { getTransportPayableRows, foldTransportByDriver, flattenTransportPaymentHistory, type DriverTransportTotals, type TransportPayableRow, type TransportPaymentHistoryRow } from "./transport";

// Driver — the person physically transporting goods on a Declarer Dispatch (2026-09-14 "add
// driver to declarer dispatch"). The Driver row itself is still pure shipment metadata: no
// balance, no payments, no accounting fields of its own (see Driver's own schema comment).
// Since 2026-09-25 ("unified driver / dispatch / transport workflow") a driver's transport figures
// are DERIVED here from the existing records through the existing relationships —
// Driver → DeclarerDispatch.driverId → Transport.dispatchId → TransportPayment — using the SAME
// canonical getTransportPayableRows/foldTransportByDriver every Transport screen reads. Nothing is
// stored on Driver, no DriverBalance table exists, and currencies are never combined.

export type DriverRow = {
  id: string; name: string; driverNo: string; status: string; notes: string; createdAt: Date; dispatchCount: number;
  // One entry per currency the driver has transport in (empty = no transport recorded yet).
  transport: DriverTransportTotals[];
};

// `withTransport` (permission audit, 2026-09-25): transport money is "suppliers:view" data (the
// Transport page's own gate), while the driver list itself is "inventory:view". Callers pass true
// ONLY when the viewer holds suppliers:view; the default returns empty `transport` arrays and never
// even reads the Transport rows, so an inventory-only user (page or getDriversAction) is never sent
// a figure they can't see on the Transport page.
export async function getDrivers(opts: { withTransport?: boolean } = {}): Promise<DriverRow[]> {
  // Two queries for the whole list — drivers with their dispatch count, plus the ONE canonical
  // transport read — never one transport query per driver.
  const [rows, transportRows] = await Promise.all([
    prisma.driver.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { dispatches: true } } } }),
    opts.withTransport ? getTransportPayableRows() : Promise.resolve([] as TransportPayableRow[]),
  ]);
  const totals = foldTransportByDriver(transportRows);
  return rows.map((d) => ({
    id: d.id, name: d.name, driverNo: d.driverNo, status: d.status, notes: d.notes, createdAt: d.createdAt, dispatchCount: d._count.dispatches,
    transport: totals.filter((t) => t.driverId === d.id),
  }));
}

// status/notes included (2026-09-14 "open driver details from driver selection") so the Declarer
// Dispatch form's own read-only "Driver Details" card and its "View full details" action never
// need a second round trip — Driver has no fields beyond these (see the model's own schema
// comment), so this already IS the complete record.
export type DriverOption = { id: string; name: string; driverNo: string; status: string; notes: string };

// The Declarer Dispatch form's own driver picker — Active drivers only, same "inactive parties
// disappear from active-selection lists" convention as getSupplierBalanceOnly/activeSuppliers
// filtering elsewhere in this app.
export async function getActiveDrivers(): Promise<DriverOption[]> {
  const rows = await prisma.driver.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true, driverNo: true, status: true, notes: true } });
  return rows;
}

// THE canonical Driver Profile (2026-09-25) — the one read behind /inventory/drivers/[id],
// reached from Managed Drivers AND from a Transporter name on the Transport page. Everything
// financial on it is the driver's own slice of the SAME getTransportPayableRows the Transport
// page renders (filtered by the resolved driverId), folded by foldTransportByDriver and
// flattened by flattenTransportPaymentHistory — never a second query or formula, so the profile
// can never disagree with the Transport page. Dispatches come straight from the existing
// DeclarerDispatch.driverId relationship.
export type DriverDispatchRow = {
  id: string; seq: number; date: string; arrivalDate: string | null; declarerName: string; reference: string; status: string; locked: boolean;
  totalQuantity: number; lineCount: number;
};
export type DriverProfile = {
  driver: { id: string; name: string; driverNo: string; status: string; notes: string; createdAt: Date };
  dispatchCount: number;
  transportJobs: number;
  totals: DriverTransportTotals[];
  dispatches: DriverDispatchRow[];
  transports: TransportPayableRow[];
  payments: TransportPaymentHistoryRow[];
};

// Same `withTransport` rule as getDrivers: without it the profile carries the driver and their
// dispatches only — no transport rows, payments or totals are read or returned.
export async function getDriverProfile(driverId: string, opts: { withTransport?: boolean } = {}): Promise<DriverProfile | null> {
  const [driver, transportRows] = await Promise.all([
    prisma.driver.findUnique({
      where: { id: driverId },
      include: {
        dispatches: { orderBy: [{ date: "desc" }, { seq: "desc" }], include: { declarer: { select: { name: true } }, lines: { select: { quantity: true } } } },
      },
    }),
    opts.withTransport ? getTransportPayableRows() : Promise.resolve([] as TransportPayableRow[]),
  ]);
  if (!driver) return null;
  const transports = transportRows.filter((r) => r.driverId === driver.id);
  return {
    driver: { id: driver.id, name: driver.name, driverNo: driver.driverNo, status: driver.status, notes: driver.notes, createdAt: driver.createdAt },
    dispatchCount: driver.dispatches.length,
    transportJobs: transports.length,
    totals: foldTransportByDriver(transports),
    dispatches: driver.dispatches.map((d) => ({
      id: d.id, seq: d.seq, date: fmtDateInput(d.date), arrivalDate: d.arrivalDate ? fmtDateInput(d.arrivalDate) : null,
      declarerName: d.declarer.name, reference: d.reference, status: d.status, locked: d.locked,
      totalQuantity: d.lines.reduce((a, l) => a + l.quantity, 0), lineCount: d.lines.length,
    })),
    transports,
    payments: flattenTransportPaymentHistory(transports),
  };
}
