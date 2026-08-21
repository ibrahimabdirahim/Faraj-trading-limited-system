import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { getAuditLogPage, getAuditLogFilterOptions } from "@/app/actions";
import { getConfiguredTimezone } from "@/lib/timezone";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import AuditLogTable from "@/components/audit/AuditLogTable";

export const dynamic = "force-dynamic";

// Read-only view over every audit() / auditChange() write this app already makes — no new
// business logic, just a first standalone surface for data that previously only appeared as a
// 10-row widget inside a single user's detail modal (UserDetailModal → getUserActivity).
export default async function AuditLogPage() {
  const { allowed } = await checkPageAccess("audit-log", "view");
  if (!allowed) return <AccessDenied module="Audit Log" reason="Audit Log access is granted per-user via the Permission Matrix in User Management." />;

  const [firstPage, filterOptions, users, tz] = await Promise.all([
    getAuditLogPage(0),
    getAuditLogFilterOptions(),
    prisma.user.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    getConfiguredTimezone(),
  ]);

  return (
    <>
      <PageHeader title="Audit Log" subtitle="Every recorded action across the system — who did what, when, and from where" />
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
