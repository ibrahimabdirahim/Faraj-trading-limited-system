// Monthly Branch Profit — the OFFICIAL branch profit figure, reported by each branch to Head
// Office outside this system and recorded here by an Administrator. Deliberately NOT derived
// from Daily Reports/inventory (see MonthlyBranchProfit's schema comment) — every function here
// is a plain read of whatever an admin actually entered, mirroring lib/expenses.ts's style.
import { cache } from "react";
import { prisma } from "./db";

export type MonthlyBranchProfitRow = {
  id: string | null; branchId: string; branchName: string; branchColor: string;
  month: number; year: number; amount: number | null; currency: string | null;
  notes: string; attachment: string | null;
  createdByName: string | null; createdAt: Date | null;
  updatedByName: string | null; updatedAt: Date | null;
};

// One row per active branch for the given period — branches with no entry yet still appear
// (amount/currency null) so the UI can show "Not yet reported" rather than silently omitting
// them, the same left-join-shaped convention used by getDistributionVsReceivedByBranch.
// `branchIds`, when given, narrows to just those branches (branch-access enforcement, see
// lib/branchAccess.ts) — the Dashboard's own calls stay unrestricted (omitted); the Monthly
// Branch Performance page threads the viewer's authorized branches through.
export const getMonthlyBranchProfits = cache(async (month: number, year: number, branchIds?: string[]): Promise<MonthlyBranchProfitRow[]> => {
  const [branches, rows] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...(branchIds ? { id: { in: branchIds } } : {}) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, color: true } }),
    prisma.monthlyBranchProfit.findMany({
      where: { month, year, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
      include: { createdBy: true, updatedBy: true },
    }),
  ]);
  const byBranch = new Map(rows.map((r) => [r.branchId, r]));
  return branches.map((b) => {
    const r = byBranch.get(b.id);
    return {
      id: r?.id ?? null, branchId: b.id, branchName: b.name, branchColor: b.color,
      month, year, amount: r?.amount ?? null, currency: r?.currency ?? null,
      notes: r?.notes ?? "", attachment: r?.attachment ?? null,
      createdByName: r?.createdBy?.name ?? null, createdAt: r?.createdAt ?? null,
      updatedByName: r?.updatedBy?.name ?? null, updatedAt: r?.updatedAt ?? null,
    };
  });
});

export type MonthlyBranchProfitListRow = {
  id: string; branchId: string; branchName: string; branchColor: string;
  month: number; year: number; amount: number; currency: string; notes: string; attachment: string | null;
  createdByName: string; createdAt: Date; updatedByName: string | null; updatedAt: Date | null;
};

// The main module page's listing — every real entry (not the per-period left-join shape above),
// optionally filtered by branch/year, newest period first.
export async function getMonthlyBranchProfitList(filters: { branchId?: string; branchIds?: string[]; year?: number } = {}): Promise<MonthlyBranchProfitListRow[]> {
  const rows = await prisma.monthlyBranchProfit.findMany({
    where: {
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      ...(filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
      ...(filters.year ? { year: filters.year } : {}),
    },
    include: { branch: true, createdBy: true, updatedBy: true },
    orderBy: [{ year: "desc" }, { month: "desc" }, { branch: { sortOrder: "asc" } }],
  });
  return rows.map((r) => ({
    id: r.id, branchId: r.branchId, branchName: r.branch.name, branchColor: r.branch.color,
    month: r.month, year: r.year, amount: r.amount, currency: r.currency, notes: r.notes, attachment: r.attachment,
    createdByName: r.createdBy?.name ?? "—", createdAt: r.createdAt,
    updatedByName: r.updatedBy?.name ?? null, updatedAt: r.updatedAt,
  }));
}

export async function getMonthlyBranchProfitDetail(id: string): Promise<MonthlyBranchProfitListRow | null> {
  const r = await prisma.monthlyBranchProfit.findUnique({ where: { id }, include: { branch: true, createdBy: true, updatedBy: true } });
  if (!r) return null;
  return {
    id: r.id, branchId: r.branchId, branchName: r.branch.name, branchColor: r.branch.color,
    month: r.month, year: r.year, amount: r.amount, currency: r.currency, notes: r.notes, attachment: r.attachment,
    createdByName: r.createdBy?.name ?? "—", createdAt: r.createdAt,
    updatedByName: r.updatedBy?.name ?? null, updatedAt: r.updatedAt,
  };
}

export type ProfitTrendSeries = { branchId: string; branchName: string; branchColor: string; points: { month: number; year: number; amount: number; currency: string }[] };
export type ProfitTrendPeriod = { month: number; year: number };
export type ProfitTrend = { periods: ProfitTrendPeriod[]; series: ProfitTrendSeries[] };

// Trailing N months (inclusive of the given month/year), one series per active branch — the
// Dashboard's Profit Trend line chart. A branch with no entry in a given month simply has no
// point for it (recharts renders a gap, not a zero, which is the honest representation here —
// unlike Cash Collected's trailing-week series, a missing month is "not yet reported", not "0").
// `periods` is returned alongside so the chart's x-axis always covers every month in the
// window, not just the ones some branch happened to report in.
export async function getBranchProfitTrend(monthsBack = 12, branchIds?: string[]): Promise<ProfitTrend> {
  const now = new Date();
  const periods: ProfitTrendPeriod[] = [];
  for (let i = monthsBack - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    periods.push({ month: d.getMonth() + 1, year: d.getFullYear() });
  }

  const [branches, rows] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...(branchIds ? { id: { in: branchIds } } : {}) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, color: true } }),
    prisma.monthlyBranchProfit.findMany({
      where: { OR: periods.map((p) => ({ month: p.month, year: p.year })), ...(branchIds ? { branchId: { in: branchIds } } : {}) },
      select: { branchId: true, month: true, year: true, amount: true, currency: true },
    }),
  ]);

  const byBranch = new Map<string, { month: number; year: number; amount: number; currency: string }[]>();
  for (const r of rows) {
    const list = byBranch.get(r.branchId) ?? [];
    list.push({ month: r.month, year: r.year, amount: r.amount, currency: r.currency });
    byBranch.set(r.branchId, list);
  }
  const series = branches.map((b) => ({
    branchId: b.id, branchName: b.name, branchColor: b.color,
    points: (byBranch.get(b.id) ?? []).sort((a, c) => a.year - c.year || a.month - c.month),
  }));
  return { periods, series };
}

export type BranchOpeningBalanceRow = {
  id: string | null; branchId: string; branchName: string; branchColor: string;
  amountCdf: number; amountUsd: number; effectiveDate: Date | null; notes: string;
  createdByName: string | null; createdAt: Date | null;
  updatedByName: string | null; updatedAt: Date | null;
};

// One row per active branch — every branch appears even if an admin hasn't set its opening
// balance yet (amountCdf/Usd default to 0, effectiveDate null), the same left-join-shaped
// convention as getMonthlyBranchProfits above. Purely a read of what an admin entered — see
// getBranchOpeningPositionForMonthlyProfit in lib/metrics.ts for how this feeds into a
// specific month's Opening Balance figure on the Branch Performance page.
export const getBranchOpeningBalances = cache(async (branchIds?: string[]): Promise<BranchOpeningBalanceRow[]> => {
  const [branches, rows] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch", active: true, ...(branchIds ? { id: { in: branchIds } } : {}) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, color: true } }),
    prisma.branchOpeningBalance.findMany({
      where: branchIds ? { branchId: { in: branchIds } } : {},
      include: { createdBy: true, updatedBy: true },
    }),
  ]);
  const byBranch = new Map(rows.map((r) => [r.branchId, r]));
  return branches.map((b) => {
    const r = byBranch.get(b.id);
    return {
      id: r?.id ?? null, branchId: b.id, branchName: b.name, branchColor: b.color,
      amountCdf: r?.amountCdf ?? 0, amountUsd: r?.amountUsd ?? 0, effectiveDate: r?.effectiveDate ?? null, notes: r?.notes ?? "",
      createdByName: r?.createdBy?.name ?? null, createdAt: r?.createdAt ?? null,
      updatedByName: r?.updatedBy?.name ?? null, updatedAt: r?.updatedAt ?? null,
    };
  });
});

export type MonthlyProfitKpis = {
  totalCdf: number; totalUsd: number;
  highestBranch: { branchName: string; amount: number; currency: string } | null;
  lowestBranch: { branchName: string; amount: number; currency: string } | null;
  averageCdf: number; averageUsd: number;
  reportedCount: number; branchCount: number;
};

// The Dashboard's 4 Monthly Profit KPI cards, all derived from one query — CDF and USD are
// never blended into one figure (no stored exchange rate, same rule as everywhere else in this
// app). Highest/Lowest rank by CDF amount first, USD only as a tiebreak for branches with no CDF
// entry that period — the exact convention already used by getCompanyExpenseBreakdown's
// category ranking in lib/expenses.ts.
export async function getMonthlyProfitKpis(month: number, year: number, branchIds?: string[]): Promise<MonthlyProfitKpis> {
  const [branchCount, rows] = await Promise.all([
    prisma.branch.count({ where: { type: "branch", active: true, ...(branchIds ? { id: { in: branchIds } } : {}) } }),
    prisma.monthlyBranchProfit.findMany({
      where: { month, year, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
      include: { branch: true },
    }),
  ]);

  let totalCdf = 0, totalUsd = 0, cdfCount = 0, usdCount = 0;
  for (const r of rows) {
    if (r.currency === "USD") { totalUsd += r.amount; usdCount++; } else { totalCdf += r.amount; cdfCount++; }
  }

  const ranked = [...rows].sort((a, b) => {
    const aCdf = a.currency === "USD" ? 0 : a.amount, bCdf = b.currency === "USD" ? 0 : b.amount;
    const aUsd = a.currency === "USD" ? a.amount : 0, bUsd = b.currency === "USD" ? b.amount : 0;
    return (bCdf - aCdf) || (bUsd - aUsd);
  });
  const highest = ranked[0];
  const lowest = ranked[ranked.length - 1];

  return {
    totalCdf, totalUsd,
    highestBranch: highest ? { branchName: highest.branch.name, amount: highest.amount, currency: highest.currency } : null,
    lowestBranch: rows.length > 1 && lowest ? { branchName: lowest.branch.name, amount: lowest.amount, currency: lowest.currency } : null,
    averageCdf: cdfCount ? totalCdf / cdfCount : 0, averageUsd: usdCount ? totalUsd / usdCount : 0,
    reportedCount: rows.length, branchCount,
  };
}
