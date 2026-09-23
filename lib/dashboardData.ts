// Single source of truth for the Dashboard's range-dependent payload — used by BOTH
// app/api/dashboard-data/route.ts (client refetch on filter change) and app/(app)/page.tsx's
// initial server-rendered load (default "Today" range), so the two never drift apart.
import {
  getBranchComparison, getCashCollectedInRange, getCashCollectedSeries, getMissingReportsSummary,
  withPctDiffVsTop, maskRevenue, previousPeriod,
} from "./metrics";
import { getCompanyExpenseBreakdown, getCompanyExpenseSeries } from "./expenses";
import { hasPermission } from "./permissions";
import type { BranchAccess } from "./branchAccess";

// Same "% change vs the prior equivalent period" formula already used for each branch's
// trendPct in getBranchComparison — applied here to whole-company KPI cards.
function deltaPct(value: number, previousValue: number): number {
  return previousValue ? ((value - previousValue) / previousValue) * 100 : (value > 0 ? 100 : 0);
}

// `access` (2026-09-23 "Dashboard permissions audit") — the caller's own branch scope from
// getBranchAccess, REQUIRED: every branch-owned figure here (branch comparison, cash collected,
// missing reports, company expenses) is narrowed to the branches the user may see, exactly as the
// /branches, /reports-daily and /finance/expenses pages already narrow their own lists. An admin-
// tier user (allBranches) gets the company-wide figures, unchanged. Module permissions still decide
// masking below (finance:view, expense-management:view) — this adds the branch dimension, never a
// second permission concept.
export async function getDashboardFilteredData(userId: string, from: Date, to: Date, label: string, access: BranchAccess) {
  const prev = previousPeriod(from, to);
  const restrict = access.allBranches ? undefined : access.branchIds;

  const [
    branchRows, cashCollected, cashCollectedPrev, cashCollectedSeries,
    missing, missingPrev,
    expenseBreakdown, expenseBreakdownPrev, expenseSeries,
    canViewFinance, canViewExpenses,
  ] = await Promise.all([
    // Range-scoped — feeds "Branch Cash Collection" (DashboardCharts), which must follow
    // whatever [from,to) the Dashboard filter currently selects. "Top Performing Branches" is
    // all-time and fetched separately (see app/(app)/page.tsx's TopBranchesSection) — it must
    // NOT move when this filter changes (see getAllTimeBranchPerformance's own comment in
    // lib/metrics.ts), so it isn't part of this refetch-on-filter-change bundle at all.
    getBranchComparison(from, to, restrict),
    getCashCollectedInRange(from, to, restrict),
    getCashCollectedInRange(prev.from, prev.to, restrict),
    getCashCollectedSeries(restrict),
    getMissingReportsSummary(from, to, undefined, restrict),
    getMissingReportsSummary(prev.from, prev.to, undefined, restrict),
    getCompanyExpenseBreakdown(from, to, restrict),
    getCompanyExpenseBreakdown(prev.from, prev.to, restrict),
    getCompanyExpenseSeries(restrict),
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "expense-management", "view"),
  ]);

  const withDiff = withPctDiffVsTop(branchRows);

  return {
    label,
    branchComparison: canViewFinance ? withDiff : maskRevenue(withDiff),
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
    // Same independent-per-currency convention as cashCollected above — cdfDeltaPct/usdDeltaPct
    // computed from each currency's own real total, never one blended figure presented as if it
    // covered both (the old single `deltaPct` field only ever reflected the CDF total).
    expenseBreakdown: canViewExpenses
      ? {
          totalCdf: expenseBreakdown.totalCdf, totalUsd: expenseBreakdown.totalUsd,
          cdfDeltaPct: deltaPct(expenseBreakdown.totalCdf, expenseBreakdownPrev.totalCdf),
          usdDeltaPct: deltaPct(expenseBreakdown.totalUsd, expenseBreakdownPrev.totalUsd),
          series: expenseSeries, byCategory: expenseBreakdown.byCategory,
        }
      : { totalCdf: null, totalUsd: null, cdfDeltaPct: null, usdDeltaPct: null, series: null, byCategory: null },
  };
}
