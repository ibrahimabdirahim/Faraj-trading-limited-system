import "server-only";
// Faraj AI — Layer 1 (business data aggregation) + Layer 2 (permission filtering), combined.
//
// This is the ONLY place that assembles what Faraj AI is allowed to see. Every section below
// reuses an existing canonical function from lib/metrics.ts, lib/expenses.ts, lib/distribution.ts,
// lib/tasks.ts, or app/actions.ts's getManagementSuggestions — nothing here re-derives a
// financial figure (cash, balances, expenses, settlement totals) that already has a home
// elsewhere. If a figure needs to change, fix it at its source, not here.
//
// Permission filtering happens by construction, not by hiding fields after the fact: a section
// is only ever fetched (never just masked) when the caller's own hasPermission()/getBranchAccess()
// checks allow it — matching the exact masking convention the Dashboard already uses (see
// DashboardFilteredSection's financeMasked/expensesMasked/supplierMasked pattern). A section the
// caller can't see is `null` in the returned context, and null sections are never sent to the AI
// model at all (see lib/ai.ts) — there is no path for unauthorized data to reach the prompt.
import {
  resolveDateRange, previousPeriod, addDays, type DateRangePreset,
  getBranchComparison, getCashCollectedInRange, getAvailableCash, getOverallCashCollected,
  getSupplierPaymentSummary, getPaymentsMadeInRange, getGoodsSettlementsSummary,
  getLowStockProducts, getMissingReportsSummary, getActiveBranchCount, getActiveProductCount,
  getBranchOpeningPositionForMonthlyProfit, getBranchTotalPosition, getBranchesWithGoodsBalances,
  getSupplierBalancesAsOf,
} from "./metrics";
import { getCompanyExpenseBreakdown } from "./expenses";
import { getWarehouseStockTotal } from "./distribution";
import { getCustomersWithBalances, getCustomerPaymentsMadeInRange, getCustomerBalancesAsOf } from "./customers";
import { getDeclarersWithBalances, getDeclarerPaymentsMadeInRange, getDeclarerDispatchesMadeInRange, getDeclarerStockByDeclarer, getDeclarerBalancesAsOf } from "./declarers";
import { getMyTaskSummary, getTaskList } from "./tasks";
import { getGoalList } from "./goals";
import { isGoalOverdue } from "./goalTypes";
import { getBranchAccess, type BranchAccess } from "./branchAccess";
import { getConfiguredTimezone } from "./timezone";
import { hasPermission, ADMIN_TIER_ROLE_KEYS, type RoleKey } from "./permissions";
import { getManagementSuggestions, type ManagementSuggestion } from "@/app/actions";

// The section keys of BusinessContext that can be selectively fetched — kept here (rather than
// re-derived from `keyof BusinessContext`) since not every BusinessContext key is a fetchable
// section (periodLabel/from/to/scope/managementSuggestions always come along for free with any
// call). Reused by lib/aiIntent.ts's module-detection keyword map, so a new section added here
// should get a matching keyword entry there too.
export type SectionKey = "cash" | "branches" | "suppliers" | "customers" | "declarers" | "goodsSettlements" | "inventory" | "expenses" | "tasks" | "goals";

function deltaPct(value: number, previousValue: number): number {
  return previousValue ? ((value - previousValue) / previousValue) * 100 : (value > 0 ? 100 : 0);
}

export type BusinessContext = {
  periodLabel: string;
  from: string; to: string; // ISO — included so the AI can be explicit about the window it's describing
  scope: { allBranches: boolean; branchCount: number };
  cash: null | {
    collectedCdf: number; collectedUsd: number;
    collectedCdfDeltaPct: number; collectedUsdDeltaPct: number;
    availableCdf: number; availableUsd: number;
  };
  branches: null | {
    rows: {
      name: string; branchId: string; revenueCdf: number; revenueUsd: number; performanceScore: number; trendPct: number; reportsSubmitted: number; lastReportStatus: string;
      // Cash position (Monthly Branch Profit ledger — BranchOpeningBalance) and goods ledger
      // (Branch Accounts — BranchGoodsOpeningBalance/BranchGoodsDispatch/BranchPayment) — added
      // so a follow-up like "their opening balance and goods dispatched" always has real data to
      // answer from once "branches" is fetched at all. See `figuresNote` below for which of
      // these are period-scoped vs. a live snapshot.
      cashOpeningCdf: number; cashOpeningUsd: number; cashCurrentCdf: number; cashCurrentUsd: number;
      goodsOpeningCdf: number; goodsOpeningUsd: number; goodsDispatchedCdf: number; goodsDispatchedUsd: number;
      goodsPaidCdf: number; goodsPaidUsd: number; goodsOutstandingCdf: number; goodsOutstandingUsd: number;
      // Phase 2 (Data Quality) — was a real BranchGoodsOpeningBalance row ever recorded for this
      // branch, or is goodsOpeningCdf/Usd above just the ?? 0 fallback with nothing behind it?
      // Already available on the same already-fetched getBranchesWithGoodsBalances row (its own
      // openingEffectiveDate is null exactly when no row exists) — this only surfaces a field
      // that was being silently discarded, never a new query. Zero equivalent exists for the
      // CASH opening ledger (getBranchOpeningPositionForMonthlyProfit collapses "no row" and
      // "row is 0" to the same number before it ever reaches this file) — see lib/aiDataQuality.ts's
      // own comment on why that side stays a disclosed limitation for this phase.
      goodsOpeningRecordExists: boolean;
      // Already computed by getBranchComparison (never a new query) — a DIFFERENT, revenue-based
      // classification lens than bestName/worstName below (which is performanceScore-based). The
      // two can legitimately disagree for the same branch — see the hard rule in lib/ai.ts.
      badges: ("best" | "attention" | "improved")[];
    }[];
    bestName: string | null; worstName: string | null;
    zeroActivityBranchNames: string[];
    missingReportsCount: number; totalBranches: number;
    // Deliberately NOT named "scopeNote" — lib/ai.ts's contextToPromptJson already injects a
    // literal `scopeNote` key onto this section for permission-scope framing, then spreads
    // `...ctx.branches`; reusing that key here would silently delete that sentence.
    figuresNote: string;
  };
  suppliers: null | {
    totalSuppliers: number; paidCount: number; partialCount: number; unpaidCount: number;
    totalOutstandingCdf: number; totalOutstandingUsd: number;
    // SIGNED, never clamped or abs()'d — negative = Faraj owes the supplier (Namdai, the ordinary
    // state after a purchase), positive = the supplier owes Faraj (Anandai, a real overpayment/
    // credit) — see foldOpeningBalance's own confirmed sign-convention comment in lib/metrics.ts.
    topBalances: { name: string; balanceCdf: number; balanceUsd: number; status: string }[];
    paymentsThisPeriodCdf: number; paymentsThisPeriodUsd: number; paymentsThisPeriodCount: number;
  };
  // Customer — a buyer of Faraj's products/services, a COMPLETELY SEPARATE financial party from
  // Supplier/Branch/Declarer (see lib/customers.ts's own header comment). Company-wide, not
  // branch-scoped (Customer has no branchId — mirrors Suppliers' own company-wide shape, not
  // Branches' access-scoped one). Gated on "customers:view", same permission-matrix module the
  // real /customers page itself uses.
  customers: null | {
    totalCustomers: number;
    // SIGNED, never clamped or abs()'d for topBalances — NEGATIVE = the customer owes Faraj (a
    // receivable, the ordinary state after a sale), POSITIVE = the customer has a credit/
    // overpayment — the MIRROR IMAGE of the Supplier sign convention (there, negative = Faraj owes
    // the supplier). See foldCustomerBalance's own confirmed sign-convention comment in
    // lib/customers.ts. totalOutstandingCdf/Usd is the summed MAGNITUDE of only the negative
    // (owed-to-Faraj) balances, reported as a positive number — same convention
    // getSupplierPaymentSummary already uses for its own totalOutstandingCdf/Usd.
    totalOutstandingCdf: number; totalOutstandingUsd: number;
    topBalances: { name: string; customerId: string; balanceCdf: number; balanceUsd: number }[];
    paymentsThisPeriodCdf: number; paymentsThisPeriodUsd: number; paymentsThisPeriodCount: number;
  };
  // Declarer — a customs/import declaration agent, a SEPARATE financial party from Supplier/
  // Customer/Branch (see lib/declarers.ts's own header comment). TWO INDEPENDENT permission axes,
  // matching the real app exactly (createDeclarerPayment/approveDeclarerPayment use "suppliers";
  // createDeclarerDispatch uses "inventory" — see app/actions.ts): the financial fields below are
  // gated on "suppliers:view", the stock/dispatch fields on "inventory:view". Each sub-group is
  // `undefined` (never just 0) when its own permission is missing, same convention
  // inventory.totalProducts already uses — a caller authorized for one axis but not the other gets
  // exactly that half of this section, never a fabricated placeholder for the other half.
  declarers: null | {
    // SIGNED, never clamped or abs()'d for topBalances. Canonical formula: opening − fees + paid.
    // NEGATIVE = the Declarer owes Faraj (the ordinary state after a declaration fee accrues) —
    // the SAME DIRECTION as the Customer convention (negative = customer owes Faraj), the OPPOSITE
    // direction of the Supplier convention (there, negative = FARAJ owes the supplier). Never
    // confuse the three. See foldDeclarerBalance's own confirmed sign-convention comment
    // (lib/declarers.ts, "2026-09-14 accounting fix").
    totalDeclarers?: number;
    totalOutstandingCdf?: number; totalOutstandingUsd?: number;
    topBalances?: { name: string; declarerId: string; balanceCdf: number; balanceUsd: number }[];
    paymentsThisPeriodCdf?: number; paymentsThisPeriodUsd?: number; paymentsThisPeriodCount?: number;
    // Declarer Stock — a COMPLETELY SEPARATE concept from the financial balance above (physical
    // goods, not money owed). Per-declarer totals only (never the full per-product breakdown —
    // that stays on the real Inventory page) from getDeclarerStockByDeclarer, the exact same
    // canonical function the Inventory page's own Declarer Stock section uses.
    stockByDeclarer?: { declarerId: string; declarerName: string; totalQuantity: number; totalValueByCurrency: { currency: string; value: number }[] }[];
    // A plain count of approved DeclarerDispatches in this period — never a re-derivation of the
    // stock effect itself (that stays exclusively in getDeclarerStockMap/getDeclarerStockRows).
    dispatchesThisPeriodCount?: number;
  };
  goodsSettlements: null | { count: number; totalCdf: number; totalUsd: number; supplierNames: string[] };
  inventory: null | {
    warehouseStockTotal: number; lowStockCount: number; lowStockItems: { productName: string; branchName: string; severity: string }[];
    // Only populated when the caller ALSO has products:view (a deliberately stricter dual-gate
    // than inventory:view alone) — a product-catalog count, absent otherwise (undefined, not just
    // 0, so the model can tell "not authorized" apart from "authorized but genuinely zero").
    totalProducts?: number;
  };
  expenses: null | { totalCdf: number; totalUsd: number; deltaPctCdf: number; byCategory: { categoryName: string; cdf: number; usd: number }[] };
  tasks: null | {
    overdueCount: number; dueTodayCount: number; upcomingCount: number; completedCount: number; overdueHighPriorityTitles: string[];
    // rows lets the model reason over individual tasks (incl. goal linkage) the same way
    // goals.rows already lets it reason over individual goals — never company-wide for a
    // non-admin caller; scopeNote says which regime applies, embedded directly in the data (not
    // just prose), same precedent as companyWideCash/branches/goals.
    // id is this task's own record id — lets the model give a real per-task deep link
    // (/tasks-goals/tasks/{id}) instead of only ever linking to the generic list page.
    rows: { id: string; title: string; category: string; priority: string; status: string; dueDate: string | null; assignedToName: string | null; branchName: string | null; goalId: string | null; goalName: string | null; overdue: boolean; dueToday: boolean }[];
    scopeNote: string;
  };
  goals: null | {
    totalCount: number; atRiskCount: number; achievedCount: number; overdueCount: number;
    // currentValue/targetValue/currency/autoTracked let the model state a REAL number, not just a
    // percentage, while being explicit about whether that number is `autoTracked` (calculated
    // from live Faraj OS data — see lib/goals.ts's getLiveCashCollected/getDebtReductionProgress/
    // getBranchExpansionProgress) or manually reported — see the hard rule in lib/ai.ts that
    // forces this distinction into every answer that cites a goal's progress.
    // id is this goal's own record id — lets the model give a real per-goal deep link
    // (/tasks-goals/goals/{id}) instead of only ever linking to the generic list page.
    rows: { id: string; name: string; category: string; status: string; progressPct: number; targetDate: string; currentValue: number; targetValue: number; currency: string | null; autoTracked: boolean; overdue: boolean }[];
  };
  managementSuggestions: ManagementSuggestion[]; // reused verbatim from the Tasks & Goals module, never re-derived
  // Populated ONLY when app/aiActions.ts detected a balance question naming a wholly-past period
  // (see lib/aiIntent.ts's isBalanceQuestion) — a HISTORICAL point-in-time snapshot, distinct from
  // branches.rows[].goodsOutstanding/suppliers.topBalances above, which are always TODAY's live
  // running balance regardless of which period was requested (see branches.figuresNote). Reuses
  // the exact same canonical fold formulas (foldBranchGoodsBalance/foldOpeningBalance) via
  // getBranchesWithGoodsBalances' own `range` parameter and getSupplierBalancesAsOf — never a new
  // calculation, just the same formula bounded to transactions dated before `asOfExclusiveTo`.
  historicalBalance: null | {
    asOfLabel: string;
    branches: { name: string; branchId: string; balanceCdf: number; balanceUsd: number }[];
    suppliers: { name: string; balanceCdf: number; balanceUsd: number }[];
    // Customer/Declarer historical balances (2026-09-16 "Universal Date & Period Understanding")
    // — same "as of" snapshot shape as branches/suppliers above, gated on the SAME permission each
    // entity's live balance already uses (customers:view / suppliers:view respectively — see
    // buildHistoricalBalance's own comment).
    customers: { name: string; customerId: string; balanceCdf: number; balanceUsd: number }[];
    declarers: { name: string; declarerId: string; balanceCdf: number; balanceUsd: number }[];
  };
};

// One call, built entirely from what `userId` is actually authorized to see right now — never
// cached across users/periods (each caller's permission set and requested window differ).
//
// `sections`, when provided, is an ALLOW-list: a section only builds if it's both authorized
// AND in this set — permission gating stays the single source of truth, this is purely an
// additional filter, never a bypass. Omitted (the default — every caller before this feature
// existed), every authorized section builds, exactly as before this parameter was added.
// `asOfDate`, when given, is an EXCLUSIVE upper bound (matching resolveDateRange's own `to`
// convention) for a HISTORICAL balance snapshot — see BusinessContext.historicalBalance above.
// Callers pass it only when app/aiActions.ts has already decided this turn is asking for a
// balance as of a wholly-past period; every other caller (the overwhelming majority) omits it and
// gets exactly today's pre-existing behavior, historicalBalance always null.
export async function getBusinessContext(userId: string, roleKey: string | null | undefined, preset: DateRangePreset, customFrom?: string, customTo?: string, sections?: SectionKey[], asOfDate?: { exclusiveTo: Date; label: string }): Promise<BusinessContext> {
  const { from, to, label } = resolveDateRange(preset, await getConfiguredTimezone(), customFrom, customTo);
  const prev = previousPeriod(from, to);
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey);
  const wants = (key: SectionKey) => !sections || sections.includes(key);

  const [canViewFinance, canViewSuppliers, canViewCustomers, canViewExpenses, canViewInventory, canViewProducts, canViewTasks, canViewGoals, access] = await Promise.all([
    hasPermission(userId, "finance", "view"),
    hasPermission(userId, "suppliers", "view"),
    hasPermission(userId, "customers", "view"),
    hasPermission(userId, "expense-management", "view"),
    hasPermission(userId, "inventory", "view"),
    hasPermission(userId, "products", "view"),
    hasPermission(userId, "tasks", "view"),
    hasPermission(userId, "goals", "view"),
    getBranchAccess(userId, roleKey),
  ]);
  // Declarer financial actions are gated on "suppliers" everywhere else in this app
  // (createDeclarerPayment/approveDeclarerPayment); Declarer Stock/Dispatch on "inventory"
  // (createDeclarerDispatch) — reusing canViewSuppliers/canViewInventory already fetched above,
  // never a third, separate "declarers" permission concept that doesn't exist in the real app.

  // Company-wide cash (getCashCollectedInRange has no branch filter — it's the same unrestricted
  // total the Dashboard KPI shows everyone) is gated on `access.allBranches` in ADDITION to
  // finance:view — found live: a branch-restricted user asking "how much did MY branch collect"
  // was answered with this figure mislabeled as their own branch's number. The real Finance page
  // (app/(app)/finance/page.tsx) branch-scopes its own "cash today" KPI via branchWhere(access)
  // for exactly this reason; Faraj AI now follows that stricter, branch-aware precedent rather
  // than the Dashboard's looser one, since a restricted user asking about "their" cash should
  // never receive a company-wide figure passed off as branch-specific. A restricted user's own
  // branch figure is still fully available via the `branches` section below (already filtered to
  // access.branchIds) — only the company-wide aggregate is withheld from them here.
  const cash = canViewFinance && access.allBranches && wants("cash") ? await buildCash(from, to, prev) : null;
  const branches = canViewFinance && wants("branches") ? await buildBranches(from, to, access) : null;
  const suppliers = canViewSuppliers && wants("suppliers") ? await buildSuppliers(from, to) : null;
  const customers = canViewCustomers && wants("customers") ? await buildCustomers(from, to) : null;
  const declarers = (canViewSuppliers || canViewInventory) && wants("declarers")
    ? await buildDeclarers(from, to, canViewSuppliers, canViewInventory)
    : null;
  const goodsSettlements = canViewSuppliers && wants("goodsSettlements") ? await getGoodsSettlementsSummary(from, to) : null;
  const inventory = canViewInventory && wants("inventory") ? await buildInventory(canViewProducts) : null;
  const expenses = canViewExpenses && wants("expenses") ? await buildExpenses(from, to, prev) : null;
  const tasks = canViewTasks && wants("tasks") ? await buildTasks(userId, isAdminTier, access) : null;
  const goals = canViewGoals && wants("goals") ? await buildGoals(access) : null;
  // Read-only signals already built for the Tasks & Goals module — reused, not re-derived. Gated
  // on "tasks:view" (the same permission getManagementSuggestions itself requires) so this never
  // throws for a user who lacks it. getManagementSuggestions(access) now does its OWN
  // branch-scoping internally (every item, not just branch-low-collection — see its own comment
  // in app/actions.ts), so no separate post-hoc filter is needed here anymore. Only pulled in on
  // a full (unscoped) fetch — a narrowly-scoped module question (e.g. a pure finance question)
  // has no business reason to also carry cross-module attention signals.
  const managementSuggestions = canViewTasks && !sections ? await getManagementSuggestions(access) : [];

  const historicalBalance = asOfDate ? await buildHistoricalBalance(asOfDate, canViewFinance, canViewSuppliers, canViewCustomers, access) : null;

  return {
    periodLabel: label, from: from.toISOString(), to: to.toISOString(),
    scope: { allBranches: access.allBranches, branchCount: access.allBranches ? await getActiveBranchCount() : access.branchIds.length },
    cash, branches, suppliers, customers, declarers, goodsSettlements, inventory, expenses, tasks, goals, managementSuggestions,
    historicalBalance,
  };
}

async function buildHistoricalBalance(asOfDate: { exclusiveTo: Date; label: string }, canViewFinance: boolean, canViewSuppliers: boolean, canViewCustomers: boolean, access: BranchAccess): Promise<NonNullable<BusinessContext["historicalBalance"]>> {
  const branchIds = access.allBranches ? undefined : access.branchIds;
  const [branchRows, supplierRows, customerRows, declarerRows] = await Promise.all([
    canViewFinance ? getBranchesWithGoodsBalances(branchIds, { from: asOfDate.exclusiveTo, to: asOfDate.exclusiveTo }) : Promise.resolve([]),
    canViewSuppliers ? getSupplierBalancesAsOf(asOfDate.exclusiveTo) : Promise.resolve([]),
    canViewCustomers ? getCustomerBalancesAsOf(asOfDate.exclusiveTo) : Promise.resolve([]),
    // Declarer financial history is gated on "suppliers:view", same as its live balance (see
    // BusinessContext.declarers's own comment) — never a separate permission concept.
    canViewSuppliers ? getDeclarerBalancesAsOf(asOfDate.exclusiveTo) : Promise.resolve([]),
  ]);
  return {
    asOfLabel: asOfDate.label,
    branches: branchRows.map((b) => ({ name: b.name, branchId: b.id, balanceCdf: b.balanceCdf, balanceUsd: b.balanceUsd })),
    suppliers: supplierRows.map((s) => ({ name: s.name, balanceCdf: s.balanceCdf, balanceUsd: s.balanceUsd })),
    customers: customerRows.map((c) => ({ name: c.name, customerId: c.id, balanceCdf: c.balanceCdf, balanceUsd: c.balanceUsd })),
    declarers: declarerRows.map((d) => ({ name: d.name, declarerId: d.id, balanceCdf: d.balanceCdf, balanceUsd: d.balanceUsd })),
  };
}

async function buildCash(from: Date, to: Date, prev: { from: Date; to: Date }): Promise<NonNullable<BusinessContext["cash"]>> {
  const [current, previous, overall] = await Promise.all([
    getCashCollectedInRange(from, to),
    getCashCollectedInRange(prev.from, prev.to),
    getOverallCashCollected(),
  ]);
  const available = await getAvailableCash(overall);
  return {
    collectedCdf: current.cashCdf, collectedUsd: current.cashUsd,
    collectedCdfDeltaPct: deltaPct(current.cashCdf, previous.cashCdf), collectedUsdDeltaPct: deltaPct(current.cashUsd, previous.cashUsd),
    availableCdf: available.cdf, availableUsd: available.usd,
  };
}

async function buildBranches(from: Date, to: Date, access: BranchAccess): Promise<NonNullable<BusinessContext["branches"]>> {
  const branchIds = access.allBranches ? undefined : access.branchIds;
  const [rows, missing, totalBranches, goodsBalances] = await Promise.all([
    getBranchComparison(from, to, branchIds),
    getMissingReportsSummary(from, to),
    getActiveBranchCount(),
    getBranchesWithGoodsBalances(branchIds), // already access-scoped via its own branchIds param
  ]);

  // getBranchTotalPosition/getBranchOpeningPositionForMonthlyProfit want a calendar month, not a
  // date range — derived from the LAST INCLUDED day, since resolveDateRange's `to` is always an
  // EXCLUSIVE upper bound (e.g. "today" returns `to: addDays(today, 1)`); using `to` directly
  // would silently roll into the wrong month whenever that exclusive boundary crosses a month
  // line (e.g. "yesterday" on the 1st of a month).
  // `lastDay` is UTC-midnight-anchored (addDays on a resolveDateRange business date) — UTC
  // getters, never local ones, which would re-interpret it through the server's own ambient
  // timezone and can shift the resolved month/year by one (2026-09-17 "Master Date Architecture"
  // audit).
  const lastDay = addDays(to, -1);
  const month = lastDay.getUTCMonth() + 1;
  const year = lastDay.getUTCFullYear();
  const cashPositions = await Promise.all(
    rows.map((r) => Promise.all([
      getBranchOpeningPositionForMonthlyProfit(r.id, month, year),
      getBranchTotalPosition(r.id, month, year),
    ])),
  );

  const goodsByBranch = new Map(goodsBalances.map((g) => [g.id, g]));

  const reporting = rows.filter((r) => r.lastReportStatus === "approved");
  const best = reporting.length ? [...reporting].sort((a, b) => b.performanceScore - a.performanceScore)[0] : null;
  const worst = reporting.length > 1 ? [...reporting].sort((a, b) => a.performanceScore - b.performanceScore)[0] : null;
  return {
    rows: rows.map((r, i) => {
      const goods = goodsByBranch.get(r.id);
      const [cashOpening, cashCurrent] = cashPositions[i];
      return {
        name: r.name, branchId: r.id, revenueCdf: r.revenueCdf, revenueUsd: r.revenueUsd,
        performanceScore: r.performanceScore, trendPct: r.trendPct, reportsSubmitted: r.reportsSubmitted, lastReportStatus: r.lastReportStatus,
        cashOpeningCdf: cashOpening.cdf, cashOpeningUsd: cashOpening.usd,
        cashCurrentCdf: cashCurrent.cdf, cashCurrentUsd: cashCurrent.usd,
        goodsOpeningCdf: goods?.openingCdf ?? 0, goodsOpeningUsd: goods?.openingUsd ?? 0,
        goodsDispatchedCdf: goods?.dispatchedCdf ?? 0, goodsDispatchedUsd: goods?.dispatchedUsd ?? 0,
        goodsPaidCdf: goods?.paidCdf ?? 0, goodsPaidUsd: goods?.paidUsd ?? 0,
        goodsOutstandingCdf: goods?.balanceCdf ?? 0, goodsOutstandingUsd: goods?.balanceUsd ?? 0,
        goodsOpeningRecordExists: goods?.openingEffectiveDate != null,
        badges: r.badges,
      };
    }),
    bestName: best?.name ?? null, worstName: worst?.name ?? null,
    zeroActivityBranchNames: rows.filter((r) => r.revenueCdf === 0 && r.revenueUsd === 0).map((r) => r.name),
    missingReportsCount: missing.missingCount, totalBranches,
    figuresNote: "cashOpening/cashCurrent are the branch's cash position for the calendar month containing the period's last day; goods figures (opening/dispatched/paid/outstanding) are a live running balance, not filtered to the requested period.",
  };
}

async function buildSuppliers(from: Date, to: Date): Promise<NonNullable<BusinessContext["suppliers"]>> {
  const [summary, payments] = await Promise.all([
    getSupplierPaymentSummary(),
    getPaymentsMadeInRange(from, to),
  ]);
  // topOutstanding is sorted ascending (2026-09-07 — see getSupplierPaymentSummary's own comment),
  // so it naturally surfaces the supplier Faraj owes the MOST first (most negative balance) — a
  // large positive (heavy supplier credit) sorts last, not reordered here; the signed values are
  // passed through as-is.
  return {
    totalSuppliers: summary.totalSuppliers, paidCount: summary.paidCount, partialCount: summary.partialCount, unpaidCount: summary.unpaidCount,
    totalOutstandingCdf: summary.totalOutstandingCdf, totalOutstandingUsd: summary.totalOutstandingUsd,
    topBalances: summary.topOutstanding.map((r) => ({ name: r.name, balanceCdf: r.balanceCdf, balanceUsd: r.balanceUsd, status: r.status })),
    paymentsThisPeriodCdf: payments.cdf, paymentsThisPeriodUsd: payments.usd, paymentsThisPeriodCount: payments.count,
  };
}

// Pure aggregation over an already-fetched balance list — split out from buildCustomers below
// (which only adds the Prisma fetch) so this specific logic can be unit-tested with deterministic
// fixtures, no database required. Mirrors getSupplierPaymentSummary's own totalOutstanding/
// topOutstanding aggregation (lib/metrics.ts) exactly, applied to Customer's MIRROR-IMAGE sign
// convention (negative = customer owes Faraj, vs. Supplier's negative = Faraj owes supplier) —
// never a new formula, `balanceCdf`/`balanceUsd` here are always whatever foldCustomerBalance
// already computed upstream (lib/customers.ts).
export function summarizeCustomerBalances(
  all: { id: string; name: string; balanceCdf: number; balanceUsd: number }[],
  paymentsInRange: { cdf: number; usd: number; count: number },
): NonNullable<BusinessContext["customers"]> {
  let totalOutstandingCdf = 0, totalOutstandingUsd = 0;
  for (const c of all) {
    if (c.balanceCdf < 0) totalOutstandingCdf += -c.balanceCdf;
    if (c.balanceUsd < 0) totalOutstandingUsd += -c.balanceUsd;
  }
  // Ascending sort by balance — same convention as getSupplierPaymentSummary's own topOutstanding
  // (lib/metrics.ts): the customer owing Faraj the MOST (most negative balance) surfaces first.
  const topBalances = [...all]
    .sort((a, b) => (a.balanceCdf - b.balanceCdf) || (a.balanceUsd - b.balanceUsd))
    .slice(0, 5)
    .map((c) => ({ name: c.name, customerId: c.id, balanceCdf: c.balanceCdf, balanceUsd: c.balanceUsd }));
  return {
    totalCustomers: all.length,
    totalOutstandingCdf, totalOutstandingUsd,
    topBalances,
    paymentsThisPeriodCdf: paymentsInRange.cdf, paymentsThisPeriodUsd: paymentsInRange.usd, paymentsThisPeriodCount: paymentsInRange.count,
  };
}

// Mirrors buildSuppliers' exact shape/pattern — never a new calculation. getCustomersWithBalances
// (lib/customers.ts) already computes each customer's balance via the ONE canonical
// foldCustomerBalance formula; this only fetches it and hands it to the pure summarizer above.
async function buildCustomers(from: Date, to: Date): Promise<NonNullable<BusinessContext["customers"]>> {
  const [all, paymentsInRange] = await Promise.all([
    getCustomersWithBalances(),
    getCustomerPaymentsMadeInRange(from, to),
  ]);
  return summarizeCustomerBalances(all, paymentsInRange);
}

// Pure aggregation over an already-fetched balance list — same split-out-for-testability pattern
// as summarizeCustomerBalances above, applied to Declarer's OWN sign direction (negative = the
// Declarer owes Faraj — same direction as Customer, opposite of Supplier). Never a new formula:
// `balanceCdf`/`balanceUsd` here are always whatever foldDeclarerBalance already computed
// upstream (lib/declarers.ts).
export function summarizeDeclarerBalances(
  all: { id: string; name: string; balanceCdf: number; balanceUsd: number }[],
  paymentsInRange: { cdf: number; usd: number; count: number },
): { totalDeclarers: number; totalOutstandingCdf: number; totalOutstandingUsd: number; topBalances: { name: string; declarerId: string; balanceCdf: number; balanceUsd: number }[]; paymentsThisPeriodCdf: number; paymentsThisPeriodUsd: number; paymentsThisPeriodCount: number } {
  let totalOutstandingCdf = 0, totalOutstandingUsd = 0;
  for (const d of all) {
    if (d.balanceCdf < 0) totalOutstandingCdf += -d.balanceCdf;
    if (d.balanceUsd < 0) totalOutstandingUsd += -d.balanceUsd;
  }
  const topBalances = [...all]
    .sort((a, b) => (a.balanceCdf - b.balanceCdf) || (a.balanceUsd - b.balanceUsd))
    .slice(0, 5)
    .map((d) => ({ name: d.name, declarerId: d.id, balanceCdf: d.balanceCdf, balanceUsd: d.balanceUsd }));
  return {
    totalDeclarers: all.length,
    totalOutstandingCdf, totalOutstandingUsd,
    topBalances,
    paymentsThisPeriodCdf: paymentsInRange.cdf, paymentsThisPeriodUsd: paymentsInRange.usd, paymentsThisPeriodCount: paymentsInRange.count,
  };
}

// Two independent permission axes (see BusinessContext.declarers's own comment) — fetches ONLY
// what each axis actually authorizes, never both queries unconditionally. Mirrors buildCustomers'
// exact pattern for the financial half; the stock half reuses getDeclarerStockByDeclarer, the
// SAME canonical per-declarer breakdown the Inventory page itself uses — never a second stock
// calculation.
async function buildDeclarers(from: Date, to: Date, canViewSuppliers: boolean, canViewInventory: boolean): Promise<NonNullable<BusinessContext["declarers"]>> {
  const [financial, stock] = await Promise.all([
    canViewSuppliers
      ? Promise.all([getDeclarersWithBalances(), getDeclarerPaymentsMadeInRange(from, to)])
        .then(([all, paymentsInRange]) => summarizeDeclarerBalances(all, paymentsInRange))
      : Promise.resolve(null),
    canViewInventory
      ? Promise.all([getDeclarerStockByDeclarer(), getDeclarerDispatchesMadeInRange(from, to)])
        .then(([groups, dispatches]) => ({
          stockByDeclarer: groups.map((g) => ({
            declarerId: g.declarerId, declarerName: g.declarerName, totalQuantity: g.totalQuantity,
            totalValueByCurrency: [...g.totalValueByCurrency.entries()].map(([currency, value]) => ({ currency, value })),
          })),
          dispatchesThisPeriodCount: dispatches.count,
        }))
      : Promise.resolve(null),
  ]);
  return { ...(financial ?? {}), ...(stock ?? {}) };
}

async function buildInventory(canViewProducts: boolean): Promise<NonNullable<BusinessContext["inventory"]>> {
  const [warehouseStockTotal, lowStock] = await Promise.all([
    getWarehouseStockTotal(),
    getLowStockProducts(),
  ]);
  const base = {
    warehouseStockTotal, lowStockCount: lowStock.length,
    lowStockItems: lowStock.slice(0, 8).map((l) => ({ productName: l.productName, branchName: l.branchName, severity: l.severity })),
  };
  // Deliberately stricter than inventory:view alone — a user without products:view never sees
  // the catalog count through Faraj AI, even though they can see stock/low-stock figures (the
  // real Products page is a separate permission from Inventory).
  if (!canViewProducts) return base;
  const totalProducts = await getActiveProductCount();
  return { ...base, totalProducts };
}

async function buildExpenses(from: Date, to: Date, prev: { from: Date; to: Date }): Promise<NonNullable<BusinessContext["expenses"]>> {
  const [current, previous] = await Promise.all([
    getCompanyExpenseBreakdown(from, to),
    getCompanyExpenseBreakdown(prev.from, prev.to),
  ]);
  return {
    totalCdf: current.totalCdf, totalUsd: current.totalUsd,
    deltaPctCdf: deltaPct(current.totalCdf, previous.totalCdf),
    byCategory: current.byCategory.map((c) => ({ categoryName: c.categoryName, cdf: c.cdf, usd: c.usd })),
  };
}

async function buildTasks(userId: string, isAdminTier: boolean, access: BranchAccess): Promise<NonNullable<BusinessContext["tasks"]>> {
  // `rows` lets the model reason over individual tasks (title/category/priority/goal linkage —
  // e.g. "what tasks are connected to the debt reduction goal") the same way goals.rows already
  // lets it reason over individual goals, rather than only ever seeing bare counts.
  const toRow = (t: { id: string; title: string; category: string; priority: string; status: string; dueDate: Date | null; assignedToName: string | null; branchName: string | null; goalId: string | null; goalName: string | null; overdue: boolean; dueToday: boolean }) => ({
    id: t.id, title: t.title, category: t.category, priority: t.priority, status: t.status,
    dueDate: t.dueDate ? t.dueDate.toISOString() : null, assignedToName: t.assignedToName, branchName: t.branchName,
    goalId: t.goalId, goalName: t.goalName, overdue: t.overdue, dueToday: t.dueToday,
  });
  if (!isAdminTier) {
    const [summary, mine] = await Promise.all([getMyTaskSummary(userId), getTaskList(userId, false, access, {})]);
    return {
      overdueCount: summary.overdue, dueTodayCount: summary.dueToday, upcomingCount: summary.upcoming, completedCount: summary.completed,
      overdueHighPriorityTitles: [], rows: mine.slice(0, 30).map(toRow), scopeNote: "your own assigned tasks only — not company-wide",
    };
  }
  // Admin-tier: company-wide (branch-scoped) task health, not just "my tasks" — matches the same
  // visibility rule getTaskList/getDashboardTaskPanel already apply for admin-tier callers.
  const all = await getTaskList(userId, true, access, {});
  const overdue = all.filter((t) => t.overdue);
  const dueToday = all.filter((t) => t.dueToday);
  const upcoming = all.filter((t) => !t.overdue && !t.dueToday && !["completed", "cancelled"].includes(t.status));
  const completed = all.filter((t) => t.status === "completed");
  return {
    overdueCount: overdue.length, dueTodayCount: dueToday.length, upcomingCount: upcoming.length, completedCount: completed.length,
    overdueHighPriorityTitles: overdue.filter((t) => t.priority === "high").slice(0, 5).map((t) => t.title),
    rows: all.slice(0, 30).map(toRow), scopeNote: "company-wide, branch-scoped to what you're authorized to see",
  };
}

async function buildGoals(access: BranchAccess): Promise<NonNullable<BusinessContext["goals"]>> {
  const [rows, tz] = await Promise.all([getGoalList(access.allBranches ? null : access.branchIds, {}), getConfiguredTimezone()]);
  return {
    totalCount: rows.length,
    atRiskCount: rows.filter((g) => g.status === "at_risk").length,
    achievedCount: rows.filter((g) => g.status === "achieved").length,
    overdueCount: rows.filter((g) => isGoalOverdue(g, tz)).length,
    rows: rows.slice(0, 15).map((g) => ({
      id: g.id, name: g.name, category: g.category, status: g.status, progressPct: g.progressPct, targetDate: g.targetDate.toISOString(),
      currentValue: g.currentValue, targetValue: g.targetValue, currency: g.currency, autoTracked: g.autoTracked, overdue: isGoalOverdue(g, tz),
    })),
  };
}
