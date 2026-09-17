import { prisma } from "@/lib/db";
import { checkPageAccess } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { REPORTS, BRANCH_ACCOUNTS_REPORT_SLUGS } from "@/lib/reports";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import BranchAccountsTabs from "@/components/branches/accounts/BranchAccountsTabs";
import ReportWorkspaceClient from "@/components/reports/ReportWorkspaceClient";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Same unified reporting workspace as /reports (PDF/Excel/CSV/Print all reading the same
// getReportTable pipeline — see lib/reports.ts's branchSettlementTable) — pre-scoped to the
// Branch Settlement Report and gated on "branches:view", kept as its own route so
// BranchAccountsTabs still lands somewhere native to this module.
export default async function BranchSettlementReportPage() {
  const { user, allowed } = await checkPageAccess("branches", "view");
  if (!allowed) return <AccessDenied module="Branch Settlement Report" />;
  const reports = REPORTS.filter((r) => BRANCH_ACCOUNTS_REPORT_SLUGS.includes(r.slug));
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [branches, recentReportRows, tz] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.generatedReport.findMany({
      where: { generatedById: user.id, deletedAt: null, slug: { in: BRANCH_ACCOUNTS_REPORT_SLUGS } },
      orderBy: { generatedAt: "desc" }, take: 5,
      select: { id: true, slug: true, title: true, generatedAt: true },
    }),
    getConfiguredTimezone(),
  ]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Settlement Report</div><div className="page-sub">Opening, goods dispatched, payments & outstanding balance — every branch</div></div>
      </div>
      <BranchAccountsTabs />
      <ReportWorkspaceClient
        reports={reports} suppliers={[]} branches={branches}
        canExport={canExportReports(user.roleRef?.key)} defaultSlug={reports[0]?.slug} recentReports={recentReportRows}
        allBranches={access.allBranches}
        tz={tz}
      />
    </>
  );
}
