"use client";
import BranchCashChart from "./BranchCashChart";
import DistributionComparisonChart from "./DistributionComparisonChart";
import ExpenseBreakdownChart from "./ExpenseBreakdownChart";

type BranchRow = { branchId: string; branchName: string; color: string; revenueCdf: number | null };
type DistributionRow = { branchId: string; branchName: string; distributedQty: number; receivedQty: number };
type ExpenseCategoryRow = { categoryName: string; color: string | null; cdf: number; usd: number };

// One combined default export — DashboardFilteredSection dynamic-imports THIS single component
// (not each chart separately) so all 3 recharts-based charts, and the one shared copy of
// recharts they depend on, land in a single chunk instead of 3 near-duplicate ones (each
// independently bundling the full recharts dependency graph — confirmed via a production build
// before this file existed: 3 separate dynamic imports produced 3 ~325KB chunks each containing
// its own copy of recharts, vs. one shared chunk here).
export default function DashboardCharts({
  branchRows, financeMasked, distributionRows, expenseByCategory, expenseMasked,
}: {
  branchRows: BranchRow[]; financeMasked: boolean;
  distributionRows: DistributionRow[];
  expenseByCategory: ExpenseCategoryRow[] | null; expenseMasked: boolean;
}) {
  return (
    <div className="dash-fit-charts">
      <BranchCashChart rows={branchRows} masked={financeMasked} />
      <DistributionComparisonChart rows={distributionRows} />
      <ExpenseBreakdownChart byCategory={expenseByCategory} masked={expenseMasked} />
    </div>
  );
}
