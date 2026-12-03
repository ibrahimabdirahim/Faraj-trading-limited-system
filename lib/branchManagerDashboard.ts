import "server-only";
// Branch Manager Dashboard (2026-09-23) — THE one server-side loader behind
// app/(app)/branch-manager/dashboard. Every figure here comes from an EXISTING canonical
// function — never a second formula, never a new accounting rule:
//   Outstanding Balance / Branch Performance -> getBranchesWithGoodsBalances (foldBranchGoodsBalance)
//   Available Cash                            -> getAvailableCash (getCashLedger -> getCashAtHand)
//   Goods on Hand / stock value               -> getBranchStockRowsForBranches (the Admin overview's own source)
//   Your Branch Rank                          -> getAllTimeBranchPerformance (the Admin "Top Performing Branches" source)
// The branch is the authenticated user's ONE assigned branch (getSingleAssignedBranch, from
// UserBranch) — never a URL/client-supplied id. Each section is loaded independently
// (allSettled) so one failing widget shows its own error while the rest still render.
// Relative times come from lib/format's existing timeAgo — no second relative-time helper.
import { prisma } from "./db";
import { getBranchAccess, getSingleAssignedBranch } from "./branchAccess";
import { hasPermission } from "./permissions";
import { getBranchesWithGoodsBalances, getAvailableCash, getAllTimeBranchPerformance, startOfToday } from "./metrics";
import { getBranchStockRowsForBranches } from "./distribution";
import { getConfiguredTimezone, formatLocalDateTime, formatLocalMonthLabel } from "./timezone";
import { DAILY_REPORT_INCLUDE, mapDailyReportRow } from "./dailyReports";
import { fmtDateInput, timeAgo, parseBusinessDate, reportNumber, branchPaymentNumber, branchDispatchNumber, branchCashGivenNumber, companyExpenseNumber, branchGoodsSettlementNumber, branchExpenseNumber, branchToBranchNumber, paymentNumber } from "./format";
import { branchKindLabel } from "./branchKindLabel";

export type Section<T> = { ok: true; data: T } | { ok: false };

export type BranchManagerKpis = {
  balanceCdf: number; balanceUsd: number;
  // null = the user has no finance:view — masked, never a fabricated 0
  availableCash: { cdf: number; usd: number } | null;
  goodsUnits: number; stockValueCdf: number; stockValueUsd: number;
};
export type BranchManagerRank = { rank: number; total: number; period: string } | null;
export type BranchManagerLatestReport = {
  id: string; number: string; date: string; status: "pending" | "approved";
  cashCdf: number; cashUsd: number; expensesCdf: number; expensesUsd: number;
  submittedAt: string; submittedBy: string; locked: boolean;
} | null;
export type BranchManagerPerformance = { month: string; paidCdf: number; givenCdf: number; dispatchedCdf: number; settledCdf: number };
export type BranchTransactionKind = "Branch Payment" | "Goods Dispatch" | "Give Cash" | "Goods Settlement" | "Expense" | "Branch Expense" | "Branch-to-Branch Payment" | "Daily Report" | "Attributed Payment";
export type BranchTransactionRow = {
  id: string; kind: BranchTransactionKind; reference: string; date: string;
  amountCdf: number; amountUsd: number;
  // "Completed"/"Pending"/"Reported"/"Submitted"/"Approved" — the record's own status, never invented
  status: string; statusTone: "approved" | "pending" | "missing";
  createdAt: Date; relative: string;
};

export type BranchManagerDashboardData = {
  branch: { id: string; name: string; manager: string; notes: string; active: boolean; type: string; createdAt: Date };
  kpis: Section<BranchManagerKpis>;
  rank: Section<BranchManagerRank>;
  latestReport: Section<BranchManagerLatestReport>;
  performance: Section<BranchManagerPerformance>;
  transactions: Section<BranchTransactionRow[]>;
  activity: Section<BranchTransactionRow[]>;
  permissions: { createReport: boolean; editReport: boolean; branchCreate: boolean; viewFinance: boolean };
  tz: string;
};

const toneOf = (status: string): BranchTransactionRow["statusTone"] => (status === "approved" ? "approved" : status === "rejected" || status === "cancelled" ? "missing" : "pending");
const labelOf = (status: string): string => (status === "approved" ? "Completed" : status === "pending" || status === "submitted" ? "Pending" : status === "draft" ? "Draft" : status.charAt(0).toUpperCase() + status.slice(1));

async function settle<T>(p: Promise<T>): Promise<Section<T>> {
  try { return { ok: true, data: await p }; } catch (err) { console.error("[branch-manager-dashboard]", err); return { ok: false }; }
}

export const BRANCH_TRANSACTION_KINDS: BranchTransactionKind[] = ["Branch Payment", "Goods Dispatch", "Give Cash", "Goods Settlement", "Expense", "Branch Expense", "Branch-to-Branch Payment", "Daily Report", "Attributed Payment"];
export type BranchTransactionFilters = { from?: string; to?: string; kind?: BranchTransactionKind | ""; status?: "" | "approved" | "pending"; q?: string };

// The branch-owned records of every kind, merged into ONE chronological feed — the dashboard's
// Recent Transactions / Latest Activity AND the /branch-manager/transactions page read this same
// function. Each source is capped (take) server-side, filtered in the database where the field
// exists (business date range, status), and sorted by the canonical business date, then by the
// real createdAt instant — never the browser's clock. Reference search (`q`) is applied after
// the merge, since reference numbers derive from seq. `limit` rows are returned.
export async function getBranchTransactionsFeed(branchId: string, limit: number, filters: BranchTransactionFilters = {}): Promise<BranchTransactionRow[]> {
  const take = limit;
  const dateWhere = filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: parseBusinessDate(filters.to) } : {}) } } : {};
  const statusWhere = filters.status ? { status: filters.status } : {};
  const want = (k: BranchTransactionKind) => !filters.kind || filters.kind === k;
  // Give Cash / Branch Expense carry no status of their own — a status filter excludes them.
  const wantUnstatused = (k: BranchTransactionKind) => want(k) && !filters.status;
  const orderBy = [{ date: "desc" as const }, { createdAt: "desc" as const }];
  const none = <T,>(): Promise<T[]> => Promise.resolve([]);
  const [payments, dispatches, cashGiven, settlements, transfers, reports, expenses, companyExpenses, attributed] = await Promise.all([
    want("Branch Payment") ? prisma.branchPayment.findMany({ where: { branchId, ...dateWhere, ...statusWhere }, orderBy, take }) : none<never>(),
    want("Goods Dispatch") ? prisma.branchGoodsDispatch.findMany({ where: { branchId, ...dateWhere, ...statusWhere }, orderBy, take }) : none<never>(),
    // Give Cash is read THROUGH the Branch relation (the statement builder's own pattern) — the
    // canonical-cash guard test allows a direct branchCashGiven query only in lib/metrics.ts,
    // app/actions.ts, the payments page and search, so no new module ever "computes" cash itself.
    want("Give Cash") ? prisma.branch.findUnique({ where: { id: branchId }, select: { cashGiven: { where: { ...dateWhere, ...statusWhere }, orderBy, take } } }).then((b) => b?.cashGiven ?? []) : none<never>(),
    want("Goods Settlement") ? prisma.branchGoodsSettlement.findMany({ where: { branchId, ...dateWhere, ...statusWhere }, orderBy, take }) : none<never>(),
    want("Branch-to-Branch Payment") ? prisma.branchToBranchPayment.findMany({ where: { OR: [{ fromBranchId: branchId }, { toBranchId: branchId }], ...dateWhere, ...statusWhere }, orderBy, take, include: { fromBranch: { select: { name: true } }, toBranch: { select: { name: true } } } }) : none<never>(),
    want("Daily Report") ? prisma.dailyReport.findMany({ where: { branchId, deletedAt: null, ...dateWhere, ...statusWhere }, orderBy, take, include: { branch: { select: { name: true } } } }) : none<never>(),
    wantUnstatused("Branch Expense") ? prisma.branchExpense.findMany({ where: { report: { branchId, deletedAt: null, ...dateWhere } }, orderBy: [{ report: { date: "desc" } }, { seq: "desc" }], take, include: { report: { select: { date: true, createdAt: true, status: true } } } }) : none<never>(),
    // Expense Settlement (2026-09-27) — an expense recorded against THIS branch under the branch-balance
    // rule (affectsBranchBalance); its own status lifecycle, so the status filter applies (Pending =
    // draft + submitted). Only approved ones move the balance — the row says so by its status.
    want("Expense") ? prisma.companyExpense.findMany({ where: { branchId, affectsBranchBalance: true, ...dateWhere, ...(filters.status === "approved" ? { status: "approved" } : filters.status === "pending" ? { status: { in: ["draft", "submitted"] } } : {}) }, orderBy, take }) : none<never>(),
    // Supplier / Declarer payments attributed to this branch (2026-11-28) — read through the Branch relation; approved ones reduce its balance.
    want("Attributed Payment") ? prisma.branch.findUnique({ where: { id: branchId }, select: {
      supplierPayments: { where: { affectsBranchBalance: true, kind: "payment", ...dateWhere, ...statusWhere }, orderBy, take, include: { supplier: { select: { name: true } } } },
      declarerPayments: { where: { affectsBranchBalance: true, ...dateWhere, ...statusWhere }, orderBy, take, include: { declarer: { select: { name: true } } } },
      // Transport / driver payments and General Expenses paid with this branch's money (2026-12-03). A General Expense has its own status lifecycle (Pending = draft + submitted).
      transportPayments: { where: { affectsBranchBalance: true, ...dateWhere, ...statusWhere }, orderBy, take, include: { transport: { select: { seq: true, transporterName: true } } } },
      driverPayments: { where: { affectsBranchBalance: true, ...dateWhere, ...statusWhere }, orderBy, take, include: { driver: { select: { name: true } } } },
      paidExpenses: { where: { ...dateWhere, ...(filters.status === "approved" ? { status: "approved" } : filters.status === "pending" ? { status: { in: ["draft", "submitted"] } } : {}) }, orderBy, take, include: { category: { select: { name: true } } } },
    } }).then((b) => {
      const two = (r: { amount: number; currency: string }) => ({ amountCdf: r.currency === "CDF" ? r.amount : 0, amountUsd: r.currency === "USD" ? r.amount : 0 });
      return [
        ...(b?.supplierPayments ?? []).map((p) => ({ ...p, ref: p.referenceNumber || paymentNumber(p.seq), party: p.supplier.name })),
        ...(b?.declarerPayments ?? []).map((p) => ({ ...p, ref: p.referenceNumber || paymentNumber(p.seq), party: p.declarer.name })),
        ...(b?.transportPayments ?? []).map((p) => ({ id: p.id, ref: p.referenceNumber || paymentNumber(p.seq), party: `Transport — ${p.transport.transporterName || p.transport.seq}`, date: p.date, status: p.status, createdAt: p.createdAt, ...two(p) })),
        ...(b?.driverPayments ?? []).map((p) => ({ id: p.id, ref: p.referenceNumber || paymentNumber(p.seq), party: `Driver — ${p.driver.name}`, date: p.date, status: p.status, createdAt: p.createdAt, ...two(p) })),
        ...(b?.paidExpenses ?? []).map((e) => ({ id: e.id, ref: companyExpenseNumber(e.seq), party: `General Expense — ${e.category.name}`, date: e.date, status: e.status, createdAt: e.createdAt, ...two(e) })),
      ];
    }) : Promise.resolve([]),
  ]);
  const rows: BranchTransactionRow[] = [
    ...attributed.map((p) => ({ id: p.id, kind: "Attributed Payment" as const, reference: `${p.ref} · ${p.party}`, date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd, status: labelOf(p.status), statusTone: toneOf(p.status), createdAt: p.createdAt })),
    ...payments.map((p) => ({ id: p.id, kind: "Branch Payment" as const, reference: branchPaymentNumber(p.seq), date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd, status: labelOf(p.status), statusTone: toneOf(p.status), createdAt: p.createdAt })),
    ...dispatches.map((d) => ({ id: d.id, kind: "Goods Dispatch" as const, reference: branchDispatchNumber(d.seq), date: fmtDateInput(d.date), amountCdf: d.currency === "CDF" ? d.totalValue : 0, amountUsd: d.currency === "USD" ? d.totalValue : 0, status: labelOf(d.status), statusTone: toneOf(d.status), createdAt: d.createdAt })),
    ...cashGiven.map((g) => ({ id: g.id, kind: "Give Cash" as const, reference: branchCashGivenNumber(g.seq), date: fmtDateInput(g.date), amountCdf: g.amountCdf, amountUsd: g.amountUsd, status: labelOf(g.status), statusTone: toneOf(g.status), createdAt: g.createdAt })),
    ...settlements.map((s) => ({ id: s.id, kind: "Goods Settlement" as const, reference: branchGoodsSettlementNumber(s.seq), date: fmtDateInput(s.date), amountCdf: s.amountCdf || (s.currency === "CDF" ? s.totalValue : 0), amountUsd: s.amountUsd || (s.currency === "USD" ? s.totalValue : 0), status: labelOf(s.status), statusTone: toneOf(s.status), createdAt: s.createdAt })),
    // FROM side shows "→ other" (outgoing), TO side "← other" (incoming) — the one BranchToBranchPayment row, read from either end.
    ...transfers.map((t) => ({ id: t.id, kind: "Branch-to-Branch Payment" as const, reference: `${t.referenceNumber || branchToBranchNumber(t.seq)} · ${t.fromBranchId === branchId ? `→ ${t.toBranch.name}` : `← ${t.fromBranch.name}`}`, date: fmtDateInput(t.date), amountCdf: t.amountCdf, amountUsd: t.amountUsd, status: labelOf(t.status), statusTone: toneOf(t.status), createdAt: t.createdAt })),
    ...reports.map((r) => ({ id: r.id, kind: "Daily Report" as const, reference: reportNumber(r.branch.name, r.date), date: fmtDateInput(r.date), amountCdf: r.cashCdf, amountUsd: r.cashUsd, status: r.status === "approved" ? "Approved" : "Submitted", statusTone: (r.status === "approved" ? "approved" : "pending") as BranchTransactionRow["statusTone"], createdAt: r.createdAt })),
    ...companyExpenses.map((e) => ({ id: e.id, kind: "Expense" as const, reference: companyExpenseNumber(e.seq), date: fmtDateInput(e.date), amountCdf: e.currency === "CDF" ? e.amount : 0, amountUsd: e.currency === "USD" ? e.amount : 0, status: labelOf(e.status), statusTone: toneOf(e.status), createdAt: e.createdAt })),
    // Reporting-only — listed for visibility, exactly like the Daily Report shows it; never a balance/cash figure.
    ...expenses.map((e) => ({ id: e.id, kind: "Branch Expense" as const, reference: branchExpenseNumber(e.seq), date: fmtDateInput(e.report.date), amountCdf: e.currency === "CDF" ? e.amount : 0, amountUsd: e.currency === "USD" ? e.amount : 0, status: "Reported", statusTone: "pending" as const, createdAt: e.report.createdAt })),
  ].map((r) => ({ ...r, relative: timeAgo(r.createdAt) }));
  const q = (filters.q ?? "").trim().toLowerCase();
  const filtered = q ? rows.filter((r) => r.reference.toLowerCase().includes(q) || branchKindLabel(r.kind).toLowerCase().includes(q) || r.kind.toLowerCase().includes(q)) : rows;
  filtered.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt.getTime() - a.createdAt.getTime()));
  return filtered.slice(0, limit);
}

// /branch-manager/daily-reports — the branch's own reports through the SAME include + row mapper
// the Daily Reports page, Load More and export use (lib/dailyReports.ts), so a report can never
// be mapped differently here. Submitted time is the row's real createdAt in the business timezone.
export async function getBranchDailyReportRows(branchId: string, tz: string, status: "" | "pending" | "approved" = "", take = 300) {
  const reports = await prisma.dailyReport.findMany({ where: { branchId, deletedAt: null, ...(status ? { status } : {}) }, orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }], include: DAILY_REPORT_INCLUDE, take });
  return reports.map((r) => ({ ...mapDailyReportRow(r), number: reportNumber(r.branch.name, r.date), submittedAt: formatLocalDateTime(r.createdAt, tz), approvedAtLabel: r.approvedAt ? formatLocalDateTime(r.approvedAt, tz) : null, approvedAtMs: r.approvedAt ? r.approvedAt.getTime() : null }));
}

export async function getBranchManagerDashboardData(userId: string, roleKey: string | null | undefined): Promise<BranchManagerDashboardData | null> {
  const branchRef = await getSingleAssignedBranch(userId, roleKey);
  if (!branchRef) return null;
  const access = await getBranchAccess(userId, roleKey);
  // Belt-and-braces: the branch came from this user's own assignment, but assert it anyway.
  if (access.allBranches || !access.branchIds.includes(branchRef.id)) return null;
  const [branch, tz, createReport, editReport, branchCreate, viewFinance] = await Promise.all([
    prisma.branch.findUnique({ where: { id: branchRef.id }, select: { id: true, name: true, manager: true, notes: true, active: true, type: true, createdAt: true } }),
    getConfiguredTimezone(),
    hasPermission(userId, "daily-reports", "create"),
    hasPermission(userId, "daily-reports", "edit"),
    hasPermission(userId, "branches", "create"),
    hasPermission(userId, "finance", "view"),
  ]);
  if (!branch) return null;
  const today = startOfToday(tz);
  const monthFrom = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const monthTo = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  const monthLabel = formatLocalMonthLabel(monthFrom, tz);

  const [kpis, rank, latestReport, performance, transactions, activity] = await Promise.all([
    settle((async (): Promise<BranchManagerKpis> => {
      const [balances, cash, stock] = await Promise.all([
        getBranchesWithGoodsBalances([branch.id], undefined, true),
        viewFinance ? getAvailableCash() : Promise.resolve(null),
        getBranchStockRowsForBranches([branch.id]),
      ]);
      const b = balances[0];
      const rows = stock.get(branch.id) ?? [];
      let units = 0, valueCdf = 0, valueUsd = 0;
      for (const r of rows) { units += r.quantity; valueCdf += r.stockValueCdf; valueUsd += r.stockValueUsd; }
      return { balanceCdf: b?.balanceCdf ?? 0, balanceUsd: b?.balanceUsd ?? 0, availableCash: cash ? { cdf: cash.cdf, usd: cash.usd } : null, goodsUnits: units, stockValueCdf: valueCdf, stockValueUsd: valueUsd };
    })()),
    settle((async (): Promise<BranchManagerRank> => {
      // The Admin Dashboard's "Top Performing Branches" ranking, unchanged and unscoped (a rank is
      // only meaningful against every branch) — only THIS branch's position and the count leave here.
      const rows = await getAllTimeBranchPerformance();
      const mine = rows.find((r) => r.id === branch.id);
      return mine ? { rank: mine.rank, total: rows.length, period: "All-time" } : null;
    })()),
    settle((async (): Promise<BranchManagerLatestReport> => {
      const r = await prisma.dailyReport.findFirst({ where: { branchId: branch.id, deletedAt: null }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], include: { expenses: true, createdBy: { select: { name: true } } } });
      if (!r) return null;
      let expensesCdf = 0, expensesUsd = 0;
      for (const e of r.expenses) { if (e.currency === "USD") expensesUsd += e.amount; else expensesCdf += e.amount; }
      return {
        id: r.id, number: reportNumber(branch.name, r.date), date: fmtDateInput(r.date), status: r.status === "approved" ? "approved" : "pending",
        cashCdf: r.cashCdf, cashUsd: r.cashUsd, expensesCdf, expensesUsd,
        submittedAt: formatLocalDateTime(r.createdAt, tz), submittedBy: r.createdBy?.name ?? "—", locked: r.locked,
      };
    })()),
    settle((async (): Promise<BranchManagerPerformance> => {
      const [b] = await getBranchesWithGoodsBalances([branch.id], { from: monthFrom, to: monthTo }, true);
      return { month: monthLabel, paidCdf: b?.paidCdf ?? 0, givenCdf: b?.givenCdf ?? 0, dispatchedCdf: b?.dispatchedCdf ?? 0, settledCdf: b?.settledCdf ?? 0 };
    })()),
    settle(getBranchTransactionsFeed(branch.id, 10)),
    // Latest Activity = the newest 5 by the real creation instant (what "2 hours ago" means).
    settle(getBranchTransactionsFeed(branch.id, 10).then((rows) => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 5))),
  ]);

  return { branch, kpis, rank, latestReport, performance, transactions, activity, permissions: { createReport, editReport, branchCreate, viewFinance }, tz };
}
