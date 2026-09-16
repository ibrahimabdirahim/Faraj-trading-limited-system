import Link from "next/link";
import CashFlowPanel, { type CashFlowRow } from "./CashFlowPanel";
import GeneralReportActions from "./GeneralReportActions";
import { fmtUsdCell } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import type { ManagementSummary } from "@/lib/managementSummary";

type Row = { key: string; label: string; usd: number; href: string };

// Management Reports — Faraj General Report / Faraj Cash Flow (2026-09-14 "match the reference
// accounting worksheet" redesign). Supersedes the earlier dashboard-style pass (KPI card grid,
// Financial Position/Inventory Position charts, Quick Actions) entirely — this page is now two
// plain accounting worksheets, matching the supplied reference images: white background, thin
// borders, no shadows, no charts, no donuts. Every figure still comes from ManagementSummary
// (lib/managementSummary.ts, pure composition over the app's existing canonical balance/value
// functions) and getCashFlowChartDataAction (getCashLedger) — nothing here is a new calculation.
//
// 2026-09-14 "General Report USD-only" fix — Faraj General Report never shows CDF: no Value (CDF)
// column, no secondary CDF figure under a row's description, and no rate-converted "Cash CDF"
// estimate (that row used to convert CDF to USD using the CURRENT exchange rate purely for
// display — exactly the kind of "fabricated/current rate" conversion this report must never do,
// so it's removed rather than kept). Every row now shows exactly one already-canonical USD value
// — the same summary.*.usd figures this table always read, never a new calculation. Faraj Cash
// Flow below (CashFlowPanel) is unaffected and keeps its own USD+CDF columns exactly as before.
export default function ManagementDashboard({
  summary, canSuppliers, canBranches, canCustomers, canDeclarers, canExpense, generatedAt, tz,
  cashFlowInitialFrom, cashFlowInitialTo, cashFlowInitialRows,
}: {
  summary: ManagementSummary; canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean; canExpense: boolean; generatedAt: Date; tz: string;
  cashFlowInitialFrom: string; cashFlowInitialTo: string; cashFlowInitialRows: CashFlowRow[];
}) {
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
  const rows: Row[] = [
    { key: "suppliers", label: "Suppliers", usd: summary.suppliers.usd, href: "/reports/operations?slug=outstanding-balance&auto=1" },
    { key: "branches", label: "Branches", usd: summary.branches.usd, href: "/reports/operations?slug=branch-settlement&auto=1" },
    { key: "customers", label: "Customers", usd: summary.customers.usd, href: "/reports/operations?slug=customer-balance&auto=1" },
    { key: "declarers", label: "Declarers", usd: summary.declarers.usd, href: "/reports/operations?slug=declarer-balance&auto=1" },
    { key: "centralStock", label: "Central Stock", usd: summary.centralStock.usd, href: "/reports/inventory?slug=central-stock&auto=1" },
    { key: "declarerStock", label: "Declarer Stock", usd: summary.declarerStock.usd, href: "/reports/inventory?slug=declarer-stock&auto=1" },
    { key: "expenses", label: "Expenses", usd: summary.expenses.usd, href: "/reports/operations?slug=company-expense&auto=1" },
  ];
  const visibleRows = rows.filter((r) => {
    if (r.key === "suppliers") return canSuppliers;
    if (r.key === "branches") return canBranches;
    if (r.key === "customers") return canCustomers;
    if (r.key === "declarers") return canDeclarers;
    if (r.key === "expenses") return canExpense;
    return true;
  });

  // The real, stored USD cash figure — no CDF equivalent shown here (see this file's own header
  // comment on why the old rate-converted "Cash CDF" row is gone).
  const cashRow: Row = { key: "cash", label: "Cash", usd: summary.cash.usd, href: "/reports/operations?slug=cash&auto=1" };

  const allRows = [...visibleRows, cashRow];
  // Variance (§3/§12) — a plain arithmetic sum-check across every row above, never a new
  // accounting rule: every term here is already a real stored USD balance — dimensionally
  // consistent to sum, never raw CDF added to USD.
  const varianceUsd = allRows.reduce((a, r) => a + r.usd, 0);

  return (
    <>
      <div className="mgmt-sheet">
        <div className="mgmt-sheet-title">Faraj General Report</div>
        <div className="mgmt-sheet-subtitle">Current financial and inventory position as at {formatLocalDate(generatedAt, tz)}</div>
        <hr className="mgmt-sheet-rule" />

        {/* A live, all-time snapshot — see generalTable's own comment (lib/reports.ts) for why
            there is no "as of a past date" reconstruction to select here (that would be a genuine
            new calculation this ticket explicitly forbids). Shown as plain text, not a date
            input, so it never implies a control that doesn't actually filter anything. */}
        <div className="mgmt-sheet-date-row" style={{ justifyContent: "center" }}>
          <label>Date</label>
          <span style={{ fontWeight: 700 }}>{formatLocalDate(generatedAt, tz)}</span>
        </div>

        <GeneralReportActions />

        <div className="mgmt-table-scroll">
          <table className="mgmt-worksheet">
            <thead><tr><th className="mgmt-desc-col">Description</th><th className="num">Value (USD)</th><th></th></tr></thead>
            <tbody>
              {allRows.map((r) => (
                <tr key={r.key}>
                  <td className="mgmt-desc-col">{r.label.toUpperCase()}</td>
                  <td className={`num${r.usd < 0 ? " mgmt-neg" : ""}`}>{fmtUsdCell(r.usd)}</td>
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
