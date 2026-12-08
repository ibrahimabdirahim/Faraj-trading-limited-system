// The three account-balance report tables — Outstanding Balance (suppliers), Customer Balance and
// Branch Settlement — moved here VERBATIM from lib/reports.ts (2026-09-21) so that they depend only
// on the canonical balance readers and formatting, never on lib/permissions.ts / lib/session.ts
// (which carry Next.js's `import "server-only"` marker). lib/reports.ts's getReportTable still
// dispatches to these exact functions, and scripts/reconcile-account-balances.ts calls them
// directly from a plain Node process — one implementation, two callers, no second formula.
// `import type` from ./reports is erased at compile time, so it creates no runtime dependency.
import { getSuppliersWithBalances, getSupplierBalancesAsOf, getBranchesWithGoodsBalances, startOfToday, addDays } from "./metrics";
import { getCustomersWithBalances, getCustomerBalancesAsOf } from "./customers";
import { getActiveFinanceRate, convertForReporting } from "./rateResolution";
import { fmtDate, fmtUsdCell, fmtCdfCell } from "./format";
import { getConfiguredTimezone } from "./timezone";
import type { ReportFilters, ReportTableBase } from "./reports";

export function rangeLabel(from: Date, to: Date): string {
  const lastDay = addDays(to, -1);
  return lastDay.getTime() === from.getTime() ? fmtDate(from) : `${fmtDate(from)} → ${fmtDate(lastDay)}`;
}

// Delegates to getSuppliersWithBalances (lib/metrics.ts) — the single canonical source for
// outstanding-balance math — instead of re-deriving purchased-minus-paid inline here.
// Purchased = balance + paid (algebraically identical to what this used to compute directly).
//
// "Days Overdue" is an approximation, not exact per-invoice aging: payments are never allocated
// to a specific purchase (the balance is one running total per supplier — see lib/metrics.ts),
// so this can only ever mean "oldest invoice whose due date has passed, for a supplier that
// still carries any balance" — not "this exact invoice is unpaid". Blank when nothing is overdue
// by that definition (no balance, or no purchase with a past due date).
// 2026-09-14 "simplify report summary tables" — the main table is now Supplier + Outstanding
// Balance only (Company/Opening/Purchases/Payments/Goods Settlements/Days Overdue all dropped);
// every one of those still lives on that exact supplier's own Statement of Account, reachable
// per-row via `rowIds` (this row's supplierId) — ReportPreview's EntityBalanceTable renders a
// "View" link there. The balance itself is still getSuppliersWithBalances' own balanceCdf/
// balanceUsd, completely unchanged — this only stops also displaying the components it's built
// from in this one table.

// Where the General Report keeps a CDF amount OUT of its USD figure because no historical exchange rate was stored for it (2026-11-04), the detailed report names
// it here instead — in the subtitle, so the screen, Print, PDF, Excel and CSV all carry it. The CDF column always keeps the full amount; nothing is hidden or
// guessed. "" when nothing is unconverted.
// 2026-11-19: this is where the party's own report carries the conversion information (the General Report's separate Management USD Exposure table is gone): the unconverted CDF named per account, and its ≈ ESTIMATE at
// the active Finance → Exchange Rate (marked ≈, never an accounting balance, never added to the USD column or Total) — or "NOT CONVERTED" when no Finance rate exists.
export function unconvertedCdfNote(rows: { name: string; unconvertedCdf: number }[], financeRate: number | null = null): string {
  const hit = rows.filter((r) => Math.round(r.unconvertedCdf) !== 0);
  if (hit.length === 0) return "";
  const totalCdf = hit.reduce((a, r) => a + r.unconvertedCdf, 0); const est = convertForReporting(totalCdf, "CDF", "USD", null, financeRate);
  const estimate = est.value == null ? ` — NOT CONVERTED: no active Finance exchange rate, so this CDF is excluded from every USD figure` : ` — estimate: ${Math.round(totalCdf).toLocaleString("en-US")} FC ≈ ${fmtUsdCell(est.value)} at the active Finance exchange rate ${financeRate!.toLocaleString("en-US")} FC per $1 (≈ an estimate, not an accounting balance; not in the USD column or Total)`;
  const list = hit.slice(0, 6).map((r) => `${r.name} ${Math.round(r.unconvertedCdf).toLocaleString("en-US")} FC`).join(", ") + (hit.length > 6 ? ` +${hit.length - 6} more` : "");
  return ` — CDF with no stored exchange rate (in the CDF column only, not converted to USD in this report): ${list}${estimate}`;
}

// The "Period" a printed balance report shows. Set explicitly: read off the end of the subtitle it picked up the footnote. The exports print no subtitle, so the sign legend travels with the period.
export async function balancePeriodLabel(ranged: { from: Date; to: Date } | undefined, legend: string): Promise<string> {
  return `${ranged ? rangeLabel(ranged.from, ranged.to) : `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))}`} (${legend})`;
}

export async function outstandingBalanceTable(filters: ReportFilters): Promise<ReportTableBase> {
  // A selected period (the General Report's View passes it): the balance AS OF the period's last day — the same getSupplierBalancesAsOf the General Report row uses. No period: the live balance.
  const ranged = filters.from && filters.to ? { from: filters.from, to: filters.to } : undefined;
  const balances = (ranged ? await getSupplierBalancesAsOf(ranged.to) : await getSuppliersWithBalances()).filter((b) => !filters.supplierId || b.id === filters.supplierId);
  const financeRate = await getActiveFinanceRate();
  const columns = ["Supplier", ranged ? "Closing Balance USD" : "Outstanding USD", ranged ? "Closing Balance CDF" : "Outstanding CDF"];
  const rows = balances.map((b) => [b.name, b.balanceUsd, b.balanceCdf]);
  const rowIds = balances.map((b) => b.id);
  const totals: (string | number)[] = ["Total", rows.reduce((a, r) => a + (Number(r[1]) || 0), 0), rows.reduce((a, r) => a + (Number(r[2]) || 0), 0)];
  return {
    slug: "outstanding-balance", title: "Outstanding Balance Report",
    periodLabel: await balancePeriodLabel(ranged, "Negative = Faraj owes the supplier"),
    subtitle: `${ranged ? `${rangeLabel(ranged.from, ranged.to)} — Closing balance for the period` : `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))}`} — Negative = Faraj owes the supplier${unconvertedCdfNote(balances, financeRate)}`,
    ...(unconvertedCdfNote(balances, financeRate) ? { notes: [unconvertedCdfNote(balances, financeRate).replace(/^ — /, "")] } : {}),
    generatedAt: new Date(), columns, rows, rowIds, totals, numericCols: [1, 2],
    resolvedFrom: ranged?.from, resolvedTo: ranged?.to,
  };
}

// Customer Balance Report — the Faraj General Report's "Customers" drill-down (2026-09-14). Same
// shape/role as outstandingBalanceTable above (Suppliers' own drill-down), one canonical source
// (getCustomersWithBalances, lib/customers.ts — the exact function managementSummary.ts already
// sums for the General Report's own Customers figure, so this report's own Total Outstanding can
// never disagree with that row).
//
// 2026-09-14 "simplify report summary tables" — main table is now Customer + Outstanding Balance
// only (Company/Sales/Payments/Status all dropped); full detail stays on that customer's own
// Statement of Account, reachable per-row via `rowIds` (this row's customerId).
//
// No date filter — an all-time live snapshot, same "As of {today}" convention
// outstandingBalanceTable already uses (the General Report itself has no date picker either — see
// ManagementDashboard.tsx's own comment on why a live snapshot needs none).
// Shows getCustomersWithBalances' own canonical signed balance directly (2026-09-21 — the
// 2026-09-18 `2*opening - balance` mirroring is removed): POSITIVE = the customer owes Faraj (lib/accountSigns.ts), the
// same number the Customers list, the customer's own Statement and the General Report show.
export async function customerBalanceTable(filters: ReportFilters): Promise<ReportTableBase> {
  const ranged = filters.from && filters.to ? { from: filters.from, to: filters.to } : undefined; // the General Report View's period → the balance AS OF its last day (getCustomerBalancesAsOf)
  const balances = (ranged ? await getCustomerBalancesAsOf(ranged.to) : await getCustomersWithBalances()).filter((c) => !filters.customerId || c.id === filters.customerId);
  const financeRate = await getActiveFinanceRate();
  const columns = ["Customer", ranged ? "Closing Balance USD" : "Outstanding USD", ranged ? "Closing Balance CDF" : "Outstanding CDF"];
  const outstanding = balances.map((c) => ({ cdf: c.balanceCdf, usd: c.balanceUsd }));
  const rows = balances.map((c, i) => [c.name, fmtUsdCell(outstanding[i].usd), fmtCdfCell(outstanding[i].cdf)]);
  const rowIds = balances.map((c) => c.id);
  const totalUsd = outstanding.reduce((a, o) => a + o.usd, 0);
  const totalCdf = outstanding.reduce((a, o) => a + o.cdf, 0);
  const totals: (string | number)[] = ["Total", fmtUsdCell(totalUsd), fmtCdfCell(totalCdf)];
  return {
    slug: "customer-balance", title: "Customer Balance Report",
    periodLabel: await balancePeriodLabel(ranged, "Positive = customer owes Faraj, Negative = Faraj owes the customer"),
    subtitle: `${ranged ? `${rangeLabel(ranged.from, ranged.to)} — Closing balance for the period` : `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))}`} — Positive = customer owes Faraj, Negative = Faraj owes the customer${unconvertedCdfNote(balances, financeRate)}`,
    ...(unconvertedCdfNote(balances, financeRate) ? { notes: [unconvertedCdfNote(balances, financeRate).replace(/^ — /, "")] } : {}),
    generatedAt: new Date(), columns, rows, rowIds, totals, numericCols: [1, 2],
    resolvedFrom: ranged?.from, resolvedTo: ranged?.to,
  };
}

// Branch Accounts' Settlement Report — one canonical source (getBranchesWithGoodsBalances,
// same function the Branch List/Branch Detail/dispatch/payment forms all read) for the branch's
// Outstanding goods balance.
//
// 2026-09-14 "simplify report summary tables" — main table is now Branch + Outstanding Balance
// only (Opening/Dispatched/Payments all dropped, in both the unranged AND ranged/period modes —
// the ranged mode's own Opening(before range)/Period Dispatched/Period Payments detail is the
// SAME figures a Branch Statement of Account already itemizes in full). Full detail stays on that
// branch's own Statement of Account, reachable per-row via `rowIds` (this row's branchId). (The
// itemized goods-dispatch companion section this comment originally described was later removed
// entirely — see getReportTable's own 2026-09-18 comment below.)
//
// No date filter picked: an all-time live snapshot, same convention as Suppliers'
// outstandingBalanceTable ("As of {today}"). A date filter picked: getBranchesWithGoodsBalances'
// ranged mode still computes the exact same Opening(before range)/Period Dispatched/Period
// Payments/Closing derivation buildBranchStatement (lib/statementReport.ts) uses — only the
// intermediate columns are no longer displayed here, the closing balance itself is identical.
// Shows getBranchesWithGoodsBalances' own canonical signed balance directly (2026-09-21 — the
// 2026-09-18 `2*opening - balance` mirroring is removed): POSITIVE = the branch owes Faraj (lib/accountSigns.ts), the
// same number the Branch Accounts list and the branch's own Statement show, in both the unranged
// (live) and ranged (period closing) modes.
export async function branchSettlementTable(filters: ReportFilters): Promise<ReportTableBase> {
  const ranged = filters.from && filters.to ? { from: filters.from, to: filters.to } : undefined;
  let balances = await getBranchesWithGoodsBalances(filters.branchIds, ranged, filters.includeInactive);
  if (filters.branchId) balances = balances.filter((b) => b.id === filters.branchId);
  const financeRate = await getActiveFinanceRate();
  const columns = ["Branch", ranged ? "Closing Balance USD" : "Outstanding USD", ranged ? "Closing Balance CDF" : "Outstanding CDF"];
  const outstanding = balances.map((b) => ({ cdf: b.balanceCdf, usd: b.balanceUsd }));
  const rows = balances.map((b, i) => [b.name, fmtUsdCell(outstanding[i].usd), fmtCdfCell(outstanding[i].cdf)]);
  const rowIds = balances.map((b) => b.id);
  const totalUsd = outstanding.reduce((a, o) => a + o.usd, 0);
  const totalCdf = outstanding.reduce((a, o) => a + o.cdf, 0);
  const totals: (string | number)[] = ["Total", fmtUsdCell(totalUsd), fmtCdfCell(totalCdf)];
  const baseSubtitle = (ranged
    ? `${rangeLabel(ranged.from, ranged.to)} — Closing balance for the period — Positive = branch owes Faraj, Negative = Faraj owes the branch`
    : `As of ${fmtDate(startOfToday(await getConfiguredTimezone()))} — Positive = branch owes Faraj, Negative = Faraj owes the branch`) + unconvertedCdfNote(balances, financeRate);
  return {
    slug: "branch-settlement", title: "Branch Settlement Report",
    periodLabel: await balancePeriodLabel(ranged, `Positive = branch owes Faraj, Negative = Faraj owes the branch${filters.includeInactive ? "; includes inactive branches" : ""}`),
    subtitle: filters.includeInactive ? `${baseSubtitle} (includes inactive branches)` : baseSubtitle,
    ...(unconvertedCdfNote(balances, financeRate) ? { notes: [unconvertedCdfNote(balances, financeRate).replace(/^ — /, "")] } : {}),
    generatedAt: new Date(), columns, rows, rowIds, totals, numericCols: [1, 2],
    resolvedFrom: ranged?.from, resolvedTo: ranged?.to,
  };
}
