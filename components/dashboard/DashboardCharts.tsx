"use client";
import BranchCashChart from "./BranchCashChart";
import SupplierPaymentSummaryWidget from "./SupplierPaymentSummaryWidget";
import ExpenseBreakdownChart from "./ExpenseBreakdownChart";
import type { SupplierPaymentSummary } from "@/lib/metrics";

type BranchRow = { branchId: string; branchName: string; color: string; revenueCdf: number | null };
type ExpenseCategoryRow = { categoryName: string; color: string | null; cdf: number; usd: number };

// One combined default export — DashboardFilteredSection dynamic-imports THIS single component
// (not each chart separately) so all 3 recharts-based charts, and the one shared copy of
// recharts they depend on, land in a single chunk instead of 3 near-duplicate ones (each
// independently bundling the full recharts dependency graph — confirmed via a production build
// before this file existed: 3 separate dynamic imports produced 3 ~325KB chunks each containing
// its own copy of recharts, vs. one shared chunk here). SupplierPaymentSummaryWidget doesn't use
// recharts itself (it's a plain table), but stays in this same combined bundle/slot for layout
// consistency with its 2 siblings.
export default function DashboardCharts({
  branchRows, financeMasked, supplierPaymentSummary, supplierMasked, expenseByCategory, expenseTotalCdf, expenseTotalUsd, expenseMasked,
}: {
  branchRows: BranchRow[]; financeMasked: boolean;
  supplierPaymentSummary: SupplierPaymentSummary | null; supplierMasked: boolean;
  expenseByCategory: ExpenseCategoryRow[] | null; expenseTotalCdf: number; expenseTotalUsd: number; expenseMasked: boolean;
}) {
  return (
    <div className="dash-fit-charts">
      <BranchCashChart rows={branchRows} masked={financeMasked} />
      <SupplierPaymentSummaryWidget data={supplierPaymentSummary} masked={supplierMasked} />
      <ExpenseBreakdownChart byCategory={expenseByCategory} totalCdf={expenseTotalCdf} totalUsd={expenseTotalUsd} masked={expenseMasked} />
    </div>
  );
}
