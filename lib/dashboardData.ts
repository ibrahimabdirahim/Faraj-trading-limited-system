// Single source of truth for the Dashboard's range-dependent payload — used by BOTH
// app/api/dashboard-data/route.ts (client refetch on filter change) and app/(app)/page.tsx's
// initial server-rendered load (default "Today" range), so the two never drift apart.
import {
  getBranchComparison, getAllTimeBranchPerformance, getCashCollectedInRange, getCashCollectedSeries, getMissingReportsSummary,
  withPctDiffVsTop, maskRevenue, previousPeriod,
} from "./metrics";
import { getCompanyExpenseBreakdown, getCompanyExpenseSeries } from "./expenses";
import { hasPermission } from "./permissions";

// Same "% change vs the prior equivalent period" formula already used for each branch's
// trendPct in getBranchComparison — applied here to whole-company KPI cards.
function deltaPct(value: number, previousValue: number): number {
  return previousValue ? ((value - previousValue) / previousValue) * 100 : (value > 0 ? 100 : 0);
}

export async function getDashboardFilteredData(userId: string, from: Date, to: Date, label: string) {
  const prev = previousPeriod(from, to);

  const [
    branchRows, topBranchRows, cashCollected, cashCollectedPrev, cashCollectedSeries,
    missing, missingPrev,
    expenseBreakdown, expenseBreakdownPrev, expenseSeries,
    canViewFinance, canViewExpenses,
  ] = await Promise.all([
    // Range-scoped — feeds "Branch Cash Collection" (DashboardCharts), which must follow
    // whatever [from,to) the Dashboard filter currently selects.
    getBranchComparison(from, to),
    // All-time — feeds "Top Performing Branches" (TopBranchesTable), which must NOT move when
    // the filter changes (see getAllTimeBranchPerformance's own comment in lib/metrics.ts).
    // Fetched here (not inside TopBranchesTable) so it stays behind the same permission mask/
    // Promise.all as everything else, with zero extra round trips from the client.
    getAllTimeBranchPerformance(),
    getCashCollectedInRange(from, to),
    getCashCollectedInRange(prev.from, prev.to),
    getCashCollectedSeries(),
    getMissingReportsSummary(from, to),
    getMissingReportsSummary(prev.from, prev.to),
    getCompanyExpenseBreakdown(from, to),
    getCompanyExpenseBreakdown(prev.from, prev.to),
    getCompanyExpenseSeries(),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "expense-management", "view"),
  ]);

  const withDiff = withPctDiffVsTop(branchRows);
  const topWithDiff = withPctDiffVsTop(topBranchRows);

  return {
    label,
    branchComparison: canViewFinance ? withDiff : maskRevenue(withDiff),
    topBranches: canViewFinance ? topWithDiff : maskRevenue(topWithDiff),
    // CDF and USD each get their own independent % change and sparkline — never one shared
    // number applied to both, since the two currencies can (and often do) move differently.
    cashCollected: canViewFinance
      ? {
          cdf: cashCollected.cashCdf, usd: cashCollected.cashUsd,
          cdfDeltaPct: deltaPct(cashCollected.cashCdf, cashCollectedPrev.cashCdf), usdDeltaPct: deltaPct(cashCollected.cashUsd, cashCollectedPrev.cashUsd),
          cdfSeries: cashCollectedSeries.cdf, usdSeries: cashCollectedSeries.usd,
        }
      : { cdf: null, usd: null, cdfDeltaPct: null, usdDeltaPct: null, cdfSeries: null, usdSeries: null },
    missingReportsCount: missing.missingCount,
    missingReportsPrevious: missingPrev.missingCount,
    missingReportsDeltaPct: deltaPct(missing.missingCount, missingPrev.missingCount),
    expenseBreakdown: canViewExpenses
      ? { totalCdf: expenseBreakdown.totalCdf, totalUsd: expenseBreakdown.totalUsd, previousCdf: expenseBreakdownPrev.totalCdf, deltaPct: deltaPct(expenseBreakdown.totalCdf, expenseBreakdownPrev.totalCdf), series: expenseSeries, byCategory: expenseBreakdown.byCategory }
      : { totalCdf: null, totalUsd: null, previousCdf: null, deltaPct: null, series: null, byCategory: null },
  };
}
