// Management Reports dashboard — 2026-09-15 Reports UI/UX redesign. PURE COMPOSITION over the
// app's existing canonical balance/value functions: every figure below is read from the exact
// same source every other page already trusts (Suppliers page, Branches page, Customers page,
// Inventory page, Finance page). Nothing here recalculates a balance, reinterprets a sign, or
// introduces a second formula — this file only sums/groups numbers that already exist, for one
// dashboard-level "at a glance" view. See each function's own home file for the real math.
import { getSuppliersWithBalances, getSupplierBalancesAsOf, getBranchesWithGoodsBalances, getApprovedCompanyExpensesTotal, getOverallCashCollected, getAvailableCash } from "./metrics";
import { getCustomersWithBalances, getCustomerBalancesAsOf } from "./customers";
import { getAllDeclarerStockRows, getDeclarersWithBalances, getDeclarerBalancesAsOf } from "./declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "./distribution";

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
  // Live Central Stock value, grouped by the currency each product's cost is actually recorded
  // in (never blended into one number — see getWarehouseStockRowsForWarehouses's own
  // costCurrency field). Empty/zero when no Central Branch is configured yet.
  centralStock: CurrencyAmount;
  // Live Declarer Stock value, grouped by currency (getAllDeclarerStockRows, lib/declarers.ts).
  declarerStock: CurrencyAmount;
  // All-time approved Head Office/company expenses (getApprovedCompanyExpensesTotal,
  // lib/metrics.ts) — deliberately NOT branch Daily Report expenses, which are a different figure
  // already shown elsewhere (Finance page); this dashboard's "Expenses" card mirrors what the
  // Expenses module itself calls its own total.
  expenses: CurrencyAmount;
  // The company's current spendable cash (getAvailableCash(getOverallCashCollected()),
  // lib/metrics.ts) — the SAME figure the Finance page and Dashboard show, never re-derived.
  cash: CurrencyAmount;
};

function currencyMapToAmount(map: Map<string, number>): CurrencyAmount {
  return { cdf: map.get("CDF") ?? 0, usd: map.get("USD") ?? 0 };
}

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
  const [supplierBalances, branchBalances, customerBalances, declarerBalances, declarerStock, centralBranch, expenses, overallCash] = await Promise.all([
    range ? getSupplierBalancesAsOf(range.to) : getSuppliersWithBalances(),
    getBranchesWithGoodsBalances(branchIds, range),
    range ? getCustomerBalancesAsOf(range.to) : getCustomersWithBalances(),
    range ? getDeclarerBalancesAsOf(range.to) : getDeclarersWithBalances(),
    getAllDeclarerStockRows(),
    getCentralBranch(),
    getApprovedCompanyExpensesTotal(),
    getOverallCashCollected(),
  ]);
  const [centralStockRows, cash] = await Promise.all([
    centralBranch ? getWarehouseStockRowsForWarehouses([centralBranch.id]) : Promise.resolve(new Map()),
    getAvailableCash(overallCash),
  ]);

  const suppliers = supplierBalances.reduce((a, s) => ({ cdf: a.cdf + s.balanceCdf, usd: a.usd + s.balanceUsd }), { cdf: 0, usd: 0 });
  const branches = branchBalances.reduce((a, b) => ({ cdf: a.cdf + b.balanceCdf, usd: a.usd + b.balanceUsd }), { cdf: 0, usd: 0 });
  const customers = customerBalances.reduce((a, c) => ({ cdf: a.cdf + c.balanceCdf, usd: a.usd + c.balanceUsd }), { cdf: 0, usd: 0 });
  const declarers = declarerBalances.reduce((a, d) => ({ cdf: a.cdf + d.balanceCdf, usd: a.usd + d.balanceUsd }), { cdf: 0, usd: 0 });

  const centralStockByCurrency = new Map<string, number>();
  for (const rows of centralStockRows.values()) {
    for (const r of rows) centralStockByCurrency.set(r.costCurrency, (centralStockByCurrency.get(r.costCurrency) ?? 0) + r.stockValue);
  }

  return {
    suppliers, branches, customers, declarers,
    centralStock: currencyMapToAmount(centralStockByCurrency),
    declarerStock: currencyMapToAmount(declarerStock.totalValueByCurrency),
    expenses: { cdf: expenses.cdf, usd: expenses.usd },
    cash: { cdf: cash.cdf, usd: cash.usd },
  };
}
