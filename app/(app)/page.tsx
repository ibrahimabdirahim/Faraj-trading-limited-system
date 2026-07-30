import { Suspense } from "react";
import {
  getDashboard, getBranchComparison, resolveDateRange, withPctDiffVsTop, getProductsReceivedToday, getTodayExpenseCount,
  getOverallCashCollected, getAvailableCash, getSupplierPaymentsTotal,
  getSubmittedTodayCount, getActiveBranchCount,
} from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { checkPageAccess } from "@/lib/permissions";
import DashboardHero from "@/components/dashboard/DashboardHero";
import QuickActionsGrid from "@/components/dashboard/QuickActionsGrid";
import TotalCashHeroCard from "@/components/dashboard/TotalCashHeroCard";
import AvailableCashCard from "@/components/dashboard/AvailableCashCard";
import TodaySummaryGrid from "@/components/dashboard/TodaySummaryGrid";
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
async function KeyMetricsSection({ submitted, totalBranches }: { submitted: number; totalBranches: number }) {
  const [{ totals }, overall, expenseCount, productsReceived, supplierPayments] = await Promise.all([
    getDashboard(),
    getOverallCashCollected(),
    getTodayExpenseCount(),
    getProductsReceivedToday(),
    getSupplierPaymentsTotal("today"),
  ]);
  const availableCash = await getAvailableCash(overall);

  return (
    <div className="kpi-grid-v2">
      <TotalCashHeroCard todayCdf={totals.cashCdf} todayUsd={totals.cashUsd} overallCdf={overall.cashCdf} overallUsd={overall.cashUsd} />
      <AvailableCashCard cdf={availableCash.cdf} usd={availableCash.usd} />
      <TodaySummaryGrid
        submitted={submitted} totalBranches={totalBranches} totals={totals}
        expenseCount={expenseCount} productsReceived={productsReceived} supplierPayments={supplierPayments}
      />
    </div>
  );
}

// Server-renders the default period ("This Week" — never "Today") so the panel has real data
// to show immediately; every subsequent date-filter change is handled client-side via
// /api/branch-comparison (see BranchRankingPanel).
async function BranchRankingSection() {
  const { from, to, label } = resolveDateRange("week");
  const rows = await getBranchComparison(from, to);
  return <BranchRankingPanel initialRows={withPctDiffVsTop(rows)} initialLabel={label} />;
}

async function ActivitySection() {
  const { activity } = await getDashboard();
  return <ActivityTimeline activity={activity} />;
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
        <KeyMetricsSection submitted={submitted} totalBranches={totalBranches} />
      </Suspense>

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "20px 0 8px" }}>Quick Actions</div>
      <QuickActionsGrid />

      <div style={{ marginTop: 20 }}>
        <Suspense fallback={<BranchRankingSkeleton />}>
          <BranchRankingSection />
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
