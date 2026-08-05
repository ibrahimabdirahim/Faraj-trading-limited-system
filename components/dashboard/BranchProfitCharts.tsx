"use client";
import BranchProfitChart from "./BranchProfitChart";
import ProfitTrendChart from "./ProfitTrendChart";
import CashVsProfitChart from "./CashVsProfitChart";
import type { ProfitTrendPeriod, ProfitTrendSeries } from "@/lib/branchProfit";

type BranchRow = { branchId: string; branchName: string; branchColor: string; amount: number | null; currency: string | null };
type CashVsProfitRow = { branchId: string; branchName: string; cashCdf: number; monthlyProfitCdf: number | null };

// One combined default export — MonthlyProfitSection dynamic-imports THIS single component (not
// each chart separately) so all 3 charts, and the one shared copy of recharts they depend on,
// land in a single chunk instead of duplicating the bundle — same pattern as DashboardCharts.tsx.
export default function BranchProfitCharts({
  comparisonRows, trendPeriods, trendSeries, cashVsProfitRows,
}: {
  comparisonRows: BranchRow[]; trendPeriods: ProfitTrendPeriod[]; trendSeries: ProfitTrendSeries[];
  cashVsProfitRows: CashVsProfitRow[];
}) {
  return (
    <div className="profit-charts-grid profit-charts-grid-3">
      <BranchProfitChart rows={comparisonRows} />
      <CashVsProfitChart rows={cashVsProfitRows} />
      <ProfitTrendChart periods={trendPeriods} series={trendSeries} />
    </div>
  );
}
