// Management Reports dashboard — 2026-09-15 Reports UI/UX redesign. PURE COMPOSITION over the
// app's existing canonical balance/value functions: every figure below is read from the exact
// same source every other page already trusts (Suppliers page, Branches page, Customers page,
// Inventory page, Finance page). Nothing here recalculates a balance, reinterprets a sign, or
// introduces a second formula — this file only sums/groups numbers that already exist, for one
// dashboard-level "at a glance" view. See each function's own home file for the real math.
import { getSuppliersWithBalances, getSupplierBalancesAsOf, getBranchesWithGoodsBalances, getApprovedCompanyExpensesTotal, getOverallCashCollected, getAvailableCash, sumBalances, getCashHistorical, type CashHistoricalBreakdown } from "./metrics";
import { getCustomersWithBalances, getCustomerBalancesAsOf } from "./customers";
import { getDeclarerStockByDeclarer, getDeclarersWithBalances, getDeclarerBalancesAsOf } from "./declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "./distribution";
import { centralTotal, centralLandedValue } from "./centralStockDisplay";
import { getCurrentExchangeRate } from "./currencySettlement";
import { type TransportHistoricalBreakdown } from "./transport";
import { getTransportPayablePosition, generalReportTransportUnconvertedCdf } from "./drivers";
import type { RateUsage } from "./rateResolution";
import { partyManagement, type FpAccount, type PartyManagement } from "./financialPosition";
import { getExpenseReportEndingBalances, getExpenseEndingBalanceBreakdown, type ExpenseHistoricalBreakdown } from "./expenses";
import { getConfiguredTimezone } from "./timezone";
import { fmtDateInput, todayInZone, roundCents } from "./format";
import { addDays } from "./metrics";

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
  // Live Declarer Stock value, both currencies — since 2026-11-17 (owner decision) the SAME authoritative valuation as Inventory → Declarer Stock and the Declarer Stock
  // Report: Σ over declarers of group.valueIn[currency] (FIFO layers, each other-currency amount at its OWN saved purchase / opening rate), counting only declarers whose
  // stock CAN be expressed in that currency. It replaces the earlier company-rate convention (getAllDeclarerStockRows' stockValueCdf/Usd), which no longer feeds any report.
  declarerStock: CurrencyAmount;
  // Declarers left out of declarerStock because part of their stock has no saved rate into that currency: their native CDF stock (so the report can NAME it as unconverted
  // instead of silently dropping it) and how many declarers each currency left out. Never converted at today's rate.
  declarerStockNotValued: { cdfNative: number; declarersUsd: number; declarersCdf: number };
  // Central products left out of a currency's total because no recorded historical rate backs their value in it (same rule as Inventory); `cdfNative` = the native CDF value of those left out of USD, named as unconverted.
  centralStockNotValued: { cdfNative: number; productsUsd: number; productsCdf: number };
  // Central products whose value includes a part valued at the active Finance → Exchange Rate (no saved rate) — included in centralStock above, flagged here (2026-11-17).
  centralStockFallback: { productsUsd: number; productsCdf: number };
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
  // Which accounts those unconverted CDF amounts belong to (name + signed CDF) — identifies the contributors to the General Report's estimated management view.
  unconvertedAccounts?: { suppliers: FpAccount[]; branches: FpAccount[]; customers: FpAccount[]; declarers: FpAccount[] };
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
    getDeclarerStockByDeclarer(),
    getCentralBranch(),
    getApprovedCompanyExpensesTotal(),
    getOverallCashCollected(),
    getTransportPayablePosition(),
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
  const namedUnconverted = (rows: { name: string; unconvertedCdf: number }[]): FpAccount[] => rows.filter((r) => r.unconvertedCdf !== 0).map((r) => ({ name: r.name, cdf: r.unconvertedCdf }));

  // 2026-09-18 "Final Stock Currency Report Structure + Historical FX Valuation" — cdf/usd are
  // each a real, historically-correct total, summed directly from every product row's own
  // stockValueCdf/stockValueUsd (getWarehouseStockRowsForWarehouses, lib/distribution.ts — each
  // already computed using the applicable HISTORICAL purchase exchange rate, never today's rate;
  // see that function's own comments). No separate "Combined (≈USD)"/today's-rate figure exists
  // any more — these two sums ARE the two rows ("— FC"/"— USD") the General Report shows.
  // 2026-11-17 (system-wide reconciliation): the SAME Central Stock rule as Inventory / the Central Stock Report / the Dashboard (centralTotal): a product with no recorded historical rate into a currency is
  // left out of that currency's total and counted — never summed at a today's-rate figure — and the CDF value of the products left out of USD is reported as unconverted, not dropped silently.
  const allCentralRows = [...centralStockRows.values()].flat();
  const ctUsd = centralTotal(allCentralRows, "USD"), ctCdf = centralTotal(allCentralRows, "CDF");
  const centralStockCdf = ctCdf.total, centralStockUsd = ctUsd.total;
  const centralNotValuedCdfNative = allCentralRows.filter((r) => r.available !== 0 && centralLandedValue(r, "USD") === null).reduce((a, r) => a + r.stockValueCdf, 0) + 0;

  return {
    suppliers, branches, customers, declarers,
    centralStock: { cdf: centralStockCdf, usd: centralStockUsd },
    centralStockNotValued: { cdfNative: centralNotValuedCdfNative, productsUsd: ctUsd.unvalued, productsCdf: ctCdf.unvalued },
    centralStockFallback: { productsUsd: ctUsd.fallback, productsCdf: ctCdf.fallback },
    // declarerStock.cdf/usd — the Inventory valuation (see the type's comment): complete declarers only, per currency.
    declarerStock: {
      cdf: declarerStock.filter((g) => g.valueIn.CDF.complete).reduce((a, g) => a + g.valueIn.CDF.total, 0) + 0,
      usd: declarerStock.filter((g) => g.valueIn.USD.complete).reduce((a, g) => a + g.valueIn.USD.total, 0) + 0,
    },
    declarerStockNotValued: {
      cdfNative: declarerStock.filter((g) => !g.valueIn.USD.complete).reduce((a, g) => a + (g.totalValueByCurrency.get("CDF") ?? 0), 0) + 0,
      declarersUsd: declarerStock.filter((g) => !g.valueIn.USD.complete).length, declarersCdf: declarerStock.filter((g) => !g.valueIn.CDF.complete).length,
    },
    expenses: { cdf: expenses.cdf, usd: expenses.usd },
    cash: { cdf: cash.cdf, usd: cash.usd },
    // Transport Payable (owner decision 2026-11-17): the General Report rule (sum of the drivers' balances) — the SAME position the Dashboard shows (lib/drivers.ts getTransportPayablePosition).
    transport: { cdf: transport.nativeCdf, usd: transport.nativeUsd },
    unconvertedAccounts: { suppliers: namedUnconverted(supplierBalances), branches: namedUnconverted(branchBalances), customers: namedUnconverted(customerBalances), declarers: namedUnconverted(declarerBalances) },
    unconvertedCdf: { suppliers: sumUnconvertedCdf(supplierBalances), branches: sumUnconvertedCdf(branchBalances), customers: sumUnconvertedCdf(customerBalances), declarers: sumUnconvertedCdf(declarerBalances) },
  };
}

export type GeneralReportUsd = {
  suppliers: number; branches: number; customers: number; declarers: number;
  centralStock: number; declarerStock: number; expenses: number; cash: number; transport: number; variance: number;
  // Expenses / Transport are valued at the rates stored on their own records (2026-11-04). What had no stored rate, record by record, so it can be audited.
  rateBasis: { financeRate: number | null; expenses: { fallback: ExpenseHistoricalBreakdown["fallback"]; usage: RateUsage }; transport: { fallback: TransportHistoricalBreakdown["fallback"]; usage: RateUsage }; cash: { fallback: CashHistoricalBreakdown["fallback"] } };
  historicalMissing: { expenses: ExpenseHistoricalBreakdown["missing"]; transport: TransportHistoricalBreakdown["missing"]; cash: CashHistoricalBreakdown["missing"] };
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
  // Management exposure of the four party rows (see lib/financialPosition.ts partyManagement): accounting USD (= the row above), unconverted CDF, ≈ estimated USD at the Finance rate, consolidated USD.
  management: { suppliers: PartyManagement; branches: PartyManagement; customers: PartyManagement; declarers: PartyManagement };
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
// The General Report's Expenses row (historical-rate rule, 2026-11-04): the Expense Report's final Ending Balance (getExpenseReportEndingBalances — the
// stored openings + every approved expense through the as-of day, signed by the Reports' rule) valued at each record's OWN stored exchange rate
// (getExpenseEndingBalanceBreakdown, lib/expenses.ts): USD as is + every CDF movement ÷ the CDF-per-USD rate stored on that expense. NEVER the current
// company rate. A CDF amount with no recorded rate (an opening balance, a General Expense entered without one) stays out of the USD figure, is reported
// in `unconvertedCdf` / `missing`, and is never guessed. With a period, the as-of day is the period's last day (`range.to` is exclusive); otherwise today.
// A branch-restricted caller gets the report's own branch-bounded figure.
export async function getGeneralReportExpenses(scope: { range?: { from: Date; to: Date }; branchIds?: string[] }): Promise<{ usd: number; unconvertedCdf: number; balance: { CDF: number; USD: number }; convertedCdf: number; missing: ExpenseHistoricalBreakdown["missing"]; fallback: ExpenseHistoricalBreakdown["fallback"]; rateUsage: RateUsage }> {
  const tz = await getConfiguredTimezone();
  const asOf = scope.range ? fmtDateInput(addDays(scope.range.to, -1)) : todayInZone(tz);
  const [balance, breakdown] = await Promise.all([getExpenseReportEndingBalances(asOf, scope.branchIds), getExpenseEndingBalanceBreakdown(asOf, scope.branchIds)]);
  return { usd: breakdown.usdEquivalent, unconvertedCdf: balance.CDF - breakdown.convertedCdf, balance, convertedCdf: breakdown.convertedCdf, missing: breakdown.missing, fallback: breakdown.fallback, rateUsage: breakdown.rateUsage };
}

export async function getGeneralReportUsd(summary: ManagementSummary, scope?: { range?: { from: Date; to: Date }; branchIds?: string[] }): Promise<GeneralReportUsd> {
  const rate = await getCurrentExchangeRate();
  // 2026-11-17 (owner decision): the party rows are the Dashboard Financial Position's rows — USD at the saved rates + CDF with no saved rate at the active Finance rate (lib/financialPosition.ts partyUsd);
  // only what has neither stays in unconvertedCdf below.
  // The party rows stay on the SAVED-RATE basis, i.e. each row equals its detailed report's Total USD; what has no saved rate is in unconvertedCdf below. The Dashboard's Financial Position (USD) is the
  // consolidated valuation that also values that CDF at the active Finance rate (lib/financialPosition.ts) — its difference from these rows is exactly its labelled fallback amount.
  const suppliers = summary.suppliers.usd, branches = summary.branches.usd, customers = summary.customers.usd, declarers = summary.declarers.usd;
  const centralStock = summary.centralStock.usd;
  const declarerStock = summary.declarerStock.usd;
  // Expenses: the Expense Report's final Ending Balances (getGeneralReportExpenses above), whether or not a scope is passed.
  const scopedExpenses = await getGeneralReportExpenses(scope ?? {});
  const expenses = scopedExpenses.usd;
  // Cash (2026-11-04, extended 2026-11-05): getCashHistorical, lib/metrics.ts — the same calculation as the Cash Report. Native USD + every CDF movement ÷ the rate stored on ITS OWN record;
  // a movement with no rate of its own at the labelled active Finance fallback (the Dashboard keeps showing the native CDF and USD balances separately). Only when NO rate exists at any level does
  // it stay the native USD balance, the CDF named as unconverted in the Cash Report — never a partial conversion, never today's rate over a stored one.
  const historicalCash = await getCashHistorical();
  const cash = historicalCash.generalReportUsd;
  // Transport has no per-transaction historical rate concept either (Transport.exchangeRate
  // doesn't exist — it's single-currency, see its own schema comment) — same current-rate
  // fallback as Expenses/Cash above, never a hardcoded or fabricated rate.
  // Transport (owner rule 2026-11-05): the SUM of every driver's final outstanding balance — the Drivers List's own figures (getDriversOutstandingHistorical, lib/drivers.ts).
  // Approved obligations with no driver and the company-wide Transport Opening Balance are NOT added; that function reports them separately. Each driver's CDF obligation is valued at the
  // rate saved on its source Declarer Dispatch (never the current company rate); a driver opening / Other payment at the labelled Finance fallback; CDF with no rate is reported in
  // `unconvertedCdf`, not converted.
  const transportPosition = await getTransportPayablePosition();
  const historicalTransport = transportPosition.historical;
  // Company perspective (owner rule 2026-11-05): −(the sum of the drivers' signed balances) — a driver credit is a positive amount, a driver Faraj owes is negative (see generalReportTransportUsd).
  const transport = transportPosition.usd;
  // Central / Declarer Stock: what the USD figure leaves out is the native CDF of what has no recorded historical rate (centralStockNotValued / declarerStockNotValued) — independent of today's rate.
  const rateMissing = !rate || !(rate.rate > 0);
  return {
    suppliers, branches, customers, declarers, centralStock, declarerStock, expenses, cash, transport,
    // Variance — a plain USD sum-check across every row above, never a new accounting rule (same
    // "dimensionally consistent to sum, never raw CDF added to USD" reasoning generalTable's own
    // pre-2026-09-19 comment already established).
    // Variance = the sum of the rows AS DISPLAYED (each to the cent), so the page, Print, PDF, Excel and CSV always add up exactly.
    variance: roundCents([suppliers, branches, customers, declarers, centralStock, declarerStock, expenses, cash, transport].reduce((a, v) => a + roundCents(v), 0)),
    rateMissing,
    management: (() => { const a = summary.unconvertedAccounts; const m = (usdV: number, unc: number, accts?: FpAccount[]) => partyManagement({ usd: usdV, unconvertedCdf: unc, accounts: accts }, rate?.rate ?? null);
      return { suppliers: m(summary.suppliers.usd, summary.unconvertedCdf.suppliers, a?.suppliers), branches: m(summary.branches.usd, summary.unconvertedCdf.branches, a?.branches), customers: m(summary.customers.usd, summary.unconvertedCdf.customers, a?.customers), declarers: m(summary.declarers.usd, summary.unconvertedCdf.declarers, a?.declarers) }; })(),
    historicalMissing: { expenses: scopedExpenses.missing, transport: historicalTransport.missing, cash: historicalCash.missing },
    // Which records were valued at the ACTIVE Finance rate because they carry no rate of their own (identified, never silent) and how much CDF each rate level valued.
    rateBasis: { financeRate: historicalTransport.financeRate, expenses: { fallback: scopedExpenses.fallback, usage: scopedExpenses.rateUsage }, transport: { fallback: historicalTransport.fallback, usage: historicalTransport.rateUsage }, cash: { fallback: historicalCash.fallback } },
    unconvertedCdf: {
      suppliers: summary.unconvertedCdf.suppliers, branches: summary.unconvertedCdf.branches, customers: summary.unconvertedCdf.customers, declarers: summary.unconvertedCdf.declarers,
      centralStock: summary.centralStockNotValued.cdfNative, declarerStock: summary.declarerStockNotValued.cdfNative, expenses: scopedExpenses.unconvertedCdf, cash: historicalCash.valuation === "full" ? 0 : historicalCash.balance.cdf + 0, transport: generalReportTransportUnconvertedCdf(historicalTransport) + 0,
    },
  };
}
