// Auto-generated Executive Summary paragraph shown at the end of every report — on screen,
// in the PDF/Excel/print documents — one generic template driven entirely by
// ReportSummary/ReportTable fields already computed by getReportTable, so it works for all 15
// report types without per-type wiring. Typed as a Pick (not the full ReportTable) so it also
// accepts the print/preview's ReportDocumentTable, whose generatedAt has round-tripped through
// JSON as a string — this function never touches that field anyway.
import type { ReportTable } from "./reports";
import { fmt } from "./format";

export function buildExecutiveSummary(table: Pick<ReportTable, "title" | "reportingPeriod" | "summary">): string {
  const s = table.summary;
  const parts: string[] = [];

  parts.push(
    `This ${table.title.toLowerCase()} covers ${table.reportingPeriod}${s.branchCount ? ` across ${s.branchCount} branch${s.branchCount === 1 ? "" : "es"}` : ""}, comprising ${s.transactionCount} transaction${s.transactionCount === 1 ? "" : "s"}.`
  );

  if (s.totalRevenueCdf || s.totalRevenueUsd) {
    parts.push(
      `Total cash collected was ${fmt(Math.round(s.totalRevenueCdf))} FC${s.totalRevenueUsd ? ` and $${fmt(s.totalRevenueUsd, 2)}` : ""}, against expenses of ${fmt(Math.round(s.totalExpensesCdf))} FC${s.totalExpensesUsd ? ` and $${fmt(s.totalExpensesUsd, 2)}` : ""}.`
    );
  }

  const netGood = s.netCashPositionCdf >= 0 && s.netCashPositionUsd >= 0;
  parts.push(
    `Net cash position for the period was ${netGood ? "positive" : "negative"} at ${fmt(Math.round(s.netCashPositionCdf))} FC${s.netCashPositionUsd ? ` / $${fmt(s.netCashPositionUsd, 2)}` : ""}.`
  );

  if (s.totalConvertedToUsd || s.totalConvertedToCdf) {
    const bits: string[] = [];
    if (s.totalConvertedToUsd) bits.push(`$${fmt(s.totalConvertedToUsd, 2)} was converted from CDF to USD`);
    if (s.totalConvertedToCdf) bits.push(`${fmt(Math.round(s.totalConvertedToCdf))} FC was converted from USD to CDF`);
    parts.push(`${bits.join(", and ")} during this period.`);
  }

  parts.push(`Available Cash currently stands at ${fmt(Math.round(s.totalAvailableCashCdf))} FC and $${fmt(s.totalAvailableCashUsd, 2)}.`);

  return parts.join(" ");
}
