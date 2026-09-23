import { Suspense } from "react";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getBranchDailyReportRows } from "@/lib/branchManagerDashboard";
import { getEffectivePermissions } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { getConfiguredTimezone } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import NewReportButton from "@/components/daily-reports/NewReportButton";
import BranchDailyReportsTable from "@/components/branch-manager/BranchDailyReportsTable";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// /branch-manager/daily-reports — ONLY the authenticated manager's branch's reports, through the
// existing Daily Report workflow. NO approval surface here, ever (2026-09-23): a Branch Manager
// submits; an authorized approver approves from /reports-daily. approveReport/unlockReport reject
// the role server-side regardless of what any UI shows (canApproveDailyReports). Otherwise: the same include/row mapper as /reports-daily (lib/dailyReports),
// the same ReportWizard for "New Report" (pre-selected and locked to this branch — the wizard's
// own single-branch behavior), and the same ReportRowActions (view / edit / delete / export)
// whose server actions keep their own daily-reports:* + checkBranchAccess guards.
type StatusFilter = "" | "pending" | "approved";

async function Body({ branchId, branchName, userId, roleKey, status }: { branchId: string; branchName: string; userId: string; roleKey: string | null | undefined; status: StatusFilter }) {
  const [tz, permissions] = await Promise.all([getConfiguredTimezone(), getEffectivePermissions(userId)]);
  const rows = await withPerf("navigation:branch-manager-daily-reports", () => getBranchDailyReportRows(branchId, tz, status));
  const canCreate = permissions["daily-reports"].create;
  return (
    <>
      <PageHeader title="Daily Reports" subtitle={`${branchName} · your branch's submitted reports`} actions={canCreate ? <NewReportButton branchId={branchId} label="New Report" /> : undefined} />
      <BranchDailyReportsTable rows={rows} status={status} canEdit={permissions["daily-reports"].edit} canDelete={permissions["daily-reports"].delete} canExport={canExportReports(roleKey)} canCreate={canCreate} branchId={branchId} />
    </>
  );
}

function Skeleton() {
  return <div className="bm-page" aria-busy="true"><div className="skel skel-line" style={{ width: 200, height: 26 }} /><div className="skel" style={{ height: 36, width: 280, borderRadius: 20 }} />{[0, 1, 2].map((i) => <div key={i} className="card skel" style={{ height: 150 }} />)}</div>;
}

export default async function BranchManagerDailyReportsPage({ searchParams }: { searchParams: Promise<{ status?: string; new?: string }> }) {
  const { user, allowed, branch } = await requireBranchManagerPage("daily-reports", "view");
  if (!allowed) return <AccessDenied module="Daily Reports" />;
  if (!branch) return <NoBranchAssigned />;
  const sp = await searchParams;
  // The existing Daily Report statuses are pending ("Submitted") and approved — whitelisted here.
  const status: StatusFilter = sp.status === "pending" || sp.status === "approved" ? sp.status : "";
  return (
    <Suspense fallback={<Skeleton />}>
      <Body branchId={branch.id} branchName={branch.name} userId={user.id} roleKey={user.roleRef?.key} status={status} />
    </Suspense>
  );
}
