import Link from "next/link";
import { notFound } from "next/navigation";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDriverProfile } from "@/lib/drivers";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import Icon from "@/components/shared/Icon";
import DriverForm from "@/components/inventory/DriverForm";
import DriverProfile from "@/components/inventory/DriverProfile";

export const dynamic = "force-dynamic";

// THE canonical Driver Profile page (2026-09-25 "unified driver / dispatch / transport workflow")
// — reached from Managed Drivers' View action AND from a Transporter name on the Transport page;
// there is no second driver profile anywhere. Server-gated like every other detail page: the
// driver record itself needs "inventory:view" (the module Managed Drivers lives under); the
// transport/payment history and the per-currency figures are Transport money, so they render
// only with "suppliers:view" (the Transport page's own gate), and Pay Driver only with
// "suppliers:create" (createTransportPayment's own gate — re-checked server-side there). Drivers,
// dispatches and transport are company-wide records (no branch column on any of them), so there
// is no branch scope to narrow here. An unknown id is a 404, never a fabricated profile.
export default async function DriverProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;
  const canViewTransport = await hasPermission(user.id, "suppliers", "view");
  const [profile, canEdit, canPay, canEditTransport, tz] = await Promise.all([
    // Transport rows/payments/totals are read only for a viewer who may see them — an
    // inventory-only viewer's page payload never carries a transport figure.
    getDriverProfile(id, { withTransport: canViewTransport }),
    hasPermission(user.id, "inventory", "edit"),
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"), // may edit a Transport's name / reference (updateTransportDetails re-checks)
    getConfiguredTimezone(),
  ]);
  if (!profile) notFound();

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Driver Profile</div><div className="page-sub">Dispatches, transport obligations and payments for one Managed Driver</div></div>
        <div className="head-actions">
          <Link href="/inventory/drivers" className="btn"><Icon name="history" className="ico" size={15} />Back to Drivers</Link>
          {canEdit && <DriverForm driver={{ ...profile.driver, openingBalance: profile.openingBalance }} trigger={<button type="button" className="btn"><Icon name="edit" className="ico" size={15} />Edit driver</button>} />}
        </div>
      </div>
      <DriverProfile profile={profile} canViewTransport={canViewTransport} canPay={canPay} canEditTransport={canViewTransport && canEditTransport} tz={tz} />
    </>
  );
}
