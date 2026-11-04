import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { fmtDateInput } from "@/lib/format";
import { getActiveDrivers } from "@/lib/drivers";
import PageHeader from "@/components/shared/PageHeader";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import DeclarerDispatchTable, { type DeclarerDispatchRow } from "@/components/suppliers/DeclarerDispatchTable";
import { getCurrentExchangeRate } from "@/lib/currencySettlement";
import DeclarerDispatchForm from "@/components/suppliers/DeclarerDispatchForm";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Full history of every Declarer Dispatch — the one path that moves physical goods out of
// Declarer Stock and into Central Stock (see DeclarerDispatch's own schema comment). Gated on
// "inventory" permissions, same as this dispatch's own create/approve/edit/void actions
// (app/actions.ts) — a Declarer Dispatch is a pure inventory movement, not a Supplier-domain
// financial record, so it deliberately does NOT reuse the "suppliers" permission Purchases/
// Goods Received use.
export default async function DeclarerDispatchPage() {
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;
  const [canApprove, canEdit, canDelete, canCreateTransport, declarers, drivers, dispatches, tz, currentRateRow] = await Promise.all([
    hasPermission(user.id, "inventory", "approve"),
    hasPermission(user.id, "inventory", "edit"),
    hasPermission(user.id, "inventory", "delete"), // voiding a dispatch needs inventory:delete (2026-11-05), not edit
    // Transport/TransportPayment actions are gated under "suppliers", not "inventory" (see
    // createTransport's own comment in app/actions.ts — money actions live under suppliers,
    // goods-movement actions live under inventory) — checked separately so the trigger only shows
    // for a user who can actually record it.
    hasPermission(user.id, "suppliers", "create"),
    prisma.declarer.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getActiveDrivers(),
    prisma.declarerDispatch.findMany({
      orderBy: [{ date: "desc" }, { id: "desc" }], take: 500,
      include: { declarer: true, lines: { include: { product: true } }, transports: { select: { id: true, transporterName: true, amount: true, currency: true, lineAllocated: true } } },
    }),
    getConfiguredTimezone(),
    getCurrentExchangeRate(),
  ]);
  const currentRate = currentRateRow?.rate ?? null;

  const rows: DeclarerDispatchRow[] = dispatches.map((d) => ({
    id: d.id, date: fmtDateInput(d.date), arrivalDate: d.arrivalDate ? fmtDateInput(d.arrivalDate) : null,
    reference: d.reference, declarerId: d.declarerId, declarerName: d.declarer.name,
    driverId: d.driverId, driverName: d.driverName, driverNo: d.driverNo,
    advanceAmount: d.advanceAmount, advanceCurrency: d.advanceCurrency,
    status: d.status, locked: d.locked, notes: d.notes, transports: d.transports, exchangeRate: d.exchangeRate,
    lines: d.lines.map((l) => ({ productId: l.productId, productName: l.product.name, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency, transportCost: l.transportCost })),
  }));

  return (
    <>
      <PageHeader
        title="Declarer Dispatch"
        subtitle="Move goods from Declarer Stock into Central Stock"
        actions={<>
          {canEdit && <DeclarerDispatchForm declarers={declarers} drivers={drivers} canRecordTransport={canCreateTransport} currentRate={currentRate} tz={tz} />}
          {canEdit && <Link href="/inventory/drivers" className="btn"><Icon name="users" className="ico" size={15} />Manage Drivers</Link>}
          <Link href="/inventory" className="btn"><Icon name="history" className="ico" size={15} />Back to Inventory</Link>
        </>}
      />
      <DeclarerDispatchTable rows={rows} declarers={declarers} drivers={drivers} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canCreateTransport={canCreateTransport} currentRate={currentRate} tz={tz} />
    </>
  );
}
