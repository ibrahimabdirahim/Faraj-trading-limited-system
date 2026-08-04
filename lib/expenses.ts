// Expense Management — Head Office / company expenses recorded outside the Daily Report.
// Mirrors lib/distribution.ts's style: everything here is a plain read helper; the actual
// Available Cash deduction lives in lib/metrics.ts's getApprovedCompanyExpensesTotal/
// getAvailableCash (the single canonical source — nothing here re-derives that figure).
import { cache } from "react";
import { prisma } from "./db";
import { startOfToday, addDays, getApprovedCompanyExpensesTotal } from "./metrics";

export type ExpenseCategoryRow = {
  id: string; name: string; code: string | null; description: string;
  icon: string | null; color: string | null; status: string;
  createdByName: string; createdAt: Date; expenseCount: number;
};

export async function getExpenseCategories(includeInactive = true): Promise<ExpenseCategoryRow[]> {
  const rows = await prisma.expenseCategory.findMany({
    where: includeInactive ? {} : { status: "Active" },
    include: { createdBy: true, _count: { select: { expenses: true } } },
    orderBy: { name: "asc" },
  });
  return rows.map((c) => ({
    id: c.id, name: c.name, code: c.code, description: c.description,
    icon: c.icon, color: c.color, status: c.status,
    createdByName: c.createdBy?.name ?? "—", createdAt: c.createdAt, expenseCount: c._count.expenses,
  }));
}

export type CompanyExpenseListRow = {
  id: string; seq: number; date: Date; categoryName: string; description: string;
  vendorName: string; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; status: string; createdByName: string;
};

export async function getCompanyExpenses(filters: {
  status?: string; categoryId?: string; branchId?: string; currency?: string;
  from?: Date; to?: Date; vendor?: string;
} = {}): Promise<CompanyExpenseListRow[]> {
  const rows = await prisma.companyExpense.findMany({
    where: {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      ...(filters.currency ? { currency: filters.currency } : {}),
      ...(filters.from && filters.to ? { date: { gte: filters.from, lt: filters.to } } : {}),
      ...(filters.vendor ? { vendorName: { contains: filters.vendor, mode: "insensitive" } } : {}),
    },
    include: { category: true, branch: true, createdBy: true },
    orderBy: { date: "desc" },
  });
  return rows.map((e) => ({
    id: e.id, seq: e.seq, date: e.date, categoryName: e.category.name, description: e.description,
    vendorName: e.vendorName, branchName: e.branch?.name ?? null, currency: e.currency, amount: e.amount,
    paymentMethod: e.paymentMethod, status: e.status, createdByName: e.createdBy?.name ?? "—",
  }));
}

export type CompanyExpenseDetail = {
  id: string; seq: number; date: Date; categoryId: string; categoryName: string; description: string;
  vendorName: string; branchId: string | null; branchName: string | null; currency: string; amount: number;
  paymentMethod: string; receiptImage: string | null; notes: string;
  status: string;
  createdByName: string; createdAt: Date;
  submittedAt: Date | null;
  approvedByName: string | null; approvedAt: Date | null;
  rejectedByName: string | null; rejectedAt: Date | null; rejectionReason: string;
  cancelledByName: string | null; cancelledAt: Date | null; cancellationReason: string;
};

export async function getCompanyExpenseDetail(id: string): Promise<CompanyExpenseDetail | null> {
  const e = await prisma.companyExpense.findUnique({
    where: { id },
    include: { category: true, branch: true, createdBy: true, approvedBy: true, rejectedBy: true, cancelledBy: true },
  });
  if (!e) return null;
  return {
    id: e.id, seq: e.seq, date: e.date, categoryId: e.categoryId, categoryName: e.category.name, description: e.description,
    vendorName: e.vendorName, branchId: e.branchId, branchName: e.branch?.name ?? null, currency: e.currency, amount: e.amount,
    paymentMethod: e.paymentMethod, receiptImage: e.receiptImage, notes: e.notes,
    status: e.status,
    createdByName: e.createdBy?.name ?? "—", createdAt: e.createdAt,
    submittedAt: e.submittedAt,
    approvedByName: e.approvedBy?.name ?? null, approvedAt: e.approvedAt,
    rejectedByName: e.rejectedBy?.name ?? null, rejectedAt: e.rejectedAt, rejectionReason: e.rejectionReason,
    cancelledByName: e.cancelledBy?.name ?? null, cancelledAt: e.cancelledAt, cancellationReason: e.cancellationReason,
  };
}

export type ExpenseManagementDashboardSummary = {
  todayCdf: number; todayUsd: number;
  weekCdf: number; weekUsd: number;
  monthCdf: number; monthUsd: number;
  allTimeCdf: number; allTimeUsd: number;
  largestApproved: { description: string; amount: number; currency: string } | null;
  pendingApprovalCount: number;
};

// Today-only-style dashboard summary, matching the rest of the Dashboard's "today" figures —
// historical rollups belong in Reports, not the Dashboard (see getDashboard's own comment).
export const getExpenseManagementDashboardSummary = cache(async (): Promise<ExpenseManagementDashboardSummary> => {
  const today = startOfToday();
  const weekStart = addDays(today, -6);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const [todayRows, weekRows, monthRows, largestRows, pendingApprovalCount, allTime] = await Promise.all([
    prisma.companyExpense.findMany({ where: { status: "approved", date: { gte: today, lt: addDays(today, 1) } }, select: { amount: true, currency: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved", date: { gte: weekStart, lt: addDays(today, 1) } }, select: { amount: true, currency: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved", date: { gte: monthStart, lt: addDays(today, 1) } }, select: { amount: true, currency: true } }),
    prisma.companyExpense.findMany({ where: { status: "approved" }, select: { amount: true, currency: true, description: true }, orderBy: { amount: "desc" }, take: 1 }),
    prisma.companyExpense.count({ where: { status: "submitted" } }),
    getApprovedCompanyExpensesTotal(), // the same all-time figure feeding Available Cash — reused, not re-derived
  ]);

  const sum = (rows: { amount: number; currency: string }[], cur: string) => rows.filter((r) => r.currency === cur).reduce((a, r) => a + r.amount, 0);
  const largest = largestRows[0];

  return {
    todayCdf: sum(todayRows, "CDF"), todayUsd: sum(todayRows, "USD"),
    weekCdf: sum(weekRows, "CDF"), weekUsd: sum(weekRows, "USD"),
    monthCdf: sum(monthRows, "CDF"), monthUsd: sum(monthRows, "USD"),
    allTimeCdf: allTime.cdf, allTimeUsd: allTime.usd,
    largestApproved: largest ? { description: largest.description, amount: largest.amount, currency: largest.currency } : null,
    pendingApprovalCount,
  };
});
