import { getCurrentUser } from "@/lib/session";
import { redirect } from "next/navigation";
import { ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import HealthCheckPanel from "@/components/healthCheck/HealthCheckPanel";
import DateTimeDiagnosticPanel from "@/components/healthCheck/DateTimeDiagnosticPanel";
import PerfDiagnosticPanel from "@/components/healthCheck/PerfDiagnosticPanel";

export const dynamic = "force-dynamic";

// Admin-tier only, hard-coded rather than a per-user permission-matrix module — see
// getSystemHealthCheck's own comment in app/actions.ts for why. Nothing on this page or the
// action it calls ever writes to a financial table; it only reads and compares.
export default async function HealthCheckPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) {
    return <AccessDenied module="the System Health Check" reason="The System Health Check is restricted to Administrators." />;
  }

  const tz = await getConfiguredTimezone();

  return (
    <>
      <PageHeader title="System Health Check" subtitle="Diagnostic reconciliation sweep — read-only, never modifies financial data" />
      <HealthCheckPanel tz={tz} />
      {/* TEMPORARY (2026-09-16 "Live Render Date/Time Diagnostic") — remove once the root cause
          of the reported production date discrepancy is confirmed and fixed, or fold permanently
          into the sweep above (see DateTimeDiagnosticPanel's own comment). */}
      <DateTimeDiagnosticPanel />
      {/* TEMPORARY (2026-09-16 "Performance Root-Cause Investigation — Login + Button Clicks") —
          remove once the bottleneck is confirmed and addressed, or fold permanently into the
          sweep above (see PerfDiagnosticPanel's own comment). */}
      <PerfDiagnosticPanel tz={tz} />
    </>
  );
}
