// Monthly Branch Profit — the OFFICIAL branch profit figure, reported by each branch to Head
// Office outside this system and recorded here by an Administrator. Deliberately NOT derived
// from Daily Reports/inventory (see MonthlyBranchProfit's schema comment) — every function here
// is a plain read of whatever an admin actually entered, mirroring lib/expenses.ts's style.
import { cache } from "react";
import { prisma } from "./db";
import { fmtDateInput } from "./format";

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
      where: { month, year, deletedAt: null, ...(branchIds ? { branchId: { in: branchIds } } : {}) },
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
      deletedAt: null,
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

// effectiveDate is a "YYYY-MM-DD" string, never Date — this crosses into BranchOpeningBalanceForm
// ("use client"), and a raw Date re-formatted in the viewer's own browser can shift by a day
// depending on the browser's timezone (see lib/format.ts's fmtDate comment).
export type BranchOpeningBalanceRow = {
  id: string | null; branchId: string; branchName: string; branchColor: string;
  amountCdf: number; amountUsd: number; effectiveDate: string | null; notes: string;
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
      amountCdf: r?.amountCdf ?? 0, amountUsd: r?.amountUsd ?? 0, effectiveDate: r?.effectiveDate ? fmtDateInput(r.effectiveDate) : null, notes: r?.notes ?? "",
      createdByName: r?.createdBy?.name ?? null, createdAt: r?.createdAt ?? null,
      updatedByName: r?.updatedBy?.name ?? null, updatedAt: r?.updatedAt ?? null,
    };
  });
});

