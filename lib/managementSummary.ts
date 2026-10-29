// Management Reports dashboard — 2026-09-15 Reports UI/UX redesign. PURE COMPOSITION over the
// app's existing canonical balance/value functions: every figure below is read from the exact
// same source every other page already trusts (Suppliers page, Branches page, Customers page,
// Inventory page, Finance page). Nothing here recalculates a balance, reinterprets a sign, or
// introduces a second formula — this file only sums/groups numbers that already exist, for one
// dashboard-level "at a glance" view. See each function's own home file for the real math.
import { getSuppliersWithBalances, getSupplierBalancesAsOf, getBranchesWithGoodsBalances, getApprovedCompanyExpensesTotal, getOverallCashCollected, getAvailableCash, sumBalances } from "./metrics";
import { getCustomersWithBalances, getCustomerBalancesAsOf } from "./customers";
import { getAllDeclarerStockRows, getDeclarersWithBalances, getDeclarerBalancesAsOf } from "./declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "./distribution";
import { getCurrentExchangeRate } from "./currencySettlement";
import { convertOneWay } from "./currencySettlementMath";
import { getTransportBalance } from "./transport";
import { prisma } from "./db";

export type CurrencyAmount = { cdf: number; usd: number };

export type ManagementSummary = {
  // Outstanding payable to suppliers — sum of every supplier's own balanceCdf/balanceUsd
  // (getSuppliersWithBalances, lib/metrics.ts). Sign convention is that function's own
  // (negative = Faraj owes the supplier) — never re-signed here.
  suppliers: CurrencyAmount;
  // Outstanding branch goods balance — sum of every branch's own balanceCdf/balanceUsd
  // (getBranchesWithGoodsBalances, lib/metrics.ts).
  branches: CurrencyAmount;
  // Outstanding receivable from customers — sum of every customer's own balanceCdf/balanceUsd
  // (getCustomersWithBalances, lib/customers.ts).
  customers: CurrencyAmount;
  // 2026-09-14 "General Report — add Declarers" — outstanding DECLARER FINANCIAL balance (fees
  // owed minus payments made — foldDeclarerBalance's own sign convention, negative = Declarer
  // owes us), sum of every declarer's own balanceCdf/balanceUsd (getDeclarersWithBalances,
  // lib/declarers.ts — the SAME canonical fold the Declarer list page, the new declarer-balance
  // report, and Declarer Statements of Account all already read). Completely separate from
  // declarerStock below — a financial balance, never the value of goods on hand.
  declarers: CurrencyAmount;
  // 2026-09-18 "Final Stock Currency Report Structure + Historical FX Valuation" — the FULL
  // Central Stock value, expressed in BOTH currencies: cdf/usd are each a real, historically-
  // correct total (native amount in that currency, plus the other currency's portion converted
  // using the RATE THAT APPLIED AT PURCHASE TIME — SupplierPurchase.exchangeRate — never today's
  // rate), summed directly from getWarehouseStockRowsForWarehouses' own per-product
  // stockValueCdf/stockValueUsd (lib/distribution.ts). No separate "Combined (≈USD)" figure
  // exists any more — these two fields ARE the two rows the General Report shows. Empty/zero when
  // no Central Branch is configured yet.
  centralStock: CurrencyAmount;
  // Live Declarer Stock value, both currencies, same historical-rate treatment as centralStock
  // above — summed from getAllDeclarerStockRows' own totalValueCdf/totalValueUsd (lib/declarers.ts).
  declarerStock: CurrencyAmount;
  // All-time approved Head Office/company expenses (getApprovedCompanyExpensesTotal,
  // lib/metrics.ts) — deliberately NOT branch Daily Report expenses, which are a different figure
  // already shown elsewhere (Finance page); this dashboard's "Expenses" card mirrors what the
  // Expenses module itself calls its own total.
  expenses: CurrencyAmount;
  // The company's current spendable cash (getAvailableCash(getOverallCashCollected()),
  // lib/metrics.ts) — the SAME figure the Finance page and Dashboard show, never re-derived.
  cash: CurrencyAmount;
  // 2026-09-22 "System-wide Transport integration" — money owed to transporters, signed the same
  // way suppliers is (negative = Faraj owes) — getTransportBalance, lib/transport.ts (itself
  // Opening Balance + every obligation's own outstanding, never re-derived here). NEVER scoped to
  // `range` — Transport has no historical-balance-as-of-a-past-date reconstruction, same
  // limitation this file's own header comment already documents for Central Stock/Declarer
  // Stock/Expenses/Cash.
  transport: CurrencyAmount;
  // 2026-10-01 "General Report accounting accuracy" — for each of the four balance rows, the signed
  // CDF amount inside that row's `.cdf` that has NO counterpart in its `.usd`: every entity's own
  // opening balance (it carries no rate) plus every transaction with no stored exchange rate,
  // summed from each canonical fold's own unconvertedCdf (never re-derived here). The USD-only
  // General Report states these amounts outright instead of silently leaving them out.
  unconvertedCdf: { suppliers: number; branches: number; customers: number; declarers: number };
};

// `branchIds` (optional) narrows the Branches card to a branch-restricted viewer's own assigned
// branches, same "undefined = all, array = only these" convention getBranchesWithGoodsBalances
// itself already uses everywhere else (Branch Accounts list page, dashboards, reports) — never a
// second access-filtering mechanism.
//
// `range` (optional, 2026-09-17 "General Report period selection") — when given, Suppliers/
// Customers/Declarers become their balance AS OF `range.to` (getSupplierBalancesAsOf/
// getCustomerBalancesAsOf/getDeclarerBalancesAsOf — the same "as of a past date" primitives Faraj
// AI's buildHistoricalBalance already uses, never a new formula), and Branches becomes the real
// PERIOD closing balance via getBranchesWithGoodsBalances' own `range` param. Central Stock,
// Declarer Stock, Expenses, and Cash are deliberately NEVER scoped to `range` — there is no
// historical reconstruction for stock or cash anywhere in this app (see docs), so those four stay
// the live, current-state figure regardless of what period is selected; callers must label them
// "as of today" whenever a period is active so this isn't mistaken for period-scoped data.
export async function getManagementSummary(branchIds?: string[], range?: { from: Date; to: Date }): Promise<ManagementSummary> {
  const [supplierBalances, branchBalances, customerBalances, declarerBalances, declarerStock, centralBranch, expenses, overallCash, transport] = await Promise.all([
    range ? getSupplierBalancesAsOf(range.to) : getSuppliersWithBalances(),
    getBranchesWithGoodsBalances(branchIds, range),
    range ? getCustomerBalancesAsOf(range.to) : getCustomersWithBalances(),
    range ? getDeclarerBalancesAsOf(range.to) : getDeclarersWithBalances(),
    getAllDeclarerStockRows(),
    getCentralBranch(),
    getApprovedCompanyExpensesTotal(),
    getOverallCashCollected(),
    getTransportBalance(),
  ]);
  const [centralStockRows, cash] = await Promise.all([
    centralBranch ? getWarehouseStockRowsForWarehouses([centralBranch.id]) : Promise.resolve(new Map()),
    getAvailableCash(overallCash),
  ]);

  const suppliers = sumBalances(supplierBalances);
  const branches = sumBalances(branchBalances);
  const customers = sumBalances(customerBalances);
  const declarers = sumBalances(declarerBalances);
  const sumUnconvertedCdf = (rows: { unconvertedCdf: number }[]) => rows.reduce((a, r) => a + r.unconvertedCdf, 0);

  // 2026-09-18 "Final Stock Currency Report Structure + Historical FX Valuation" — cdf/usd are
  // each a real, historically-correct total, summed directly from every product row's own
  // stockValueCdf/stockValueUsd (getWarehouseStockRowsForWarehouses, lib/distribution.ts — each
  // already computed using the applicable HISTORICAL purchase exchange rate, never today's rate;
  // see that function's own comments). No separate "Combined (≈USD)"/today's-rate figure exists
  // any more — these two sums ARE the two rows ("— FC"/"— USD") the General Report shows.
  let centralStockCdf = 0, centralStockUsd = 0;
  for (const rows of centralStockRows.values()) {
    for (const r of rows) { centralStockCdf += r.stockValueCdf; centralStockUsd += r.stockValueUsd; }
  }

  return {
    suppliers, branches, customers, declarers,
    centralStock: { cdf: centralStockCdf, usd: centralStockUsd },
    // declarerStock.cdf/usd — same treatment, already summed by getAllDeclarerStockRows itself
    // (lib/declarers.ts) from each row's own historically-correct stockValueCdf/stockValueUsd.
    declarerStock: { cdf: declarerStock.totalValueCdf, usd: declarerStock.totalValueUsd },
    expenses: { cdf: expenses.cdf, usd: expenses.usd },
    cash: { cdf: cash.cdf, usd: cash.usd },
    transport: { cdf: transport.cdf, usd: transport.usd },
    unconvertedCdf: { suppliers: sumUnconvertedCdf(supplierBalances), branches: sumUnconvertedCdf(branchBalances), customers: sumUnconvertedCdf(customerBalances), declarers: sumUnconvertedCdf(declarerBalances) },
  };
}

export type GeneralReportUsd = {
  suppliers: number; branches: number; customers: number; declarers: number;
  centralStock: number; declarerStock: number; expenses: number; cash: number; transport: number; variance: number;
  // 2026-10-01 accuracy audit — explicit handling of a MISSING current exchange rate. When no
  // ExchangeRate row exists, every "no historical basis → current rate" conversion (this function's
  // own Expenses/Cash/Transport conversion, and the Central/Declarer Stock fallback buckets inside
  // getWarehouseStockRowsForWarehouses/getDeclarerStockRows) yields nothing, so the USD figure
  // silently omits the whole CDF portion. `rateMissing` says so, and `unconvertedCdf` carries the
  // CDF amount each affected row left out — for the heading to state outright, never for a
  // substitute conversion (no rate is ever invented). All zero whenever a rate is configured.
  rateMissing: boolean;
  // Suppliers/Branches/Customers/Declarers: ManagementSummary.unconvertedCdf (no STORED rate on the
  // transaction or opening balance — independent of today's rate). The other five: the whole CDF
  // pool when no CURRENT rate is configured. The two groups never overlap, so nothing is counted twice.
  unconvertedCdf: { suppliers: number; branches: number; customers: number; declarers: number; centralStock: number; declarerStock: number; expenses: number; cash: number; transport: number };
};

// Faraj General Report — USD-only presentation (2026-09-19 "General Report — USD Only" fix).
// PURE COMPOSITION over an already-fetched ManagementSummary, same "nothing here recalculates a
// balance" rule as this file's own header comment — ManagementSummary itself is UNCHANGED (still
// the native CDF/USD split every other consumer, e.g. FinancialPositionPanel/dashboardOverview.ts,
// still needs), this function only builds the General Report's own presentation layer on top of
// it. Shared by generalTable (lib/reports.ts, Print/PDF/Excel/CSV) and the Reports page (on-screen
// ManagementDashboard) so the two can never disagree.
//
// Suppliers/Branches/Customers/Declarers/Central Stock/Declarer Stock need NO conversion at all —
// each `.usd` field is already a complete, historically-correct USD total (every CDF-denominated
// transaction inside it already converted via ITS OWN stored/applicable exchange rate — see
// ManagementSummary's own field comments above), used here completely as-is.
//
// Expenses/Cash are the two categories with no per-transaction historical rate concept anywhere in
// this app (CompanyExpense has no exchangeRate column at all; cash-on-hand is two independently-
// tracked physical pools, never one rate-converted from the other — see ManagementSummary.cash's
// own comment) — for these two ONLY, the CDF portion is converted into USD via
// getCurrentExchangeRate()/convertOneWay, the SAME canonical "no historical basis exists, fall
// back to the current company rate, never fabricate one" pair getWarehouseStockRowsForWarehouses
// (lib/distribution.ts) and getDeclarerStockRows (lib/declarers.ts) already use for their own
// no-historical-basis buckets — never a hardcoded rate, never today's rate substituted for a real
// historical one that exists elsewhere.
// The General Report's Expenses row, built from the SAME records the Expenses module manages (2026-10-29): every APPROVED
// CompanyExpense — Expense Settlement AND General Expense, both tabs of the sidebar Expenses page (owner decision 2026-10-29) (draft/submitted/rejected/cancelled never count — the status rule getApprovedCompanyExpensesTotal and the
// Expenses page KPIs use), dated inside the selected period when there is one (`range.to` exclusive, like every report range),
// and — for a branch-restricted caller — only the caller's branches (the getCompanyExpenses scope; a company-wide expense is
// then excluded, exactly as on the Expenses page). Each expense is converted on its OWN terms: USD as is; CDF at the rate stored
// on that expense when it has one (branch-scoped expenses snapshot it), otherwise at the current company rate (the documented
// no-historical-basis fallback); with neither, its CDF is reported as unconverted — never a guessed rate. One query, one pass over
// the rows (no join that could repeat an expense), so the total reconciles to the underlying records.
export async function getGeneralReportExpenses(scope: { range?: { from: Date; to: Date }; branchIds?: string[] }): Promise<{ usd: number; unconvertedCdf: number }> {
  const [rows, current] = await Promise.all([
    prisma.companyExpense.findMany({
      where: {
        status: "approved",
        ...(scope.range ? { date: { gte: scope.range.from, lt: scope.range.to } } : {}),
        ...(scope.branchIds ? { branchId: { in: scope.branchIds } } : {}),
      },
      select: { amount: true, currency: true, exchangeRate: true, affectsBranchBalance: true, balanceEffect: true },
    }),
    getCurrentExchangeRate(),
  ]);
  const currentRate = current && current.rate > 0 ? current.rate : null;
  let usd = 0, unconvertedCdf = 0;
  for (const e of rows) {
    // The REPORTS' direction (same as the Expenses page statement, lib/expensesReport.ts): a settlement subtracts; a general expense adds unless recorded as Decrease.
    const sign = e.affectsBranchBalance || e.balanceEffect === "decrease" ? -1 : 1;
    if (e.currency === "USD") { usd += sign * e.amount; continue; }
    const rate = e.exchangeRate && e.exchangeRate > 0 ? e.exchangeRate : currentRate;
    const converted = convertOneWay(e.amount, "CDF", rate);
    if (converted === null) unconvertedCdf += sign * e.amount; else usd += sign * converted;
  }
  return { usd, unconvertedCdf };
}

export async function getGeneralReportUsd(summary: ManagementSummary, scope?: { range?: { from: Date; to: Date }; branchIds?: string[] }): Promise<GeneralReportUsd> {
  const rate = await getCurrentExchangeRate();
  const toUsd = (amount: CurrencyAmount) => amount.usd + (convertOneWay(amount.cdf, "CDF", rate?.rate ?? null) ?? 0);
  const suppliers = summary.suppliers.usd;
  const branches = summary.branches.usd;
  const customers = summary.customers.usd;
  const declarers = summary.declarers.usd;
  const centralStock = summary.centralStock.usd;
  const declarerStock = summary.declarerStock.usd;
  // With a scope (every real caller) Expenses come straight from the approved expense records; without one, the live all-time
  // total from the summary, as before.
  const scopedExpenses = scope ? await getGeneralReportExpenses(scope) : null;
  const expenses = scopedExpenses ? scopedExpenses.usd : toUsd(summary.expenses);
  const cash = toUsd(summary.cash);
  // Transport has no per-transaction historical rate concept either (Transport.exchangeRate
  // doesn't exist — it's single-currency, see its own schema comment) — same current-rate
  // fallback as Expenses/Cash above, never a hardcoded or fabricated rate.
  const transport = toUsd(summary.transport);
  // With no current rate, a stock row's `.cdf` is exactly its CDF-native value (the USD→CDF side of
  // the fallback also converted nothing) and its `.usd` exactly its USD-native value — so `.cdf` IS
  // the amount the USD figure left out. Expenses/Cash/Transport's `.cdf` is their real CDF pool.
  const rateMissing = !rate || !(rate.rate > 0);
  const left = (amount: CurrencyAmount) => (rateMissing ? amount.cdf : 0);
  return {
    suppliers, branches, customers, declarers, centralStock, declarerStock, expenses, cash, transport,
    // Variance — a plain USD sum-check across every row above, never a new accounting rule (same
    // "dimensionally consistent to sum, never raw CDF added to USD" reasoning generalTable's own
    // pre-2026-09-19 comment already established).
    variance: suppliers + branches + customers + declarers + centralStock + declarerStock + expenses + cash + transport,
    rateMissing,
    unconvertedCdf: {
      suppliers: summary.unconvertedCdf.suppliers, branches: summary.unconvertedCdf.branches, customers: summary.unconvertedCdf.customers, declarers: summary.unconvertedCdf.declarers,
      centralStock: left(summary.centralStock), declarerStock: left(summary.declarerStock), expenses: scopedExpenses ? scopedExpenses.unconvertedCdf : left(summary.expenses), cash: left(summary.cash), transport: left(summary.transport),
    },
  };
}
