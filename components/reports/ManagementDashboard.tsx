import Link from "next/link";
import CashFlowPanel, { type CashFlowRow } from "./CashFlowPanel";
import GeneralReportActions from "./GeneralReportActions";
import GeneralReportPeriodToolbar from "./GeneralReportPeriodToolbar";
import { fmtUsdCell, roundCents } from "@/lib/format";
import type { GeneralReportUsd } from "@/lib/managementSummary";

// Every row is exactly one USD figure (2026-09-19 "General Report — USD Only") — `usd`
// (GeneralReportUsd, lib/managementSummary.ts) is the SAME shared value getGeneralReportUsd computes
// for generalTable's own Print/PDF/Excel/CSV export, so the on-screen statement and every export can
// never disagree. The four balance rows close on the selected period's end date; Central Stock,
// Declarer Stock, Expenses, Cash and Transport are always today's live figure (no historical
// reconstruction exists for them) — see getManagementSummary's own `range` comment.
type Row = { key: string; label: string; value: number; href: string };

function usdRow(key: string, label: string, value: number, href: string): Row {
  return { key, label, value, href };
}

// Management Reports — Faraj General Report / Faraj Cash Flow. 2026-10-01 "Simplify General Report
// UI": the General Report card is a plain USD statement — title, currency, the nine entries with
// their View buttons, and Variance. The period selector sits above the card and the export buttons
// in its header; every explanatory line, per-row note and warning box was removed from this view at
// the owner's request. The figures themselves, their signs, formulas and data sources are untouched,
// and the backend still carries the missing-rate diagnostics on GeneralReportUsd.
export default function ManagementDashboard({
  usd, canSuppliers, canBranches, canCustomers, canDeclarers, canExpense, tz,
  periodFrom, periodTo, periodInputFrom = periodFrom, periodInputTo = periodTo, periodMode = "", periodError = null,
  cashFlowInitialFrom, cashFlowInitialTo, cashFlowInitialRows, cashFlowOpeningEffective, cashFlowCurrentLabel,
}: {
  usd: GeneralReportUsd; canSuppliers: boolean; canBranches: boolean; canCustomers: boolean; canDeclarers: boolean; canExpense: boolean; generatedAt: Date; tz: string;
  // Empty strings = no period selected = live/all-time — never treated as "from the beginning of
  // time" or any other implicit range.
  periodFrom: string; periodTo: string;
  // The raw ?from/?to the user typed (shown back in the pickers even when invalid), the sticky
  // selector mode, and the validation error (if any) for that pair — shown inline by the toolbar;
  // when set, periodFrom/periodTo are empty and the figures are the live ones.
  periodInputFrom?: string; periodInputTo?: string; periodMode?: "" | "single" | "custom"; periodError?: string | null;
  cashFlowInitialFrom: string; cashFlowInitialTo: string; cashFlowInitialRows: CashFlowRow[]; cashFlowOpeningEffective: boolean; cashFlowCurrentLabel: string;
}) {
  // Every View link opens the REAL full detail report whose slug reads the exact same canonical
  // function this row's own USD figure comes from (see ManagementSummary's own field comments).
  const rows: (Row & { gate?: boolean })[] = [
    { ...usdRow("suppliers", "Suppliers", usd.suppliers, "/reports/operations?slug=outstanding-balance&auto=1"), gate: canSuppliers },
    { ...usdRow("branches", "Branches", usd.branches, "/reports/operations?slug=branch-settlement&auto=1"), gate: canBranches },
    { ...usdRow("customers", "Customers", usd.customers, "/reports/operations?slug=customer-balance&auto=1"), gate: canCustomers },
    { ...usdRow("declarers", "Declarers", usd.declarers, "/reports/operations?slug=declarer-balance&auto=1"), gate: canDeclarers },
    { ...usdRow("centralStock", "Central Stock", usd.centralStock, "/reports/inventory?slug=central-stock&auto=1") },
    { ...usdRow("declarerStock", "Declarer Stock", usd.declarerStock, "/reports/inventory?slug=declarer-stock&auto=1") },
    { ...usdRow("expenses", "Expenses", usd.expenses, "/reports/operations?slug=company-expense&auto=1"), gate: canExpense },
    { ...usdRow("cash", "Cash", usd.cash, "/reports/operations?slug=cash&auto=1") },
    { ...usdRow("transport", "Transport", usd.transport, "/reports/operations?slug=transport&auto=1"), gate: canSuppliers },
  ];
  const allRows = rows.filter((r) => r.gate ?? true);
  // Variance — the plain USD sum of every row this viewer can see (a permission-gated row is never
  // counted for a viewer who can't see it), exactly as before.
  const varianceUsd = roundCents(allRows.reduce((a, r) => a + roundCents(r.value), 0));

  return (
    <>
      <GeneralReportPeriodToolbar tz={tz} from={periodInputFrom} to={periodInputTo} mode={periodMode} error={periodError} />

      <div className="mgmt-sheet" style={{ marginTop: 14 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "start", gap: 12 }}>
          <div />
          <div>
            <div className="mgmt-sheet-title">Faraj General Report</div>
            <div className="mgmt-sheet-subtitle" style={{ fontSize: 13, color: "var(--text)" }}>USD</div>
          </div>
          <div style={{ justifySelf: "end" }}>
            <GeneralReportActions from={periodFrom} to={periodTo} />
          </div>
        </div>
        <hr className="mgmt-sheet-rule" />

        <div className="mgmt-table-scroll">
          <table className="mgmt-worksheet">
            <thead><tr><th className="mgmt-desc-col">Description</th><th className="num">Value (USD)</th><th></th></tr></thead>
            <tbody>
              {allRows.map((r) => (
                <tr key={r.key}>
                  <td className="mgmt-desc-col">{r.label.toUpperCase()}</td>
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
