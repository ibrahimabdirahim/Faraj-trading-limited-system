import type { BranchMonthlyPerformanceRow } from "@/lib/metrics";

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// A branch's Monthly Profit/Loss is always exactly one currency (MonthlyBranchProfit is one row
// per branch per month — see the schema's @@unique([branchId, month, year])), never both at
// once. Splitting it into CDF/USD columns (to line up with Opening/Balance After/Cash/Expenses,
// which genuinely do have both) must never invent a figure for the currency a branch didn't
// submit in — "—" there means "not applicable," not "zero." A real 0 total (the totals row,
// below) is a different, legitimate fact and is shown as an actual 0.
function monthlyCell(r: BranchMonthlyPerformanceRow, currency: "CDF" | "USD"): string | number {
  return r.monthlyProfit?.currency === currency ? r.monthlyProfit.amount : "—";
}

export type BranchPerformanceTotals = {
  monthlyProfitOpeningCdf: number; monthlyProfitOpeningUsd: number;
  cashCdf: number; cashUsd: number;
  expenseCdf: number; expenseUsd: number;
  received: number; distributed: number;
  monthlyCdf: number; monthlyUsd: number;
  totalBalanceCdf: number; totalBalanceUsd: number;
  avgScore: number;
};

// "All Branches Total" — every numeric column summed straight down its own column, CDF and USD
// always kept separate. `rows` must already be exactly the branch set the caller is authorized
// for (getBranchMonthlyPerformance's own branchIds scoping) — this never re-derives access, it
// only sums whatever rows it's given. A branch's negative Opening/Monthly/Balance-After figure
// is added as-is, same as any positive one — reduce() never special-cases sign.
export function branchPerformanceTotals(rows: BranchMonthlyPerformanceRow[]): BranchPerformanceTotals {
  return {
    monthlyProfitOpeningCdf: rows.reduce((a, r) => a + r.monthlyProfitOpeningCdf, 0),
    monthlyProfitOpeningUsd: rows.reduce((a, r) => a + r.monthlyProfitOpeningUsd, 0),
    cashCdf: rows.reduce((a, r) => a + r.cashCdf, 0),
    cashUsd: rows.reduce((a, r) => a + r.cashUsd, 0),
    expenseCdf: rows.reduce((a, r) => a + r.expenseCdf, 0),
    expenseUsd: rows.reduce((a, r) => a + r.expenseUsd, 0),
    received: rows.reduce((a, r) => a + r.productsReceivedQty, 0),
    distributed: rows.reduce((a, r) => a + r.productsDistributedQty, 0),
    monthlyCdf: rows.reduce((a, r) => a + (r.monthlyProfit?.currency === "CDF" ? r.monthlyProfit.amount : 0), 0),
    monthlyUsd: rows.reduce((a, r) => a + (r.monthlyProfit?.currency === "USD" ? r.monthlyProfit.amount : 0), 0),
    totalBalanceCdf: rows.reduce((a, r) => a + r.totalBalanceCdf, 0),
    totalBalanceUsd: rows.reduce((a, r) => a + r.totalBalanceUsd, 0),
    avgScore: rows.length ? Math.round(rows.reduce((a, r) => a + r.performanceScore, 0) / rows.length) : 0,
  };
}

export type BranchPerformanceReportModel = {
  title: string;
  subtitle: string;
  totals: BranchPerformanceTotals;
  // PDF/CSV/Excel column order and content — Branch, Opening Balance, Monthly Profit/Loss,
  // Balance After, Cash Collected, Expenses, Received, Distributed, Performance, Trend — the
  // same order and CDF/USD-split shape as the in-system report preview (BranchPerformanceReportModal),
  // so the two never structurally diverge.
  exportColumns: string[];
  exportRows: (string | number)[][];
  pdfLayout: {
    subtitle: string;
    orientation: "landscape";
    columnWidthsPct: number[];
    columnAlign: ("left" | "center" | "right")[];
    negativeRedColumns: number[];
    boldLastRow: boolean;
  };
};

// THE single source of truth for the Branch Performance report's presentation shape — built
// once here and consumed identically by the on-screen comparison table's own CSV/Excel/PDF
// export, the in-system "Generate Report" preview, and that preview's own PDF/Excel export.
// Never recomputes any figure: every number comes straight from `rows`, which the caller must
// have already fetched via the canonical getBranchMonthlyPerformance() (see lib/metrics.ts) with
// proper branch-access scoping already applied — this function only formats and sums, never
// resorts. `rows` must already be in the exact order the caller wants shown/exported (the
// on-screen table passes its own current sort selection; the generated-report preview passes
// its own default rank-by-score order) — deciding sort order here would silently diverge a
// caller's on-screen row order from what a re-sort inside this function would produce.
export function buildBranchPerformanceReportModel(rows: BranchMonthlyPerformanceRow[], month: number, year: number): BranchPerformanceReportModel {
  const ranked = rows;
  const totals = branchPerformanceTotals(ranked);

  const exportColumns = [
    "#", "Branch",
    "Opening\nCDF", "Opening\nUSD",
    "Monthly\nCDF", "Monthly\nUSD",
    "Balance\nAfter\nCDF", "Balance\nAfter\nUSD",
    "Cash\nCDF", "Cash\nUSD",
    "Exp\nCDF", "Exp\nUSD",
    "Received", "Distributed",
    "Performance\nScore", "Trend %",
  ];
  const exportRows = ranked.map((r, i) => [
    i + 1, r.branchName,
    r.monthlyProfitOpeningCdf, r.monthlyProfitOpeningUsd,
    monthlyCell(r, "CDF"), monthlyCell(r, "USD"),
    r.totalBalanceCdf, r.totalBalanceUsd,
    r.cashCdf, r.cashUsd,
    r.expenseCdf, r.expenseUsd,
    r.productsReceivedQty, r.productsDistributedQty,
    r.performanceScore, r.trendPct.toFixed(1),
  ]);
  exportRows.push([
    "", "ALL BRANCHES TOTAL",
    totals.monthlyProfitOpeningCdf, totals.monthlyProfitOpeningUsd,
    totals.monthlyCdf, totals.monthlyUsd,
    totals.totalBalanceCdf, totals.totalBalanceUsd,
    totals.cashCdf, totals.cashUsd,
    totals.expenseCdf, totals.expenseUsd,
    totals.received, totals.distributed,
    totals.avgScore, "",
  ]);

  const subtitle = `Period: ${MONTH_NAMES[month - 1]} ${year}`;
  return {
    title: `Branch Performance — ${MONTH_NAMES[month - 1]} ${year}`,
    subtitle,
    totals,
    exportColumns, exportRows,
    pdfLayout: {
      subtitle,
      orientation: "landscape",
      // #, Branch, Opening x2, Monthly x2, Balance After x2, Cash x2, Exp x2, Received,
      // Distributed, Performance, Trend — short per-column header text (see exportColumns
      // above) keeps every one of these comfortably inside its column even at these narrower
      // widths, so autoTable never has to fall back to letter-by-letter wrapping.
      columnWidthsPct: [3, 8, 6.5, 6.5, 6.5, 6.5, 6, 6, 5.5, 5.5, 4.5, 4.5, 8, 8, 9, 7],
      columnAlign: ["center", "left", "right", "right", "right", "right", "right", "right", "right", "right", "right", "right", "right", "right", "center", "center"],
      negativeRedColumns: [2, 3, 4, 5, 6, 7],
      boldLastRow: true,
    },
  };
}
