import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getAuditLogPage, getAuditLogFilterOptions } from "@/app/actions";
import { getConfiguredTimezone, businessDateOfInstant } from "@/lib/timezone";
import UsageDashboard from "@/components/audit/UsageDashboard";
import { getUsageDashboard, getSecurityActivity } from "@/lib/usageAnalytics";
import { resolveUsageRange, DEFAULT_INACTIVE_DAYS, INACTIVE_DAY_CHOICES } from "@/lib/usageConfig";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import AuditLogTable from "@/components/audit/AuditLogTable";

export const dynamic = "force-dynamic";

// Read-only view over every audit() / auditChange() write this app already makes — no new
// business logic, just a first standalone surface for data that previously only appeared as a
// 10-row widget inside a single user's detail modal (UserDetailModal → getUserActivity).
export default async function AuditLogPage({ searchParams }: { searchParams: Promise<{ up?: string; ufrom?: string; uto?: string; idle?: string }> }) {
  const { allowed } = await checkPageAccess("audit-log", "view");
  if (!allowed) return <AccessDenied module="Audit Log" reason="Audit Log access is granted per-user via the Permission Matrix in User Management." />;

  const [firstPage, filterOptions, users, tz] = await Promise.all([
    getAuditLogPage(0),
    getAuditLogFilterOptions(),
    prisma.user.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getConfiguredTimezone(),
  ]);
  const query = await searchParams;
  const range = resolveUsageRange(businessDateOfInstant(new Date(), tz), query.up, query.ufrom, query.uto);
  const idleDays = INACTIVE_DAY_CHOICES.includes(Number(query.idle)) ? Number(query.idle) : DEFAULT_INACTIVE_DAYS;
  // The usage figures must never take the audit trail down with them: if they cannot be read, the log below still shows.
  const usage = await Promise.all([getUsageDashboard(range, tz, idleDays), getSecurityActivity(range, tz)]).catch((err) => {
    console.error("usage dashboard unavailable:", err instanceof Error ? err.name : "unknown error");
    return null;
  });

  return (
    <>
      <PageHeader title="Audit Log" />
      {usage
        ? <UsageDashboard data={usage[0]} security={usage[1]} range={range} tz={tz} />
        : <div className="card" style={{ padding: 16, marginBottom: 16 }}>Usage statistics are not available right now. The audit log below is unaffected.</div>}
      <h2 id="audit-entries" style={{ fontSize: 17, margin: "0 0 10px" }}>Audit entries</h2>
      <AuditLogTable
        initialItems={firstPage.items}
        initialHasMore={firstPage.hasMore}
        users={users}
        actionOptions={filterOptions.actions}
        entityOptions={filterOptions.entities}
        tz={tz}
      />
    </>
  );
}
