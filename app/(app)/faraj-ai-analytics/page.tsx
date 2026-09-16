import { getCurrentUser } from "@/lib/session";
import { redirect } from "next/navigation";
import { ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import FarajAIAnalyticsPanel from "@/components/farajAi/FarajAIAnalyticsPanel";

export const dynamic = "force-dynamic";

// Admin-tier only, hard-coded rather than a per-user permission-matrix module — same reasoning
// and same pattern as app/(app)/health-check/page.tsx: this reads Faraj AI usage across every
// user in the system, not a per-branch or per-module capability any role should be grantable
// piecemeal. Read-only — nothing on this page or the action it calls writes to AiUsageLog.
export default async function FarajAIAnalyticsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) {
    return <AccessDenied module="Faraj AI Analytics" reason="Faraj AI Analytics is restricted to Administrators." />;
  }

  const tz = await getConfiguredTimezone();

  return (
    <>
      <PageHeader title="Faraj AI" subtitle="AI Usage &amp; Efficiency" />
      <FarajAIAnalyticsPanel tz={tz} />
    </>
  );
}
