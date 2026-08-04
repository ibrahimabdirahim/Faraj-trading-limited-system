import { Suspense } from "react";
import {
  getDashboard, getBranchComparison, resolveDateRange, withPctDiffVsTop, maskRevenue, getProductsReceivedToday, getTodayExpenseCount,
  getOverallCashCollected, getAvailableCash, getSupplierPaymentsTotal,
  getSubmittedTodayCount, getActiveBranchCount,
} from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDistributionDashboardSummary } from "@/lib/distribution";
import { getExpenseManagementDashboardSummary } from "@/lib/expenses";
import DashboardHero from "@/components/dashboard/DashboardHero";
import QuickActionsGrid from "@/components/dashboard/QuickActionsGrid";
import TotalCashHeroCard from "@/components/dashboard/TotalCashHeroCard";
import AvailableCashCard from "@/components/dashboard/AvailableCashCard";
import TodaySummaryGrid from "@/components/dashboard/TodaySummaryGrid";
import DistributionSummaryGrid from "@/components/dashboard/DistributionSummaryGrid";
import ExpenseManagementSummaryGrid from "@/components/dashboard/ExpenseManagementSummaryGrid";
import BranchRankingPanel from "@/components/dashboard/BranchRankingPanel";
import ActivityTimeline from "@/components/dashboard/ActivityTimeline";
import AccessDenied from "@/components/shared/AccessDenied";
import { KpiGridSkeleton, BranchRankingSkeleton, ActivitySkeleton } from "@/components/dashboard/DashboardSkeletons";

export const dynamic = "force-dynamic";

// Each section below independently fetches only the data it needs and is wrapped in its own
// <Suspense> on the page — so the hero and quick actions render immediately, and the heavier
// widgets (the metrics grid, branch ranking, activity feed) stream in afterward, in parallel,
// each showing a skeleton until its own data is ready. getDashboard() is called from two
// different sections but is cache()'d (see lib/metrics.ts), so the underlying per-branch
// computation still only runs once per request.

// One unified grid of small stat cards: cash figures + today's operational counters side by
// side, all the same size/shape — replaces the old split of oversized "hero" cash cards next
// to a separate KPI row.
async function KeyMetricsSection({ submitted, totalBranches, userId }: { submitted: number; totalBranches: number; userId: string }) {
  const [{ totals }, overall, expenseCount, productsReceived, supplierPayments, canViewFinance, canViewSuppliers] = await Promise.all([
    getDashboard(),
    getOverallCashCollected(),
    getTodayExpenseCount(),
    getProductsReceivedToday(),
    getSupplierPaymentsTotal("today"),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "suppliers", "view"),
  ]);
  const availableCash = await getAvailableCash(overall);

  return (
    <div className="kpi-grid-v2">
      <TotalCashHeroCard todayCdf={totals.cashCdf} todayUsd={totals.cashUsd} overallCdf={overall.cashCdf} overallUsd={overall.cashUsd} masked={!canViewFinance} />
      <AvailableCashCard cdf={availableCash.cdf} usd={availableCash.usd} masked={!canViewFinance} />
      <TodaySummaryGrid
        submitted={submitted} totalBranches={totalBranches} totals={totals}
        expenseCount={expenseCount} productsReceived={productsReceived} supplierPayments={supplierPayments}
        canViewFinance={canViewFinance} canViewSuppliers={canViewSuppliers}
      />
    </div>
  );
}

// Server-renders the default period ("This Week" — never "Today") so the panel has real data
// to show immediately; every subsequent date-filter change is handled client-side via
// /api/branch-comparison (see BranchRankingPanel).
async function BranchRankingSection({ userId }: { userId: string }) {
  const { from, to, label } = resolveDateRange("week");
  const [rows, canViewBranchDetail, canViewFinance] = await Promise.all([
    getBranchComparison(from, to),
    hasPermission(userId, "branches", "view"),
    hasPermission(userId, "finance", "view"),
  ]);
  // pctDiffVsTop/progressPct are computed from the real numbers first (they're relative visual
  // indicators, not raw amounts) — masking only replaces the displayed cash figures themselves.
  const withDiff = withPctDiffVsTop(rows);
  const initialRows = canViewFinance ? withDiff : maskRevenue(withDiff);
  return <BranchRankingPanel initialRows={initialRows} initialLabel={label} canViewBranchDetail={canViewBranchDetail} canViewFinance={canViewFinance} />;
}

async function ActivitySection() {
  const { activity } = await getDashboard();
  return <ActivityTimeline activity={activity} />;
}

async function DistributionSection() {
  const summary = await getDistributionDashboardSummary();
  return <div className="kpi-grid-v2"><DistributionSummaryGrid summary={summary} /></div>;
}

async function ExpenseManagementSection({ userId }: { userId: string }) {
  const [summary, overall, canViewExpenses, canViewFinance] = await Promise.all([
    getExpenseManagementDashboardSummary(), getOverallCashCollected(),
    hasPermission(userId, "expense-management", "view"),
    hasPermission(userId, "finance", "view"),
  ]);
  const availableCash = await getAvailableCash(overall);
  return (
    <div className="kpi-grid-v2">
      <ExpenseManagementSummaryGrid
        summary={summary} availableCashCdf={availableCash.cdf} availableCashUsd={availableCash.usd}
        canViewExpenses={canViewExpenses} canViewFinance={canViewFinance}
      />
    </div>
  );
}

export default async function DashboardPage() {
  const { user, allowed } = await checkPageAccess("dashboard", "view");
  if (!allowed) return <AccessDenied module="the Dashboard" />;

  // Only what the immediately-visible hero needs — cheap counts, not the full per-branch
  // metrics computation — so the page shell paints before the heavier sections below resolve.
  const [settings, submitted, totalBranches] = await Promise.all([
    getSettings(),
    getSubmittedTodayCount(),
    getActiveBranchCount(),
  ]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const dateLabel = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  return (
    <>
      <DashboardHero
        companyName={settings.companyName}
        userName={user.name} greeting={greeting} dateLabel={dateLabel}
        submitted={submitted} totalBranches={totalBranches}
      />

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "0 0 8px" }}>Key Metrics</div>
      <Suspense fallback={<KpiGridSkeleton />}>
        <KeyMetricsSection submitted={submitted} totalBranches={totalBranches} userId={user.id} />
      </Suspense>

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "20px 0 8px" }}>Product Distribution</div>
      <Suspense fallback={<KpiGridSkeleton />}>
        <DistributionSection />
      </Suspense>

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "20px 0 8px" }}>Expense Management</div>
      <Suspense fallback={<KpiGridSkeleton />}>
        <ExpenseManagementSection userId={user.id} />
      </Suspense>

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "20px 0 8px" }}>Quick Actions</div>
      <QuickActionsGrid />

      <div style={{ marginTop: 20 }}>
        <Suspense fallback={<BranchRankingSkeleton />}>
          <BranchRankingSection userId={user.id} />
        </Suspense>
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <div className="card-head"><div><h3>Recent Activity</h3><div className="sub">Today only</div></div></div>
        <Suspense fallback={<ActivitySkeleton />}>
          <ActivitySection />
        </Suspense>
      </div>
    </>
  );
}
