import { Suspense } from "react";
import { redirect } from "next/navigation";
import {
  resolveDateRange, getOverallCashCollected, getAvailableCash,
  getSubmittedTodayCount, getActiveBranchCount,
  getAllTimeBranchPerformance, withPctDiffVsTop, maskRevenue,
  getCanonicalCashWindow,
} from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { getConfiguredTimezone, formatLocalDateLabel, getGreeting } from "@/lib/timezone";
import { checkPageAccess, hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "@/lib/permissions";
import { getBranchAccess, type BranchAccess } from "@/lib/branchAccess";
import { getDashboardTaskPanel } from "@/lib/tasks";
import { getDashboardFilteredData } from "@/lib/dashboardData";
import { getDashboardOverview, getRecentActivityFeed, type DashboardOverview } from "@/lib/dashboardOverview";
import { getSmartAlerts } from "@/lib/smartAlerts";
import { getWorkspaceData } from "@/lib/workspace";
import { describeCashWindow } from "@/lib/cashWindow";
import { withPerf } from "@/lib/perfMonitor";
import DashboardHero from "@/components/dashboard/DashboardHero";
import DashboardFilteredSection from "@/components/dashboard/DashboardFilteredSection";
import DashboardCashFlowPanel from "@/components/dashboard/DashboardCashFlowPanel";
import DashboardQuickActions from "@/components/dashboard/DashboardQuickActions";
import FinancialPositionPanel from "@/components/dashboard/FinancialPositionPanel";
import InventoryPositionPanel from "@/components/dashboard/InventoryPositionPanel";
import TopBranchesTable from "@/components/dashboard/TopBranchesTable";
import RecentActivityPanel from "@/components/dashboard/RecentActivityPanel";
import DashboardFooter from "@/components/dashboard/DashboardFooter";
import Workspace from "@/components/workspace/Workspace";
import { KpiGridSkeleton, BranchRankingSkeleton } from "@/components/shared/LoadingSkeletons";

export const dynamic = "force-dynamic";

// The global filter (owned client-side by DashboardFilteredSection) defaults to "Today" — this
// server component computes that same default range up front so the section has real data to
// show immediately, then streams in behind its own <Suspense>. `overview`/`canSuppliers`/
// `canBranches`/`canInventory` are resolved once at DashboardPage's own top level (they're shared
// by several other dashboard sections below) and simply passed through here, never refetched.
// Also fetches the Smart Alerts & Tasks data (2026-09-16 "Dashboard Header Final Adjustment" —
// the compact control now lives in THIS same title row, next to the date filters, so its data
// needs to reach DashboardFilteredSection too) — same getSmartAlerts/getDashboardTaskPanel calls
// the old standalone TasksRemindersSection used to make, just relocated here.
async function FilteredDashboardSection({
  userId, roleKey, branchAccess, submitted, totalBranches, heroSlot, overview, canSuppliers, canBranches, canInventory, tz, cashWindowLabel,
}: {
  userId: string; roleKey: string | null | undefined; branchAccess: BranchAccess; submitted: number; totalBranches: number;
  heroSlot: React.ReactNode; overview: DashboardOverview;
  canSuppliers: boolean; canBranches: boolean; canInventory: boolean; tz: string; cashWindowLabel: string;
}) {
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey);
  const { from, to, label } = resolveDateRange("today", tz);
  const [data, overallCash, canViewFinance, canViewTasks] = await Promise.all([
    // Branch-scoped to the caller (2026-09-23 "Dashboard permissions audit") — see
    // getDashboardFilteredData's own comment; the /api/dashboard-data refetch applies the same scope.
    getDashboardFilteredData(userId, from, to, label, branchAccess),
    getOverallCashCollected(),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "tasks", "view"),
  ]);
  // getAvailableCash only needs `overallCash` (wave 1, above); taskPanel/smartAlerts only need
  // `branchAccess`/`canViewTasks` (also wave 1) — none of the three depends on either of the
  // others, so all three run together instead of getAvailableCash blocking the next wave for no
  // reason (2026-09-17 "why the seconds of delay on login/dashboard" investigation).
  const [availableCashRaw, taskPanel, smartAlerts] = await Promise.all([
    getAvailableCash(overallCash),
    canViewTasks
      ? getDashboardTaskPanel(userId, isAdminTier, branchAccess)
      : Promise.resolve({ overdueCount: 0, dueTodayCount: 0, upcomingCount: 0, rows: [] }),
    getSmartAlerts(userId, branchAccess, submitted, totalBranches),
  ]);
  const availableCash = canViewFinance ? availableCashRaw : { cdf: null, usd: null };

  return (
    <DashboardFilteredSection
      heroSlot={heroSlot}
      initialData={data} initialPreset="today"
      availableCash={availableCash} cashWindowLabel={cashWindowLabel} overview={overview}
      canSuppliers={canSuppliers} canBranches={canBranches} canInventory={canInventory} tz={tz}
      taskSummary={taskPanel} tasksMasked={!canViewTasks} smartAlerts={smartAlerts}
    />
  );
}

// "Top Performing Branches" — all-time, not scoped to the Dashboard's date filter, so it's
// fetched and rendered entirely separately from FilteredDashboardSection (see that component's
// own comment). Lives in the dashboard grid's second content row, the larger (~8/12) column next
// to Recent Activity (see .dash-content-row.r2.split, app/globals.css) — TopBranchesTable's own
// DEFAULT_VISIBLE cap (5 rows) keeps the default view compact and roughly matches Recent
// Activity's own 5 rows so the two cards land at a similar natural height (CSS Grid's default
// align-items:stretch then equalizes them exactly, see that rule's own comment); its "View All"
// expansion renders every remaining row at full height too (no internal scrollbar — see that
// component's own comment), so the card, and the page, simply grow taller, never clipping a row.
async function TopBranchesSection({ userId, branchIds, tz }: { userId: string; branchIds: string[] | undefined; tz: string }) {
  const [rows, canViewFinance, canViewBranchDetail] = await Promise.all([
    // Only the branches this user may see (2026-09-23 "Dashboard permissions audit") — the same
    // restrictToBranchIds the /branches page passes; undefined (admin tier / all branches) = all.
    getAllTimeBranchPerformance(branchIds),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "branches", "view"),
  ]);
  const withDiff = withPctDiffVsTop(rows);
  return (
    <TopBranchesTable
      rows={canViewFinance ? withDiff : maskRevenue(withDiff)}
      label="All-time"
      canViewBranchDetail={canViewBranchDetail}
      tz={tz}
    />
  );
}

// "Recent Activity" — real AuditLog rows (getRecentActivityFeed, lib/dashboardOverview.ts), gated
// on the same "audit-log:view" permission the full Audit Log page itself requires, so this panel
// never shows actor-level activity to a user who couldn't already open /audit-log directly. Lives
// in the dashboard grid's second content row, the smaller (~4/12) column beside Top Performing
// Branches (see .dash-content-row.r2.split, app/globals.css) — 5 rows, matching Top Branches'
// own 5-row default so the two cards land at a similar natural height before Grid's stretch.
async function RecentActivitySection({ tz }: { tz: string }) {
  const rows = await getRecentActivityFeed(5);
  return <RecentActivityPanel rows={rows} tz={tz} />;
}

// Mirrors DashboardFilteredSection's own title-row + KPI-row structure so the loading state
// doesn't jump the layout once real data streams in.
function TitleRowSkeleton() {
  return (
    <>
      <div className="dash-title-row" style={{ opacity: 0.5 }}>
        <div className="skel skel-line" style={{ width: 240, height: 22 }} />
        <div className="rank-filter-bar" style={{ marginBottom: 0, flex: "none" }} />
      </div>
      <div className="dash-kpi-row"><KpiGridSkeleton /></div>
    </>
  );
}

// FARAJ OS — "Business Command Center" (2026-09-16 "Laptop Responsive Layout Fix"). The entire
// dashboard is a single flex column (.dash-fit, app/globals.css): a title row, a KPI row, three
// content grid rows, and a footer, each sized to its own natural content height — the page
// scrolls like every other page in this app if that combined height exceeds the viewport. An
// earlier version force-fit this same structure into exactly one viewport on desktop (no
// page-level scroll); that silently clipped rows on shorter laptop screens, so it was retired —
// see .dash-fit's own comment in globals.css for the full rationale. Every figure on this page
// still comes from the exact same canonical functions/reports every other module already reads
// (getDashboardOverview, getAllTimeBranchPerformance, getRecentActivityFeed, etc.) — this is a
// layout/composition change only, never a new calculation.
//
// Supplier Payment Summary was removed from this page (2026-09-16 "Remove Supplier Payment
// Summary From Dashboard") — the same Supplier balance it showed is already one of Financial
// Position's own rows, so keeping both here was pure duplication. getSupplierPaymentSummary()
// and SupplierPaymentSummaryWidget.tsx are untouched and still power /suppliers and the supplier
// reports — this removal is dashboard-presentation-only.
export default async function DashboardPage() {
  const { user, allowed } = await checkPageAccess("dashboard", "view");
  // Branch Managers get their own branch-scoped dashboard (2026-09-23); every other role keeps
  // this page exactly as before. The role check is server-side, on the authenticated user's
  // stored role — never a client hint.
  if (user.roleRef?.key === "branch_manager") redirect("/branch-manager/dashboard");
  if (!allowed) {
    const [data, workspaceTz] = await Promise.all([getWorkspaceData(user.id), getConfiguredTimezone()]);
    return <Workspace user={user} data={data} tz={workspaceTz} />;
  }

  // The caller's branch scope (2026-09-23 "Dashboard permissions audit") — resolved ONCE here and
  // threaded into every branch-owned figure on this page (overview branch balances/stock, counts,
  // the filtered KPI section, Top Performing Branches), exactly as /branches and
  // /branches/accounts already scope themselves. Admin tier / "All Branches" = undefined = all.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const branchIds = access.allBranches ? undefined : access.branchIds;
  const [settings, submitted, totalBranches, tz, overview, canSuppliers, canBranches, canCustomers, canInventory, canAuditLog, canExpense] = await withPerf("navigation:dashboard", () => Promise.all([
    getSettings(),
    getSubmittedTodayCount(branchIds),
    getActiveBranchCount(branchIds),
    getConfiguredTimezone(),
    // All-time point-in-time snapshot shared by the KPI row (Supplier/Branch Outstanding, Total
    // Stock Value) and the Financial Position / Outstanding Money / Inventory Position panels
    // below — fetched exactly once here (getDashboardOverview is cache()-wrapped as a safety net,
    // but every consumer on this page receives it as a plain prop, never refetches it itself).
    // Branch balances / branch stock inside it are narrowed to `branchIds`; supplier, customer,
    // declarer and cash figures are company-wide by nature and stay gated by their module's view.
    getDashboardOverview(branchIds),
    hasPermission(user.id, "suppliers", "view"),
    hasPermission(user.id, "branches", "view"),
    hasPermission(user.id, "customers", "view"),
    hasPermission(user.id, "inventory", "view"),
    hasPermission(user.id, "audit-log", "view"),
    // Mobile-only Quick Actions row's own "New Expense" tile (§9, 2026-09-19 "Mobile UI
    // Rebuild") — canSuppliers/canCustomers above already cover its other 3 tiles.
    hasPermission(user.id, "expense-management", "view"),
  ]));
  // Declarer figures are gated on the same "suppliers" module as everywhere else a Declarer
  // financial figure appears (see ManagementDashboard.tsx's own canDeclarer comment) — never a
  // second permission concept.
  const canDeclarers = canSuppliers;

  const greeting = getGreeting(tz);
  const dateLabel = formatLocalDateLabel(tz);
  // THE canonical cash window (getCanonicalCashWindow — the exact window getAvailableCash /
  // getCashAtHand read for the Available Cash card), described once (lib/cashWindow.ts) and
  // handed to every cash figure on this page so they all name the same "Cash Position" window
  // the Faraj Cash Flow worksheet opens on (2026-09-25 "Dashboard / Cash Flow date parity").
  const cashWindow = describeCashWindow(await getCanonicalCashWindow());

  return (
    <div className="dash-fit">
      <Suspense fallback={<TitleRowSkeleton />}>
        <FilteredDashboardSection
          userId={user.id} roleKey={user.roleRef?.key} branchAccess={access} submitted={submitted} totalBranches={totalBranches}
          heroSlot={<DashboardHero companyName={settings.companyName} userName={user.name} greeting={greeting} dateLabel={dateLabel} tz={tz} />}
          overview={overview} canSuppliers={canSuppliers} canBranches={canBranches} canInventory={canInventory} tz={tz} cashWindowLabel={cashWindow.label}
        />
      </Suspense>

      {/* Row 1 — Cash Flow (45%) | Financial Position (27%, the Dashboard's one interactive
          high-level financial summary — every row links to the report that already shows it,
          see that panel's own header comment) | Inventory Position (28%). Matches the reference
          image's own composition (2026-09-16 "Dashboard UI Rebuild"). */}
      <div className="dash-content-row r1">
        <DashboardCashFlowPanel tz={tz} currentFrom={cashWindow.fromInput} currentTo={cashWindow.toInput} currentLabel={cashWindow.label} />
        <FinancialPositionPanel overview={overview} canSuppliers={canSuppliers} canBranches={canBranches} canCustomers={canCustomers} canDeclarers={canDeclarers} />
        {canInventory && <InventoryPositionPanel overview={overview} />}
      </div>

      {/* Row 2 — Top Performing Branches (larger, ~8/12 columns) | Recent Activity (smaller,
          ~4/12 columns), same row, same height (2026-09-16 "Final Dashboard Layout Rebuild").
          `.split` only applies the two-column ratio when Recent Activity actually renders —
          a viewer without audit-log:view gets Top Branches alone, full width, same as before. */}
      <div className={`dash-content-row r2${canAuditLog ? " split" : ""}`}>
        <Suspense fallback={<BranchRankingSkeleton />}>
          <TopBranchesSection userId={user.id} branchIds={branchIds} tz={tz} />
        </Suspense>
        {canAuditLog && (
          <Suspense fallback={null}>
            <RecentActivitySection tz={tz} />
          </Suspense>
        )}
      </div>

      <DashboardQuickActions canCustomers={canCustomers} canExpense={canExpense} canSuppliers={canSuppliers} />

      <DashboardFooter companyName={settings.companyName} />
    </div>
  );
}
