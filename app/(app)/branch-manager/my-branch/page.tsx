import { Suspense } from "react";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getBranchManagerDashboardData } from "@/lib/branchManagerDashboard";
import { getConfiguredTimezone, formatLocalDate } from "@/lib/timezone";
import { withPerf } from "@/lib/perfMonitor";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import BranchHero from "@/components/branch-manager/BranchHero";
import BranchKpiRow from "@/components/branch-manager/BranchKpiRow";
import BranchBalanceCards from "@/components/branch-manager/BranchBalanceCards";
import LatestActivityPanel from "@/components/branch-manager/LatestActivityPanel";
import WidgetErrorBoundary from "@/components/branch-manager/WidgetErrorBoundary";
import { NoBranchAssigned } from "@/components/branch-manager/NoBranchAssigned";

export const dynamic = "force-dynamic";

// Access (2026-09-23 "My Branch access audit"): this page shows the SAME assigned-branch data as
// the Branch Manager Dashboard through the same loader, so it follows the same permission —
// dashboard:view — never the Admin Branches module's branches:view, which the Branch Manager
// workspace deliberately does not expose (and which an account may have switched off). The role
// check and the ONE assigned branch (requireBranchManagerPage → getSingleAssignedBranch) are
// unchanged; the loader re-asserts the branch against getBranchAccess.

function Skeleton() {
  return (
    <div className="bm-page" aria-busy="true">
      <div className="card skel" style={{ height: 130 }} />
      <div className="bm-balance-row">{[0, 1].map((i) => <div key={i} className="card skel" style={{ height: 96 }} />)}</div>
      <div className="bm-kpi-row">{[0, 1, 2].map((i) => <div key={i} className="card skel" style={{ height: 96 }} />)}</div>
      <div className="bm-row-bottom">{[0, 1].map((i) => <div key={i} className="card skel" style={{ height: 260 }} />)}</div>
    </div>
  );
}

// /branch-manager/my-branch — the authenticated manager's ONE branch, from the exact same loader
// (and therefore the exact same canonical sources) as the Branch Manager Dashboard. Nothing here
// is a second balance/cash/stock computation.
async function Body({ userId, roleKey }: { userId: string; roleKey: string | null | undefined }) {
  const [data, tz] = await withPerf("navigation:branch-manager-my-branch", () => Promise.all([getBranchManagerDashboardData(userId, roleKey), getConfiguredTimezone()]));
  if (!data) return <NoBranchAssigned />;
  const b = data.branch;
  return (
    <div className="bm-page">
      <WidgetErrorBoundary><BranchHero name={b.name} notes={b.notes} active={b.active} /></WidgetErrorBoundary>
      {/* Current Balance (CDF) · (USD) as two cards, then Available Cash · Goods · Rank — all from the one loader above. */}
      <WidgetErrorBoundary><BranchBalanceCards kpis={data.kpis} /></WidgetErrorBoundary>
      <WidgetErrorBoundary><BranchKpiRow kpis={data.kpis} rank={data.rank} /></WidgetErrorBoundary>
      <div className="bm-row-bottom">
        <div className="card bm-panel">
          <div className="bm-panel-head"><h3>Branch Information</h3></div>
          <dl className="bm-info">
            <div><dt>Branch name</dt><dd>{b.name}</dd></div>
            <div><dt>Status</dt><dd>{b.active ? "Active" : "Inactive"}</dd></div>
            <div><dt>Manager on record</dt><dd>{b.manager || "—"}</dd></div>
            <div><dt>Type</dt><dd>{b.type === "warehouse" ? "Warehouse" : "Branch"}</dd></div>
            <div><dt>Registered</dt><dd>{formatLocalDate(b.createdAt, tz)}</dd></div>
            <div><dt>Notes</dt><dd>{b.notes || "—"}</dd></div>
          </dl>
        </div>
        <WidgetErrorBoundary><LatestActivityPanel activity={data.activity} /></WidgetErrorBoundary>
      </div>
    </div>
  );
}

export default async function MyBranchPage() {
  const { user, allowed } = await requireBranchManagerPage("dashboard", "view");
  if (!allowed) return <AccessDenied module="Dashboard" />;
  return (
    <>
      <PageHeader title="My Branch" subtitle="Your branch's current position, information and latest activity." />
      <Suspense fallback={<Skeleton />}>
        <Body userId={user.id} roleKey={user.roleRef?.key} />
      </Suspense>
    </>
  );
}
