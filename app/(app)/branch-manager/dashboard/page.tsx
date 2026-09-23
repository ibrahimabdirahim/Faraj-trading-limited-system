import { Suspense } from "react";
import { requireBranchManagerPage } from "@/lib/branchManagerAccess";
import { getConfiguredTimezone, formatLocalDateLabel, getGreeting } from "@/lib/timezone";
import { getBranchManagerDashboardData } from "@/lib/branchManagerDashboard";
import { withPerf } from "@/lib/perfMonitor";
import AccessDenied from "@/components/shared/AccessDenied";
import EmptyState from "@/components/shared/EmptyState";
import LiveClock from "@/components/dashboard/LiveClock";
import BranchHero from "@/components/branch-manager/BranchHero";
import BranchKpiRow from "@/components/branch-manager/BranchKpiRow";
import LatestActivityPanel from "@/components/branch-manager/LatestActivityPanel";
import BranchPerformanceChart from "@/components/branch-manager/BranchPerformanceChart";
import BranchQuickActions from "@/components/branch-manager/BranchQuickActions";
import BranchRecentTransactions from "@/components/branch-manager/BranchRecentTransactions";
import LatestDailyReportCard from "@/components/branch-manager/LatestDailyReportCard";
import WidgetErrorBoundary from "@/components/branch-manager/WidgetErrorBoundary";

export const dynamic = "force-dynamic";

function firstName(name: string): string { return name.trim().split(/\s+/)[0] || name; }

function Skeleton() {
  return (
    <div className="bm-page" aria-busy="true">
      <div className="skel skel-line" style={{ width: 280, height: 26 }} />
      <div className="card skel" style={{ height: 130 }} />
      <div className="bm-kpi-row bm-kpi-row-4">{[0, 1, 2, 3].map((i) => <div key={i} className="card skel" style={{ height: 96 }} />)}</div>
      <div className="bm-row-mid">{[0, 1, 2].map((i) => <div key={i} className="card skel" style={{ height: 300 }} />)}</div>
      <div className="bm-row-bottom">{[0, 1].map((i) => <div key={i} className="card skel" style={{ height: 240 }} />)}</div>
    </div>
  );
}

// Branch Manager Dashboard (2026-09-23). The branch is the AUTHENTICATED user's one assigned
// branch, resolved server-side inside getBranchManagerDashboardData — a query-string branch id,
// a hidden input or anything else the client sends is never read. Every figure comes from
// the canonical loaders documented in that file; nothing is typed in.
async function DashboardBody({ userId, roleKey, userName }: { userId: string; roleKey: string | null | undefined; userName: string }) {
  const [data, tz] = await withPerf("navigation:branch-manager-dashboard", () => Promise.all([getBranchManagerDashboardData(userId, roleKey), getConfiguredTimezone()]));
  if (!data) {
    return <EmptyState icon="branch" title="No branch assigned" description="Your account is not assigned to exactly one branch. Ask an administrator to assign your branch under User Management." />;
  }
  return (
    <div className="bm-page">
      <div className="bm-greet">
        <div>
          <div className="bm-greet-title">{getGreeting(tz)}, {firstName(userName)} 👋</div>
          <div className="bm-greet-sub">Branch Manager • {data.branch.name}</div>
        </div>
        <div className="bm-greet-date"><div>{formatLocalDateLabel(tz)}</div><div className="bm-muted">Business Date · <LiveClock tz={tz} /></div></div>
      </div>
      <WidgetErrorBoundary><BranchHero name={data.branch.name} notes={data.branch.notes} active={data.branch.active} /></WidgetErrorBoundary>
      <WidgetErrorBoundary><BranchKpiRow kpis={data.kpis} rank={data.rank} latestReport={data.latestReport} showCash={false} /></WidgetErrorBoundary>
      <div className="bm-row-mid">
        <WidgetErrorBoundary><LatestActivityPanel activity={data.activity} /></WidgetErrorBoundary>
        <WidgetErrorBoundary><BranchPerformanceChart performance={data.performance} branchActive={data.branch.active} /></WidgetErrorBoundary>
        <WidgetErrorBoundary><BranchQuickActions createReport={data.permissions.createReport} branchCreate={data.permissions.branchCreate} /></WidgetErrorBoundary>
      </div>
      <div className="bm-row-bottom">
        <WidgetErrorBoundary><BranchRecentTransactions transactions={data.transactions} /></WidgetErrorBoundary>
        <WidgetErrorBoundary><LatestDailyReportCard latestReport={data.latestReport} canCreate={data.permissions.createReport} canEdit={data.permissions.editReport} /></WidgetErrorBoundary>
      </div>
      <div className="card bm-footer">&ldquo;Small steps every day lead to big results.&rdquo;<span className="bm-muted">— Faraj OS</span></div>
    </div>
  );
}

export default async function BranchManagerDashboardPage() {
  // Auth + dashboard:view + Branch Manager role (others → the existing Admin Dashboard) — see
  // lib/branchManagerAccess.ts. The branch itself is re-derived inside the loader.
  const { user, allowed } = await requireBranchManagerPage("dashboard", "view");
  if (!allowed) return <AccessDenied module="Dashboard" />;
  return (
    <Suspense fallback={<Skeleton />}>
      <DashboardBody userId={user.id} roleKey={user.roleRef?.key} userName={user.name} />
    </Suspense>
  );
}
