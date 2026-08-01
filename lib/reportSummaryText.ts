// Auto-generated Executive Summary — a short, professionally-worded narrative shown at the end
// of every report (on screen and in the PDF/Excel/print documents), one generic template
// driven entirely by ReportSummary/ReportTable fields already computed by getReportTable, so it
// works for all 15 report types without per-type wiring. Deliberately brief and high-level —
// scope + headline result only — since every itemized figure it would otherwise repeat (every
// revenue/expense/conversion line) is already shown, in full, in the Key Statistics section
// immediately below it. Typed as a Pick (not the full ReportTable) so it also accepts the
// print/preview's ReportDocumentTable, whose generatedAt has round-tripped through JSON as a
// string — this function never touches that field anyway.
import type { ReportTable } from "./reports";
import { fmt } from "./format";

export function buildExecutiveSummary(table: Pick<ReportTable, "title" | "reportingPeriod" | "summary">): string {
  const s = table.summary;

  const scope = `This ${table.title.toLowerCase()} covers ${table.reportingPeriod}` +
    (s.branchCount ? `, spanning ${s.branchCount} branch${s.branchCount === 1 ? "" : "es"}` : "") +
    (s.transactionCount ? ` and ${s.transactionCount} recorded transaction${s.transactionCount === 1 ? "" : "s"}` : "") + ".";

  const netGood = s.netCashPositionCdf >= 0 && s.netCashPositionUsd >= 0;
  const qualifier = netGood ? "reflecting a healthy financial position for the period" : "highlighting a shortfall that may warrant management attention";
  const outcome = `The period closed with total revenue of ${fmt(Math.round(s.totalRevenueCdf))} FC${s.totalRevenueUsd ? ` and $${fmt(s.totalRevenueUsd, 2)}` : ""} against total expenses of ${fmt(Math.round(s.totalExpensesCdf))} FC${s.totalExpensesUsd ? ` and $${fmt(s.totalExpensesUsd, 2)}` : ""}, resulting in a net cash position of ${fmt(Math.round(s.netCashPositionCdf))} FC${s.netCashPositionUsd ? ` / $${fmt(s.netCashPositionUsd, 2)}` : ""} — ${qualifier}.`;

  return `${scope} ${outcome}`;
}
