import "server-only";
import { cache } from "react";
import { prisma } from "./db";
import {
  getSuppliersWithBalances, getBranchesWithGoodsBalances, getApprovedCompanyExpensesTotal,
  getOverallCashCollected, getAvailableCash, sumBalances,
} from "./metrics";
import { getCustomersWithBalances } from "./customers";
import { getAllDeclarerStockRows, getDeclarerStockByDeclarer, getDeclarersWithBalances } from "./declarers";
import {
  getCentralBranch, getWarehouseStockRowsForWarehouses,
  getBranchStockRowsForBranches, getProductStockLevels,
  type WarehouseStockRow, type BranchStockRow,
} from "./distribution";
import type { CurrencyAmount } from "./managementSummary";
import { getTransportBalance } from "./transport";

// Dashboard "Business Command Center" redesign (2026-09-16) — a superset of
// lib/managementSummary.ts's getManagementSummary: PURE COMPOSITION over the exact same canonical
// balance/value functions every report/module already trusts (see that file's own header comment
// for the same guarantee). This file only adds what getManagementSummary doesn't expose —
// per-category ENTITY COUNTS, Branch Stock (a figure the General Report never needed), and
// Low/Deficit stock counts — never a second formula for any figure getManagementSummary already
// computes. Every dashboard panel built on this object must therefore always agree, figure for
// figure, with the corresponding Reports Center report — that's the whole point of reading the
// same source rather than inventing a dashboard-only one.
export type DashboardOverview = {
  suppliers: CurrencyAmount & { count: number };
  branches: CurrencyAmount & { count: number };
  customers: CurrencyAmount & { count: number };
  declarers: CurrencyAmount & { count: number };
  cash: CurrencyAmount;
  expenses: CurrencyAmount;
  // 2026-09-22 "System-wide Transport integration" — money owed to transporters, signed like
  // Suppliers (negative = Faraj owes) — getTransportBalance, lib/transport.ts (Opening Balance +
  // every obligation's own outstanding). `count` = obligations not yet fully paid.
  transport: CurrencyAmount & { count: number };
  centralStock: CurrencyAmount & { units: number };
  declarerStock: CurrencyAmount & { units: number };
  branchStock: CurrencyAmount & { units: number };
  totalStockValue: CurrencyAmount;
  lowStockCount: number;
  deficitStockCount: number;
};

function currencyMapToAmount(map: Map<string, number>): CurrencyAmount {
  return { cdf: map.get("CDF") ?? 0, usd: map.get("USD") ?? 0 };
}

function addAmounts(a: CurrencyAmount, b: CurrencyAmount): CurrencyAmount {
  return { cdf: a.cdf + b.cdf, usd: a.usd + b.usd };
}

// `branchIds` (optional) — same "undefined = all, array = only these" convention every other
// branch-scoped canonical function already uses (see getManagementSummary's own identical param).
// cache()-wrapped (React's per-request memoization, same convention as getAllTimeBranchPerformance
// elsewhere in this app) so the Dashboard's several independent Suspense-streamed sections
// (Financial Position, Inventory Position, the KPI row) can each safely call this without
// re-running the underlying queries more than once per request, as long as they pass the same
// `branchIds` argument.
export const getDashboardOverview = cache(async (branchIds?: string[]): Promise<DashboardOverview> => {
  const [supplierBalances, branchBalances, customerBalances, declarerBalances, declarerStockAll, declarerStockByDeclarer, centralBranch, expenses, overallCash, productStockLevels, transport] = await Promise.all([
    getSuppliersWithBalances(),
    getBranchesWithGoodsBalances(branchIds),
    getCustomersWithBalances(),
    getDeclarersWithBalances(),
    getAllDeclarerStockRows(),
    getDeclarerStockByDeclarer(),
    getCentralBranch(),
    getApprovedCompanyExpensesTotal(),
    getOverallCashCollected(),
    getProductStockLevels(),
    getTransportBalance(),
  ]);

  // Branch Stock — same set of branches getBranchesWithGoodsBalances just returned (never a
  // second branch-list query), summed exactly like Central Stock's own per-row costCurrency
  // grouping (see getWarehouseStockRowsForWarehouses' own comment — never blended into one
  // currency).
  const branchIdsForStock = branchBalances.map((b) => b.id);
  const [centralStockRows, cash, branchStockRowsByBranch] = await Promise.all([
    centralBranch ? getWarehouseStockRowsForWarehouses([centralBranch.id]) : Promise.resolve(new Map<string, WarehouseStockRow[]>()),
    getAvailableCash(overallCash),
    branchIdsForStock.length > 0 ? getBranchStockRowsForBranches(branchIdsForStock) : Promise.resolve(new Map<string, BranchStockRow[]>()),
  ]);

  const suppliers = sumBalances(supplierBalances);
  const branches = sumBalances(branchBalances);
  const customers = sumBalances(customerBalances);
  const declarers = sumBalances(declarerBalances);

  // Units summed from the SAME centralStockRows used for the value below (2026-09-16 "Real Data
  // Integrity" fix) — this used to call getWarehouseStockTotal() instead, which sums EVERY
  // Branch.type==="warehouse" row via getWarehouseBranches(), not just the one canonical Central
  // Branch getCentralBranch() resolves. The Inventory page deliberately scopes to getCentralBranch()
  // alone (see its own 2026-09-12 "fix inventory central stock UI" comment — a second, unused
  // legacy warehouse-type branch used to leak into a confusing selector there), so the two could
  // silently disagree the moment that legacy branch carries any stock. Reusing centralStockRows
  // here guarantees this units figure can never drift from either the Inventory page's own table
  // or this same panel's own currency value, since all three now read the identical rows.
  const centralStockByCurrency = new Map<string, number>();
  let centralUnits = 0;
  for (const rows of centralStockRows.values()) {
    for (const r of rows) {
      centralStockByCurrency.set(r.costCurrency, (centralStockByCurrency.get(r.costCurrency) ?? 0) + r.stockValue);
      centralUnits += r.available;
    }
  }
  const centralStock = { ...currencyMapToAmount(centralStockByCurrency), units: centralUnits };

  const declarerStock = { ...currencyMapToAmount(declarerStockAll.totalValueByCurrency), units: declarerStockAll.totalQuantity };

  const branchStockByCurrency = new Map<string, number>();
  let branchUnits = 0;
  for (const rows of branchStockRowsByBranch.values()) {
    for (const r of rows) { branchStockByCurrency.set(r.costCurrency, (branchStockByCurrency.get(r.costCurrency) ?? 0) + r.stockValue); branchUnits += r.quantity; }
  }
  const branchStock = { ...currencyMapToAmount(branchStockByCurrency), units: branchUnits };

  // Deficit Stock — count of per-declarer product rows flagged `deficit` (net quantity < 0),
  // exactly declarers.ts's own DeclarerStockGroup rows — never a merged/company-wide figure (see
  // getDeclarerStockByDeclarer's own "never merged" comment).
  const deficitStockCount = declarerStockByDeclarer.reduce((n, g) => n + g.rows.filter((r) => r.deficit).length, 0);
  const lowStockCount = productStockLevels.filter((p) => p.status === "Low Stock").length;

  return {
    suppliers: { ...suppliers, count: supplierBalances.filter((s) => s.balanceCdf !== 0 || s.balanceUsd !== 0).length },
    branches: { ...branches, count: branchBalances.filter((b) => b.balanceCdf !== 0 || b.balanceUsd !== 0).length },
    customers: { ...customers, count: customerBalances.filter((c) => c.balanceCdf !== 0 || c.balanceUsd !== 0).length },
    declarers: { ...declarers, count: declarerBalances.filter((d) => d.balanceCdf !== 0 || d.balanceUsd !== 0).length },
    cash: { cdf: cash.cdf, usd: cash.usd },
    expenses: { cdf: expenses.cdf, usd: expenses.usd },
    transport: { cdf: transport.cdf, usd: transport.usd, count: transport.count },
    centralStock, declarerStock, branchStock,
    totalStockValue: addAmounts(addAmounts(centralStock, declarerStock), branchStock),
    lowStockCount, deficitStockCount,
  };
});

export type RecentActivityRow = {
  id: string; actorName: string; action: string; entity: string; detail: string;
  branchName: string | null; createdAt: Date;
};

// The 9 business event types the Dashboard's Recent Activity feed covers (§11) — confirmed every
// one already writes an AuditLog row today via audit()/auditChange() (app/actions.ts), so this is
// a narrower READ over data every mutation already produces, never new tracking. CustomerSale is
// included alongside CustomerPayment since a Sale is as much a "what happened recently" event as
// a Purchase is for Suppliers.
const ACTIVITY_ENTITIES = [
  "BranchPayment", "SupplierPayment", "CustomerPayment", "DeclarerPayment",
  // Give Cash (Faraj -> Branch) and Receive Cash (Supplier -> Faraj) — their own audit entities, so
  // the feed never shows either as a payment of the opposite kind.
  "BranchCashGiven", "SupplierReceiveCash",
  "SupplierPurchase", "CustomerSale", "DeclarerDispatch", "BranchGoodsDispatch",
  "DailyReport", "CompanyExpense",
];

export async function getRecentActivityFeed(limit = 8): Promise<RecentActivityRow[]> {
  const rows = await prisma.auditLog.findMany({
    where: { entity: { in: ACTIVITY_ENTITIES } },
    orderBy: { createdAt: "desc" }, take: limit,
    include: { user: true },
  });
  return rows.map((r) => ({
    id: r.id, actorName: r.user?.name ?? "System", action: r.action, entity: r.entity,
    detail: r.detail, branchName: r.branchName, createdAt: r.createdAt,
  }));
}
