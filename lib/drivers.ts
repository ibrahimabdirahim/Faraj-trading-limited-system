import { prisma } from "./db";

// Driver — the person physically transporting goods on a Declarer Dispatch (2026-09-14 "add
// driver to declarer dispatch"). Pure shipment metadata: no balance, no payments, no accounting
// relationship of any kind — see Driver's own schema comment for why this is deliberately its own
// minimal entity rather than folded into User or Declarer.

export type DriverRow = { id: string; name: string; driverNo: string; status: string; notes: string; createdAt: Date; dispatchCount: number };

export async function getDrivers(): Promise<DriverRow[]> {
  const rows = await prisma.driver.findMany({
    orderBy: { name: "asc" },
    include: { _count: { select: { dispatches: true } } },
  });
  return rows.map((d) => ({ id: d.id, name: d.name, driverNo: d.driverNo, status: d.status, notes: d.notes, createdAt: d.createdAt, dispatchCount: d._count.dispatches }));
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
