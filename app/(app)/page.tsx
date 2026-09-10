import { Suspense } from "react";
import {
  resolveDateRange, getOverallCashCollected, getAvailableCash,
  getSubmittedTodayCount, getActiveBranchCount, getLowStockProducts, getProductsHaveReorderLevels,
  getSupplierPaymentSummary, getAllTimeBranchPerformance, withPctDiffVsTop, maskRevenue,
} from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone, formatLocalDateLabel, getGreeting } from "@/lib/timezone";
import { checkPageAccess, hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { getDashboardTaskPanel } from "@/lib/tasks";
import { getWarehouseStockTotal } from "@/lib/distribution";
import { getDashboardFilteredData } from "@/lib/dashboardData";
import { getSmartAlerts } from "@/lib/smartAlerts";
import { getWorkspaceData } from "@/lib/workspace";
import DashboardHero from "@/components/dashboard/DashboardHero";
import DashboardFilteredSection from "@/components/dashboard/DashboardFilteredSection";
import TopBranchesTable from "@/components/dashboard/TopBranchesTable";
import TasksRemindersColumn from "@/components/dashboard/TasksRemindersColumn";
import DashboardFooter from "@/components/dashboard/DashboardFooter";
import Workspace from "@/components/workspace/Workspace";
import { KpiGridSkeleton, ChartSkeleton, BranchRankingSkeleton } from "@/components/shared/LoadingSkeletons";

export const dynamic = "force-dynamic";

// The global filter (owned client-side by DashboardFilteredSection) defaults to "Today" — this
// server component computes that same default range up front so the section has real data to
// show immediately, then streams in behind its own <Suspense> while the hero above it and the
// point-in-time widgets below it resolve independently. Renders no wrapping DOM node of its own
// (a plain function returning JSX) so DashboardFilteredSection's own top-level elements land as
// direct children of .dash-fit — required for their flex/grid sizing to apply (see globals.css).
async function FilteredDashboardSection({ userId }: { userId: string }) {
  const { from, to, label } = resolveDateRange("today");
  const [data, overallCash, warehouseStockTotal, lowStockProducts, hasReorderLevels, canViewFinance, canViewSuppliers] = await Promise.all([
    getDashboardFilteredData(userId, from, to, label),
    getOverallCashCollected(),
    getWarehouseStockTotal(),
    getLowStockProducts(),
    getProductsHaveReorderLevels(),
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
      lowStockCount={lowStockProducts.length} hasReorderLevels={hasReorderLevels}
      supplierPaymentSummary={supplierPaymentSummary} supplierMasked={!canViewSuppliers}
    />
  );
}

// "Top Performing Branches" — all-time, not scoped to the Dashboard's date filter, so it's
// fetched and rendered entirely separately from FilteredDashboardSection (see that component's
// own comment). Deliberately rendered OUTSIDE .dash-2col in DashboardPage below, as its own
// full-width row, rather than nested inside .dash-fit: .dash-2col reserves a fixed-width right
// column (Tasks & Reminders) for the FULL height of whichever of the two columns is taller —
// with this table inside .dash-fit, that meant a wide empty gutter next to this table for its
// entire height once Tasks & Reminders' own (much shorter) content had already ended. Living
// below .dash-2col entirely, it can use the page's full width instead.
async function TopBranchesSection({ userId }: { userId: string }) {
  const [rows, canViewFinance, canViewBranchDetail] = await Promise.all([
    getAllTimeBranchPerformance(),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "branches", "view"),
  ]);
  const withDiff = withPctDiffVsTop(rows);
  return (
    <TopBranchesTable
      rows={canViewFinance ? withDiff : maskRevenue(withDiff)}
      label="All-time"
      canViewBranchDetail={canViewBranchDetail}
    />
  );
}

// Lives in the Dashboard's dedicated RIGHT-side column (see the .dash-2col-right wrapper in
// DashboardPage below), fetched independently from FilteredDashboardSection — Smart Alerts &
// Tasks is "what needs attention right now," not tied to the CENTER column's own date-range
// filter or any of its other data, so there's no reason to couple their fetches or their
// Suspense boundaries. Point-in-time, same as Available Cash/Warehouse Stock. `submitted`/
// `totalBranches` are passed in from DashboardPage's own top-level fetch (already computed for
// the "Reports Today" KPI card) rather than refetched — see getSmartAlerts' own comment on why.
async function TasksRemindersSection({
  userId, roleKey, submitted, totalBranches,
}: { userId: string; roleKey: string | null | undefined; submitted: number; totalBranches: number }) {
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey);
  const [canViewTasks, branchAccess] = await Promise.all([
    hasPermission(userId, "tasks", "view"),
    getBranchAccess(userId, roleKey),
  ]);
  const [taskPanel, smartAlerts] = await Promise.all([
    canViewTasks
      ? getDashboardTaskPanel(userId, isAdminTier, branchAccess)
      : Promise.resolve({ overdueCount: 0, dueTodayCount: 0, upcomingCount: 0, rows: [] }),
    getSmartAlerts(userId, branchAccess, submitted, totalBranches),
  ]);
  return <TasksRemindersColumn summary={taskPanel} masked={!canViewTasks} smartAlerts={smartAlerts} />;
}

// Mirrors DashboardFilteredSection's own top-level structure (filter bar + 6 KPIs + 3 charts)
// so the loading state doesn't jump the layout once real data streams in. The branches table has
// its own separate skeleton below (see TopBranchesSection's own Suspense in DashboardPage) since
// it's no longer part of this same section.
function FilteredSectionSkeleton() {
  return (
    <>
      <div className="rank-filter-bar" style={{ marginBottom: 0, flex: "none", opacity: 0.5 }} />
      <div className="dash-fit-kpis"><KpiGridSkeleton /></div>
      <div className="dash-fit-charts">
        <ChartSkeleton height={140} /><ChartSkeleton height={140} /><ChartSkeleton height={140} />
      </div>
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
        </div>

        <aside className="dash-2col-right">
          <Suspense fallback={null}>
            <TasksRemindersSection userId={user.id} roleKey={user.roleRef?.key} submitted={submitted} totalBranches={totalBranches} />
          </Suspense>
        </aside>
      </div>

      <div className="dash-branches-section">
        <Suspense fallback={<BranchRankingSkeleton />}>
          <TopBranchesSection userId={user.id} />
        </Suspense>
      </div>

      <DashboardFooter />
    </>
  );
}
