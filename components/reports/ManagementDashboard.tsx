import Link from "next/link";
import CashFlowPanel, { type CashFlowRow } from "./CashFlowPanel";
import GeneralReportActions from "./GeneralReportActions";
import GeneralReportPeriodToolbar from "./GeneralReportPeriodToolbar";
import { fmtUsdCell, fmtCdfCell } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import type { ManagementSummary, CurrencyAmount } from "@/lib/managementSummary";

// `value`/`currency` replace the old USD-only `usd` field (2026-09-17 "Reporting, Stock, Cash
// Flow & Balance Improvements") — every OTHER row still shows exactly one USD figure, unchanged;
// only Central Stock/Declarer Stock/Cash are split into an FC row and a USD row (see
// splitCurrencyRows below), since those three are genuine, separately-tracked native totals per
// currency (never blended, never a rate-converted estimate) rather than the fabricated
// current-rate "Cash CDF" figure the 2026-09-14 "General Report USD-only" fix deliberately
// removed. `includeInVariance` keeps the Variance sum-check byte-identical to before this change:
// only the USD half of a split row counts (exactly what already summed into Variance
// pre-split); the FC half is additional display, never summed into a USD-denominated total.
// `alwaysToday` (2026-09-17 "General Report period selection") marks the three rows that are
// NEVER scoped to a selected period — Central Stock, Declarer Stock, and Cash have no historical
// "as of a past date" reconstruction anywhere in this app, so they always show the live, current
// figure even while Suppliers/Branches/Customers/Declarers recalculate for the chosen period. The
// UI must say so explicitly whenever a period is active, rather than let the same row layout
// silently imply every figure obeys the selected date.
type Row = { key: string; label: string; value: number; currency: "CDF" | "USD"; href: string; includeInVariance: boolean; alwaysToday?: boolean };

function usdRow(key: string, label: string, usd: number, href: string): Row {
  return { key, label, value: usd, currency: "USD", href, includeInVariance: true };
}

// Splits one CurrencyAmount into its FC row (display-only) and USD row (counts toward Variance,
// exactly like the single row it replaces) — always one of the three "never period-scoped" rows.
function splitCurrencyRows(key: string, label: string, amount: CurrencyAmount, href: string): Row[] {
  return [
    { key: `${key}-fc`, label: `${label} — FC`, value: amount.cdf, currency: "CDF", href, includeInVariance: false, alwaysToday: true },
    { key: `${key}-usd`, label: `${label} — USD`, value: amount.usd, currency: "USD", href, includeInVariance: true, alwaysToday: true },
  ];
}

// Management Reports — Faraj General Report / Faraj Cash Flow (2026-09-14 "match the reference
// accounting worksheet" redesign). Supersedes the earlier dashboard-style pass (KPI card grid,
// Financial Position/Inventory Position charts, Quick Actions) entirely — this page is now two
// plain accounting worksheets, matching the supplied reference images: white background, thin
// borders, no shadows, no charts, no donuts. Every figure still comes from ManagementSummary
// (lib/managementSummary.ts, pure composition over the app's existing canonical balance/value
// functions) and getCashFlowChartDataAction (getCashLedger) — nothing here is a new calculation.
//
// 2026-09-14 "General Report USD-only" fix, narrowed 2026-09-17, revised 2026-09-18 "Final Stock
// Currency Report Structure + Historical FX Valuation" — every balance row (Suppliers/Branches/
// Customers/Declarers/Expenses) still shows exactly one USD value, never a rate-converted
// estimate. Central Stock/Declarer Stock/Cash are the one exception: each is split into its own
// FC row and USD row (splitCurrencyRows above) — exactly two rows per section, no third "Combined"
// row. Central Stock/Declarer Stock's own USD figure is now a REAL historically-correct total
// (lib/managementSummary.ts sums each product's stockValueUsd, itself converted using the
// exchange rate that applied AT PURCHASE TIME — never today's rate), not a today's-rate estimate,
// so a separate "Combined (≈USD)" row is no longer needed: the USD row above already IS the full,
// correct USD value. Faraj Cash Flow below (CashFlowPanel) is unaffected and keeps its own USD+CDF
// columns exactly as before.
export default function ManagementDashboard({
  summary, canSuppliers, canBranches, canCustomers, canDeclarers, canExpense, generatedAt, tz,
  periodFrom, periodTo, cashFlowInitialFrom, cashFlowInitialTo, cashFlowInitialRows,
}: {
  summary: ManagementSummary; canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean; canExpense: boolean; generatedAt: Date; tz: string;
  // Empty strings = no period selected = live/all-time (the only behavior this page had before
  // 2026-09-17's period selector) — never treated as "from the beginning of time" or any other
  // implicit range.
  periodFrom: string; periodTo: string;
  cashFlowInitialFrom: string; cashFlowInitialTo: string; cashFlowInitialRows: CashFlowRow[];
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
    { ...usdRow("suppliers", "Suppliers", summary.suppliers.usd, "/reports/operations?slug=outstanding-balance&auto=1"), gate: canSuppliers },
    { ...usdRow("branches", "Branches", summary.branches.usd, "/reports/operations?slug=branch-settlement&auto=1"), gate: canBranches },
    { ...usdRow("customers", "Customers", summary.customers.usd, "/reports/operations?slug=customer-balance&auto=1"), gate: canCustomers },
    { ...usdRow("declarers", "Declarers", summary.declarers.usd, "/reports/operations?slug=declarer-balance&auto=1"), gate: canDeclarers },
    ...splitCurrencyRows("centralStock", "Central Stock", summary.centralStock, "/reports/inventory?slug=central-stock&auto=1"),
    ...splitCurrencyRows("declarerStock", "Declarer Stock", summary.declarerStock, "/reports/inventory?slug=declarer-stock&auto=1"),
    { ...usdRow("expenses", "Expenses", summary.expenses.usd, "/reports/operations?slug=company-expense&auto=1"), gate: canExpense },
  ];
  const visibleRows = rows.filter((r) => r.gate ?? true);

  // Cash — real, independently-tracked FC and USD pools (never one rate-converted from the
  // other), same "genuine native totals" reasoning as Central/Declarer Stock above.
  const cashRows = splitCurrencyRows("cash", "Cash", summary.cash, "/reports/operations?slug=cash&auto=1");

  const allRows = [...visibleRows, ...cashRows];
  // Variance (§3/§12) — a plain arithmetic sum-check across every row above, never a new
  // accounting rule: every term here is already a real stored USD balance — dimensionally
  // consistent to sum, never raw CDF added to USD. Unchanged by the FC row-split above:
  // includeInVariance is false for every FC row, so this sum is byte-identical to before.
  const varianceUsd = allRows.filter((r) => r.includeInVariance).reduce((a, r) => a + r.value, 0);

  return (
    <>
      <div className="mgmt-sheet">
        <div className="mgmt-sheet-title">Faraj General Report</div>
        <div className="mgmt-sheet-subtitle">
          {periodActive
            ? `Suppliers/Branches/Customers/Declarers — ${periodFrom === periodTo ? periodFrom : `${periodFrom} → ${periodTo}`}; Central Stock/Declarer Stock/Cash as of today (${formatLocalDate(generatedAt, tz)})`
            : `Current financial and inventory position as at ${formatLocalDate(generatedAt, tz)}`}
        </div>
        <hr className="mgmt-sheet-rule" />

        {/* 2026-09-17 "General Report period selection" — Suppliers/Branches/Customers/Declarers
            recalculate for whichever period is picked here (see getManagementSummary's own
            `range` param); Central Stock/Declarer Stock/Cash never do (no historical
            reconstruction exists for either) — each of those three rows below carries its own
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
                  <td className={`num${r.value < 0 ? " mgmt-neg" : ""}`}>{r.currency === "CDF" ? fmtCdfCell(r.value) : fmtUsdCell(r.value)}</td>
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

      <CashFlowPanel initialFrom={cashFlowInitialFrom} initialTo={cashFlowInitialTo} initialRows={cashFlowInitialRows} />
    </>
  );
}
