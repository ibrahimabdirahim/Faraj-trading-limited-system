import Link from "next/link";
import CashFlowPanel, { type CashFlowRow } from "./CashFlowPanel";
import GeneralReportActions from "./GeneralReportActions";
import GeneralReportPeriodToolbar from "./GeneralReportPeriodToolbar";
import { fmtUsdCell } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import type { GeneralReportUsd } from "@/lib/managementSummary";

// Every row is exactly one USD figure (2026-09-19 "General Report — USD Only" fix, supersedes the
// 2026-09-14/09-17/09-18 FC+USD split) — `usd` (GeneralReportUsd, lib/managementSummary.ts) is the
// SAME shared value getGeneralReportUsd computes for generalTable's own Print/PDF/Excel/CSV
// export, so the on-screen worksheet and every export can never disagree. `alwaysToday`
// (2026-09-17 "General Report period selection", still true) marks the four rows that are NEVER
// scoped to a selected period — Central Stock, Declarer Stock, Expenses, and Cash have no
// historical "as of a past date" reconstruction anywhere in this app, so they always show the
// live, current figure even while Suppliers/Branches/Customers/Declarers recalculate for the
// chosen period. The UI must say so explicitly whenever a period is active, rather than let the
// same row layout silently imply every figure obeys the selected date.
type Row = { key: string; label: string; value: number; href: string; alwaysToday?: boolean };

function usdRow(key: string, label: string, value: number, href: string, alwaysToday?: boolean): Row {
  return { key, label, value, href, alwaysToday };
}

// Management Reports — Faraj General Report / Faraj Cash Flow (2026-09-14 "match the reference
// accounting worksheet" redesign). Supersedes the earlier dashboard-style pass (KPI card grid,
// Financial Position/Inventory Position charts, Quick Actions) entirely — this page is now two
// plain accounting worksheets, matching the supplied reference images: white background, thin
// borders, no shadows, no charts, no donuts. Every figure still comes from ManagementSummary
// (lib/managementSummary.ts, pure composition over the app's existing canonical balance/value
// functions) and getCashFlowChartDataAction (getCashLedger) — nothing here is a new calculation.
//
// 2026-09-19 "General Report — USD Only" fix (supersedes the 2026-09-14/09-17/09-18 FC+USD
// split) — every row is now exactly ONE USD value, `usd` (GeneralReportUsd) computed by the SAME
// shared getGeneralReportUsd (lib/managementSummary.ts) generalTable's own Print/PDF/Excel/CSV
// export calls, so the on-screen worksheet and every export can never disagree. Central
// Stock/Declarer Stock's own figure is a REAL historically-correct USD total (lib/managementSummary.ts
// sums each product's stockValueUsd, itself converted using the exchange rate that applied AT
// PURCHASE TIME — never today's rate); Expenses/Cash's own CDF portion is converted via the
// canonical getCurrentExchangeRate()/convertOneWay pair (no per-transaction historical rate exists
// for either). Faraj Cash Flow below (CashFlowPanel) is unaffected and keeps its own USD+CDF
// columns exactly as before.
export default function ManagementDashboard({
  usd, canSuppliers, canBranches, canCustomers, canDeclarers, canExpense, generatedAt, tz,
  periodFrom, periodTo, cashFlowInitialFrom, cashFlowInitialTo, cashFlowInitialRows, cashFlowOpeningEffective, cashFlowCurrentLabel,
}: {
  usd: GeneralReportUsd; canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean; canExpense: boolean; generatedAt: Date; tz: string;
  // Empty strings = no period selected = live/all-time (the only behavior this page had before
  // 2026-09-17's period selector) — never treated as "from the beginning of time" or any other
  // implicit range.
  periodFrom: string; periodTo: string;
  cashFlowInitialFrom: string; cashFlowInitialTo: string; cashFlowInitialRows: CashFlowRow[]; cashFlowOpeningEffective: boolean; cashFlowCurrentLabel: string;
}) {
  const periodActive = !!periodFrom && !!periodTo;
  // 2026-09-14 "True Drill-Down View" fix — every View link now opens a REAL full detail report
  // (each report's own dedicated ReportWorkspaceClient page, auto-generated on arrival — see
  // ReportWorkspaceClient's own autoGenerate prop comment), never the module's plain landing page.
  // Every destination slug already reads the EXACT SAME canonical function this row's own USD
  // figure comes from (see ManagementSummary's own field comments): Suppliers ->
  // outstanding-balance (getSuppliersWithBalances), Branches -> branch-settlement
  // (getBranchesWithGoodsBalances), Customers -> customer-balance (getCustomersWithBalances),
  // Declarers -> declarer-balance (getDeclarersWithBalances, 2026-09-14 "add Declarers" — the
  // financial outstanding balance, completely separate from Declarer Stock below), Central Stock
  // -> central-stock (getWarehouseStockRowsForWarehouses), Declarer Stock -> declarer-stock
  // (getDeclarerStockRows, per declarer — never the merged company-wide total), Expenses ->
  // company-expense (getApprovedCompanyExpensesTotal's own underlying transactions), Cash -> cash
  // (getCashLedger) — never a second/duplicate calculation for any of the eight.
  const rows: (Row & { gate?: boolean })[] = [
    { ...usdRow("suppliers", "Suppliers", usd.suppliers, "/reports/operations?slug=outstanding-balance&auto=1"), gate: canSuppliers },
    { ...usdRow("branches", "Branches", usd.branches, "/reports/operations?slug=branch-settlement&auto=1"), gate: canBranches },
    { ...usdRow("customers", "Customers", usd.customers, "/reports/operations?slug=customer-balance&auto=1"), gate: canCustomers },
    { ...usdRow("declarers", "Declarers", usd.declarers, "/reports/operations?slug=declarer-balance&auto=1"), gate: canDeclarers },
    { ...usdRow("centralStock", "Central Stock", usd.centralStock, "/reports/inventory?slug=central-stock&auto=1", true) },
    { ...usdRow("declarerStock", "Declarer Stock", usd.declarerStock, "/reports/inventory?slug=declarer-stock&auto=1", true) },
    { ...usdRow("expenses", "Expenses", usd.expenses, "/reports/operations?slug=company-expense&auto=1", true), gate: canExpense },
    { ...usdRow("cash", "Cash", usd.cash, "/reports/operations?slug=cash&auto=1", true) },
    // 2026-09-22 "System-wide Transport integration" — see generalTable's own comment (lib/reports.ts).
    { ...usdRow("transport", "Transport", usd.transport, "/reports/operations?slug=transport&auto=1", true), gate: canSuppliers },
  ];
  const allRows = rows.filter((r) => r.gate ?? true);
  // Variance — a plain USD sum-check across every row this viewer can actually SEE (unchanged
  // from before this fix: a permission-gated row was never counted for a viewer who can't see
  // it). Deliberately NOT usd.variance directly — that figure (getGeneralReportUsd) always sums
  // all nine categories regardless of viewer permission, exactly matching generalTable's own
  // export-path Variance (lib/reports.ts), which has never been permission-aware either.
  const varianceUsd = allRows.reduce((a, r) => a + r.value, 0);

  return (
    <>
      <div className="mgmt-sheet">
        <div className="mgmt-sheet-title">Faraj General Report</div>
        <div className="mgmt-sheet-subtitle">
          {periodActive
            ? `Suppliers/Branches/Customers/Declarers — ${periodFrom === periodTo ? periodFrom : `${periodFrom} → ${periodTo}`}; Central Stock/Declarer Stock/Expenses/Cash as of today (${formatLocalDate(generatedAt, tz)})`
            : `Current financial and inventory position as at ${formatLocalDate(generatedAt, tz)}`}
        </div>
        <hr className="mgmt-sheet-rule" />

        {/* 2026-09-17 "General Report period selection" — Suppliers/Branches/Customers/Declarers
            recalculate for whichever period is picked here (see getManagementSummary's own
            `range` param); Central Stock/Declarer Stock/Expenses/Cash never do (no historical
            reconstruction exists for any of them) — each of those rows below carries its own
            "(as of today)" note whenever a period is active, so this never looks like a control
            that silently doesn't apply everywhere. */}
        <GeneralReportPeriodToolbar tz={tz} from={periodFrom} to={periodTo} />

        <GeneralReportActions from={periodFrom} to={periodTo} />

        <div className="mgmt-table-scroll">
          <table className="mgmt-worksheet">
            <thead><tr><th className="mgmt-desc-col">Description</th><th className="num">Value</th><th></th></tr></thead>
            <tbody>
              {allRows.map((r) => (
                <tr key={r.key}>
                  <td className="mgmt-desc-col">
                    {r.label.toUpperCase()}
                    {periodActive && r.alwaysToday && <span style={{ fontWeight: 400, textTransform: "none", color: "var(--muted)", fontSize: 11.5 }}> (as of today)</span>}
                  </td>
                  <td className={`num${r.value < 0 ? " mgmt-neg" : ""}`}>{fmtUsdCell(r.value)}</td>
                  <td><Link href={r.href} className="mgmt-view-btn">View</Link></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="mgmt-worksheet-total-row">
                <td>Variance</td>
                <td className={`num${varianceUsd < 0 ? " mgmt-neg" : ""}`}>{fmtUsdCell(varianceUsd)}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <CashFlowPanel initialFrom={cashFlowInitialFrom} initialTo={cashFlowInitialTo} initialRows={cashFlowInitialRows} openingEffective={cashFlowOpeningEffective} currentLabel={cashFlowCurrentLabel} />
    </>
  );
}
