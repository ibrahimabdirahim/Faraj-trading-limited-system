import Link from "next/link";
import CashFlowPanel, { type CashFlowRow } from "./CashFlowPanel";
import GeneralReportActions from "./GeneralReportActions";
import { fmt, fmtDate } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import type { ManagementSummary } from "@/lib/managementSummary";

type Row = { key: string; label: string; usd: number | null; cdf: number; href: string };

// Accounting-style magnitude — negative in parentheses, zero as "—", matching the reference
// worksheet exactly (never a bare "-" sign, never a meaningless "0.00").
function acct(n: number | null, digits: number): string {
  if (n === null || n === 0) return "—";
  const v = fmt(Math.abs(n), digits);
  return n < 0 ? `(${v})` : v;
}

// Management Reports — Faraj General Report / Faraj Cash Flow (2026-09-14 "match the reference
// accounting worksheet" redesign). Supersedes the earlier dashboard-style pass (KPI card grid,
// Financial Position/Inventory Position charts, Quick Actions) entirely — this page is now two
// plain accounting worksheets, matching the supplied reference images: white background, thin
// borders, no shadows, no charts, no donuts. Every figure still comes from ManagementSummary
// (lib/managementSummary.ts, pure composition over the app's existing canonical balance/value
// functions) and getCashFlowChartDataAction (getCashLedger) — nothing here is a new calculation.
export default function ManagementDashboard({
  summary, canSuppliers, canBranches, canCustomers, canExpense, generatedAt, exchangeRate,
  cashFlowInitialFrom, cashFlowInitialTo, cashFlowInitialRows,
}: {
  summary: ManagementSummary; canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canExpense: boolean; generatedAt: Date; exchangeRate: number | null;
  cashFlowInitialFrom: string; cashFlowInitialTo: string; cashFlowInitialRows: CashFlowRow[];
}) {
  const rows: Row[] = [
    { key: "suppliers", label: "Suppliers", usd: summary.suppliers.usd, cdf: summary.suppliers.cdf, href: "/reports/statements?kind=supplier" },
    { key: "branches", label: "Branches", usd: summary.branches.usd, cdf: summary.branches.cdf, href: "/reports/statements?kind=branch" },
    { key: "customers", label: "Customers", usd: summary.customers.usd, cdf: summary.customers.cdf, href: "/reports/statements?kind=customer" },
    { key: "centralStock", label: "Central Stock", usd: summary.centralStock.usd, cdf: summary.centralStock.cdf, href: "/reports/inventory" },
    { key: "declarerStock", label: "Declarer Stock", usd: summary.declarerStock.usd, cdf: summary.declarerStock.cdf, href: "/reports/inventory" },
    { key: "expenses", label: "Expenses", usd: summary.expenses.usd, cdf: summary.expenses.cdf, href: "/reports/operations?slug=company-expense" },
  ];
  const visibleRows = rows.filter((r) => {
    if (r.key === "suppliers") return canSuppliers;
    if (r.key === "branches") return canBranches;
    if (r.key === "customers") return canCustomers;
    if (r.key === "expenses") return canExpense;
    return true;
  });

  // "Cash $" is the real, stored USD cash figure. "Cash CDF (Rate)" is the one place this report
  // converts a live figure using the CURRENT exchange rate (never a fabricated one — null when no
  // rate is on file, shown as "—") — informational only, exactly as its own label says, never fed
  // back into any canonical balance. Reuses convertOneWay (lib/currencySettlementMath.ts), the
  // SAME one-way display-conversion helper used elsewhere in this app for this exact purpose.
  const cashUsdRow: Row = { key: "cashUsd", label: "Cash $", usd: summary.cash.usd, cdf: 0, href: "/finance" };
  const cashCdfInUsd = convertOneWay(summary.cash.cdf, "CDF", exchangeRate);
  const cashCdfRow: Row = { key: "cashCdf", label: exchangeRate ? `Cash CDF (Rate: ${fmt(exchangeRate)} FC/$1)` : "Cash CDF (Rate)", usd: cashCdfInUsd, cdf: summary.cash.cdf, href: "/finance" };

  const allRows = [...visibleRows, cashUsdRow, cashCdfRow];
  // Variance (§3/§12) — a plain arithmetic sum-check across every row above, never a new
  // accounting rule: every term here is already expressed in USD (either a real stored USD
  // balance, or Cash CDF's own clearly-labeled rate-converted estimate) — dimensionally
  // consistent to sum, never raw CDF added to USD.
  const varianceUsd = allRows.reduce((a, r) => a + (r.usd ?? 0), 0);

  return (
    <>
      <div className="mgmt-sheet">
        <div className="mgmt-sheet-title">Faraj General Report</div>
        <div className="mgmt-sheet-subtitle">Current financial and inventory position as at {fmtDate(generatedAt)}</div>
        <hr className="mgmt-sheet-rule" />

        {/* A live, all-time snapshot — see generalTable's own comment (lib/reports.ts) for why
            there is no "as of a past date" reconstruction to select here (that would be a genuine
            new calculation this ticket explicitly forbids). Shown as plain text, not a date
            input, so it never implies a control that doesn't actually filter anything. */}
        <div className="mgmt-sheet-date-row" style={{ justifyContent: "center" }}>
          <label>Date</label>
          <span style={{ fontWeight: 700 }}>{fmtDate(generatedAt)}</span>
        </div>

        <GeneralReportActions />

        <div className="mgmt-table-scroll">
          <table className="mgmt-worksheet">
            <thead><tr><th className="mgmt-desc-col">Description</th><th className="num">Value $</th><th></th></tr></thead>
            <tbody>
              {allRows.map((r) => (
                <tr key={r.key}>
                  <td className="mgmt-desc-col">
                    {r.label.toUpperCase()}
                    {r.cdf !== 0 && <span className="mgmt-secondary">{acct(r.cdf, 0)} FC</span>}
                  </td>
                  <td className={`num${(r.usd ?? 0) < 0 ? " mgmt-neg" : ""}`}>{acct(r.usd, 2)}</td>
                  <td><Link href={r.href} className="mgmt-view-btn">View</Link></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="mgmt-worksheet-total-row">
                <td>Variance</td>
                <td className={`num${varianceUsd < 0 ? " mgmt-neg" : ""}`}>{acct(varianceUsd, 2)}</td>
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
