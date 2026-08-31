import { Suspense } from "react";
import {
  resolveDateRange, getRecentActivity, getOverallCashCollected, getAvailableCash,
  getSubmittedTodayCount, getActiveBranchCount, getLowStockProducts, getBranchMonthlyPerformance,
  getSupplierPaymentSummary,
} from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone, formatLocalDateLabel, getGreeting } from "@/lib/timezone";
import { checkPageAccess, hasPermission, canManageMonthlyProfit, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { getDashboardTaskPanel } from "@/lib/tasks";
import { getWarehouseStockTotal } from "@/lib/distribution";
import { getDashboardFilteredData } from "@/lib/dashboardData";
import { getMonthlyBranchProfits, getMonthlyProfitKpis, getBranchProfitTrend } from "@/lib/branchProfit";
import { getWorkspaceData } from "@/lib/workspace";
import DashboardHero from "@/components/dashboard/DashboardHero";
import DashboardFilteredSection from "@/components/dashboard/DashboardFilteredSection";
import LowStockAlerts from "@/components/dashboard/LowStockAlerts";
import ActivityTimeline from "@/components/dashboard/ActivityTimeline";
import MonthlyProfitSection from "@/components/dashboard/MonthlyProfitSection";
import TasksRemindersColumn from "@/components/dashboard/TasksRemindersColumn";
import DashboardFooter from "@/components/dashboard/DashboardFooter";
import Workspace from "@/components/workspace/Workspace";
import { KpiGridSkeleton, ChartSkeleton, BranchRankingSkeleton, ActivitySkeleton } from "@/components/shared/LoadingSkeletons";

export const dynamic = "force-dynamic";

// The global filter (owned client-side by DashboardFilteredSection) defaults to "Today" — this
// server component computes that same default range up front so the section has real data to
// show immediately, then streams in behind its own <Suspense> while the hero above it and the
// point-in-time widgets below it resolve independently. Renders no wrapping DOM node of its own
// (a plain function returning JSX) so DashboardFilteredSection's own top-level elements land as
// direct children of .dash-fit — required for their flex/grid sizing to apply (see globals.css).
async function FilteredDashboardSection({ userId }: { userId: string }) {
  const { from, to, label } = resolveDateRange("today");
  const [data, overallCash, warehouseStockTotal, lowStockProducts, canViewBranchDetail, canViewFinance, canViewSuppliers] = await Promise.all([
    getDashboardFilteredData(userId, from, to, label),
    getOverallCashCollected(),
    getWarehouseStockTotal(),
    getLowStockProducts(),
    hasPermission(userId, "branches", "view"),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "suppliers", "view"),
  ]);
  const availableCashRaw = await getAvailableCash(overallCash);
  const availableCash = canViewFinance ? availableCashRaw : { cdf: null, usd: null };
  // Point-in-time, like Available Cash/Warehouse Stock above — never refetched when the
  // Dashboard's date-range filter changes (see DashboardFilteredSection's own comment on why).
  const supplierPaymentSummary = canViewSuppliers ? await getSupplierPaymentSummary() : null;

  return (
    <DashboardFilteredSection
      initialData={data} initialPreset="today"
      availableCash={availableCash} warehouseStockTotal={warehouseStockTotal}
      lowStockCount={lowStockProducts.length}
      canViewBranchDetail={canViewBranchDetail}
      supplierPaymentSummary={supplierPaymentSummary} supplierMasked={!canViewSuppliers}
    />
  );
}

// Lives in the Dashboard's dedicated RIGHT-side column (see the .dash-2col-right wrapper in
// DashboardPage below), fetched independently from FilteredDashboardSection — Tasks & Reminders
// is "what needs attention right now," not tied to the CENTER column's own date-range filter or
// any of its other data, so there's no reason to couple their fetches or their Suspense
// boundaries. Point-in-time, same as Available Cash/Warehouse Stock.
async function TasksRemindersSection({ userId, roleKey }: { userId: string; roleKey: string | null | undefined }) {
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey);
  const [canViewTasks, branchAccess] = await Promise.all([
    hasPermission(userId, "tasks", "view"),
    getBranchAccess(userId, roleKey),
  ]);
  const taskPanel = canViewTasks
    ? await getDashboardTaskPanel(userId, isAdminTier, branchAccess)
    : { overdueCount: 0, dueTodayCount: 0, upcomingCount: 0, rows: [] };
  return <TasksRemindersColumn summary={taskPanel} masked={!canViewTasks} />;
}

async function LowStockSection() {
  const alerts = await getLowStockProducts();
  return <LowStockAlerts alerts={alerts} />;
}

async function ActivitySection({ tz }: { tz: string }) {
  const activity = await getRecentActivity();
  return <ActivityTimeline activity={activity} tz={tz} />;
}

// Server-fetches the current month's data up front (same default-then-client-refetch pattern as
// FilteredDashboardSection) plus a fixed trailing-12-month trend — the section's own month/year
// picker refetches just the KPIs/comparison via /api/monthly-profit-data on change.
async function MonthlyProfitDashboardSection() {
  const now = new Date();
  const month = now.getMonth() + 1, year = now.getFullYear();
  const [kpis, rows, trend, performanceRows] = await Promise.all([
    getMonthlyProfitKpis(month, year),
    getMonthlyBranchProfits(month, year),
    getBranchProfitTrend(12),
    getBranchMonthlyPerformance(month, year),
  ]);
  return (
    <MonthlyProfitSection
      initialMonth={month} initialYear={year} initialData={{ kpis, rows }}
      initialPerformanceRows={performanceRows}
      trendPeriods={trend.periods} trendSeries={trend.series}
    />
  );
}

// Mirrors DashboardFilteredSection's own top-level structure (filter bar + 6 KPIs + 3 charts +
// branches table) so the loading state doesn't jump the layout once real data streams in.
function FilteredSectionSkeleton() {
  return (
    <>
      <div className="rank-filter-bar" style={{ marginBottom: 0, flex: "none", opacity: 0.5 }} />
      <div className="dash-fit-kpis"><KpiGridSkeleton /></div>
      <div className="dash-fit-charts">
        <ChartSkeleton height={140} /><ChartSkeleton height={140} /><ChartSkeleton height={140} />
      </div>
      <div className="dash-fit-branches"><BranchRankingSkeleton /></div>
    </>
  );
}

export default async function DashboardPage() {
  const { user, allowed } = await checkPageAccess("dashboard", "view");
  if (!allowed) {
    const data = await getWorkspaceData(user.id);
    return <Workspace user={user} data={data} />;
  }

  // Only what the immediately-visible hero needs — cheap counts, not the full filtered bundle —
  // so the page shell paints before the heavier sections below resolve.
  const [settings, submitted, totalBranches, tz] = await Promise.all([
    getSettings(),
    getSubmittedTodayCount(),
    getActiveBranchCount(),
    getConfiguredTimezone(),
  ]);

  const greeting = getGreeting(tz);
  const dateLabel = formatLocalDateLabel(tz);

  return (
    <>
      {/* LEFT: Sidebar (rendered by the shared app layout, unchanged). CENTER: .dash-fit — every
          existing dashboard widget, untouched. RIGHT: Tasks & Reminders, its own persistent
          column starting at the top of the page (not nested partway down the center content) —
          see .dash-2col/.dash-2col-right in globals.css. */}
      <div className="dash-2col">
        <div className="dash-fit">
          <div className="dash-fit-hero">
            <DashboardHero
              companyName={settings.companyName}
              userName={user.name} greeting={greeting} dateLabel={dateLabel} tz={tz}
              submitted={submitted} totalBranches={totalBranches}
            />
          </div>

          <Suspense fallback={<FilteredSectionSkeleton />}>
            <FilteredDashboardSection userId={user.id} />
          </Suspense>

          <div className="dash-fit-bottom">
            <div className="card" style={{ padding: 10 }}>
              <div className="card-head" style={{ padding: 0, marginBottom: 4, flex: "none" }}><div><h3 style={{ fontSize: 13 }}>Low Stock Alerts</h3></div></div>
              <div className="dash-panel-scroll">
                <Suspense fallback={<ActivitySkeleton />}>
                  <LowStockSection />
                </Suspense>
              </div>
            </div>

            <div className="card" style={{ padding: 10 }}>
              <div className="card-head" style={{ padding: 0, marginBottom: 4, flex: "none" }}><div><h3 style={{ fontSize: 13 }}>Recent Business Activity</h3><div className="sub" style={{ fontSize: 10.5 }}>Latest 10</div></div></div>
              <div className="dash-panel-scroll">
                <Suspense fallback={<ActivitySkeleton />}>
                  <ActivitySection tz={tz} />
                </Suspense>
              </div>
            </div>
          </div>
        </div>

        <aside className="dash-2col-right">
          <Suspense fallback={null}>
            <TasksRemindersSection userId={user.id} roleKey={user.roleRef?.key} />
          </Suspense>
        </aside>
      </div>

      {/* Outside .dash-fit deliberately — this section has its own month/year picker, not the
          global from/to filter above, and is allowed to add a little page scroll (see its own
          comment in MonthlyProfitSection.tsx). Rendered only for Super Administrator/General
          Administrator — canManageMonthlyProfit is the same hard rule the module's own
          page/actions enforce, not a new one. */}
      {canManageMonthlyProfit(user.roleRef?.key) && (
        <Suspense fallback={null}>
          <MonthlyProfitDashboardSection />
        </Suspense>
      )}

      <DashboardFooter />
    </>
  );
}
