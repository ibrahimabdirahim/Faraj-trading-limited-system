import { Suspense } from "react";
import {
  getDashboard, getBranchComparison, getProductsReceivedToday, getTodayExpenseCount,
  getOverallCashCollected, getAvailableCash, getSupplierPaymentsTotal,
  getSubmittedTodayCount, getActiveBranchCount, resolveDateRange,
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
import { CashStackSkeleton, BranchRankingSkeleton, TodaySummarySkeleton, ActivitySkeleton } from "@/components/dashboard/DashboardSkeletons";

export const dynamic = "force-dynamic";

// Each section below independently fetches only the data it needs and is wrapped in its own
// <Suspense> on the page — so the hero and quick actions render immediately, and the heavier
// widgets (cash figures, branch ranking, today's summary, activity feed) stream in afterward,
// in parallel, each showing a skeleton until its own data is ready. getDashboard() is called
// from three different sections but is cache()'d (see lib/metrics.ts), so the underlying
// per-branch computation still only runs once per request.

async function CashRankSection({ from, to, showTotalCashCollected, showAvailableCash, showSensitiveFinancials }: {
  from: Date; to: Date; showTotalCashCollected: boolean; showAvailableCash: boolean; showSensitiveFinancials: boolean;
}) {
  const [{ totals }, overall, comparisonRows] = await Promise.all([
    getDashboard(),
    getOverallCashCollected(),
    getBranchComparison(from, to),
  ]);
  const availableCash = await getAvailableCash(overall);
  const showCashStack = showTotalCashCollected || showAvailableCash;

  return (
    <>
      {showCashStack && (
        <div className="cash-hero-stack">
          {showTotalCashCollected && <TotalCashHeroCard todayCdf={totals.cashCdf} todayUsd={totals.cashUsd} overallCdf={overall.cashCdf} overallUsd={overall.cashUsd} />}
          {showAvailableCash && <AvailableCashCard cdf={availableCash.cdf} usd={availableCash.usd} />}
        </div>
      )}
      {showSensitiveFinancials && <BranchRankingPanel rows={comparisonRows} />}
    </>
  );
}

async function TodaySummarySection({ submitted, totalBranches, showSensitiveFinancials }: {
  submitted: number; totalBranches: number; showSensitiveFinancials: boolean;
}) {
  const [{ totals }, expenseCount, productsReceived, supplierPayments] = await Promise.all([
    getDashboard(),
    getTodayExpenseCount(),
    getProductsReceivedToday(),
    getSupplierPaymentsTotal("today"),
  ]);

  return (
    <TodaySummaryGrid
      submitted={submitted} totalBranches={totalBranches} totals={totals}
      expenseCount={expenseCount} productsReceived={productsReceived} supplierPayments={supplierPayments}
      showSensitiveFinancials={showSensitiveFinancials}
    />
  );
}

async function ActivitySection() {
  const { activity } = await getDashboard();
  return <ActivityTimeline activity={activity} />;
}

export default async function DashboardPage() {
  const { user, allowed } = await checkPageAccess("dashboard", "view");
  if (!allowed) return <AccessDenied module="the Dashboard" />;
  const todayRange = resolveDateRange("today");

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

  // Super Administrator always sees every financial card, regardless of what's stored on
  // their own user record (see lib/permissionTypes.ts and the Edit User visibility toggles).
  const isSuperAdmin = user.roleRef.key === "super_admin";
  const showTotalCashCollected = isSuperAdmin || user.showTotalCashCollected;
  const showAvailableCash = isSuperAdmin || user.showAvailableCash;
  const showSensitiveFinancials = isSuperAdmin || user.showSensitiveFinancials;
  const showCashStack = showTotalCashCollected || showAvailableCash;

  return (
    <>
      <DashboardHero
        companyName={settings.companyName}
        userName={user.name} greeting={greeting} dateLabel={dateLabel}
        submitted={submitted} totalBranches={totalBranches}
      />

      {(showCashStack || showSensitiveFinancials) && (
        <div className="cash-rank-row" style={{ marginTop: 16 }}>
          <Suspense
            fallback={
              <>
                <CashStackSkeleton showTotalCashCollected={showTotalCashCollected} showAvailableCash={showAvailableCash} />
                {showSensitiveFinancials && <BranchRankingSkeleton />}
              </>
            }
          >
            <CashRankSection
              from={todayRange.from} to={todayRange.to}
              showTotalCashCollected={showTotalCashCollected} showAvailableCash={showAvailableCash} showSensitiveFinancials={showSensitiveFinancials}
            />
          </Suspense>
        </div>
      )}

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "2px 0 8px" }}>Quick Actions</div>
      <QuickActionsGrid />

      <div style={{ fontSize: 13.5, fontWeight: 630, margin: "2px 0 8px" }}>Today&apos;s Summary</div>
      <Suspense fallback={<TodaySummarySkeleton cardCount={showSensitiveFinancials ? 4 : 2} />}>
        <TodaySummarySection submitted={submitted} totalBranches={totalBranches} showSensitiveFinancials={showSensitiveFinancials} />
      </Suspense>

      <div className="card">
        <div className="card-head"><div><h3>Recent Activity</h3><div className="sub">Today only</div></div></div>
        <Suspense fallback={<ActivitySkeleton />}>
          <ActivitySection />
        </Suspense>
      </div>
    </>
  );
}
