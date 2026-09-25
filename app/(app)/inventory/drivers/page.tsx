import Link from "next/link";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDrivers } from "@/lib/drivers";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import DriverForm from "@/components/inventory/DriverForm";
import DriversTable from "@/components/inventory/DriversTable";

export const dynamic = "force-dynamic";

// Driver management (2026-09-14 "add driver to declarer dispatch") — gated on "inventory"
// permissions, same module Declarer Dispatch itself uses, since a driver only ever exists to be
// selected on one.
export default async function DriversPage() {
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;
  // canEdit is independent of drivers/tz — batched into the same round-trip.
  // Transport money on this list (Total Transport / Paid / Outstanding) is "suppliers:view" data —
  // read and rendered only for a viewer who holds it, same gate as the Transport page itself.
  const canViewTransport = await hasPermission(user.id, "suppliers", "view");
  const [canEdit, drivers, tz] = await Promise.all([hasPermission(user.id, "inventory", "edit"), getDrivers({ withTransport: canViewTransport }), getConfiguredTimezone()]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Manage Drivers</div><div className="page-sub">Drivers available to select on a Declarer Dispatch</div></div>
        <div className="head-actions">
          <Link href="/inventory/declarer-dispatch" className="btn"><Icon name="history" className="ico" size={15} />Back to Declarer Dispatch</Link>
          {canEdit && <DriverForm />}
        </div>
      </div>
      <DriversTable rows={drivers} canEdit={canEdit} canViewTransport={canViewTransport} tz={tz} />
    </>
  );
}
