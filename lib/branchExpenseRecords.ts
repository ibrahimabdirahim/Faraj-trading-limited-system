// Branch Expense RECORDS (2026-10-01 "Branch Manager screen redesign") — the read side of the
// BranchExpenseRecord model (see its schema comment). Recordkeeping only: this file is the ONLY
// reader of that table, and nothing in lib/metrics.ts, lib/managementSummary.ts, the cash ledger,
// the balance folds, the statement builders or the reports module imports it. A branch manager's
// expense here is information for the branch, never a transaction.
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { fmtDateInput } from "./format";
import { parseBusinessDate } from "./businessDate";

export type BranchExpenseRecordRow = {
  id: string; seq: number; date: string; categoryId: string; categoryName: string;
  amount: number; currency: "CDF" | "USD"; notes: string; createdByName: string;
};
// One record, as stored (the details view): the row above plus its branch and creation instant.
export type BranchExpenseRecordDetail = BranchExpenseRecordRow & { branchId: string; branchName: string; createdAt: Date };

export function branchExpenseRecordNumber(seq: number): string {
  return `BX-${1000 + seq}`;
}

// True when the BranchExpenseRecord table does not exist yet (migration
// 20261001120000_branch_expense_record not applied) — the page shows a notice instead of a crash.
export function isBranchExpenseTableMissing(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2021" || err.code === "P2022");
}

// The branch's own records, newest first, optionally bounded to inclusive "YYYY-MM-DD" business
// dates and/or narrowed by a free-text search (`q`, 2026-10-02 mobile redesign: case-insensitive
// match on the category name or the notes — never on amounts, so a search can't be mistaken for
// a filter on money). `branchId` is always the caller's server-resolved branch
// (requireBranchManagerPage → getSingleAssignedBranch), never a client value.
export async function getBranchExpenseRecords(branchId: string, range?: { from?: string; to?: string; q?: string }): Promise<BranchExpenseRecordRow[]> {
  const date: Prisma.DateTimeFilter = {};
  if (range?.from) date.gte = parseBusinessDate(range.from);
  if (range?.to) date.lt = new Date(parseBusinessDate(range.to).getTime() + 24 * 60 * 60 * 1000);
  const q = range?.q?.trim().slice(0, 100) ?? "";
  const rows = await prisma.branchExpenseRecord.findMany({
    where: {
      branchId,
      ...(range?.from || range?.to ? { date } : {}),
      ...(q ? { OR: [{ category: { name: { contains: q, mode: "insensitive" } } }, { notes: { contains: q, mode: "insensitive" } }] } : {}),
    },
    orderBy: [{ date: "desc" }, { seq: "desc" }],
    include: { category: { select: { name: true } }, createdBy: { select: { name: true } } },
    take: 500,
  });
  return rows.map((r) => ({
    id: r.id, seq: r.seq, date: fmtDateInput(r.date), categoryId: r.categoryId, categoryName: r.category.name,
    amount: r.amount, currency: r.currency === "USD" ? "USD" : "CDF", notes: r.notes, createdByName: r.createdBy?.name ?? "—",
  }));
}

// Per-currency totals of a list — display only (the list page's footer), never a balance.
export function sumBranchExpenseRecords(rows: BranchExpenseRecordRow[]): { cdf: number; usd: number } {
  return rows.reduce((a, r) => (r.currency === "USD" ? { ...a, usd: a.usd + r.amount } : { ...a, cdf: a.cdf + r.amount }), { cdf: 0, usd: 0 });
}

// ONE record of the given branch — null when the id belongs to another branch (or doesn't exist),
// so a details URL with a foreign id shows "not found", never another branch's expense. The amount,
// currency, date and notes are returned exactly as stored.
export async function getBranchExpenseRecord(branchId: string, id: string): Promise<BranchExpenseRecordDetail | null> {
  const r = await prisma.branchExpenseRecord.findFirst({
    where: { id, branchId },
    include: { category: { select: { name: true } }, createdBy: { select: { name: true } }, branch: { select: { name: true } } },
  });
  if (!r) return null;
  return {
    id: r.id, seq: r.seq, date: fmtDateInput(r.date), categoryId: r.categoryId, categoryName: r.category.name,
    amount: r.amount, currency: r.currency === "USD" ? "USD" : "CDF", notes: r.notes, createdByName: r.createdBy?.name ?? "—",
    branchId: r.branchId, branchName: r.branch.name, createdAt: r.createdAt,
  };
}
