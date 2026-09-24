// Monthly Branch Profit ADJUSTMENT reads (2026-09-24). Management reporting only — see the
// BranchProfitAdjustment schema comment. Every function here is a plain read of what an
// Administrator entered, in the style of lib/branchProfit.ts; all arithmetic is delegated to
// lib/profitAdjustmentMath.ts (the one canonical copy). Nothing in this file is consulted by any
// cash / goods / inventory / Central Stock Price / Daily Report calculation.
import { cache } from "react";
import { prisma } from "./db";
import {
  sumProfitAdjustments, getAdjustedMonthlyProfit, monthOrdinal,
  type CurrencyPair, type SignedMoney, type ProfitAdjustmentType,
} from "./profitAdjustmentMath";

export type ProfitAdjustmentEntry = { id: string; branchId: string; month: number; year: number; amount: number; currency: string };

// ONE query for a whole reporting month (every branch, or the caller's authorized subset),
// aggregated by branch in memory — never one query per branch. React cache() memoizes it per
// request so the page's initial render and the same request's other readers share the fetch.
export const getMonthProfitAdjustments = cache(async (month: number, year: number, branchIds?: string[]): Promise<ProfitAdjustmentEntry[]> => {
  return prisma.branchProfitAdjustment.findMany({
    where: { month, year, deletedAt: null, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
    select: { id: true, branchId: true, month: true, year: true, amount: true, currency: true },
    orderBy: { createdAt: "asc" },
  });
});

export type BranchAdjustmentTotal = CurrencyPair & { count: number };

// Net adjustment per branch for one month — the shape getBranchMonthlyPerformance folds into
// its rows. A branch with no adjustment simply has no entry (→ 0/0, count 0).
export async function getProfitAdjustmentTotalsByBranch(month: number, year: number, branchIds?: string[]): Promise<Map<string, BranchAdjustmentTotal>> {
  const rows = await getMonthProfitAdjustments(month, year, branchIds);
  const byBranch = new Map<string, ProfitAdjustmentEntry[]>();
  for (const r of rows) byBranch.set(r.branchId, [...(byBranch.get(r.branchId) ?? []), r]);
  return new Map([...byBranch].map(([branchId, list]) => [branchId, { ...sumProfitAdjustments(list), count: list.length }]));
}

// The canonical single-branch net adjustment for one reporting month ("getBranchMonthlyProfitAdjustment
// (branchId, month)" in the feature spec). Same one-query-per-month read as above — never a
// separate per-branch SQL aggregate, so a single-branch caller and the whole-table caller can
// never disagree.
export async function getBranchMonthlyProfitAdjustment(branchId: string, month: number, year: number): Promise<BranchAdjustmentTotal> {
  return (await getProfitAdjustmentTotalsByBranch(month, year, [branchId])).get(branchId) ?? { cdf: 0, usd: 0, count: 0 };
}

// Adjusted Monthly Profit/Loss for one branch/month = the branch's recorded MonthlyBranchProfit
// (read exactly as entered, never recomputed) + its net adjustment — via the ONE formula in
// lib/profitAdjustmentMath.ts. The Branch Performance table itself gets the same figure through
// getBranchMonthlyPerformance (lib/metrics.ts), which calls that same formula on the same inputs.
export async function getAdjustedMonthlyProfitForBranch(branchId: string, month: number, year: number): Promise<{ recorded: SignedMoney | null; adjustment: BranchAdjustmentTotal; adjusted: CurrencyPair }> {
  const [recordedRow, adjustment] = await Promise.all([
    prisma.monthlyBranchProfit.findFirst({ where: { branchId, month, year, deletedAt: null }, select: { amount: true, currency: true } }),
    getBranchMonthlyProfitAdjustment(branchId, month, year),
  ]);
  const recorded = recordedRow ? { amount: recordedRow.amount, currency: recordedRow.currency } : null;
  return { recorded, adjustment, adjusted: getAdjustedMonthlyProfit(recorded, adjustment) };
}

// Every live adjustment for a set of branches, for the running (management) Balance After chain
// — one query for the whole branch set, like the profits read it sits beside in lib/metrics.ts.
// Bounded like MonthlyBranchProfit (a handful of rows per branch per month), so fetching the
// history and folding in JS is cheap and keeps the chain's own month-range logic in one place.
export async function getProfitAdjustmentHistoryEntries(branchIds: string[]): Promise<ProfitAdjustmentEntry[]> {
  if (branchIds.length === 0) return [];
  return prisma.branchProfitAdjustment.findMany({
    where: { branchId: { in: branchIds }, deletedAt: null },
    select: { id: true, branchId: true, month: true, year: true, amount: true, currency: true },
  });
}

// ---- History / detail (the Profit Adjustments + Adjustment History tabs) ----

export type ProfitAdjustmentLine = {
  id: string; branchId: string; branchName: string; branchColor: string;
  amount: number; currency: string; type: ProfitAdjustmentType; reason: string;
  updatedAt: Date | null; updatedByName: string | null;
};

// One history item per SUBMISSION (batch) — "September 2026 · Deduction · All 9 branches ·
// 10,000,000 CDF per branch" — with its individual per-branch rows underneath. `perBranchAmount`
// is set only when every live line carries the same signed amount (the common bulk case); mixed
// per-branch amounts leave it null and the UI says "varies per branch".
export type ProfitAdjustmentBatchRow = {
  batchId: string; month: number; year: number; type: ProfitAdjustmentType; currency: string; reason: string;
  createdAt: Date; createdByName: string; createdById: string | null;
  branchCount: number; totalAmount: number; perBranchAmount: number | null;
  lines: ProfitAdjustmentLine[];
};

const HISTORY_LIMIT = 2000;

function groupBatches(rows: {
  id: string; branchId: string; month: number; year: number; amount: number; currency: string; type: string; reason: string; batchId: string;
  createdAt: Date; createdById: string | null; updatedAt: Date | null;
  branch: { name: string; color: string }; createdBy: { name: string } | null; updatedBy: { name: string } | null;
}[]): ProfitAdjustmentBatchRow[] {
  const batches = new Map<string, ProfitAdjustmentBatchRow>();
  for (const r of rows) {
    const line: ProfitAdjustmentLine = {
      id: r.id, branchId: r.branchId, branchName: r.branch.name, branchColor: r.branch.color,
      amount: r.amount, currency: r.currency, type: r.type as ProfitAdjustmentType, reason: r.reason,
      updatedAt: r.updatedAt, updatedByName: r.updatedBy?.name ?? null,
    };
    const b = batches.get(r.batchId);
    if (b) { b.lines.push(line); continue; }
    batches.set(r.batchId, {
      batchId: r.batchId, month: r.month, year: r.year, type: r.type as ProfitAdjustmentType, currency: r.currency, reason: r.reason,
      createdAt: r.createdAt, createdByName: r.createdBy?.name ?? "—", createdById: r.createdById,
      branchCount: 0, totalAmount: 0, perBranchAmount: null, lines: [line],
    });
  }
  for (const b of batches.values()) {
    b.lines.sort((x, y) => x.branchName.localeCompare(y.branchName));
    b.branchCount = new Set(b.lines.map((l) => l.branchId)).size;
    b.totalAmount = b.lines.reduce((a, l) => a + l.amount, 0);
    b.perBranchAmount = b.lines.every((l) => l.amount === b.lines[0].amount) ? b.lines[0].amount : null;
    // The batch-level type mirrors its lines: a batch whose lines were later edited into mixed
    // signs is labelled by the sign of its net effect, never by a stale header value.
    b.type = b.totalAmount < 0 ? "deduction" : "addition";
  }
  return [...batches.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

const BATCH_INCLUDE = { branch: { select: { name: true, color: true } }, createdBy: { select: { name: true } }, updatedBy: { select: { name: true } } } as const;

// Live (not deleted) adjustments, newest submission first, optionally narrowed to a reporting
// month/year, one branch, and/or the caller's authorized branch set. Rows are grouped per batch
// AFTER the branch narrowing, so a branch-scoped viewer sees only their own branches' lines of
// a bulk submission (and its counts/totals reflect exactly those lines).
export async function getProfitAdjustmentHistory(filters: { month?: number; year?: number; branchId?: string; branchIds?: string[] } = {}): Promise<ProfitAdjustmentBatchRow[]> {
  const rows = await prisma.branchProfitAdjustment.findMany({
    where: {
      deletedAt: null,
      ...(filters.month ? { month: filters.month } : {}),
      ...(filters.year ? { year: filters.year } : {}),
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      ...(filters.branchIds ? { branchId: { in: filters.branchIds } } : {}),
    },
    include: BATCH_INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: HISTORY_LIMIT,
  });
  return groupBatches(rows);
}

export async function getProfitAdjustmentBatch(batchId: string, branchIds?: string[]): Promise<ProfitAdjustmentBatchRow | null> {
  const rows = await prisma.branchProfitAdjustment.findMany({
    where: { batchId, deletedAt: null, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
    include: BATCH_INCLUDE,
    orderBy: { id: "asc" },
  });
  return groupBatches(rows)[0] ?? null;
}

// True when `entry` belongs to the given calendar month — the month-isolation rule in one place.
export function isForMonth(entry: { month: number; year: number }, month: number, year: number): boolean {
  return monthOrdinal(entry.month, entry.year) === monthOrdinal(month, year);
}
