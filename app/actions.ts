"use server";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { redirect } from "next/navigation";
import { getCurrentUser, destroySession, isDatabaseConnectionError } from "@/lib/session";
import { setSetting } from "@/lib/settings";
import { requirePermission, hasPermission, ADMIN_TIER_ROLE_KEYS, canManageOpeningBalance, canManageMonthlyProfit, canApproveDailyReports, MODULES, ACTIONS, roleDefaultMap, type Module, type Action, type RoleKey } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { getReportTable, reportRequiredModule, parseReportFilters, canAccessReportExport, resolveReportBranchFilters, ReportBranchAccessError, type ReportFilters } from "@/lib/reports";
import { saveGeneratedReport, softDeleteGeneratedReport } from "@/lib/reportHistory";
import { getBranchDetail as fetchBranchDetail, getSupplierDetail as getSupplierDetailData, getSupplierIdsWithBalance, getSupplierBalanceOnly, getAvailableCash, getOverallCashCollected, getBranchGoodsBalanceOnly, getBranchGoodsDetail, getSuppliersWithBalances, getLowStockProducts, startOfToday, addDays, foldBranchGoodsBalance, BRANCH_EXPENSE_FOLD_WHERE, loadBranchAttributedPayments, foldOpeningBalance, getCashLedger, validateConversionAmounts, conversionDirectionLabel, DEFAULT_CONVERSION_TYPE, type ConversionType } from "@/lib/metrics";
import { applyCurrencySettlementDirection, deriveBranchPaymentFlowDirection, computeBranchGoodsSettlementEffect, computeCustomerSaleEffect, computeCustomerPaymentEffect, computeBranchExpenseEffect, convertOneWay, validateBothCurrencyPaymentAmounts, type SettlementDirection } from "@/lib/currencySettlementMath";
import { supplierPaymentAccountSign, branchPaymentAccountSign, OPENING_CONVENTION_BUSINESS } from "@/lib/accountSigns";
import { editedBranchTreatment } from "@/lib/paymentTreatment";
import {
  findDueTaskNotifications, getTaskDetail, getTaskList, logTaskActivity, getTaskActivityLog, computeNextReminderDate,
  TASK_CATEGORY_LABELS,
} from "@/lib/tasks";
import {
  getLiveCashCollected, getGoalDetail, getGoalList, logGoalActivity, captureGoalBaselineIfApplicable,
  getDebtReductionProgress, getBranchExpansionProgress, getGoalActivityLog,
  GOAL_CATEGORY_LABELS, GOAL_STATUS_LABELS, isGoalOverdue,
} from "@/lib/goals";
import { withAdvisoryLock, withAdvisoryLocks, LOCK, RejectedError } from "@/lib/txRetry";
import { BRANCH_MANAGER_ROLE_KEY, BRANCH_DISPATCH_EDITABLE_STATUSES, resolveHeadOfficeDispatchPrices, lockSettlementUnitValues, isBranchManagerRole } from "@/lib/branchPriceLock";
import { checkDeclarerStockReduction } from "@/lib/distribution";
import { buildDeclarerStockExport, buildCentralStockExport } from "@/lib/inventoryExport";
import { previewFifoDraws, fifoLineCost, replayFifo, type FifoDraw, type FifoResult } from "@/lib/declarerFifo";
import { isCurrencyCode } from "@/lib/currencyOptions";
import { declarerValuationIn } from "@/lib/declarerStockCost";
import { declarerDispatchReversalHint, CENTRAL_STOCK_REVERSAL_HINT, qtyText } from "@/lib/stockGuardMessages";
import { getCentralStockPrices, getDispatchProductOptions, getProductStockStats, getProductTransactionHistoryPage, getCentralBranch, checkPurchaseStockReduction, checkCentralStockAvailability, getCentralStockAvailability, getCentralCarryingUnitCosts, getBranchStockOptions, getStockReceiptDispatchesForBranchDate, confirmDispatchesReceived, getWarehouseStockMaps, getWarehouseStockRowsForWarehouses, centralStockQuantity, type PrismaOrTx, type StockReceiptDispatchRow } from "@/lib/distribution";
import { getDeclarersWithBalances, getDeclarerStockOptions, checkDeclarerDispatchStock, foldDeclarerBalance, getDeclarerCharges, relevantCharges, declarationAllocationFor, prepareDeclarationAmendment, guardEstablishedCharges, getDeclarerPurchaseOptions, getDeclarationLinesForPurchase, getDeclarerDetail, relevantSince, getDeclarerOpeningStockRows, getDeclarerProductStockDetail, getDeclarerStockMap, getDeclarerStockByDeclarer, loadDeclarerFifoInputs } from "@/lib/declarers";
import { declarerAdjustmentError, signedAdjustmentQuantity } from "@/lib/declarerStockAdjustment";
import { getDrivers, getActiveDrivers } from "@/lib/drivers";
import { foldCustomerBalance, relevantSinceCustomer, getCustomerSaleOptions, getSaleLinesForSale, getCustomerDetail } from "@/lib/customers";
import { dailyReportsWhere, goodsSettlementsWhere, branchGoodsDispatchesWhere, branchCashGivenWhere, supplierPurchasesWhere, supplierPaymentsWhere, declarerPaymentsWhere, goodsReceivedWhere, customerSalesWhere, customerPaymentsWhere, branchGoodsSettlementsWhere, type BranchToBranchExportFilters, type BranchCashGivenExportFilters, type BranchGoodsDispatchExportFilters, type BranchGoodsSettlementExportFilters, type CustomerPaymentsExportFilters, type CustomerSalesExportFilters, type DailyReportsExportFilters, type DeclarerPaymentsExportFilters, type GoodsReceivedExportFilters, type GoodsSettlementsExportFilters, type SupplierPaymentsExportFilters, type SupplierPurchasesExportFilters } from "@/lib/listFilters";
import { syncLineTransport, validateLineTransport, lineTransportTotal, carryOverLineTransport, resolveLineTransportAmount, LineTransportError, type LineTransportMeta, type LineTransportResult } from "@/lib/lineTransport";
import { checkBranchAccess, checkRegularBranchAccess, getBranchAccess, canAccessBranch, getSingleAssignedBranch, branchWhere, branchIdWhere, type BranchAccess } from "@/lib/branchAccess";
import { normalizePaymentCharges, defaultChargeCurrency, paymentCurrencies, type ChargeCurrency } from "@/lib/paymentChargesMath";
import { syncPaymentChargeExpense, chargeFundingFor, syncCashCollectionCharge, removeCancelledChargeExpense, removeAllChargeExpenses, cancelPaymentChargeExpense, PAYMENT_CHARGES_CATEGORY, type ChargeSync } from "@/lib/paymentCharges";
import { DAILY_REPORT_INCLUDE, mapDailyReportRow } from "@/lib/dailyReports";
import { checkRateLimit } from "@/lib/rateLimit";
import {
  notifyUsers, resolveAdminTierUserIds, getUnreadCount, getNotificationHistoryPage, markRead, markAllRead,
  getRequiresActionItems, getRecentNotificationTypeCounts,
} from "@/lib/notifications";
import { declarerDispatchNumber, fmt, fmtDate, fmtDateInput, fmtQty, money, unitMoney, paymentNumber, companyExpenseNumber, goodsSettlementNumber, branchDispatchNumber, branchPaymentNumber, branchCashGivenNumber, declarerStockAdjustmentNumber, branchToBranchNumber, branchGoodsSettlementNumber, reportNumber, parseBusinessDate, warehouseDisplayName } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime, formatLocalDateTime, parseZonedDateTime, formatLocalDateStamp, businessDayEndNow, startOfDayInZone, endOfDayInZone, civilTimeInZone, businessDateOfInstant } from "@/lib/timezone";
import { getPerfEntries, getOperationStats, withPerf, type PerfEntry, type OperationStat } from "@/lib/perfMonitor";
export type { PerfEntry, OperationStat };
import { calculateLineTotal } from "@/lib/calc";
import { getCompanyExpenseDetail as getCompanyExpenseDetailData, getExpenseCategoryTotals } from "@/lib/expenses";
import { financeRateOn, getFinanceRateHistory } from "@/lib/expenseCurrency";
import { getFinanceRateForDate } from "@/lib/expenses";
import { audit, auditChange, requestMeta, actorRole } from "@/lib/audit";
import { isValidBusinessDate } from "@/lib/businessDate";
import { futureTransactionDateError } from "@/lib/futureDatePolicy";
import { normalizeBranchCategoryName, branchCategoryNameKey } from "@/lib/branchExpenseRecords";
import { openingAmountsAsOf } from "@/lib/openingEligibility";
import { revalidatePath } from "next/cache";
import { getSupplierStatement, getAllSuppliersStatement, getBranchStatement, getAllBranchesStatement, getDeclarerStatement, getAllDeclarersStatement, getCustomerStatement, getAllCustomersStatement, resolveDateRange as resolveStatementDateRange, type DateRangePreset as StatementDateRangePreset, type AllBranchesStatement } from "@/lib/statementReport";
import { saveStatementSnapshot, type StatementFilters } from "@/lib/statementHistory";
import { runSystemHealthCheck } from "@/lib/healthCheck";
import { fetchMergedBranchPayments, type BranchPaymentMergedRow } from "@/lib/branchPaymentsList";
import { fetchBranchTransfers, type BranchTransferRow } from "@/lib/branchTransfers";
import { BRANCH_PAYMENT_SOURCE, resolveBranchPaymentLink, recomputeLinkedDailyReportTotals, syncApprovalToLinkedPayments, syncApprovalToLinkedReport, createLinkedBranchPaymentForReport, dailyReportCashUpdateData, captureRevenueRate } from "@/lib/branchDailyLink";
import { recentSubmitWindow, DUPLICATE_SUBMIT_ERROR } from "@/lib/dedup";
import { recordStockPriceChange, type StockPriceChangeInput } from "@/lib/stockPriceChange";
import { PROFIT_ADJUSTMENT_TYPES, PROFIT_ADJUSTMENT_TYPE_LABELS, signedAdjustmentAmount, type ProfitAdjustmentType } from "@/lib/profitAdjustmentMath";
import { MONTH_NAMES } from "@/lib/branchPerformanceReport";
import { getCurrentExchangeRate } from "@/lib/currencySettlement";
import { NO_FINANCE_RATE_ERROR, INVALID_RATE_ERROR } from "@/lib/transportRate";
import { validRate, getActiveFinanceRate } from "@/lib/rateResolution";
import { EXPENSE_NOTES_MAX, EXPENSE_DESCRIPTION_MAX } from "@/lib/expenseLimits";
import { categoryNameError, normalizeCategoryName, findDuplicateCategory } from "@/lib/expenseCategoryName";
import { getTransportPayableRows, getTransportOpeningBalances, transportNumber, transportPaymentNumber, transportPaymentAmountError, buildTransporterStatement, getTransportDetail, resolveTransporterName, dispatchDriverSnapshot, allocateDriverPayment, driverPaymentNumber } from "@/lib/transport";
import { transportNameEditable, normalizeTransportText } from "@/lib/transportEdit";
import { goodsReturnedValue, settlementEffectAmounts, unitCostInCurrency, goodsSettlementError } from "@/lib/goodsSettlementTotals";

// getCurrentUser() already returns null for a locked/deactivated account (see lib/session.ts),
// so a lock takes effect immediately here too, without needing a separate check. Redirects
// (rather than throws) when not authenticated, and also recovers gracefully if the database
// itself is unreachable — both cases sign the user out and send them to /os instead of
// leaving a server action's rejected promise unhandled on the client.
async function requireUser() {
  let user;
  try {
    user = await getCurrentUser();
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    await destroySession();
    redirect("/os");
  }
  if (!user) redirect("/os");
  return user;
}

// Every hard-delete action re-verifies the ACTING user's own password before proceeding —
// a permission check alone only proves the session is valid, not that the person at the
// keyboard right now is who they claim to be for a permanent, unrecoverable action. Returns
// a boolean (rather than throwing) so callers can return a graceful { ok: false, error }
// instead of an unhandled rejection reaching the UI.
async function verifyOwnPassword(user: { passwordHash: string }, password: string): Promise<boolean> {
  return bcrypt.compare(password || "", user.passwordHash);
}
const WRONG_PASSWORD_ERROR = "Password is incorrect.";

// Moved to lib/dedup.ts (2026-09-19) so a plain lib file (lib/branchDailyLink.ts) can share the
// exact same guard — see that file's own header comment.

// Optimistic-concurrency rejection — every editable financial model carries a `version` column
// (see SupplierPayment.version's schema comment) that a save must match in its WHERE clause,
// incrementing it on success. A 0-row update means someone else's save landed first; this is
// shown instead of silently overwriting their change or silently discarding the current user's
// own edits. Never auto-merged, never auto-retried — the user must explicitly refresh and redo
// their change against the current data.
// Also returned when a record's state changed between an action's precondition read and its
// write (2026-09-24 maintenance audit): every edit/delete of an approvable financial record now
// re-asserts that precondition (locked:false / status / voidedAt) INSIDE the write itself, so an
// approval landing in that window makes the write a no-op instead of editing or deleting an
// approved record. Approvals do not bump `version`, which is why the claim carries the state too.
// PAYMENT CHARGES (2026-10-30) — audit trail of the linked "Operating Expenses" (was "Bank & Transaction Charges") expense an approval creates / a reversal cancels. The charge itself
// is written by lib/paymentCharges.ts inside the payment's own transaction; this only records it, once per real change (a "none" result logs nothing).
async function auditChargeSync(userId: string, sync: ChargeSync, text: string) {
  if (sync.action === "none" || !sync.seq) return;
  const verb = sync.action === "created" ? "create" : sync.action === "updated" ? "update" : "cancel";
  await audit(userId, verb, "CompanyExpense", `${companyExpenseNumber(sync.seq)} — ${PAYMENT_CHARGES_CATEGORY} ${sync.action === "cancelled" ? "cancelled with its payment" : "recorded from its approved payment"}: ${text}`);
}
const chargesText = (charges: number, currency: string) => (charges > 0 ? ` · charges ${money(charges, currency as "CDF" | "USD")}` : "");

const STALE_VERSION_ERROR = "This record was updated by another user. Please refresh and review the latest changes before saving.";

// Available Cash is allowed to go negative — no approval (Supplier Payment, Company Expense,
// Currency Conversion) is ever blocked for exceeding it. This is the one place that flags it
// afterward, in the audit trail, so a negative-causing transaction is still fully visible
// without having stopped it. Appended to an audit detail string, not a standalone message.
const PAYMENT_CHARGE_MANAGED_ERROR = "This expense records the transaction charges of a payment and is managed by that payment — unapprove the payment to reverse it.";
function negativeBalanceNote(...balancesAffected: number[]): string {
  return balancesAffected.some((n) => n < 0) ? " — Resulted in Negative Cash Balance" : "";
}

// Called by IdleTimeoutMonitor whenever it detects real user activity — refreshes the
// session's lastActivityAt (via getCurrentUser's side effect) and reports whether the
// session is still alive, so the client can react immediately if it already timed out.
export async function touchSession() {
  const user = await getCurrentUser();
  return { ok: !!user };
}

// Used directly as the Sidebar's logout form action. Deliberately a Server Action (redirect()
// from next/navigation) rather than a Route Handler building its own absolute URL — behind a
// reverse proxy (e.g. Render), reconstructing a redirect target from the request's own URL can
// resolve to the proxy's internal host/port instead of the public one, sending the browser to
// an unreachable address. redirect() has no such problem: it's a framework-level navigation
// signal, never an absolute URL the server has to guess at.
// The user must be captured BEFORE destroySession() runs — it deletes the DB session row and
// clears the cookie, so there'd be nothing left to identify the actor for the audit entry after.
// The client-side Router Cache keys purely on URL, not on who's authenticated, so it has no
// idea this browser tab is about to stop belonging to this user. Busting the whole authenticated
// subtree on the way out (same as login() does on the way in — see that function's comment)
// means the very next login in this tab — by this user or a different one — can never replay a
// stale, previously-rendered Sidebar/nav from the session that's ending here.
export async function logout() {
  const user = await getCurrentUser();
  await destroySession();
  if (user) await audit(user.id, "logout", "User", `${user.name} signed out`, user.id);
  revalidatePath("/dashboard", "layout");
  redirect("/os");
}

// Same as logout(), but for the idle-timeout flow, which needs to tell the login page why the
// user landed there (see app/os/page.tsx's reason= handling).
export async function logoutWithReason(reason: string) {
  const user = await getCurrentUser();
  await destroySession();
  if (user) await audit(user.id, "logout", "User", `${user.name} signed out (${reason})`, user.id);
  revalidatePath("/dashboard", "layout");
  redirect(`/os?reason=${encodeURIComponent(reason)}`);
}

export type ReportInput = {
  branchId: string;
  date: string; // yyyy-mm-dd
  note: string;
  // Branch Payment step (2026-09-19 "Daily Report Stock Receipt + Branch Payment Flow") —
  // replaces the old raw cashCdf/cashUsd numbers the wizard used to collect directly. Omitted (or
  // both amounts 0/blank) means "no payment today" — preserves the pre-existing "0/0, still a
  // valid report" case exactly, since a branch that collected nothing must still be able to file
  // a report. Whenever an amount IS given, this creates ONE real BranchPayment row using the
  // exact same validation/currency math createBranchPayment itself uses (see
  // createLinkedBranchPaymentForReport in lib/branchDailyLink.ts) — never a second, parallel
  // calculation — linked to this report via BranchPayment.dailyReportId. The report's own cashCdf/cashUsd are simply that
  // payment's amounts, so they can never disagree with what Branch Payments shows.
  payment?: { amountCdf: number; amountUsd: number; exchangeRate: number; method: string; referenceNumber: string; notes: string };
  // No `expenses` (2026-09-27): the Daily Report workflow no longer collects Branch Expenses. The
  // BranchExpense model and every row already saved stay exactly as they are (see the carry-over
  // in createDailyReport's resubmit path); nothing here creates one any more.
};

export async function createDailyReport(input: ReportInput) {
  const user = await requirePermission("daily-reports", "create");
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
  if (branchError) return branchError;
  const date = parseBusinessDate(input.date);
  const hasPayment = !!input.payment && ((Number(input.payment.amountCdf) || 0) > 0 || (Number(input.payment.amountUsd) || 0) > 0);

  const existing = await prisma.dailyReport.findUnique({ where: { branchId_date: { branchId: input.branchId, date } }, include: { branchPayments: { select: { id: true } } } });
  if (existing?.locked) return { ok: false, error: "This report is already approved and locked." };
  if (existing?.deletedAt) return { ok: false, error: "A report for this branch and date is in the Trash. Restore or permanently delete it first." };
  // A report that already carries a REAL linked Branch Payment (only possible via this same
  // wizard, once submitted) must never be silently replaced — the resubmit-delete-recreate below
  // would unlink (never delete) that payment while this call creates a brand new one, double-
  // counting cash exactly like §19 forbids. A payment-sourced SHELL report (source ===
  // BRANCH_PAYMENT_SOURCE, created automatically by a STANDALONE Branch Payment with no wizard
  // involved — see resolveBranchPaymentLink) is a different, pre-existing case: that one is
  // SUPPOSED to be supersedable, see supersedesPaymentReport below.
  if (existing && !existing.locked && !existing.deletedAt && existing.source !== BRANCH_PAYMENT_SOURCE && existing.branchPayments.length > 0) {
    return { ok: false, error: "This report already has a Cash Collection linked to it. Resubmitting would orphan it. Edit or delete the linked record under Cash Collections first, or ask an admin to unlock/adjust this report instead." };
  }

  // Resubmitting the same branch/date (existing is still pending, no linked payment per the guard
  // above) replaces the prior attempt outright — but StockReceipt.reportId is onDelete: SetNull,
  // not Cascade (see schema), so a bare dailyReport.delete() would leave an OLDER submission's
  // product receipts orphaned with reportId=null instead of gone, permanently double-counting
  // toward branch/warehouse stock (getBranchStockRowsForBranches sums every StockReceipt with no
  // reportId/existence filter). Explicitly deleting them first, in the same transaction as the
  // delete+recreate, closes that gap — mirroring the cleanup updateGoodsReceipt already does for
  // its own StockReceipt rows. (DailyReportReceiptLine needs no equivalent cleanup — it's
  // onDelete: Cascade.)
  // Reverse of Branch Payment's own linking: this branch/date's existing report (if any) was
  // auto-created FROM one or more Branch Payments (see lib/branchDailyLink.ts) — surfaced back to
  // the caller as an informational note, not a block, since a real manually-typed report is
  // allowed to supersede an auto-derived one. onDelete: SetNull on BranchPayment.dailyReportId
  // means the resubmit below (delete + recreate) automatically unlinks those payments rather
  // than leaving a dangling reference — they remain fully valid, standalone Branch Payment
  // transactions, never deleted.
  const supersedesPaymentReport = existing?.source === BRANCH_PAYMENT_SOURCE && !existing.locked;

  let report;
  try {
    report = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId, async (tx) => {
      // Historical Branch Expenses on the report being replaced (saved before the Expenses step
      // was removed) are reporting data that must survive the resubmit — dailyReport.delete()
      // cascades them, so they're read first and re-attached to the new report unchanged (same
      // seq / category / description / amount / currency / receiptUrl).
      const carriedExpenses = existing ? await tx.branchExpense.findMany({ where: { reportId: existing.id }, orderBy: { seq: "asc" } }) : [];
      if (existing) {
        await tx.stockReceipt.deleteMany({ where: { reportId: existing.id } });
        await tx.dailyReport.delete({ where: { id: existing.id } });
      }
      const created = await tx.dailyReport.create({
        data: {
          branchId: input.branchId,
          date,
          cashCdf: 0, cashUsd: 0, // set below once the linked payment (if any) is known
          note: input.note || "",
          status: "pending",
          createdById: user.id,
          expenses: { create: carriedExpenses.map((e) => ({ seq: e.seq, category: e.category, description: e.description, amount: e.amount, currency: e.currency, receiptUrl: e.receiptUrl })) },
        },
        include: { branch: true },
      });
      if (hasPayment) {
        const paymentResult = await createLinkedBranchPaymentForReport(tx, user.id, input.branchId, date, input.payment!, created.id);
        if ("error" in paymentResult) throw new RejectedError(paymentResult.error);
        // Historical rate snapshot (2026-11-04): taken once, here, when the CDF revenue is recorded — the rate entered on its payment, else the company rate now.
        const revenueRate = paymentResult.amountCdf > 0 ? await captureRevenueRate(tx, input.payment!.exchangeRate) : null;
        await tx.dailyReport.update({ where: { id: created.id }, data: { cashCdf: paymentResult.amountCdf, cashUsd: paymentResult.amountUsd, ...(revenueRate ? { exchangeRate: revenueRate } : {}) } });
      }
      return created;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    // Two concurrent submissions for the same branch/date both pass the findUnique check above
    // before either commits — the DB's own @@unique([branchId, date]) constraint is what
    // actually prevents the duplicate, surfacing here as a P2002 on whichever request loses the
    // race. Data integrity is already guaranteed either way; this just turns that into a clean
    // message instead of an unhandled 500.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { ok: false, error: "A report for this branch and date was just submitted — this looks like a duplicate. Refresh the page to see it." };
    }
    throw err;
  }

  await audit(user.id, "create", "DailyReport", `${report.branch.name} · ${input.date}`, undefined, report.branch.name);
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/branches");
  revalidatePath("/finance");
  return {
    ok: true, id: report.id,
    note: supersedesPaymentReport ? "This replaces daily reporting that was previously derived from a Cash Collection for this branch and date — the collection itself is untouched and still recorded under Cash Collection." : undefined,
  };
}

export type { StockReceiptDispatchLine, StockReceiptDispatchRow } from "@/lib/distribution";

// Daily Report Step 2 ("Stock In") renders the SAME RecordBranchDispatchForm as Branches → Goods
// Dispatched, saving through the SAME createBranchGoodsDispatch/updateBranchGoodsDispatch. This
// only loads what that form needs. canDispatch mirrors those two actions' own gate
// (requireBranchDispatchRecorder): "branches:create" OR — since 2026-09-23, so a Branch Manager's
// Step 2 is this form rather than the receipt-confirmation list — "daily-reports:create", which the
// requirePermission below already guarantees; plus the own-branch check. `existing` is this user's
// OWN still-draft dispatch for this exact branch + business date (the only draft a
// daily-reports-only recorder may edit — see updateBranchGoodsDispatch), so reopening the wizard
// edits that one instead of creating a second.
export async function getDailyReportDispatchFormContext(branchId: string, date: string) {
  const user = await requirePermission("daily-reports", "create");
  const denied = { canDispatch: false as const };
  if (!branchId || !date) return denied;
  if (await checkBranchAccess(user.id, user.roleRef?.key, branchId)) return denied;
  const [products, canCreateProduct, draft] = await Promise.all([
    getDispatchProductOptions(),
    hasPermission(user.id, "products", "create"),
    prisma.branchGoodsDispatch.findFirst({
      where: { branchId, date: parseBusinessDate(date), status: "draft", createdById: user.id },
      orderBy: { createdAt: "desc" }, include: { lines: true },
    }),
  ]);
  const existing = draft ? {
    id: draft.id, version: draft.version, branchId: draft.branchId, date: fmtDateInput(draft.date), currency: draft.currency, notes: draft.notes, exchangeRate: draft.exchangeRate,
    lines: draft.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice })),
  } : null;
  return { canDispatch: true as const, products, canCreateProduct, existing };
}

// Daily Report Step 2 ("Stock Receipts") — thin permission/branch-access wrapper around
// getStockReceiptDispatchesForBranchDate (lib/distribution.ts), which owns the actual query/
// bounding logic (see that function's own comment) so it stays plainly testable outside a
// "use server" request context.
export async function getPendingDispatchesForBranchDate(branchId: string, date: string): Promise<StockReceiptDispatchRow[]> {
  const user = await requirePermission("daily-reports", "view");
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, branchId);
  if (branchError) return [];
  return getStockReceiptDispatchesForBranchDate(branchId, date);
}

// The Branch Manager's own receipt acknowledgement (2026-09-19) — DELIBERATELY separate from
// approveBranchGoodsDispatch/rejectBranchGoodsDispatch above: those gate the ADMIN's financial
// approval lifecycle (branches:approve/edit) and are untouched by this. Gated by
// "daily-reports:create" (the same permission a Branch Manager already holds to submit their own
// report) plus the existing own-branch checkBranchAccess — never "branches:*", which a Branch
// Manager doesn't have (see ROLE_DEFAULTS.branch_manager). Applied immediately on click (not
// deferred to the wizard's final submit) so the confirmation survives even if the manager
// abandons the rest of the wizard, and so Admin sees it in real time on the original dispatch
// (§11). The actual read-filter-update lives in confirmDispatchesReceived (lib/distribution.ts —
// see its own comment for why it never creates a StockReceipt/StockMovement, §22).
export async function confirmBranchGoodsDispatchReceipt(ids: string[]): Promise<{ ok: boolean; error?: string }> {
  const user = await requirePermission("daily-reports", "create");
  if (ids.length === 0) return { ok: true };
  const branchIds = await prisma.branchGoodsDispatch.findMany({ where: { id: { in: ids } }, select: { branchId: true }, distinct: ["branchId"] });
  for (const { branchId } of branchIds) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, branchId);
    if (branchError) return branchError;
  }
  const confirmed = await confirmDispatchesReceived(ids, user.id);
  for (const d of confirmed) {
    await audit(user.id, "confirm-receipt", "BranchGoodsDispatch", `${branchDispatchNumber(d.seq)}: ${d.branchName} confirmed received by branch manager`);
  }
  revalidateBranchAccounts();
  revalidatePath("/reports-daily");
  return { ok: true };
}

export async function approveReport(id: string) {
  const user = await requirePermission("daily-reports", "approve");
  // Hard role rule (2026-09-23): a Branch Manager can never approve — even with a per-user
  // "approve" override — checked before anything is read or written. See canApproveDailyReports.
  if (!canApproveDailyReports(user.roleRef?.key, true)) return { ok: false, error: "Branch Managers cannot approve Daily Reports — an authorized approver must approve it." };
  const existing = await prisma.dailyReport.findUnique({ where: { id }, select: { branchId: true } });
  if (!existing) return { ok: false, error: "Report not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // Single approval status, not two independent ones — approving here also approves every
  // currently-linked, still-pending Branch Payment in the same transaction (see
  // syncApprovalToLinkedPayments's own comment). Same advisory lock approveBranchPayment itself
  // uses, since this can also mutate BranchPayment rows that feed the goods-ledger balance.
  const r = await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
    const report = await tx.dailyReport.update({ where: { id }, data: { status: "approved", locked: true, approvedAt: new Date(), approvedById: user.id }, include: { branch: true } });
    await syncApprovalToLinkedPayments(tx, id, true, user.id);
    return report;
  });
  await audit(user.id, "approve", "DailyReport", `${r.branch.name}`, undefined, r.branch.name);
  // Approval is the exact moment this report's cash starts counting toward Available Cash
  // (getAvailableCash/getOverallCashCollected filter on status: "approved") and toward branch
  // performance comparisons — /finance, /branches, and /monthly-branch-profit all read that.
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  revalidatePath("/branches");
  revalidatePath("/monthly-branch-profit");
  return { ok: true };
}

// Approved reports are locked by design (see approveReport) — unlocking is the deliberate,
// audited way to make an already-finalized report editable/deletable again.
export async function unlockReport(id: string) {
  const admin = await requirePermission("daily-reports", "edit");
  // Unlock is the reverse of approval (approved → pending) — the same hard role rule applies
  // (2026-09-23): a Branch Manager can neither approve nor un-approve a Daily Report.
  if (!canApproveDailyReports(admin.roleRef?.key, true)) return { ok: false, error: "Branch Managers cannot unlock an approved Daily Report — ask an authorized approver." };
  const existing = await prisma.dailyReport.findUnique({ where: { id }, select: { branchId: true } });
  if (!existing) return { ok: false, error: "Report not found." };
  const branchError = await checkBranchAccess(admin.id, admin.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // Mirrors approveReport — every linked Branch Payment goes back to pending too, in the same
  // transaction, the same advisory lock.
  const r = await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
    const report = await tx.dailyReport.update({ where: { id }, data: { status: "pending", locked: false, approvedAt: null, approvedById: null }, include: { branch: true } });
    await syncApprovalToLinkedPayments(tx, id, false, admin.id);
    return report;
  });
  await audit(admin.id, "unlock", "DailyReport", r.branch.name, undefined, r.branch.name);
  // Mirrors approveReport — unlocking pulls the report's cash back OUT of Available Cash and
  // branch performance comparisons just as surely as approving put it in.
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  revalidatePath("/branches");
  revalidatePath("/monthly-branch-profit");
  return { ok: true };
}

export type UpdateReportInput = {
  id: string; version: number; cashCdf: number; cashUsd: number; note: string;
  // No `expenses` (2026-09-27): editing a report never adds, changes or removes its Branch Expense
  // rows — historical ones are left exactly as saved.
};

export async function updateDailyReport(input: UpdateReportInput) {
  const admin = await requirePermission("daily-reports", "edit");
  if ((input.cashCdf || 0) < 0 || (input.cashUsd || 0) < 0) return { ok: false, error: "Cash amounts can't be negative." };
  const existing = await prisma.dailyReport.findUnique({ where: { id: input.id }, include: { branch: true, branchPayments: { select: { id: true } } } });
  if (!existing) return { ok: false, error: "Report not found." };
  if (existing.deletedAt) return { ok: false, error: "This report is in the Trash — restore it first." };
  if (existing.locked) return { ok: false, error: "This report is approved and locked. Unlock it first to make changes." };
  const branchError = await checkBranchAccess(admin.id, admin.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  // A report with one or more linked Branch Payments (2026-09-19 "Final Consistency Fix — Daily
  // Report Linked Branch Payment") has its cashCdf/cashUsd kept in sync with those payments' own
  // amounts by recomputeLinkedDailyReportTotals (lib/branchDailyLink.ts) — the ONE canonical
  // source (see BranchPayment.dailyReportId's own schema comment). Letting an admin overwrite
  // them independently here would desync this report's displayed cash from the real, unaffected
  // BranchPayment row(s) without touching the actual financial transaction — exactly the
  // inconsistency this fix closes. Editing cash for a linked report means editing the linked
  // Branch Payment itself (Branch Payments screen), never a second, competing number here. Note
  // is unrelated to the payment and stays freely editable either way. Never deletes,
  // recreates, or otherwise touches the linked BranchPayment row(s) as a side effect — this is a
  // pure "don't overwrite" guard, not a cascading update.
  const hasLinkedPayment = existing.branchPayments.length > 0;

  try {
    await prisma.$transaction(async (tx) => {
      const claim = await tx.dailyReport.updateMany({
        where: { id: input.id, version: input.version, locked: false },
        data: {
          ...dailyReportCashUpdateData(hasLinkedPayment, input.cashCdf || 0, input.cashUsd || 0),
          // The moment this report FIRST carries CDF → snapshot the company rate now. Immutable afterwards; a report that already held CDF (any report from before this column) is never back-filled.
          ...(!hasLinkedPayment && existing.exchangeRate == null && existing.cashCdf === 0 && (input.cashCdf || 0) > 0 ? { exchangeRate: await captureRevenueRate(tx, null) } : {}),
          note: input.note || "", version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(admin.id, "update", "DailyReport", existing.branch.name, undefined, existing.branch.name);
  // getBranchMetrics (lib/metrics.ts) reads today's report cash/expense/status live for /branches.
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  revalidatePath("/branches");
  return { ok: true };
}

// Doubles as "reject" for a Branch-Payment-linked report — DailyReport has no separate rejected
// status (only pending/approved, see the model's own comment), and trashing a still-pending
// report already achieves the same practical effect everywhere that matters: every dashboard/
// branch/reports query already filters deletedAt: null, so a trashed report's cash stops
// counting immediately, exactly like a genuine rejection would. Any linked Branch Payments are
// explicitly unlinked (never deleted — see BranchPayment.dailyReportId's own comment) so they
// go back to being standalone transactions, still fully visible under Branch Payment.
export async function softDeleteReport(id: string) {
  const admin = await requirePermission("daily-reports", "delete");
  const existing = await prisma.dailyReport.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Report not found." };
  if (existing.locked) return { ok: false, error: "This report is approved and locked. Unlock it first to delete." };
  const branchError = await checkBranchAccess(admin.id, admin.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  try {
    await prisma.$transaction(async (tx) => {
      const claim = await tx.dailyReport.updateMany({ where: { id, locked: false, deletedAt: null }, data: { deletedAt: new Date(), deletedById: admin.id } });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await tx.branchPayment.updateMany({ where: { dailyReportId: id }, data: { dailyReportId: null } });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(admin.id, "delete", "DailyReport", existing.branch.name, undefined, existing.branch.name);
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/reports-daily/trash");
  revalidatePath("/branches");
  return { ok: true };
}

export async function restoreReport(id: string) {
  const admin = await requirePermission("daily-reports", "delete");
  const existing = await prisma.dailyReport.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Report not found." };
  const branchError = await checkBranchAccess(admin.id, admin.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.dailyReport.update({ where: { id }, data: { deletedAt: null, deletedById: null } });
  await audit(admin.id, "restore", "DailyReport", existing.branch.name, undefined, existing.branch.name);
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/reports-daily/trash");
  revalidatePath("/branches");
  return { ok: true };
}

export async function permanentlyDeleteReport(id: string, password: string) {
  const admin = await requirePermission("daily-reports", "delete");
  if (!(await verifyOwnPassword(admin, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.dailyReport.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Report not found." };
  if (!existing.deletedAt) return { ok: false, error: "Only reports already in the Trash can be permanently deleted." };
  const branchError = await checkBranchAccess(admin.id, admin.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // Same orphan risk as createDailyReport's resubmit path — StockReceipt.report is
  // onDelete: SetNull, not Cascade, so a bare delete() would leave this report's product
  // receipts behind (reportId: null) still counting toward branch/warehouse stock forever.
  await prisma.$transaction(async (tx) => {
    await tx.stockReceipt.deleteMany({ where: { reportId: id } });
    await tx.dailyReport.delete({ where: { id } });
  });
  await audit(admin.id, "permanent-delete", "DailyReport", existing.branch.name, undefined, existing.branch.name);
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily/trash");
  return { ok: true };
}

const DAILY_REPORTS_PAGE_SIZE = 300;
const DAILY_REPORTS_EXPORT_CAP = 50_000;

export async function getDailyReportsPage(offset: number, filters: DailyReportsExportFilters = {}) {
  const user = await requirePermission("daily-reports", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const reports = await prisma.dailyReport.findMany({
    where: dailyReportsWhere(filters, access),
    orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    include: DAILY_REPORT_INCLUDE,
    skip: offset, take: DAILY_REPORTS_PAGE_SIZE + 1,
  });
  const hasMore = reports.length > DAILY_REPORTS_PAGE_SIZE;
  const items = reports.slice(0, DAILY_REPORTS_PAGE_SIZE).map(mapDailyReportRow);
  return { items, hasMore };
}


// The full-filtered-dataset counterpart to getDailyReportsPage above — used by
// DailyReportsTable's Export toolbar, never for the on-screen paginated list itself. Filter
// semantics mirror the table's own client-side filter exactly (q against branch/manager/creator,
// branchId, status, inclusive from/to date range).
export async function getDailyReportsExportData(filters: DailyReportsExportFilters = {}): Promise<{ columns: string[]; rows: (string | number)[][] }> {
  const user = await requirePermission("daily-reports", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = dailyReportsWhere(filters, access);
  const reports = await prisma.dailyReport.findMany({
    where, orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    include: DAILY_REPORT_INCLUDE,
    take: DAILY_REPORTS_EXPORT_CAP,
  });
  // No "Profit CDF" column (2026-09-22 "Branch Expenses must be reporting-only") — Branch
  // Expenses (Expenses CDF/USD) are reporting-only and never subtracted from Cash, so a profit
  // figure here would just restate Cash CDF under a misleading label.
  const rows = reports.map(mapDailyReportRow).map((r) => [
    reportNumber(r.branchName, r.date), fmtDate(r.date), r.branchName, r.branchManager,
    r.cashCdf, r.cashUsd, r.expCdf, r.expUsd, r.status, r.createdByName,
  ]);
  return { columns: ["Report #", "Date", "Branch", "Manager", "Cash CDF", "Cash USD", "Expenses CDF", "Expenses USD", "Status", "Created By"], rows };
}

export type ProductInput = {
  name: string; categoryId?: string; categoryName?: string; baseCost: number; currency: string; unit: string; barcode?: string; status: string;
  // The product's starting quantity before any real inventory transaction exists for it — see
  // Product.openingQuantity's own schema comment. Optional/omitted defaults to 0 (every existing
  // caller — e.g. ProductQuickEntry's quick-create — that doesn't pass this keeps working exactly
  // as before).
  openingQuantity?: number;
  // Reorder level — see Product.minimumStock's own schema comment and
  // lib/distribution.ts's computeStockStatus for the rule this feeds. Optional/omitted defaults
  // to 0 ("no threshold defined", never flagged Low Stock) — every existing caller that doesn't
  // pass this keeps working exactly as before.
  minimumStock?: number;
};

export async function createProduct(input: ProductInput) {
  const user = await requirePermission("products", "create");
  if (!input.name.trim()) return { ok: false, error: "Product name is required." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  if (input.baseCost < 0) return { ok: false, error: "Base cost can't be negative." };
  if (input.openingQuantity !== undefined && (!Number.isFinite(input.openingQuantity) || input.openingQuantity < 0)) {
    return { ok: false, error: "Opening quantity can't be negative." };
  }
  if (input.minimumStock !== undefined && (!Number.isFinite(input.minimumStock) || input.minimumStock < 0)) {
    return { ok: false, error: "Minimum stock can't be negative." };
  }
  let categoryId = input.categoryId || null;
  if (!categoryId && input.categoryName) {
    const cat = await prisma.category.upsert({ where: { name: input.categoryName }, update: {}, create: { name: input.categoryName } });
    categoryId = cat.id;
  }
  const p = await prisma.product.create({
    data: {
      name: input.name, categoryId, baseCost: input.baseCost || 0, currency: input.currency || "CDF", unit: input.unit || "Unit",
      barcode: input.barcode || null, status: input.status || "Active", openingQuantity: input.openingQuantity || 0,
      minimumStock: input.minimumStock || 0,
    },
  });
  await audit(user.id, "create", "Product", input.name);
  // /inventory's Stock Adjustment form queries prisma.product.findMany directly for its own
  // product dropdown.
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true, id: p.id };
}

export type ProductUpdateInput = Omit<ProductInput, "baseCost"> & {
  id: string;
  // Legacy field — Edit Product no longer edits Product.baseCost (2026-10-08). Accepted for older
  // callers but never written by updateProduct; the catalog base cost is whatever it already is.
  baseCost?: number;
  // SET NEW PRICE through Edit Product (2026-10-08): when the user changed the "Set New Price"
  // field, the requested Central Stock price and the current price the form showed. Routed to the
  // ONE canonical operation (setStockPrice → lib/stockPriceChange.ts): same lock, stale check,
  // validation, StockPriceChange row and audit entry as the Set New Price dialog. Omitted when the
  // field was left as it was, so a name/category/barcode edit never touches the price.
  // `declarerId` (2026-11-05, independent pricing): WHICH stock the price is for — null/omitted = Central Stock, a declarer id = THAT declarer's Declarer Stock only. The two locations keep separate price
  // events (StockPriceChange.declarerId), so a save here can only ever write the one location named.
  setNewPrice?: { unitCost: number; expectedUnitCost: number; declarerId?: string | null } | null;
};

// Edits an existing product in place — never creates a new catalogue entry. Tracks who made
// the change and when (updatedById/updatedAt), separately from createdAt, so the products
// list can show "last edited by X on Y" without conflating it with creation history.
export async function updateProduct(input: ProductUpdateInput) {
  const user = await requirePermission("products", "edit");
  if (!input.name.trim()) return { ok: false, error: "Product name is required." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  if (input.openingQuantity !== undefined && (!Number.isFinite(input.openingQuantity) || input.openingQuantity < 0)) {
    return { ok: false, error: "Opening quantity can't be negative." };
  }
  if (input.minimumStock !== undefined && (!Number.isFinite(input.minimumStock) || input.minimumStock < 0)) {
    return { ok: false, error: "Minimum stock can't be negative." };
  }
  const existing = await prisma.product.findUnique({ where: { id: input.id }, select: { id: true, currency: true } });
  if (!existing) return { ok: false, error: "Product not found." };
  // SET NEW PRICE first, through the canonical operation, so a refused price (stale dialog, nothing
  // on hand, invalid value, no permission) saves nothing at all — never "metadata saved but the
  // price silently didn't". The price is interpreted in the pool's own currency, so a currency
  // change and a price change are refused in the same save: change the currency first.
  if (input.setNewPrice) {
    if ((input.currency || "CDF") !== existing.currency) return { ok: false, error: "Save the currency change first, then set the new price in that currency." };
    if (!(await hasPermission(user.id, "inventory", "edit"))) return { ok: false, error: `Setting a ${input.setNewPrice.declarerId ? "Declarer Stock" : "Central Stock"} price needs the Inventory edit permission.` };
    const priced = await setStockPrice({ productId: input.id, declarerId: input.setNewPrice.declarerId || null, unitCost: input.setNewPrice.unitCost, expectedUnitCost: input.setNewPrice.expectedUnitCost, notes: "Set from Edit Product" });
    if (!priced.ok) return priced;
  }
  let categoryId = input.categoryId || null;
  if (!categoryId && input.categoryName) {
    const cat = await prisma.category.upsert({ where: { name: input.categoryName }, update: {}, create: { name: input.categoryName } });
    categoryId = cat.id;
  }
  // Product.baseCost is deliberately NOT written here any more (2026-10-08): the catalog base cost is
  // not the Central Stock price, and Edit Product's price field is Set New Price (above).
  await prisma.product.update({
    where: { id: input.id },
    data: {
      name: input.name, categoryId, currency: input.currency || "CDF",
      unit: input.unit || "Unit", barcode: input.barcode || null, status: input.status || "Active",
      ...(input.openingQuantity !== undefined ? { openingQuantity: input.openingQuantity } : {}),
      ...(input.minimumStock !== undefined ? { minimumStock: input.minimumStock } : {}),
      updatedAt: new Date(), updatedById: user.id,
    },
  });
  await audit(user.id, "update", "Product", input.name);
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true };
}

// ---- Product deletion (2026-10-19 "allow safe Central Stock product deletion") ----
// A product is a catalogue row that thirteen transaction/stock tables point at (schema: Product's
// relations — purchase lines, sale lines, stock receipts, movements, dispatch lines, settlement lines,
// branch prices, price changes, opening goods, distribution and daily-report lines). Several of
// those are `onDelete: Cascade` (StockReceipt, BranchPrice, DistributionLine) and the rest SetNull or
// Restrict — so a hard delete of a product WITH history would silently erase stock receipts and
// orphan the lines that reference it in purchases, sales, dispatches and reports. Rule: a product may
// be permanently deleted ONLY when nothing references it and it carries no opening quantity; any
// other product is protected and the supported alternative is the existing lifecycle status
// (Product.status "Inactive" — EditProductForm/updateProduct already own it), which hides it from
// pickers while every record that mentions it stays intact. The preview below tells the user exactly
// which, with counts, so the Delete button is never misleading.
export type ProductDeletionPreview = {
  ok: true; id: string; name: string; status: string; openingQuantity: number;
  blockers: { label: string; count: number }[];
  deletable: boolean;
} | { ok: false; error: string };

const PRODUCT_REFERENCE_LABELS: { key: string; label: string }[] = [
  { key: "purchaseLines", label: "Supplier purchase lines" }, { key: "declarerOpeningStock", label: "Declarer opening goods" },
  { key: "declarerDispatchLines", label: "Declarer dispatch lines" }, { key: "receipts", label: "Stock receipts" },
  { key: "movements", label: "Stock movements" }, { key: "declarerStockAdjustments", label: "Declarer stock adjustments" }, { key: "priceChanges", label: "Set New Price records" },
  { key: "branchDispatchLines", label: "Branch goods dispatch lines" }, { key: "branchSettlementLines", label: "Branch goods settlement lines" },
  { key: "goodsSettlementLines", label: "Supplier goods settlement lines" }, { key: "customerSaleLines", label: "Customer sale lines" },
  { key: "prices", label: "Branch selling prices" }, { key: "distributionLines", label: "Distribution lines" }, { key: "dailyReportReceiptLines", label: "Daily report receipt lines" },
];

export async function getProductDeletionPreview(productId: string): Promise<ProductDeletionPreview> {
  await requirePermission("products", "view");
  const p = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true, name: true, status: true, openingQuantity: true, _count: { select: Object.fromEntries(PRODUCT_REFERENCE_LABELS.map((r) => [r.key, true])) as Record<string, true> } },
  });
  if (!p) return { ok: false, error: "Product not found." };
  const counts = p._count as unknown as Record<string, number>;
  const blockers = PRODUCT_REFERENCE_LABELS.map((r) => ({ label: r.label, count: counts[r.key] ?? 0 })).filter((b) => b.count > 0);
  if (p.openingQuantity !== 0) blockers.push({ label: "Opening quantity on hand", count: p.openingQuantity });
  return { ok: true, id: p.id, name: p.name, status: p.status, openingQuantity: p.openingQuantity, blockers, deletable: blockers.length === 0 };
}

export async function deleteProduct(id: string, password: string): Promise<{ ok: true } | { ok: false; error: string; blockers?: { label: string; count: number }[] }> {
  const user = await requirePermission("products", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const preview = await getProductDeletionPreview(id);
  if (!preview.ok) return preview;
  if (!preview.deletable) {
    return { ok: false, blockers: preview.blockers, error: `${preview.name} can't be deleted — it is referenced by ${preview.blockers.map((b) => `${b.count} ${b.label.toLowerCase()}`).join(", ")}. Deleting it would break stock history and the transactions that mention it. Mark the product Inactive instead: it disappears from product pickers while every record stays intact.` };
  }
  try {
    // The database's own foreign keys are the last word: a reference created between the preview
    // and this delete is refused here (P2003), never cascaded through.
    const gone = await prisma.product.deleteMany({ where: { id, openingQuantity: 0, purchaseLines: { none: {} }, declarerOpeningStock: { none: {} }, declarerDispatchLines: { none: {} }, receipts: { none: {} }, movements: { none: {} }, declarerStockAdjustments: { none: {} }, priceChanges: { none: {} }, branchDispatchLines: { none: {} }, branchSettlementLines: { none: {} }, goodsSettlementLines: { none: {} }, customerSaleLines: { none: {} }, prices: { none: {} }, distributionLines: { none: {} }, dailyReportReceiptLines: { none: {} } } });
    if (gone.count === 0) return { ok: false, error: `${preview.name} was changed by someone else (a transaction now references it) — refresh and try again.` };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2003" || err.code === "P2014")) return { ok: false, error: `${preview.name} is referenced by other records and can't be deleted. Mark it Inactive instead.` };
    throw err;
  }
  await audit(user.id, "delete", "Product", preview.name);
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true };
}

// The supported alternative to deleting a product with history: its lifecycle status (the same field
// EditProductForm edits). products:edit, like every other product change; audited.
export async function setProductStatus(id: string, status: "Active" | "Inactive"): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requirePermission("products", "edit");
  if (status !== "Active" && status !== "Inactive") return { ok: false, error: "Status must be Active or Inactive." };
  const p = await prisma.product.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
  if (!p) return { ok: false, error: "Product not found." };
  if (p.status === status) return { ok: true };
  await prisma.product.update({ where: { id }, data: { status, updatedById: user.id } });
  await audit(user.id, "update", "Product", `${p.name}: status ${p.status} → ${status}`);
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true };
}

export async function updateSettings(input: Record<string, string>) {
  const user = await requirePermission("settings", "edit");
  for (const [k, v] of Object.entries(input)) await setSetting(k, v);
  await audit(user.id, "update", "Settings", Object.keys(input).join(", "));
  revalidatePath("/dashboard");
  revalidatePath("/settings");
  return { ok: true };
}

export type BranchInput = { name: string; manager: string; color: string; type: string };

// A branch's name/existence feeds every page with its own live branch dropdown/filter, not just
// /branches itself — Daily Reports (filing form), Monthly Branch Profit (entry picker), Reports
// (branch filter), and User Management (branch-assignment picker) all run their own
// prisma.branch.findMany() rather than reading through this layout's own list.
function revalidateBranches() {
  revalidatePath("/dashboard");
  revalidatePath("/branches");
  revalidatePath("/settings");
  revalidatePath("/reports-daily");
  revalidatePath("/monthly-branch-profit");
  revalidatePath("/reports");
  revalidatePath("/users");
  // Also run their own prisma.branch.findMany() for a branch selector/filter of their own —
  // same reasoning as the pages above.
  revalidatePath("/suppliers/payments");
  revalidatePath("/suppliers/goods-received");
  revalidatePath("/suppliers/reports");
  revalidatePath("/inventory");
  revalidatePath("/finance/expenses");
}

export async function createBranch(input: BranchInput) {
  const user = await requirePermission("branches", "create");
  // ADMIN TIER ONLY (2026-11-05): branches:create also opens branch payments / dispatches for roles like Branch Manager and Inventory Officer, but creating a NEW branch is a company-structure
  // decision — super_admin / general_admin / it_admin only (the same ADMIN_TIER_ROLE_KEYS rule user management uses), whatever the per-user permission matrix says.
  if (!ADMIN_TIER_ROLE_KEYS.includes((user.roleRef?.key ?? "") as RoleKey)) return { ok: false, error: "Only an administrator can create a new branch." };
  if (!input.name.trim()) return { ok: false, error: "Branch name is required." };
  const max = await prisma.branch.aggregate({ _max: { sortOrder: true } });
  const b = await prisma.branch.create({
    data: { name: input.name.trim(), manager: input.manager.trim(), color: input.color || "#0E7C6B", type: input.type || "branch", sortOrder: (max._max.sortOrder ?? 0) + 1 },
  });
  await audit(user.id, "create", "Branch", b.name);
  revalidateBranches();
  return { ok: true, id: b.id };
}

export type BranchUpdateInput = { id: string; name: string; manager: string; color: string; type: string };

export async function updateBranch(input: BranchUpdateInput) {
  const user = await requirePermission("branches", "edit");
  // Branch-level restriction (2026-11-05): a user limited to specific branches may only edit one of THEIR branches (all-branches users are unaffected, as before).
  const branchAccessError = await checkBranchAccess(user.id, user.roleRef?.key, input.id);
  if (branchAccessError) return branchAccessError;
  if (!input.name.trim()) return { ok: false, error: "Branch name is required." };
  const b = await prisma.branch.update({
    where: { id: input.id },
    data: { name: input.name.trim(), manager: input.manager.trim(), color: input.color || "#0E7C6B", type: input.type || "branch" },
  });
  await audit(user.id, "update", "Branch", b.name);
  revalidateBranches();
  return { ok: true, id: b.id };
}

// ---- Delete Branch (Danger Zone-adjacent — permanent, admin-tier only) ----
//
// A branch is never actually deleted while ANY operational record still references it — every
// relation on the Branch model below is checked, not just the "obvious" ones (Daily Reports,
// Branch Payments, Goods Dispatches), because several of them are configured `onDelete: Cascade`
// at the database level (BranchGoodsDispatch, BranchPayment, GoodsReceipt, SupplierPayment,
// Distribution/DistributionLine, CurrencySettlement, BranchGoodsOpeningBalance, UserBranch,
// BranchPrice) — a raw prisma.branch.delete() would silently cascade-wipe real financial/
// operational history through those relations without this check. Deliberately conservative:
// ANY related row of ANY kind blocks permanent deletion, even ones that might seem "safe" to
// cascade (e.g. a branch-specific price) — matching the spec's own "do not silently delete...
// ANY other branch-linked operational record."
const BRANCH_DEPENDENCY_LABELS: { key: keyof BranchDependencyCounts; label: string }[] = [
  { key: "userBranches", label: "Users assigned to this branch" },
  { key: "reports", label: "Daily Reports" },
  { key: "payments", label: "Cash Collections" },
  { key: "goodsDispatches", label: "Branch Goods Dispatches" },
  { key: "customerSales", label: "Customer Sales" },
  { key: "receipts", label: "Stock Receipts" },
  { key: "movements", label: "Stock Movements/Adjustments" },
  { key: "valuations", label: "Inventory Valuations" },
  { key: "goodsReceipts", label: "Goods Received records" },
  { key: "supplierPayments", label: "Supplier Payments made from this branch" },
  { key: "declarerPayments", label: "Declarer Payments made from this branch" },
  { key: "transportPayments", label: "Transport Payments made from this branch" },
  { key: "driverPayments", label: "Driver Payments made from this branch" },
  { key: "customerPayments", label: "Customer Payments recorded at this branch" },
  { key: "cashGiven", label: "Give Cash records" },
  { key: "transfersOut", label: "Branch to Branch payments sent" },
  { key: "transfersIn", label: "Branch to Branch payments received" },
  { key: "paidExpenses", label: "Expenses and charges paid by this branch" },
  { key: "goodsSettlements", label: "Supplier Goods Settlements" },
  { key: "distributionsFrom", label: "Warehouse Distributions (as source)" },
  { key: "distributionLines", label: "Distribution deliveries (as destination)" },
  { key: "companyExpenses", label: "Expenses" },
  { key: "monthlyProfits", label: "Monthly Branch Profit records" },
  { key: "currencySettlements", label: "Currency Settlements" },
  { key: "prices", label: "Branch-specific product prices" },
  { key: "tasks", label: "Tasks" },
  { key: "goals", label: "Goals" },
  { key: "openingBalance", label: "Branch Opening Balance (cash)" },
  { key: "goodsOpeningBalance", label: "Branch Goods Opening Balance" },
];

type BranchDependencyCounts = {
  userBranches: number; prices: number; reports: number; receipts: number; valuations: number; movements: number;
  goodsReceipts: number; supplierPayments: number; distributionsFrom: number; distributionLines: number;
  companyExpenses: number; monthlyProfits: number; goodsSettlements: number; goodsDispatches: number;
  payments: number; tasks: number; goals: number; currencySettlements: number; customerSales: number;
  openingBalance: number; goodsOpeningBalance: number;
  declarerPayments: number; transportPayments: number; driverPayments: number; customerPayments: number; cashGiven: number; transfersOut: number; transfersIn: number; paidExpenses: number;
};

async function getBranchDependencyCounts(branchId: string, client: typeof prisma | Prisma.TransactionClient = prisma): Promise<{ name: string; active: boolean; counts: BranchDependencyCounts } | null> {
  const branch = await client.branch.findUnique({
    where: { id: branchId },
    select: {
      name: true, active: true,
      _count: {
        select: {
          userBranches: true, prices: true, reports: true, receipts: true, valuations: true, movements: true,
          goodsReceipts: true, supplierPayments: true, distributionsFrom: true, distributionLines: true,
          companyExpenses: true, monthlyProfits: true, goodsSettlements: true, goodsDispatches: true,
          payments: true, tasks: true, goals: true, currencySettlements: true, customerSales: true,
          declarerPayments: true, transportPayments: true, driverPayments: true, customerPayments: true, cashGiven: true, transfersOut: true, transfersIn: true, paidExpenses: true,
        },
      },
      openingBalance: { select: { id: true } },
      goodsOpeningBalance: { select: { id: true } },
    },
  });
  if (!branch) return null;
  return {
    name: branch.name, active: branch.active,
    counts: { ...branch._count, openingBalance: branch.openingBalance ? 1 : 0, goodsOpeningBalance: branch.goodsOpeningBalance ? 1 : 0 },
  };
}

export type BranchDependencyPreview = {
  branchName: string; branchActive: boolean; hasDependents: boolean;
  dependents: { label: string; count: number }[];
};

export async function getBranchDeletionPreview(branchId: string): Promise<{ ok: true; preview: BranchDependencyPreview } | { ok: false; error: string }> {
  const user = await requirePermission("branches", "delete");
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) return { ok: false, error: "Only Administrators can delete a branch." };
  const branch = await getBranchDependencyCounts(branchId);
  if (!branch) return { ok: false, error: "Branch not found." };
  const dependents = BRANCH_DEPENDENCY_LABELS
    .map(({ key, label }) => ({ label, count: branch.counts[key] }))
    .filter((d) => d.count > 0);
  return { ok: true, preview: { branchName: branch.name, branchActive: branch.active, hasDependents: dependents.length > 0, dependents } };
}

// Shared by every party/master record whose delete flow can offer a real Delete-vs-Inactivate
// choice (Supplier, Declarer, Customer — see DeleteOrInactivateModal) — `canHardDelete` is false
// whenever ANY counted dependent is financial/accounting history that must never be
// cascade-deleted, which today is true for every dependent every one of these entities counts;
// it's a field (not a hardcoded assumption in the component) so a future entity with a genuinely
// safe-to-cascade dependency could report true without any UI change.
export type EntityDeletionPreview = {
  name: string; hasDependents: boolean; canHardDelete: boolean;
  // `hint` (optional, 2026-10-19): what the user can do about THIS dependency — e.g. an Opening
  // Goods Balance can be cleared from Edit Declarer, after which permanent deletion becomes
  // available; transaction history cannot, so Mark Inactive is the path. Rendered under the count
  // by DeleteOrInactivateModal; entities that don't supply one show the count alone.
  dependents: { label: string; count: number; hint?: string }[];
};

const DELETE_BRANCH_CONFIRM_PHRASE = "DELETE BRANCH";

export async function deleteBranch(branchId: string, confirmPhrase: string, password: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requirePermission("branches", "delete");
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) return { ok: false, error: "Only Administrators can delete a branch." };
  if (confirmPhrase !== DELETE_BRANCH_CONFIRM_PHRASE) return { ok: false, error: `Type "${DELETE_BRANCH_CONFIRM_PHRASE}" exactly to confirm.` };
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };

  try {
    const branchName = await prisma.$transaction(async (tx) => {
      // Re-read and re-check INSIDE the transaction, immediately before deleting — never trust a
      // dependency check made before this call started (a report/payment/dispatch could have been
      // created in between); this is what makes the check-then-delete pair atomic and race-safe.
      const branch = await getBranchDependencyCounts(branchId, tx);
      if (!branch) throw new Error("NOT_FOUND");
      const hasDependents = Object.values(branch.counts).some((n) => n > 0);
      if (hasDependents) throw new Error("HAS_DEPENDENTS");
      await tx.branch.delete({ where: { id: branchId } });
      return branch.name;
    });
    await audit(user.id, "delete", "Branch", `${branchName} permanently deleted`, undefined, branchName);
    revalidateBranches();
    return { ok: true };
  } catch (err) {
    if (err instanceof Error && err.message === "NOT_FOUND") return { ok: false, error: "Branch not found." };
    if (err instanceof Error && err.message === "HAS_DEPENDENTS") {
      return { ok: false, error: "This branch cannot be deleted because it has historical records. Deactivate/archive it instead." };
    }
    console.error("deleteBranch failed:", err);
    return { ok: false, error: "Unable to delete branch. Please try again." };
  }
}

// The offered alternative when permanent deletion is blocked — Branch.active already exists and
// is already read everywhere branch lists are built (getBranchAccess, getActiveBranchCount,
// dashboard/report queries all filter or display on it), so archiving a branch this way requires
// no schema change and is already consistently honored by the rest of the app. Deliberately gated
// behind the SAME admin-tier check as deleteBranch (not the more permissive "branches:edit", which
// no non-admin role is granted by default either, but which a per-user override could grant
// without intending to hand over branch-lifecycle control) — this is part of the same dangerous-
// action surface, not an ordinary edit.
export async function setBranchActive(branchId: string, active: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requirePermission("branches", "delete");
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) return { ok: false, error: "Only Administrators can deactivate a branch." };
  const b = await prisma.branch.update({ where: { id: branchId }, data: { active } });
  await audit(user.id, "update", "Branch", `${b.name} ${active ? "reactivated" : "deactivated"}`, undefined, b.name);
  revalidateBranches();
  return { ok: true };
}

// 3M characters of base64 is a ~2.2MB decoded image — generous for a sidebar/report logo (the
// client already downsizes to max 320px before encoding) while keeping an arbitrarily large
// string from being written to Settings, which every page reads on every request.
const MAX_LOGO_DATA_URL_LENGTH = 3_000_000;

export async function updateCompanyLogo(logo: string) {
  const user = await requirePermission("settings", "edit");
  if (logo && !logo.startsWith("data:image/")) return { ok: false, error: "Logo must be an image." };
  if (logo.length > MAX_LOGO_DATA_URL_LENGTH) return { ok: false, error: "Logo image is too large." };
  await setSetting("companyLogo", logo);
  await audit(user.id, "update", "Settings", "Company logo");
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}

export type UserInput = { name: string; email: string; username: string; password: string; roleId: string; branchIds: string[]; allBranches: boolean };

// The account currently holding an email / username — compared case-insensitively (see createUser's
// comment). Returns only what the duplicate message needs.
async function findUserByIdentity(field: "email" | "username", value: string) {
  return prisma.user.findFirst({ where: { [field]: { equals: value, mode: "insensitive" } }, select: { id: true, name: true, email: true, username: true, active: true, locked: true } });
}
function identityTakenMessage(field: "email" | "username", holder: { name: string; active: boolean; locked: boolean }): string {
  const status = holder.locked ? "locked" : holder.active ? "active" : "inactive";
  return field === "email"
    ? `That email is already used by ${holder.name} (${status} account). Use a different email, or open that user to update it.`
    : `That username is already used by ${holder.name} (${status} account). Choose another username.`;
}
// Which unique identity a Prisma P2002 (unique violation) hit, or null for any other error.
function uniqueViolationIdentity(err: unknown): "email" | "username" | null {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") return null;
  const target = String((err.meta as { target?: unknown } | undefined)?.target ?? "");
  return /username/i.test(target) ? "username" : "email";
}

export async function createUser(input: UserInput) {
  const admin = await requirePermission("user-management", "create");
  const email = input.email.trim().toLowerCase();
  const username = input.username.trim().toLowerCase();
  if (!input.name.trim() || !email || !input.password || !input.roleId) return { ok: false, error: "Name, email, password and role are required." };
  if (input.password.length < 8) return { ok: false, error: "Password must be at least 8 characters." };
  if (!username) return { ok: false, error: "Username is required." };
  if (username.includes("@")) return { ok: false, error: "Username can't contain \"@\" — that's what the email field is for." };
  // 2026-10-17 "email already assigned" investigation: the lookup is CASE-INSENSITIVE (a legacy row
  // saved as "Ali@Faraj.cd" must still block "ali@faraj.cd" — the login lookup lowercases, so two
  // rows differing only in case would be one unreachable account) and the message NAMES the account
  // holding the email and its status, so an admin who believes the email is new can find the
  // existing (possibly inactive, locked or differently spelled) account in the list instead of
  // being told only that "a user already exists".
  const existing = await findUserByIdentity("email", email);
  if (existing) return { ok: false, error: identityTakenMessage("email", existing) };
  const usernameTaken = await findUserByIdentity("username", username);
  if (usernameTaken) return { ok: false, error: identityTakenMessage("username", usernameTaken) };
  const role = await prisma.role.findUnique({ where: { id: input.roleId } });
  if (!role) return { ok: false, error: "Unknown role." };
  // Same privilege-escalation guard as updateUser's role-change path — "user-management:create"
  // alone must never be enough to mint a brand-new admin-tier account. Without this, granting a
  // lower-tier user that one permission (e.g. "let this Branch Manager add new Branch Managers")
  // would silently also let them create a new Super Administrator.
  if (ADMIN_TIER_ROLE_KEYS.includes(role.key as RoleKey) && !ADMIN_TIER_ROLE_KEYS.includes(admin.roleRef?.key as RoleKey)) {
    return { ok: false, error: "Only an administrator can grant an administrator role." };
  }
  const passwordHash = await bcrypt.hash(input.password, 10);
  const allBranches = ADMIN_TIER_ROLE_KEYS.includes(role.key as RoleKey) || input.allBranches;
  let u;
  try {
    u = await prisma.user.create({
      data: {
        name: input.name.trim(), email, username, passwordHash, roleId: role.id, allBranches,
        branches: allBranches ? undefined : { create: input.branchIds.map((branchId) => ({ branchId })) },
      },
    });
  } catch (err) {
    // Two admins creating the same login at once: the checks above both pass, the database's own
    // unique index (User.email / User.username) stops the loser — surface it as the same clear
    // message instead of a generic failure. Nothing partial exists: the create is one row.
    const taken = uniqueViolationIdentity(err);
    if (taken) { const holder = await findUserByIdentity(taken, taken === "email" ? email : username); return { ok: false, error: holder ? identityTakenMessage(taken, holder) : (taken === "email" ? "A user with that email already exists." : "That username is already taken.") }; }
    throw err;
  }
  await audit(admin.id, "create", "User", `${u.name} (${role.name})`, u.id);
  revalidatePath("/users");
  revalidatePath("/settings");
  return { ok: true, id: u.id };
}

export type UserUpdateInput = { id: string; name: string; email: string; username: string; roleId: string; branchIds: string[]; allBranches: boolean; active: boolean };

export async function updateUser(input: UserUpdateInput) {
  const admin = await requirePermission("user-management", "edit");
  if (input.id === admin.id && !input.active) return { ok: false, error: "You can't deactivate your own account." };
  const email = input.email.trim().toLowerCase();
  const username = input.username.trim().toLowerCase();
  if (!input.name.trim() || !email || !input.roleId) return { ok: false, error: "Name, email and role are required." };
  if (!username) return { ok: false, error: "Username is required." };
  if (username.includes("@")) return { ok: false, error: "Username can't contain \"@\" — that's what the email field is for." };
  const role = await prisma.role.findUnique({ where: { id: input.roleId } });
  if (!role) return { ok: false, error: "Unknown role." };
  const target = await prisma.user.findUnique({ where: { id: input.id }, include: { roleRef: true } });
  if (!target) return { ok: false, error: "User not found." };

  // Privilege-escalation guards — `user-management:edit` alone must never be enough to grant
  // an admin-tier role to anyone (including the caller's own account), demote the last
  // remaining admin-tier user out of admin-tier, or let anyone change their own role at all
  // (mirrors the existing self-deactivation guard above; a role change is escalation-adjacent
  // even when it's a downgrade, so it's blocked outright rather than case-by-case).
  const roleIsChanging = target.roleId !== role.id;
  if (roleIsChanging && input.id === admin.id) {
    return { ok: false, error: "You can't change your own role — ask another administrator." };
  }
  const callerIsAdminTier = ADMIN_TIER_ROLE_KEYS.includes(admin.roleRef?.key as RoleKey);
  if (roleIsChanging && ADMIN_TIER_ROLE_KEYS.includes(role.key as RoleKey) && !callerIsAdminTier) {
    return { ok: false, error: "Only an administrator can grant an administrator role." };
  }
  const targetWasAdminTier = !!target.roleRef && ADMIN_TIER_ROLE_KEYS.includes(target.roleRef.key as RoleKey);
  if (roleIsChanging && targetWasAdminTier && !ADMIN_TIER_ROLE_KEYS.includes(role.key as RoleKey)) {
    const remainingAdmins = await prisma.user.count({ where: { roleRef: { key: { in: ADMIN_TIER_ROLE_KEYS } }, id: { not: target.id } } });
    if (remainingAdmins === 0) return { ok: false, error: "Can't remove the last remaining administrator's admin role." };
  }

  const dupe = await findUserByIdentity("email", email);
  if (dupe && dupe.id !== input.id) return { ok: false, error: identityTakenMessage("email", dupe) };
  const usernameDupe = await findUserByIdentity("username", username);
  if (usernameDupe && usernameDupe.id !== input.id) return { ok: false, error: identityTakenMessage("username", usernameDupe) };

  const allBranches = ADMIN_TIER_ROLE_KEYS.includes(role.key as RoleKey) || input.allBranches;
  let u;
  try {
    u = await prisma.$transaction(async (tx) => {
      await tx.userBranch.deleteMany({ where: { userId: input.id } });
      return tx.user.update({
        where: { id: input.id },
        data: {
          name: input.name.trim(), email, username, roleId: role.id, active: input.active, allBranches,
          branches: allBranches ? undefined : { create: input.branchIds.map((branchId) => ({ branchId })) },
        },
      });
    });
  } catch (err) {
    // A concurrent save took this email/username first — the transaction rolled back (branch rows
    // included); report it as the same clear message rather than a generic failure.
    const taken = uniqueViolationIdentity(err);
    if (taken) { const holder = await findUserByIdentity(taken, taken === "email" ? email : username); return { ok: false, error: holder ? identityTakenMessage(taken, holder) : (taken === "email" ? "A user with that email already exists." : "That username is already taken.") }; }
    throw err;
  }
  if (!input.active) await prisma.session.deleteMany({ where: { userId: input.id } });
  await audit(admin.id, "update", "User", `${u.name} (${role.name})`, u.id);
  revalidatePath("/users");
  revalidatePath("/settings");
  return { ok: true, id: u.id };
}

export async function deleteUser(id: string, password: string) {
  const admin = await requirePermission("user-management", "delete");
  if (!(await verifyOwnPassword(admin, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  if (id === admin.id) return { ok: false, error: "You can't delete your own account." };
  const target = await prisma.user.findUnique({ where: { id }, include: { roleRef: true } });
  if (!target) return { ok: false, error: "User not found." };
  if (target.roleRef && ADMIN_TIER_ROLE_KEYS.includes(target.roleRef.key as RoleKey)) {
    const remainingAdmins = await prisma.user.count({ where: { roleRef: { key: { in: ADMIN_TIER_ROLE_KEYS } }, id: { not: id } } });
    if (remainingAdmins === 0) return { ok: false, error: "Can't delete the last remaining administrator." };
  }
  await prisma.user.delete({ where: { id } });
  await audit(admin.id, "delete", "User", target.name);
  revalidatePath("/users");
  revalidatePath("/settings");
  return { ok: true };
}

export async function setUserLocked(id: string, locked: boolean, reason?: string) {
  const admin = await requirePermission("user-management", "edit");
  if (locked && id === admin.id) return { ok: false, error: "You can't lock your own account." };
  if (locked) {
    const target = await prisma.user.findUnique({ where: { id }, include: { roleRef: true } });
    if (!target) return { ok: false, error: "User not found." };
    if (target.roleRef && ADMIN_TIER_ROLE_KEYS.includes(target.roleRef.key as RoleKey)) {
      const remainingAdmins = await prisma.user.count({ where: { roleRef: { key: { in: ADMIN_TIER_ROLE_KEYS } }, id: { not: id }, active: true, locked: false } });
      if (remainingAdmins === 0) return { ok: false, error: "Can't lock the last remaining active administrator." };
    }
  }
  const u = await prisma.user.update({ where: { id }, data: { locked, lockedAt: locked ? new Date() : null, lockReason: locked ? (reason ?? "") : "", failedLoginAttempts: locked ? undefined : 0 } });
  if (locked) await prisma.session.deleteMany({ where: { userId: id } });
  await audit(admin.id, locked ? "lock" : "unlock", "User", u.name, u.id);
  revalidatePath("/users");
  return { ok: true };
}

export async function setUserActive(id: string, active: boolean) {
  const admin = await requirePermission("user-management", "edit");
  if (id === admin.id && !active) return { ok: false, error: "You can't deactivate your own account." };
  if (!active) {
    const target = await prisma.user.findUnique({ where: { id }, include: { roleRef: true } });
    if (target?.roleRef && ADMIN_TIER_ROLE_KEYS.includes(target.roleRef.key as RoleKey)) {
      const remainingAdmins = await prisma.user.count({ where: { roleRef: { key: { in: ADMIN_TIER_ROLE_KEYS } }, id: { not: id }, active: true, locked: false } });
      if (remainingAdmins === 0) return { ok: false, error: "Can't deactivate the last remaining active administrator." };
    }
  }
  const u = await prisma.user.update({ where: { id }, data: { active } });
  if (!active) await prisma.session.deleteMany({ where: { userId: id } });
  await audit(admin.id, active ? "activate" : "deactivate", "User", u.name, u.id);
  revalidatePath("/users");
  return { ok: true };
}

function generateTempPassword(): string {
  return randomBytes(9).toString("base64url");
}

export async function resetUserPassword(id: string) {
  const admin = await requirePermission("user-management", "edit");
  const tempPassword = generateTempPassword();
  const passwordHash = await bcrypt.hash(tempPassword, 10);
  const u = await prisma.user.update({ where: { id }, data: { passwordHash, failedLoginAttempts: 0 } });
  await prisma.session.deleteMany({ where: { userId: id } });
  await audit(admin.id, "reset-password", "User", u.name, u.id);
  revalidatePath("/users");
  return { ok: true, tempPassword };
}

export async function setUserPassword(id: string, newPassword: string) {
  const admin = await requirePermission("user-management", "edit");
  if (newPassword.length < 8) return { ok: false, error: "Password must be at least 8 characters." };
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const u = await prisma.user.update({ where: { id }, data: { passwordHash, failedLoginAttempts: 0 } });
  await prisma.session.deleteMany({ where: { userId: id } });
  await audit(admin.id, "set-password", "User", u.name, u.id);
  revalidatePath("/users");
  return { ok: true };
}

export async function changeOwnPassword(currentPassword: string, newPassword: string) {
  const user = await requireUser();
  if (newPassword.length < 8) return { ok: false, error: "New password must be at least 8 characters." };
  const ok = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!ok) return { ok: false, error: "Current password is incorrect." };
  const passwordHash = await bcrypt.hash(newPassword, 10);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  await audit(user.id, "change-password", "User", "Self-service password change", user.id);
  revalidatePath("/settings");
  return { ok: true };
}

export type PermissionOverride = { module: Module; action: Action; allowed: boolean };

export async function updateUserPermissions(userId: string, overrides: PermissionOverride[]) {
  const admin = await requirePermission("user-management", "edit");
  // Mirrors the self-lock/self-deactivate/self-delete guards elsewhere in this file — without
  // this, `user-management:edit` alone would let a user strip or expand their OWN permission
  // overrides (self-lockout, or self-escalation on modules other than role itself).
  if (userId === admin.id) return { ok: false, error: "You can't change your own permission overrides — ask another administrator." };
  const u = await prisma.user.findUnique({ where: { id: userId }, include: { roleRef: true } });
  if (!u) return { ok: false, error: "User not found." };
  // Only an admin-tier caller may edit another admin-tier user's overrides — otherwise a caller
  // holding just the `user-management:edit` permission could quietly strip or alter what an
  // actual administrator can do.
  if (u.roleRef && ADMIN_TIER_ROLE_KEYS.includes(u.roleRef.key as RoleKey) && !ADMIN_TIER_ROLE_KEYS.includes(admin.roleRef?.key as RoleKey)) {
    return { ok: false, error: "Only an administrator can change another administrator's permissions." };
  }
  const roleDefaults = u.roleRef ? roleDefaultMap(u.roleRef.key as RoleKey) : null;

  // Every (module, action) pair mentioned here either matches the role default (no override
  // row needed) or needs one — clear exactly those pairs, then recreate only the ones that need
  // an override, in 2 queries total instead of one per pair (the client always sends the full
  // module×action grid, so this used to be up to MODULES.length × ACTIONS.length round trips).
  const valid = overrides.filter((o) => MODULES.includes(o.module) && ACTIONS.includes(o.action));
  const toUpsert = valid.filter((o) => !(roleDefaults && roleDefaults[o.module][o.action] === o.allowed));

  await prisma.$transaction([
    prisma.userPermission.deleteMany({ where: { userId, OR: valid.map((o) => ({ module: o.module, action: o.action })) } }),
    prisma.userPermission.createMany({ data: toUpsert.map((o) => ({ userId, module: o.module, action: o.action, allowed: o.allowed })) }),
  ]);
  await audit(admin.id, "update", "UserPermission", `${u.name} permissions`, u.id);
  revalidatePath("/users");
  return { ok: true };
}

export async function getUserActivity(userId: string) {
  await requirePermission("user-management", "view");
  const [loginAttempts, auditLogs] = await Promise.all([
    prisma.loginAttempt.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 10 }),
    prisma.auditLog.findMany({ where: { OR: [{ userId }, { targetUserId: userId }] }, orderBy: { createdAt: "desc" }, take: 10, include: { user: true } }),
  ]);
  return { loginAttempts, auditLogs };
}

export async function getBranchDetail(branchId: string) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  // Same signal as "branch not found" — doesn't confirm/deny existence of a branch the caller
  // isn't authorized for.
  if (!canAccessBranch(access, branchId)) return null;
  return fetchBranchDetail(branchId);
}

export async function updateBranchNotes(branchId: string, notes: string) {
  const user = await requirePermission("branches", "edit");
  const existing = await prisma.branch.findUniqueOrThrow({ where: { id: branchId } });
  const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, existing);
  if (branchError) return branchError;
  const branch = await prisma.branch.update({ where: { id: branchId }, data: { notes: notes.slice(0, 2000) } });
  await audit(user.id, "update", "Branch", "Notes updated", undefined, branch.name);
  revalidatePath("/dashboard");
  revalidatePath("/branches");
  return { ok: true };
}

export type ValuationInput = { branchId: string | null; periodType: string; periodEnding: string; valueCdf: number; valueUsd: number; remarks: string; cashCdf?: number; cashUsd?: number; warehouseValue?: number; branchValue?: number };

export async function saveValuation(input: ValuationInput) {
  const user = await requirePermission("inventory", "create");
  const branch = input.branchId ? await prisma.branch.findUnique({ where: { id: input.branchId } }) : null;
  // A null branchId means the warehouse's own valuation (see inventoryTable's `v.branchId ?? "wh"`
  // convention in lib/reports.ts) — checkRegularBranchAccess treats that the same as an
  // explicit warehouse-type branch: always unrestricted.
  const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, branch);
  if (branchError) return branchError;
  await prisma.inventoryValuation.create({ data: { branchId: input.branchId, periodType: input.periodType, periodEnding: parseBusinessDate(input.periodEnding), valueCdf: input.valueCdf || 0, valueUsd: input.valueUsd || 0, remarks: input.remarks || "", cashCdf: input.cashCdf ?? null, cashUsd: input.cashUsd ?? null, warehouseValue: input.warehouseValue ?? null, branchValue: input.branchValue ?? null } });
  await audit(user.id, "create", "InventoryValuation", input.periodType, undefined, branch?.name);
  revalidatePath("/branches");
  revalidatePath("/inventory");
  return { ok: true };
}

// ---- Suppliers ----

function revalidateSuppliers() {
  revalidatePath("/dashboard");
  revalidatePath("/suppliers");
  revalidatePath("/suppliers/goods-received");
  revalidatePath("/suppliers/purchases");
  revalidatePath("/suppliers/payments");
  revalidatePath("/suppliers/goods-settlement");
  revalidatePath("/suppliers/reports");
  revalidatePath("/suppliers/transport");
}

export type SupplierInput = {
  name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  // A supplier's balance carried forward as of a date — optional (most suppliers start at zero).
  // Never becomes a fake SupplierPurchase/SupplierPayment; stored as its own
  // SupplierOpeningBalance row (see parseOpeningBalanceInput/lib/metrics.ts's
  // getSuppliersWithBalances and friends, which all fold it into the outstanding balance).
  openingBalanceCdf?: number; openingBalanceUsd?: number; openingBalanceEffectiveDate?: string; openingBalanceNote?: string;
};

type ParsedOpeningBalance = { amountCdf: number; amountUsd: number; effectiveDate: Date; effectiveDateStr: string; notes: string };

// Pure validation, no DB access — called before any write so a bad opening-balance field can
// never leave a supplier half-created (Supplier row written but its opening balance rejected).
// Returns `data: null` when there's genuinely nothing to save (both amounts zero, no date given)
// — an opening balance is optional, not every supplier needs one.
function parseOpeningBalanceInput(input: Pick<SupplierInput, "openingBalanceCdf" | "openingBalanceUsd" | "openingBalanceEffectiveDate" | "openingBalanceNote">): { ok: true; data: ParsedOpeningBalance | null } | { ok: false; error: string } {
  const amountCdf = Number(input.openingBalanceCdf) || 0;
  const amountUsd = Number(input.openingBalanceUsd) || 0;
  if (!Number.isFinite(amountCdf) || !Number.isFinite(amountUsd)) return { ok: false, error: "Enter valid opening balance amounts." };
  const effectiveDateStr = input.openingBalanceEffectiveDate || "";
  if (amountCdf === 0 && amountUsd === 0 && !effectiveDateStr) return { ok: true, data: null };
  if (!effectiveDateStr) return { ok: false, error: "Opening balance effective date is required." };
  const effectiveDate = parseBusinessDate(effectiveDateStr);
  if (Number.isNaN(effectiveDate.getTime())) return { ok: false, error: "Enter a valid opening balance effective date." };
  return { ok: true, data: { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes: input.openingBalanceNote || "" } };
}

function supplierOpeningBalanceSnapshot(row: { supplierId: string; amountCdf: number; amountUsd: number; effectiveDate: Date; notes: string }) {
  return { supplierId: row.supplierId, amountCdf: row.amountCdf, amountUsd: row.amountUsd, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// Upserts (never duplicates — supplierId is @unique) the one opening-balance row for a supplier,
// with an auditChange entry mirroring setBranchOpeningBalance's own convention. `userId` is
// already permission-checked by the caller (createSupplier/updateSupplier both require
// "suppliers":"create"/"edit" before this ever runs — enforced server-side, not just a hidden
// UI field).
async function saveSupplierOpeningBalance(userId: string, supplierId: string, supplierName: string, data: ParsedOpeningBalance) {
  const { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes } = data;
  const existing = await prisma.supplierOpeningBalance.findUnique({ where: { supplierId } });
  await prisma.supplierOpeningBalance.upsert({
    where: { supplierId },
    create: { supplierId, amountCdf, amountUsd, effectiveDate, notes, createdById: userId },
    update: { amountCdf, amountUsd, effectiveDate, notes, updatedById: userId },
  });
  await auditChange(
    userId, existing ? "update" : "create", "SupplierOpeningBalance",
    `${supplierName}: ${amountCdf.toLocaleString()} CDF / $${amountUsd.toLocaleString()} · effective ${effectiveDateStr}`,
    existing ? supplierOpeningBalanceSnapshot(existing) : null,
    supplierOpeningBalanceSnapshot({ supplierId, amountCdf, amountUsd, effectiveDate, notes }),
  );
}

export async function createSupplier(input: SupplierInput) {
  return withPerf("action:createSupplier", async () => {
    const user = await requirePermission("suppliers", "create");
    if (!input.name.trim()) return { ok: false, error: "Supplier name is required." };
    const parsedOpening = parseOpeningBalanceInput(input);
    if (!parsedOpening.ok) return parsedOpening;

    const s = await prisma.supplier.create({
      data: { name: input.name.trim(), company: input.company.trim(), contactPerson: input.contactPerson.trim(), phone: input.phone.trim(), status: input.status || "Active", notes: input.notes || "" },
    });
    if (parsedOpening.data) await saveSupplierOpeningBalance(user.id, s.id, s.name, parsedOpening.data);
    await audit(user.id, "create", "Supplier", s.name);
    revalidateSuppliers();
    return { ok: true, id: s.id };
  });
}

export type SupplierUpdateInput = SupplierInput & { id: string };

export async function updateSupplier(input: SupplierUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  if (!input.name.trim()) return { ok: false, error: "Supplier name is required." };
  const parsedOpening = parseOpeningBalanceInput(input);
  if (!parsedOpening.ok) return parsedOpening;

  const s = await prisma.supplier.update({
    where: { id: input.id },
    data: { name: input.name.trim(), company: input.company.trim(), contactPerson: input.contactPerson.trim(), phone: input.phone.trim(), status: input.status || "Active", notes: input.notes || "" },
  });
  if (parsedOpening.data) await saveSupplierOpeningBalance(user.id, s.id, s.name, parsedOpening.data);
  await audit(user.id, "update", "Supplier", s.name);
  revalidateSuppliers();
  return { ok: true, id: s.id };
}

// hasHistory must cover EVERY Supplier relation that onDelete:Cascade would silently destroy —
// previously only purchases/payments/goodsReceipts were checked, so a supplier with ONLY a
// Goods Settlement or an Opening Balance (both also Cascade on Supplier) passed as "no history"
// and its real financial/historical data was destroyed by the delete below. Mirrors
// deleteBranch's own "every dependent relation, not just the obvious ones" philosophy (see
// getBranchDependencyCounts) — re-checked here, not just in a stale preview.
async function getSupplierDependents(id: string) {
  const s = await prisma.supplier.findUnique({
    where: { id },
    include: {
      _count: { select: { purchases: true, payments: true, goodsReceipts: true, goodsSettlements: true } },
      openingBalance: { select: { id: true } },
    },
  });
  if (!s) return null;
  const dependents = [
    { label: "Purchases", count: s._count.purchases },
    { label: "Payments", count: s._count.payments },
    { label: "Goods Received", count: s._count.goodsReceipts },
    { label: "Goods Settlements", count: s._count.goodsSettlements },
    { label: "Opening Balance", count: s.openingBalance ? 1 : 0 },
  ].filter((d) => d.count > 0);
  return { name: s.name, dependents };
}

// Every dependent counted above is Cascade-linked financial/accounting history (purchases,
// payments, goods-received, settlements, opening balance) — none of it can ever be safely
// hard-deleted alongside the supplier, so canHardDelete is always false once any exist.
export async function getSupplierDeletionPreview(id: string): Promise<{ ok: true; preview: EntityDeletionPreview } | { ok: false; error: string }> {
  await requirePermission("suppliers", "delete");
  const s = await getSupplierDependents(id);
  if (!s) return { ok: false, error: "Supplier not found." };
  return { ok: true, preview: { name: s.name, hasDependents: s.dependents.length > 0, canHardDelete: false, dependents: s.dependents } };
}

export async function markSupplierInactive(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const s = await prisma.supplier.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!s) return { ok: false, error: "Supplier not found." };
  await prisma.supplier.update({ where: { id }, data: { status: "Inactive" } });
  await audit(user.id, "update", "Supplier", `${s.name} marked Inactive`);
  revalidateSuppliers();
  return { ok: true };
}

export async function deleteSupplier(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const s = await getSupplierDependents(id);
  if (!s) return { ok: false, error: "Supplier not found." };
  if (s.dependents.length > 0) return { ok: false, error: `${s.name} has ${s.dependents.map((d) => d.label.toLowerCase()).join("/")} history — mark it Inactive instead of deleting.` };
  await prisma.supplier.delete({ where: { id } });
  await audit(user.id, "delete", "Supplier", s.name);
  revalidateSuppliers();
  return { ok: true };
}

export type GoodsReceiptInput = {
  supplierId: string; branchId: string; date: string; note: string; attachment?: string;
  // Purely informational (2026-09-11 — see GoodsReceipt.declarerId's own schema comment) — never
  // feeds Declarer Stock/accounting, unlike SupplierPurchase.declarerId, which does.
  declarerId?: string;
  // Reverse of Purchase's own "Link to Goods Received" (2026-09-12) — sets the CHOSEN purchase's
  // existing goodsReceiptId FK to point at this receipt, the exact same relationship, just
  // established from the other side. This is purely a linkage write (see linkPurchaseToReceipt
  // below) — it never touches quantity or accounting itself; the anti-double-count behavior
  // already exists in getWarehouseStockMaps (lib/distribution.ts), which already excludes any
  // purchase with a non-null goodsReceiptId from Central Stock's own direct purchaseStockIn
  // bucket, so linking here automatically prevents double-counting through that pre-existing,
  // already-audited mechanism — nothing new to guard here.
  linkPurchaseId?: string;
  lines: { productId: string; quantity: number }[];
};

// Shared by createGoodsReceipt/updateGoodsReceipt — validates and applies the reverse link
// (never trusts the client): the purchase must exist, belong to the SAME supplier, carry no
// declarerId (a declarer-routed purchase can never also be goods-receipt-linked — see
// validateDeclarerPurchaseInput's own mutual-exclusivity rule above), and not already be linked
// to a DIFFERENT receipt. Also un-links whatever purchase this receipt used to point at, if any,
// so a receipt is never silently linked to two purchases at once.
async function applyGoodsReceiptPurchaseLink(tx: Prisma.TransactionClient, receiptId: string, supplierId: string, linkPurchaseId: string | undefined): Promise<string | null> {
  const previouslyLinked = await tx.supplierPurchase.findMany({ where: { goodsReceiptId: receiptId }, select: { id: true } });
  for (const p of previouslyLinked) {
    if (p.id !== linkPurchaseId) await tx.supplierPurchase.update({ where: { id: p.id }, data: { goodsReceiptId: null } });
  }
  if (!linkPurchaseId) return null;
  const purchase = await tx.supplierPurchase.findUnique({ where: { id: linkPurchaseId }, select: { supplierId: true, declarerId: true, goodsReceiptId: true } });
  if (!purchase) return "Linked purchase not found.";
  if (purchase.supplierId !== supplierId) return "That purchase belongs to a different supplier.";
  if (purchase.declarerId) return "That purchase is routed through a Declarer and can't also be linked to a Goods Received.";
  if (purchase.goodsReceiptId && purchase.goodsReceiptId !== receiptId) return "That purchase is already linked to another goods receipt.";
  await tx.supplierPurchase.update({ where: { id: linkPurchaseId }, data: { goodsReceiptId: receiptId } });
  return null;
}

// Same shape used for both the incoming submission and a candidate duplicate's own lines —
// sorted so line order (which the form/network can reorder) never causes a false mismatch.
function lineFingerprint(lines: { productId: string; quantity: number }[]): string {
  return lines.map((l) => `${l.productId}:${l.quantity}`).sort().join("|");
}

export async function createGoodsReceipt(input: GoodsReceiptInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const lines = input.lines.filter((l) => l.productId && l.quantity > 0);
  if (!input.supplierId || !input.branchId || lines.length === 0) return { ok: false, error: "Supplier, branch and at least one product/quantity line are required." };
  const date = parseBusinessDate(input.date);

  const [supplier, branch] = await Promise.all([
    prisma.supplier.findUnique({ where: { id: input.supplierId } }),
    prisma.branch.findUnique({ where: { id: input.branchId } }),
  ]);
  if (!supplier || !branch) return { ok: false, error: "Supplier or branch not found." };
  const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, branch);
  if (branchError) return branchError;

  let gr;
  try {
    gr = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.supplierId, async (tx) => {
      // Goods Received has no single monetary total to match on (unlike Purchase/Payment/
      // Dispatch), so the duplicate check compares the full product+quantity line set instead —
      // same supplier+branch+date, submitted again within the recent-submit window, with an
      // identical set of lines is a double-submission, not a second genuine delivery.
      const candidates = await tx.goodsReceipt.findMany({
        where: { supplierId: input.supplierId, branchId: input.branchId, date, createdAt: { gte: recentSubmitWindow() } },
        include: { receipts: { select: { productId: true, quantity: true } } },
      });
      const incomingFingerprint = lineFingerprint(lines);
      const dup = candidates.find((c) => lineFingerprint(c.receipts) === incomingFingerprint);
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      const created = await tx.goodsReceipt.create({
        data: {
          supplierId: input.supplierId, branchId: input.branchId, date, note: input.note || "", attachment: input.attachment || null, createdById: user.id,
          declarerId: input.declarerId || null,
          receipts: { create: lines.map((l) => ({ branchId: input.branchId, productId: l.productId, quantity: l.quantity, supplier: supplier.name, date })) },
        },
        include: { receipts: true },
      });
      const linkError = await applyGoodsReceiptPurchaseLink(tx, created.id, input.supplierId, input.linkPurchaseId);
      if (linkError) throw new RejectedError(linkError);
      return created;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }

  if (gr.receipts.length > 0) {
    await prisma.stockMovement.createMany({
      data: gr.receipts.map((r) => ({ branchId: input.branchId, productId: r.productId, type: "receipt", quantity: r.quantity, toName: branch.name, fromName: supplier.name, note: "Received from supplier", date, goodsReceiptId: gr.id })),
    });
  }

  await audit(user.id, "create", "GoodsReceipt", `${supplier.name} → ${branch.name} — ${lines.length} product${lines.length === 1 ? "" : "s"}${input.attachment ? ", with attachment" : ""}`, undefined, branch.name);
  revalidateSuppliers();
  revalidatePath("/products");
  revalidatePath("/inventory");

  const admins = await resolveAdminTierUserIds();
  await notifyUsers(admins, {
    type: "goods-receipt-pending",
    title: `Goods receipt awaiting approval — ${supplier.name} → ${branch.name}`,
    body: `${lines.length} product${lines.length === 1 ? "" : "s"} recorded, not yet counted toward warehouse stock.`,
    href: "/suppliers/goods-received",
  });
  return { ok: true, id: gr.id };
}

// Only while pending (same rule as delete) — precisely replaces this receipt's StockReceipt
// AND StockMovement rows (now identifiable via StockMovement.goodsReceiptId) rather than trying
// to reconcile deltas, so the inventory ledger reflects exactly the corrected lines.
export async function updateGoodsReceipt(input: GoodsReceiptInput & { id: string }) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "goodsReceipt", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const lines = input.lines.filter((l) => l.productId && l.quantity > 0);
  if (!input.supplierId || !input.branchId || lines.length === 0) return { ok: false, error: "Supplier, branch and at least one product/quantity line are required." };
  const existing = await prisma.goodsReceipt.findUnique({ where: { id: input.id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Goods receipt not found." };
  if (existing.locked) return { ok: false, error: "This goods receipt is approved and locked — unapprove it first to edit it." };
  const existingBranchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, existing.branch);
  if (existingBranchError) return existingBranchError;
  const date = parseBusinessDate(input.date);

  const [supplier, branch] = await Promise.all([
    prisma.supplier.findUnique({ where: { id: input.supplierId } }),
    prisma.branch.findUnique({ where: { id: input.branchId } }),
  ]);
  if (!supplier || !branch) return { ok: false, error: "Supplier or branch not found." };
  const newBranchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, branch);
  if (newBranchError) return newBranchError;

  let gr;
  try {
    gr = await prisma.$transaction(async (tx) => {
      await tx.stockReceipt.deleteMany({ where: { goodsReceiptId: input.id } });
      await tx.stockMovement.deleteMany({ where: { goodsReceiptId: input.id } });
      const updated = await tx.goodsReceipt.update({
        where: { id: input.id },
        data: {
          supplierId: input.supplierId, branchId: input.branchId, date, note: input.note || "", attachment: input.attachment || null,
          declarerId: input.declarerId || null,
          receipts: { create: lines.map((l) => ({ branchId: input.branchId, productId: l.productId, quantity: l.quantity, supplier: supplier.name, date })) },
        },
        include: { receipts: true },
      });
      if (updated.receipts.length > 0) {
        await tx.stockMovement.createMany({
          data: updated.receipts.map((r) => ({ branchId: input.branchId, productId: r.productId, type: "receipt", quantity: r.quantity, toName: branch.name, fromName: supplier.name, note: "Received from supplier", date, goodsReceiptId: updated.id })),
        });
      }
      const linkError = await applyGoodsReceiptPurchaseLink(tx, updated.id, input.supplierId, input.linkPurchaseId);
      if (linkError) throw new RejectedError(linkError);
      return updated;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }

  await audit(user.id, "update", "GoodsReceipt", `${supplier.name} → ${branch.name} — ${lines.length} product${lines.length === 1 ? "" : "s"}${input.attachment ? ", with attachment" : ""}`, undefined, branch.name);
  revalidateSuppliers();
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true, id: gr.id };
}

export async function deleteGoodsReceipt(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const gr = await prisma.goodsReceipt.findUnique({ where: { id }, include: { supplier: true, branch: true } });
  if (!gr) return { ok: false, error: "Goods receipt not found." };
  if (gr.locked) return { ok: false, error: "This goods receipt is approved and locked — unapprove it first to delete it." };
  const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, gr.branch);
  if (branchError) return branchError;
  // StockReceipt.goodsReceipt/StockMovement.goodsReceipt are both onDelete: SetNull, not
  // Cascade — a bare goodsReceipt.delete() would leave their rows behind with
  // goodsReceiptId: null instead of gone. getWarehouseStockMaps (lib/distribution.ts) treats a
  // null goodsReceiptId as unconditional "direct" stock (already counted), while a
  // goodsReceiptId-linked row only counts once that receipt is approved — so orphaning these
  // rows on delete would flip a never-approved (pending-only; locked ones can't reach this
  // point) receipt's stock from "not yet counted" to "permanently counted", the opposite of
  // deleting it. Explicit cleanup first, same pattern updateGoodsReceipt already uses.
  await prisma.$transaction(async (tx) => {
    await tx.stockReceipt.deleteMany({ where: { goodsReceiptId: id } });
    await tx.stockMovement.deleteMany({ where: { goodsReceiptId: id } });
    await tx.goodsReceipt.delete({ where: { id } });
  });
  await audit(user.id, "delete", "GoodsReceipt", `${gr.supplier.name} → ${gr.branch.name}`, undefined, gr.branch.name);
  revalidateSuppliers();
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true };
}

// Pending -> approved lifecycle for GoodsReceipt (see schema.prisma) — only StockReceipt rows
// tied to an APPROVED goods receipt count toward warehouse stock (see getWarehouseStockMaps in
// lib/distribution.ts). Nothing else about this record's existing behavior changes.
export async function approveGoodsReceipt(id: string) {
  return withPerf("action:approveGoodsReceipt", async () => {
    const user = await requirePermission("suppliers", "approve");
    const existing = await prisma.goodsReceipt.findUnique({ where: { id }, include: { supplier: true, branch: true } });
    if (!existing) return { ok: false, error: "Goods receipt not found." };
    if (existing.status === "approved") return { ok: false, error: "This goods receipt is already approved." };
    const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, existing.branch);
    if (branchError) return branchError;
    // Compare-and-swap on status — protects against a double-submit (double-click, or two admins
    // approving the same receipt) racing the read-then-write gap above.
    const claim = await prisma.goodsReceipt.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date(), approvedById: user.id } });
    if (claim.count === 0) return { ok: false, error: "This goods receipt was already approved by someone else." };
    await audit(user.id, "approve", "GoodsReceipt", `${existing.supplier.name} → ${existing.branch.name} approved — now counts toward available warehouse stock`, undefined, existing.branch.name);
    revalidateSuppliers();
    revalidatePath("/inventory");

    const recipients = await prisma.user.findMany({
      where: { active: true, OR: [{ allBranches: true }, { branches: { some: { branchId: existing.branchId } } }] },
      select: { id: true },
    });
    await notifyUsers(recipients.map((r) => r.id), {
      type: "goods-receipt-approved",
      title: `Stock arrived — ${existing.supplier.name}`,
      body: `Approved into ${existing.branch.name}'s inventory.`,
      href: "/suppliers/goods-received",
    });
    return { ok: true };
  });
}

// Reverses approveGoodsReceipt — gated by "suppliers:edit" (not "suppliers:approve"), same
// asymmetry as CurrencyConversion's approve/unapprove: reopening a record for correction is a
// lower bar than approving one in the first place.
export async function unapproveGoodsReceipt(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.goodsReceipt.findUnique({ where: { id }, include: { supplier: true, branch: true } });
  if (!existing) return { ok: false, error: "Goods receipt not found." };
  if (existing.status === "pending") return { ok: false, error: "This goods receipt is already pending." };
  const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, existing.branch);
  if (branchError) return branchError;
  await prisma.goodsReceipt.update({ where: { id }, data: { status: "pending", locked: false, approvedAt: null, approvedById: null } });
  await audit(user.id, "unapprove", "GoodsReceipt", `${existing.supplier.name} → ${existing.branch.name} unapproved`, undefined, existing.branch.name);
  revalidateSuppliers();
  revalidatePath("/inventory");
  return { ok: true };
}

// productName is free text, typed directly and never validated against the Products table —
// productId is optional and unused by this feature's own UI, UNLESS the parent purchase has a
// declarerId (see below), in which case every line needs a real productId (Declarer Stock only
// ever tracks registered products — see lib/declarers.ts). quantity × unitCost still computes
// lineTotal as a convenience that auto-fills the purchase's total (unchanged, pre-existing
// behavior — unrelated to whether the product is a registered catalogue entry).
// declarationFee is per-unit, purely informational unless declarerId is set on the purchase (see
// SupplierPurchaseLine's own schema comment) — ignored otherwise.
// transportPerUnit (2026-09-25, same rule as DeclarerDispatchLineInput): the form enters transport
// PER UNIT; the server stores quantity × transportPerUnit (resolveLineTransportAmount) and never
// trusts a client-supplied line total when a per-unit figure is present.
export type SupplierPurchaseLineInput = { productId?: string; productName: string; quantity: number; unitCost: number; declarationFee?: number; transportCost?: number; transportPerUnit?: number };
export type SupplierPurchaseInput = {
  supplierId: string; date: string; invoiceNumber: string; totalAmount: number; currency: string; notes: string;
  dueDate?: string; attachment?: string; goodsReceiptId?: string; lines?: SupplierPurchaseLineInput[];
  // Purely informational (2026-09-03) — never affects totalAmount/currency or Supplier
  // Outstanding, which stay derived from those two exactly as before.
  exchangeRate?: number;
  // Opt-in customs/import declaration routing (2026-09-11) — see SupplierPurchase.declarerId's
  // own schema comment. Mutually exclusive with goodsReceiptId (validated below): a purchase
  // either arrives via an existing Goods Received delivery, or is routed through a Declarer —
  // never both at once, to keep exactly one Central-Stock-bypass regime active per purchase.
  declarerId?: string;
  // Transport COST lives on each line (lines[].transportCost); this is only the trip's identity
  // (transporter + the currency those line amounts are in). Saved as ONE separate Transport
  // obligation equal to the sum of the lines, never added into totalAmount — see
  // lib/lineTransport.ts. Omitted entirely by a user who can't record transport, which leaves
  // every existing allocation exactly as it was.
  transport?: LineTransportMeta;
};

// Summarizes the new-since-launch fields (due date, attachment, line items, linked delivery) so
// the audit trail actually reflects when they're used, instead of a generic "supplier · invoice#".
function purchaseAuditExtras(input: SupplierPurchaseInput, lineCount: number): string {
  const parts: string[] = [];
  if (input.dueDate) parts.push(`due ${input.dueDate}`);
  if (lineCount > 0) parts.push(`${lineCount} line item${lineCount === 1 ? "" : "s"}`);
  if (input.goodsReceiptId) parts.push("linked to a goods receipt");
  if (input.declarerId) parts.push("routed through a declarer");
  if (input.attachment) parts.push("with attachment");
  return parts.length ? ` — ${parts.join(", ")}` : "";
}

// Shared by createSupplierPurchase/updateSupplierPurchase — a declarer-routed purchase needs a
// real Product on every real line (Declarer Stock has no free-text concept), and can't also be
// linked to a GoodsReceipt (see SupplierPurchaseInput.declarerId's own comment).
async function validateDeclarerPurchaseInput(input: { supplierId: string; goodsReceiptId?: string; declarerId?: string; lines?: SupplierPurchaseLineInput[] }): Promise<string | null> {
  const realLines = (input.lines ?? []).filter((l) => l.productName?.trim() && l.quantity > 0);
  // §5 of the 2026-09-11 audit: a declaration charge can never exist without a Declarer account
  // to owe it to — re-checked here regardless of what the form sends, same "never trust the
  // client" convention every other validation in this app follows.
  if (!input.declarerId) {
    if (realLines.some((l) => (l.declarationFee ?? 0) > 0)) return "A declaration fee requires a Declarer to be selected.";
    return null;
  }
  if (input.goodsReceiptId) return "A purchase can be linked to a goods receipt or routed through a declarer, not both.";
  const declarer = await prisma.declarer.findUnique({ where: { id: input.declarerId }, select: { id: true } });
  if (!declarer) return "Declarer not found.";
  if (realLines.length === 0) return "Add at least one product line for a declarer-routed purchase.";
  if (realLines.some((l) => !l.productId)) return "Select a registered product for every line — Declarer Stock can't track free-text items.";
  return null;
}

// Everything that makes one purchase submission THAT submission — see createSupplierPurchase's
// duplicate guard. Lines are sorted so ordering can never cause a false mismatch; productName is
// included because a purchase line may be free text with no productId.
function purchaseFingerprint(p: { invoiceNumber: string; declarerId: string | null; goodsReceiptId: string | null; lines: { productId?: string | null; productName: string; quantity: number; unitCost: number }[] }): string {
  const lines = p.lines.map((l) => `${l.productId ?? ""}~${l.productName.trim().toLowerCase()}~${l.quantity}~${l.unitCost}`).sort().join("|");
  return `${p.invoiceNumber.trim()}#${p.declarerId ?? ""}#${p.goodsReceiptId ?? ""}#${lines}`;
}

export async function createSupplierPurchase(input: SupplierPurchaseInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.supplierId || !input.totalAmount) return { ok: false, error: "Supplier and amount are required." };
  if (!Number.isFinite(input.totalAmount) || input.totalAmount <= 0) return { ok: false, error: "Amount must be greater than zero." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  if ((input.lines ?? []).some((l) => l.quantity > 0 && l.unitCost < 0)) return { ok: false, error: "Unit cost can't be negative." };
  if ((input.lines ?? []).some((l) => l.quantity > 0 && (l.declarationFee ?? 0) < 0)) return { ok: false, error: "Declaration fee can't be negative." };
  const transportError = validateLineTransport(input.lines ?? [], input.transport);
  if (transportError) return { ok: false, error: transportError };
  const rateError = validateOptionalExchangeRate(input.exchangeRate);
  if (rateError) return { ok: false, error: rateError };
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) return { ok: false, error: "Supplier not found." };
  if (input.goodsReceiptId) {
    const gr = await prisma.goodsReceipt.findUnique({ where: { id: input.goodsReceiptId }, select: { supplierId: true } });
    if (!gr) return { ok: false, error: "Linked goods receipt not found." };
    if (gr.supplierId !== input.supplierId) return { ok: false, error: "That goods receipt belongs to a different supplier." };
  }
  const declarerError = await validateDeclarerPurchaseInput(input);
  if (declarerError) return { ok: false, error: declarerError };
  // Each line's stored transport = quantity × per unit, derived HERE (the one canonical helper) —
  // the lines saved and summed below already carry the server-computed amount.
  const lines = (input.lines ?? []).filter((l) => l.productName?.trim() && l.quantity > 0).map((l) => ({ ...l, transportCost: resolveLineTransportAmount(l) }));
  let p;
  let recordedTransport: LineTransportResult | null = null;
  try {
    p = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.supplierId, async (tx) => {
      // A re-submission (double-click, network retry) is identical in EVERY respect — so supplier/
      // date/total/currency alone is too broad: two genuinely separate purchases can share all four
      // (e.g. 100 × 10,000 of one product and 50 × 20,000 of another, same day). Same approach
      // createGoodsReceipt/createDeclarerDispatch already use: narrow the candidates by the header,
      // then call it a duplicate only when the invoice number AND the product lines match too.
      const candidates = await tx.supplierPurchase.findMany({
        where: { supplierId: input.supplierId, date: parseBusinessDate(input.date), totalAmount: input.totalAmount, currency: input.currency || "CDF", createdAt: { gte: recentSubmitWindow() } },
        select: { invoiceNumber: true, declarerId: true, goodsReceiptId: true, lines: { select: { productId: true, productName: true, quantity: true, unitCost: true } } },
      });
      const incoming = purchaseFingerprint({ invoiceNumber: input.invoiceNumber || "", declarerId: input.declarerId || null, goodsReceiptId: input.goodsReceiptId || null, lines });
      if (candidates.some((c) => purchaseFingerprint(c) === incoming)) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      const created = await tx.supplierPurchase.create({
        data: {
          supplierId: input.supplierId, date: parseBusinessDate(input.date), invoiceNumber: input.invoiceNumber || "",
          totalAmount: input.totalAmount, currency: input.currency || "CDF", notes: input.notes || "", createdById: user.id,
          exchangeRate: input.exchangeRate ?? null,
          dueDate: input.dueDate ? parseBusinessDate(input.dueDate) : null,
          attachment: input.attachment || null, goodsReceiptId: input.goodsReceiptId || null,
          declarerId: input.declarerId || null,
          declarationOnPurchase: !!input.declarerId, // THE PURCHASE CREATES THE DECLARATION CHARGE (2026-12-03); dispatches never do
          lines: { create: lines.map((l) => ({ productId: l.productId || null, productName: l.productName.trim(), quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee || 0, transportCost: input.transport ? l.transportCost || 0 : 0, lineTotal: calculateLineTotal(l.quantity, l.unitCost) })) },
        },
      });
      if (input.transport) recordedTransport = await syncLineTransport(tx, { purchaseId: created.id }, lineTransportTotal(lines), input.transport, created.date, user.id);
      return created;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await auditLineTransport(user.id, recordedTransport);
  await audit(user.id, "create", "SupplierPurchase", `${supplier.name} · ${input.invoiceNumber || "no invoice #"}${purchaseAuditExtras(input, lines.length)}`);
  revalidateSuppliers();
  revalidatePath("/inventory");
  return { ok: true, id: p.id };
}

export type SupplierPurchaseUpdateInput = SupplierPurchaseInput & { id: string; version: number };

export async function updateSupplierPurchase(input: SupplierPurchaseUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "supplierPurchase", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.supplierId || !input.totalAmount) return { ok: false, error: "Supplier and amount are required." };
  if (!Number.isFinite(input.totalAmount) || input.totalAmount <= 0) return { ok: false, error: "Amount must be greater than zero." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  if ((input.lines ?? []).some((l) => l.quantity > 0 && l.unitCost < 0)) return { ok: false, error: "Unit cost can't be negative." };
  if ((input.lines ?? []).some((l) => l.quantity > 0 && (l.declarationFee ?? 0) < 0)) return { ok: false, error: "Declaration fee can't be negative." };
  const transportError = validateLineTransport(input.lines ?? [], input.transport);
  if (transportError) return { ok: false, error: transportError };
  const rateError = validateOptionalExchangeRate(input.exchangeRate);
  if (rateError) return { ok: false, error: rateError };
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) return { ok: false, error: "Supplier not found." };
  // Recording Transport needs "suppliers" create (see createTransport) — edit alone isn't enough.
  if (input.transport && !(await hasPermission(user.id, "suppliers", "create"))) return { ok: false, error: "You don't have permission to record transport." };
  const voidCheck = await prisma.supplierPurchase.findUnique({ where: { id: input.id }, select: { voidedAt: true } });
  if (voidCheck?.voidedAt) return { ok: false, error: "This purchase has been voided and can no longer be edited." };
  if (input.goodsReceiptId) {
    const gr = await prisma.goodsReceipt.findUnique({ where: { id: input.goodsReceiptId }, select: { supplierId: true } });
    if (!gr) return { ok: false, error: "Linked goods receipt not found." };
    if (gr.supplierId !== input.supplierId) return { ok: false, error: "That goods receipt belongs to a different supplier." };
  }
  const declarerError = await validateDeclarerPurchaseInput(input);
  if (declarerError) return { ok: false, error: declarerError };
  // Same server-side derivation as create: stored transport = quantity × per unit (never the
  // client's total), so a changed quantity or per-unit figure recomputes the stored line amount.
  const lines = (input.lines ?? []).filter((l) => l.productName?.trim() && l.quantity > 0).map((l) => ({ ...l, transportCost: resolveLineTransportAmount(l) }));
  // Editing a purchase's own lines/goodsReceiptId/declarerId changes its Central Stock or
  // Declarer Stock contribution (see getWarehouseStockMaps' own comment) — guarded under the
  // SAME LOCK.WAREHOUSE_STOCK advisory lock a dispatch approval uses against the Central Branch,
  // so a concurrent dispatch/edit/void can never race past this check. A purchase reduced (or
  // newly linked to a GoodsReceipt/moved to a different declarer, either of which also removes
  // its own contribution from wherever it used to count) is rejected outright if that would take
  // any product's Central Stock OR Declarer Stock negative — see checkPurchaseStockReduction's
  // own comment.
  const centralBranch = await getCentralBranch();
  let p;
  let recordedTransport: LineTransportResult | null = null;
  try {
    const runUpdate = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.supplierPurchase.findUniqueOrThrow({ where: { id: input.id }, include: { lines: true } });
      const stockError = await checkPurchaseStockReduction(tx, existing.lines, existing.goodsReceiptId, existing.declarerId, lines, input.goodsReceiptId || null, input.declarerId || null);
      if (stockError) throw new RejectedError(stockError);
      // Established declaration charges are never rewritten by editing the purchase they came from (lib/declarers.ts guardEstablishedCharges).
      const chargesHold = await guardEstablishedCharges(tx, [...new Set([existing.declarerId, input.declarerId || null].filter((x): x is string => !!x))]);
      const claim = await tx.supplierPurchase.updateMany({
        where: { id: input.id, version: input.version, voidedAt: null },
        data: {
          supplierId: input.supplierId, date: parseBusinessDate(input.date), invoiceNumber: input.invoiceNumber || "", totalAmount: input.totalAmount, currency: input.currency || "CDF", notes: input.notes || "",
          exchangeRate: input.exchangeRate ?? null,
          dueDate: input.dueDate ? parseBusinessDate(input.dueDate) : null,
          attachment: input.attachment || null, goodsReceiptId: input.goodsReceiptId || null,
          declarerId: input.declarerId || null,
          // A purchase first routed through a Declarer by this edit had no dispatch charges to preserve, so it is charged by the purchase; an existing purchase keeps whichever rule it was recorded under.
          ...(!existing.declarerId && input.declarerId ? { declarationOnPurchase: true } : {}),
          version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await tx.supplierPurchaseLine.deleteMany({ where: { purchaseId: input.id } });
      // No `transport` in the input = a user who can't record transport: every line keeps the
      // allocation its product already had, and the Transport obligation is left alone.
      const savedLines = input.transport ? lines : carryOverLineTransport(existing.lines, lines);
      await tx.supplierPurchaseLine.createMany({ data: savedLines.map((l) => ({ purchaseId: input.id, productId: l.productId || null, productName: l.productName.trim(), quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee || 0, transportCost: l.transportCost || 0, lineTotal: calculateLineTotal(l.quantity, l.unitCost) })) });
      if (input.transport) recordedTransport = await syncLineTransport(tx, { purchaseId: input.id }, lineTransportTotal(lines), input.transport, parseBusinessDate(input.date), user.id);
      const chargeError = await chargesHold();
      if (chargeError) throw new RejectedError(chargeError);
      return tx.supplierPurchase.findUniqueOrThrow({ where: { id: input.id }, include: { supplier: true } });
    };
    // Stock locks (2026-10-19): every declarer whose stock this edit can reduce — the purchase's current
    // declarer (losing these lines) and the new one (gaining them) — in a fixed sorted order, then the
    // Central Branch LAST (lib/txRetry.ts's rule), so the Declarer Stock guard inside runUpdate cannot
    // race a concurrent dispatch approval, void or edit past stale quantities.
    const before = await prisma.supplierPurchase.findUnique({ where: { id: input.id }, select: { declarerId: true } });
    const declarerIds = [...new Set([before?.declarerId, input.declarerId || null].filter((x): x is string => !!x))].sort();
    const locks: [number, string][] = declarerIds.map((d) => [LOCK.DECLARER_STOCK, d] as [number, string]);
    if (centralBranch) locks.push([LOCK.WAREHOUSE_STOCK, centralBranch.id]);
    p = locks.length > 0 ? await withAdvisoryLocks(locks, runUpdate) : await prisma.$transaction(runUpdate);
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await auditLineTransport(user.id, recordedTransport);
  await audit(user.id, "update", "SupplierPurchase", `${p.supplier.name} · ${p.invoiceNumber || "no invoice #"}${purchaseAuditExtras(input, lines.length)}`);
  revalidateSuppliers();
  revalidatePath("/inventory");
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true, id: p.id };
}

// ---- Transport (2026-09-20 "Correct Transport Workflow") ----
//
// A Transport is a SEPARATE financial obligation from its source Supplier Purchase or Declarer
// Dispatch — see Transport's own schema comment for the full rationale. Gated under "suppliers"
// (not "inventory") regardless of whether the source is a Purchase or a Dispatch, matching how
// createDeclarerPayment/approveDeclarerPayment already gate Declarer-linked MONEY actions under
// "suppliers" even though Declarer Dispatch's own goods-movement action uses "inventory" — money
// actions live under suppliers, goods-movement actions live under inventory.
async function auditLineTransport(userId: string, t: LineTransportResult | null) {
  if (!t) return;
  const verb = t.action === "created" ? "recorded" : t.action === "updated" ? "updated" : "removed";
  await audit(userId, t.action === "created" ? "create" : t.action === "updated" ? "update" : "delete", "Transport", `Transport cost ${verb} (from product lines) — ${t.transporterName || "no transporter"} · ${money(t.amount, t.currency as "CDF" | "USD")}`);
}

export type TransportInput = {
  purchaseId?: string; dispatchId?: string; transporterName: string; amount: number; currency: string; date: string; reference?: string; notes?: string;
};

export async function createTransport(input: TransportInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.purchaseId && !input.dispatchId) return { ok: false, error: "A Transport must be linked to a purchase or a dispatch." };
  if (input.purchaseId && input.dispatchId) return { ok: false, error: "A Transport can only be linked to one source — a purchase or a dispatch, not both." };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { ok: false, error: "Transport amount must be greater than zero." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Transport currency must be CDF or USD." };
  let lockKey: string;
  if (input.purchaseId) {
    const purchase = await prisma.supplierPurchase.findUnique({ where: { id: input.purchaseId }, select: { id: true, voidedAt: true } });
    if (!purchase) return { ok: false, error: "Purchase not found." };
    if (purchase.voidedAt) return { ok: false, error: "This purchase has been voided — Transport can no longer be recorded against it." };
    lockKey = input.purchaseId;
  } else {
    const dispatch = await prisma.declarerDispatch.findUnique({ where: { id: input.dispatchId! }, select: { id: true } });
    if (!dispatch) return { ok: false, error: "Dispatch not found." };
    lockKey = input.dispatchId!;
  }
  const date = parseBusinessDate(input.date);
  let t;
  try {
    t = await withAdvisoryLock(LOCK.CREATE_DEDUP, lockKey, async (tx) => {
      const dup = await tx.transport.findFirst({
        where: { purchaseId: input.purchaseId || null, dispatchId: input.dispatchId || null, amount: input.amount, currency: input.currency, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.transport.create({
        data: {
          purchaseId: input.purchaseId || null, dispatchId: input.dispatchId || null,
          transporterName: input.transporterName?.trim() || "", amount: input.amount, currency: input.currency,
          date, reference: input.reference || "", notes: input.notes || "", createdById: user.id,
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "Transport", `Transport cost recorded — ${t.transporterName || "no transporter"} · ${money(t.amount, t.currency as "CDF" | "USD")}`);
  revalidateSuppliers();
  revalidatePath("/inventory/declarer-dispatch");
  return { ok: true, id: t.id };
}

// Edit a Transport's NAME and REFERENCE only (2026-11-23). The data written is exactly { transporterName?, reference? } — never the amount, currency, date, payments, driver, source link or any balance.
// Rules live in lib/transportEdit.ts: the transporter name is editable only for a Transport that shows it (no driver) and that no source save re-writes (not lineAllocated); the reference is always editable.
// DRIVER (2026-11-28, owner decision): only a dispatch-linked Transport has a driver, and it is the DISPATCH's driver — choosing one here changes that dispatch's recorded driver,
// so every screen keeps reading it from its one source (all of that dispatch's transport follows; payments stay on their obligation). A purchase / unlinked Transport has no driver.
// Same authority as editing the dispatch itself: inventory:edit, plus inventory:approve when it is approved.
async function transportDriverEditBlock(userId: string, dispatch: { status: string; locked: boolean } | null): Promise<string | null> {
  if (!dispatch) return "Only transport from a Declarer Dispatch has a driver — this one has no linked dispatch.";
  if (!(await hasPermission(userId, "inventory", "edit"))) return "Changing the driver edits the Declarer Dispatch — you need Inventory edit permission.";
  if ((dispatch.locked || dispatch.status === "approved") && !(await hasPermission(userId, "inventory", "approve"))) return "This dispatch is approved — changing its driver needs Inventory approve permission.";
  return null;
}
export async function getTransportDriverOptionsAction(transportId: string): Promise<{ blocked: string | null; drivers: { id: string; name: string; driverNo: string }[]; currentDriverId: string | null; dispatchNumber: string | null; transportNumbers: string[] }> {
  const user = await requirePermission("suppliers", "edit");
  const t = await prisma.transport.findUnique({ where: { id: transportId }, select: { dispatch: { select: { seq: true, status: true, locked: true, driverId: true, transports: { select: { seq: true }, orderBy: { seq: "asc" } } } } } });
  const info = { currentDriverId: t?.dispatch?.driverId ?? null, dispatchNumber: t?.dispatch ? declarerDispatchNumber(t.dispatch.seq) : null, transportNumbers: t?.dispatch?.transports.map((x) => transportNumber(x.seq)) ?? [] };
  const blocked = await transportDriverEditBlock(user.id, t?.dispatch ?? null);
  if (blocked) return { blocked, drivers: [], ...info };
  const drivers = await prisma.driver.findMany({ where: { OR: [{ status: "Active" }, ...(t?.dispatch?.driverId ? [{ id: t.dispatch.driverId }] : [])] }, orderBy: { name: "asc" }, select: { id: true, name: true, driverNo: true } });
  return { blocked: null, drivers, ...info };
}

// PAYMENT DRIVER (2026-12-10, replaces the 2026-11-28 rule for the Edit Transport Payment form only): choosing another driver there moves THAT PAYMENT.
// The Declarer Dispatch, its transport cost and every other payment stay exactly as they are. Stored on the payment; null = the dispatch's driver.
export async function getTransportPaymentDriverOptionsAction(paymentId: string): Promise<{ blocked: string | null; drivers: { id: string; name: string; driverNo: string }[]; currentDriverId: string | null; obligationDriverName: string | null }> {
  await requirePermission("suppliers", "edit");
  const p = await prisma.transportPayment.findUnique({ where: { id: paymentId }, select: { driverId: true, transport: { select: { dispatch: { select: DRIVER_SOURCE_SELECT } } } } });
  const dispatch = p?.transport.dispatch ?? null;
  const currentDriverId = p?.driverId ?? dispatch?.driverId ?? null;
  const obligationDriverName = dispatchDriverSnapshot(dispatch).driverName;
  if (!dispatch?.driverId) return { blocked: "This transport has no driver, so its payment cannot be assigned to one.", drivers: [], currentDriverId, obligationDriverName };
  const drivers = await prisma.driver.findMany({ where: { OR: [{ status: "Active" }, { id: { in: [dispatch.driverId, ...(currentDriverId ? [currentDriverId] : [])] } }] }, orderBy: { name: "asc" }, select: { id: true, name: true, driverNo: true } });
  return { blocked: null, drivers, currentDriverId, obligationDriverName };
}

// THE one way a Transport screen changes a driver: authorise and validate (plan), write the DISPATCH's driver inside the caller's transaction (apply), then audit old → new.
const DRIVER_SOURCE_SELECT = { id: true, seq: true, status: true, locked: true, driverId: true, driverName: true, driverNo: true, driver: { select: { id: true, name: true, driverNo: true } } } as const;
type DriverSource = Prisma.DeclarerDispatchGetPayload<{ select: typeof DRIVER_SOURCE_SELECT }>;
type DriverChange = { dispatch: DriverSource; from: string; data: { driverId: string; driverName: string; driverNo: string } };
async function planDriverChange(userId: string, dispatch: DriverSource | null, driverId: string | undefined): Promise<{ ok: false; error: string } | { ok: true; change: DriverChange | null }> {
  if (driverId === undefined || driverId === (dispatch?.driverId ?? "")) return { ok: true, change: null };
  const blocked = await transportDriverEditBlock(userId, dispatch);
  if (blocked || !dispatch) return { ok: false, error: blocked ?? "This transport has no linked dispatch." };
  const driver = await prisma.driver.findUnique({ where: { id: driverId }, select: { id: true, name: true, driverNo: true, status: true } });
  if (!driver) return { ok: false, error: "Selected driver not found." };
  if (driver.status !== "Active") return { ok: false, error: "That driver is inactive — choose an active driver." };
  return { ok: true, change: { dispatch, from: dispatchDriverSnapshot(dispatch).driverName || "—", data: { driverId: driver.id, driverName: driver.name, driverNo: driver.driverNo } } };
}
async function applyDriverChange(tx: Prisma.TransactionClient, change: DriverChange) {
  // Compare-and-set on the driver and approval state that were just authorised: a concurrent dispatch edit / approval is never overwritten.
  const moved = await tx.declarerDispatch.updateMany({ where: { id: change.dispatch.id, driverId: change.dispatch.driverId, status: change.dispatch.status }, data: change.data });
  if (moved.count !== 1) throw new RejectedError("This dispatch changed while you were editing it. Reload and try again.");
}
async function auditDriverChange(userId: string, change: DriverChange, screen: string) {
  const d = change.dispatch;
  // Every transport obligation of the dispatch moved with the driver — each is named, with its own reference.
  const transports = (await prisma.transport.findMany({ where: { dispatchId: d.id }, select: { seq: true, reference: true }, orderBy: { seq: "asc" } })).map((t) => ({ number: transportNumber(t.seq), reference: t.reference }));
  const moved = transports.map((t) => (t.reference ? `${t.number} (ref "${t.reference}")` : t.number)).join(", ") || "none";
  await auditChange(userId, "update", "DeclarerDispatch", `${declarerDispatchNumber(d.seq)} driver changed from the ${screen}: ${change.from === "—" ? "none" : change.from} → ${change.data.driverName} · transport: ${moved}`,
    { driverId: d.driverId, driverName: d.driverName, driverNo: d.driverNo, transports }, { ...change.data, transports });
  revalidateDeclarers(); revalidatePath("/inventory/drivers");
}
export type TransportDetailsUpdateInput = { id: string; transporterName?: string; reference?: string; driverId?: string };
export async function updateTransportDetails(input: TransportDetailsUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  if (!input?.id) return { ok: false, error: "Transport not found." };
  const t = await prisma.transport.findUnique({ where: { id: input.id }, include: { dispatch: { select: DRIVER_SOURCE_SELECT } } });
  if (!t) return { ok: false, error: "Transport not found." };
  const data: { transporterName?: string; reference?: string } = {}; const changes: string[] = [];
  if (input.transporterName !== undefined) {
    const n = normalizeTransportText(input.transporterName, "Transporter name"); if (!n.ok) return { ok: false, error: n.error };
    if (n.value !== t.transporterName) {
      if (!transportNameEditable({ lineAllocated: t.lineAllocated, driverName: dispatchDriverSnapshot(t.dispatch).driverName })) return { ok: false, error: t.lineAllocated ? "This Transport's name comes from its purchase / dispatch form — change it there." : "This Transport follows its dispatch's driver — change the driver on the dispatch." };
      data.transporterName = n.value; changes.push(`Transporter name "${t.transporterName || "—"}" → "${n.value || "—"}"`);
    }
  }
  if (input.reference !== undefined) {
    const r = normalizeTransportText(input.reference, "Reference"); if (!r.ok) return { ok: false, error: r.error };
    if (r.value !== t.reference) { data.reference = r.value; changes.push(`Reference "${t.reference || "—"}" → "${r.value || "—"}"`); }
  }
  const planned = await planDriverChange(user.id, t.dispatch, input.driverId);
  if (!planned.ok) return planned;
  const driverChange = planned.change;
  if (driverChange) changes.push(`Driver "${driverChange.from}" → "${driverChange.data.driverName}" (on ${declarerDispatchNumber(driverChange.dispatch.seq)})`);
  if (changes.length === 0) return { ok: true, id: t.id, changed: false };
  try {
    await prisma.$transaction(async (tx) => {
      if (driverChange) await applyDriverChange(tx, driverChange);
      if (Object.keys(data).length > 0) await tx.transport.update({ where: { id: t.id }, data });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  if (driverChange) await auditDriverChange(user.id, driverChange, "Transport screen");
  await audit(user.id, "update", "Transport", `Transport ${transportNumber(t.seq)} details edited — ${changes.join("; ")}`);
  revalidateSuppliers();
  revalidatePath("/suppliers/transport");
  revalidatePath("/reports");
  revalidatePath("/inventory/declarer-dispatch");
  return { ok: true, id: t.id, changed: true };
}

export type TransportPaymentInput = {
  transportId: string; amount: number; currency: string; date: string; method?: string; referenceNumber?: string; notes?: string;
  // Branch whose own money pays it (2026-12-03, the Supplier / Declarer branch-paid rule): selected = it reduces that branch's outstanding balance and moves NO company cash; none = company cash.
  branchId?: string;
  // Optional bank / transaction charges paid ON TOP of the payment (2026-10-30) — always in the obligation's own currency.
  charges?: number;
  // CDF per 1 USD saved on the payment (2026-12-08). Omitted = the active Finance → Exchange Rate.
  exchangeRate?: number;
};

// Saved Transport Payments follow the Supplier Payments lifecycle exactly (2026-10-01):
//   Pay Transport  → saved as PENDING (no balance / Available Cash effect, editable)
//   Approve        → APPROVED + locked (counts in the obligation's paid/outstanding and in cash — once)
//   Unapprove      → back to PENDING + unlocked (the effect is reversed; it must be approved again)
// Every transition is a compare-and-set on status/locked inside the per-obligation advisory lock, so
// a double click or two concurrent users can never apply a payment twice or skip a state.
// Who the payment is for = the same name every Transport screen shows: the dispatch's current driver, else the recorded transporter (a driver change must not leave the old name in new audit entries).
const TRANSPORT_AUDIT_SELECT = { seq: true, transporterName: true, dispatch: { select: { driverName: true, driverNo: true, driver: { select: { id: true, name: true, driverNo: true } } } } } as const;
async function transportPaymentAuditText(p: { amount: number; currency: string; date: Date; driverId?: string | null; transport: Prisma.TransportGetPayload<{ select: typeof TRANSPORT_AUDIT_SELECT }> }) {
  const payee = p.driverId ? (await prisma.driver.findUnique({ where: { id: p.driverId }, select: { name: true } }))?.name : undefined; // a reassigned payment names its own driver
  const who = payee || dispatchDriverSnapshot(p.transport.dispatch).driverName || p.transport.transporterName || "no transporter";
  return `${who} (${transportNumber(p.transport.seq)}) · ${money(p.amount, p.currency as "CDF" | "USD")} · ${fmtDate(p.date)}`;
}

// What is still free to pay on an obligation: amount minus every OTHER saved payment, pending ones
// included (they are reserved so two pending payments can never together overpay it — Transport's
// one rule that differs from Supplier Payments, see transportPaymentAmountError).
async function transportRoomFor(tx: Prisma.TransactionClient, transportId: string, amount: number, excludePaymentId?: string) {
  const others = (await tx.transportPayment.aggregate({ where: { transportId, ...(excludePaymentId ? { id: { not: excludePaymentId } } : {}) }, _sum: { amount: true } }))._sum.amount ?? 0;
  return amount - others;
}

// The rate SAVED on a new Transport / driver payment (2026-12-08): what the form sent (prefilled from Finance, editable like the other payment forms), else the active Finance rate. Never absent.
async function newPaymentRate(sent: number | undefined): Promise<{ ok: false; error: string } | { ok: true; rate: number; note: string }> {
  const finance = await getActiveFinanceRate();
  if (sent !== undefined && !validRate(sent)) return { ok: false, error: INVALID_RATE_ERROR };
  const rate = validRate(sent) ?? finance;
  if (!rate) return { ok: false, error: NO_FINANCE_RATE_ERROR };
  return { ok: true, rate, note: ` · rate ${rate} FC/$${finance && rate !== finance ? ` (Finance rate ${finance}; entered on the payment)` : ""}` };
}

const PENDING_DISPATCH_TRANSPORT_ERROR = "This transport belongs to a dispatch that is not approved yet — it is not an obligation until the dispatch is approved.";

export async function createTransportPayment(input: TransportPaymentInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.transportId) return { ok: false, error: "Transport is required." };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { ok: false, error: "Payment amount must be greater than zero." };
  const transport = await prisma.transport.findUnique({ where: { id: input.transportId }, include: { dispatch: { select: { status: true, driverName: true, driverNo: true, driver: { select: { id: true, name: true, driverNo: true } } } } } });
  if (!transport) return { ok: false, error: "Transport record not found." };
  if (transport.dispatch && transport.dispatch.status !== "approved") return { ok: false, error: PENDING_DISPATCH_TRANSPORT_ERROR };
  // Who is being paid, for the audit line: the source dispatch's driver snapshot when there is one
  // (dispatchDriverSnapshot/resolveTransporterName, lib/transport.ts) — the same name the Transport page shows.
  const paidTo = resolveTransporterName(dispatchDriverSnapshot(transport.dispatch).driverName, transport.transporterName);
  // TransportPayment.currency is denormalized from its parent Transport (see that field's own
  // schema comment) — validated to always match here so summing a transport's payments never
  // needs a join, and so a payment can never silently record in the wrong currency from what the
  // obligation itself was recorded in.
  if (input.currency !== transport.currency) return { ok: false, error: `Payment currency must match the Transport's own currency (${transport.currency}).` };
  const payCur: ChargeCurrency = transport.currency === "USD" ? "USD" : "CDF";
  const chargesCheck = normalizePaymentCharges({ charges: input.charges, chargesCurrency: payCur }, [payCur], payCur);
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const branchError = await paidByBranchError(user, input.branchId || null);
  if (branchError) return branchError;
  const rate = await newPaymentRate(input.exchangeRate);
  if (!rate.ok) return rate;
  const date = parseBusinessDate(input.date);
  let p;
  try {
    p = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.transportId, async (tx) => {
      // Recomputed INSIDE the lock (never trust the client's own outstanding figure) so two
      // near-simultaneous payments against the same obligation can never both pass the check and
      // combine into an overpayment. Pending payments are reserved too.
      const room = await transportRoomFor(tx, input.transportId, transport.amount);
      const amountError = transportPaymentAmountError(input.amount, room);
      if (amountError) throw new RejectedError(amountError);
      const dup = await tx.transportPayment.findFirst({
        where: { transportId: input.transportId, amount: input.amount, currency: input.currency, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.transportPayment.create({
        data: {
          transportId: input.transportId, amount: input.amount, currency: input.currency, exchangeRate: rate.rate, date,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", createdById: user.id,
          status: "pending", locked: false, approvedAt: null, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency,
          branchId: input.branchId || null, affectsBranchBalance: !!input.branchId,
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "TransportPayment", `Transport payment recorded (pending approval) — ${paidTo} · ${money(p.amount, p.currency as "CDF" | "USD")}${rate.note}${await branchPaidNote(p.branchId, p.affectsBranchBalance)}`);
  revalidateSuppliers();
  revalidatePath("/finance");
  const admins = await resolveAdminTierUserIds();
  await notifyUsers(admins, {
    type: "transport-payment-pending",
    title: `Transport payment awaiting approval — ${paidTo}`,
    body: `${money(p.amount, p.currency as "CDF" | "USD")} recorded, not yet ${p.affectsBranchBalance ? "applied to the branch's balance" : "deducted from Available Cash"}.`,
    href: "/suppliers/transport",
  });
  return { ok: true, id: p.id };
}

export type TransportPaymentUpdateInput = { exchangeRate?: number; driverId?: string; branchId?: string | null; id: string; version: number; amount: number; date: string; method?: string; referenceNumber?: string; notes?: string; charges?: number };

// Edits the EXISTING payment row (never creates another). Only an unlocked (pending) payment can be
// edited — an approved one must be unapproved first, which is what returns it to pending and so
// guarantees an edited amount is always re-approved. The obligation and currency never change.
export async function updateTransportPayment(input: TransportPaymentUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "transportPayment", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { ok: false, error: "Payment amount must be greater than zero." };
  const existing = await prisma.transportPayment.findUnique({ where: { id: input.id }, include: { transport: { select: { id: true, amount: true, seq: true, transporterName: true, dispatch: { select: DRIVER_SOURCE_SELECT } } } } });
  if (!existing) return { ok: false, error: "Transport payment not found." };
  if (existing.locked || existing.status === "approved") return { ok: false, error: "This payment is approved and locked. Unapprove it first to make changes." };
  const payCur: ChargeCurrency = existing.currency === "USD" ? "USD" : "CDF";
  const chargesCheck = normalizePaymentCharges({ charges: input.charges, chargesCurrency: payCur }, [payCur], payCur);
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  // Reassigning the driver changes only this payment (see getTransportPaymentDriverOptionsAction). Omitted / unchanged = leave it as it is.
  const obligationDriverId = existing.transport.dispatch?.driverId ?? null;
  const previousDriverId = existing.driverId ?? obligationDriverId;
  let reassign: { driverId: string | null; fromId: string | null; fromName: string; toId: string; toName: string } | null = null;
  if (input.driverId && input.driverId !== previousDriverId) {
    if (!obligationDriverId) return { ok: false, error: "This transport has no driver, so its payment cannot be assigned to one." };
    const [to, from] = await Promise.all([
      prisma.driver.findUnique({ where: { id: input.driverId }, select: { id: true, name: true, status: true } }),
      previousDriverId ? prisma.driver.findUnique({ where: { id: previousDriverId }, select: { name: true } }) : null,
    ]);
    if (!to) return { ok: false, error: "Selected driver not found." };
    if (to.status !== "Active" && to.id !== obligationDriverId) return { ok: false, error: "That driver is inactive — choose an active driver." };
    reassign = { driverId: to.id === obligationDriverId ? null : to.id, fromId: previousDriverId, fromName: from?.name ?? "none", toId: to.id, toName: to.name };
  }
  const [meta, role] = await Promise.all([requestMeta(), actorRole(user.id)]);
  // Branch: omitted = keep exactly what was saved; the same branch keeps its stored treatment; a different one follows the new-payment rule (lib/paymentTreatment.ts).
  const nextBranchId = input.branchId === undefined ? existing.branchId : input.branchId || null;
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  const branchError = await paidByBranchError(user, nextBranchId);
  if (branchError) return branchError;
  const nextAffects = editedBranchTreatment(existing, nextBranchId);
  // Omitted = the payment keeps its saved rate (or none): an edit never picks up today's Finance rate on its own.
  if (input.exchangeRate !== undefined && !validRate(input.exchangeRate)) return { ok: false, error: INVALID_RATE_ERROR };
  const date = parseBusinessDate(input.date);
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, existing.transportId, async (tx) => {
      const room = await transportRoomFor(tx, existing.transportId, existing.transport.amount, existing.id);
      const amountError = transportPaymentAmountError(input.amount, room);
      if (amountError) throw new RejectedError(amountError);
      const claim = await tx.transportPayment.updateMany({
        where: { id: input.id, version: input.version, locked: false, status: "pending" },
        data: { amount: input.amount, exchangeRate: validRate(input.exchangeRate) ?? existing.exchangeRate, date, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, branchId: nextBranchId, affectsBranchBalance: nextAffects, ...(reassign ? { driverId: reassign.driverId } : {}), version: { increment: 1 } },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      // Written in the SAME transaction: the reassignment and its audit record are saved together or not at all.
      if (reassign) await tx.auditLog.create({ data: {
        userId: user.id, role, ipAddress: meta.ip, userAgent: meta.ua, action: "update", entity: "TransportPayment",
        detail: `Transport Payment Driver Reassigned — ${transportPaymentNumber(existing.seq)} (${transportNumber(existing.transport.seq)}): ${reassign.fromName} → ${reassign.toName} · ${money(existing.amount, existing.currency as "CDF" | "USD")}`,
        previousValues: JSON.stringify({ paymentId: existing.id, transportId: existing.transportId, driverId: reassign.fromId, driverName: reassign.fromName, amount: existing.amount, currency: existing.currency }),
        newValues: JSON.stringify({ paymentId: existing.id, transportId: existing.transportId, driverId: reassign.toId, driverName: reassign.toName, amount: input.amount, currency: existing.currency }),
      } });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id: input.id }, include: { transport: { select: TRANSPORT_AUDIT_SELECT } } });
  const savedRow = await prisma.transportPayment.findUniqueOrThrow({ where: { id: input.id } });
  await auditChange(user.id, "update", "TransportPayment", `Transport payment updated — ${await transportPaymentAuditText(p)}${await treatmentNote(existing, savedRow)}`, paymentSnapshot(existing), paymentSnapshot(savedRow));
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true, id: p.id };
}

// Hard delete, same rule as deleteSupplierPayment: only an unlocked (pending) payment can be
// deleted, behind the user's own password. A pending payment never moved a balance or cash, so
// removing it leaves every figure untouched; an approved one must be unapproved first.
export async function deleteTransportPayment(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.transportPayment.findUnique({ where: { id }, include: { transport: { select: TRANSPORT_AUDIT_SELECT } } });
  if (!p) return { ok: false, error: "Transport payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, p.branchId);
  if (branchError) return branchError;
  if (p.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to delete." };
  // The payment's linked charge expense (always CANCELLED here: only an unapproved payment can be deleted) goes with it — it counts nowhere and would otherwise be left behind as an orphan.
  const gone = await prisma.$transaction(async (tx) => {
    const r = await tx.transportPayment.deleteMany({ where: { id, locked: false } });
    if (r.count > 0) await removeCancelledChargeExpense(tx, "transportPayment", id);
    return r;
  });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "TransportPayment", `Transport payment deleted — ${await transportPaymentAuditText(p)}`);
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true };
}

// Approving is what makes the payment count: it reduces the obligation's outstanding balance (and
// the driver's) and deducts Available Cash — exactly once, because the pending → approved claim is
// a compare-and-set inside the per-obligation lock.
export async function approveTransportPayment(id: string) {
  const user = await requirePermission("suppliers", "approve");
  const existing = await prisma.transportPayment.findUnique({ where: { id }, include: { transport: { select: { dispatch: { select: { driverId: true, status: true } } } } } });
  if (!existing) return { ok: false, error: "Transport payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  if (existing.transport.dispatch && existing.transport.dispatch.status !== "approved") return { ok: false, error: PENDING_DISPATCH_TRANSPORT_ERROR };
  // DOUBLE-DEDUCTION GUARD (2026-10-29 "Other" driver payments): the driver's own lock FIRST (the one approveDriverPayment takes), then the
  // obligation's — one fixed order, so the two approvals can never deadlock and can never both read a stale driver balance.
  const driverId = existing.driverId ?? existing.transport.dispatch?.driverId ?? null;
  const locks: [number, string][] = driverId ? [[LOCK.CREATE_DEDUP, driverLockKey(driverId)], [LOCK.CREATE_DEDUP, existing.transportId]] : [[LOCK.CREATE_DEDUP, existing.transportId]];
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLocks(locks, async (tx) => {
      const current = await tx.transportPayment.findUnique({ where: { id }, include: { transport: { select: { amount: true, currency: true, dispatchId: true } } } });
      if (!current) throw new RejectedError("Transport payment not found.");
      if (current.status === "approved") throw new RejectedError("This payment was already approved.");
      // Re-judged INSIDE the lock (2026-10-30 transport audit): the pre-lock reads above can be stale. A payment only ever reduces an obligation in ITS OWN
      // currency, and only while the source dispatch is still approved — the dispatch row is read FOR SHARE so a concurrent unapprove (which updates that
      // row) is waited for and its result seen, never raced past.
      if (current.currency !== current.transport.currency) throw new RejectedError(`This payment is in ${current.currency} but the transport obligation is in ${current.transport.currency} — it cannot reduce it.`);
      if (current.transport.dispatchId) {
        const src = await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "DeclarerDispatch" WHERE "id" = ${current.transport.dispatchId} FOR SHARE`;
        if (src[0] && src[0].status !== "approved") throw new RejectedError(PENDING_DISPATCH_TRANSPORT_ERROR);
      }
      // Never let an approval push the obligation's APPROVED total past its amount.
      const approvedOthers = (await tx.transportPayment.aggregate({ where: { transportId: current.transportId, status: "approved", id: { not: id } }, _sum: { amount: true } }))._sum.amount ?? 0;
      const amountError = transportPaymentAmountError(current.amount, current.transport.amount - approvedOthers);
      if (amountError) throw new RejectedError(amountError);
      // (2026-10-30 true net balance) No cross-check against "Other" payments any more: an Other payment is a separate payment and is subtracted in full from
      // the driver's net balance, so paying an obligation afterwards is simply a further payment — the balance may go negative (overpaid / driver credit).
      // Each obligation's own cap above is unchanged, and the same payment can never count twice (one row, one approval).
      const claim = await tx.transportPayment.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date(), version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("This payment was already approved by someone else.");
      // Payment CHARGES (2026-10-30): ONE linked expense, in this same transaction (the cash outflow), exactly once — lib/paymentCharges.ts.
      chargeSync = await syncPaymentChargeExpense(tx, {
        sourceType: "transportPayment", sourceId: id, charges: current.charges, currency: current.chargesCurrency as ChargeCurrency,
        date: current.date, ...chargeFundingFor("transportPayment", current), method: current.method, reference: current.referenceNumber || `Transport payment ${current.seq}`,
        label: `Transport payment ${transportPaymentNumber(current.seq)}`, userId: user.id,
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id }, include: { transport: { select: TRANSPORT_AUDIT_SELECT } } });
  await auditChargeSync(user.id, chargeSync, `${await transportPaymentAuditText(p)}${chargesText(p.charges, p.chargesCurrency)}`);
  await audit(user.id, "approve", "TransportPayment", `Transport payment approved — ${await transportPaymentAuditText(p)}${chargesText(p.charges, p.chargesCurrency)}${await branchPaidNote(p.branchId, p.affectsBranchBalance)}`);
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true };
}

// Unapprove = unlock (Supplier Payments' own name for it): back to pending and editable, effect
// reversed (it stops counting the moment its status is no longer approved), reapproval required.
export async function unapproveTransportPayment(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.transportPayment.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Transport payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, existing.transportId, async (tx) => {
      const claim = await tx.transportPayment.updateMany({ where: { id, status: "approved" }, data: { status: "pending", locked: false, approvedAt: null, version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("Only an approved payment can be unapproved.");
      chargeSync = await cancelPaymentChargeExpense(tx, "transportPayment", id, user.id); // the charges stop counting with the payment
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id }, include: { transport: { select: TRANSPORT_AUDIT_SELECT } } });
  await auditChargeSync(user.id, chargeSync, await transportPaymentAuditText(p));
  await audit(user.id, "unapprove", "TransportPayment", `Transport payment unapproved — ${await transportPaymentAuditText(p)}`);
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true };
}

// ============================================================================
// ---- "Other" payments to a driver (DriverPayment, 2026-10-29 Pay Transport → Transport Obligation: Other) ----
// Cash paid to a managed Driver that is NOT tied to a dispatch's Transport obligation. Same lifecycle as Transport/Supplier Payments:
//   Save → PENDING (no balance, no Available Cash effect; editable, deletable) · Approve → APPROVED + locked (counts once; the allocation
//   snapshot is taken under the DRIVER's advisory lock) · Unapprove → back to PENDING (effect reversed, snapshot cleared).
// Net balance (2026-10-30): the WHOLE approved payment is subtracted from the driver's outstanding (Opening + costs − payments − Other); a result below
// zero is an overpayment (driver credit), never capped. allocateDriverPayment's applied/excess split is stored for audit only. Cash leaves for the FULL amount. No Transport obligation and no
// Transport payment is ever created or altered by it.
// ============================================================================
const driverLockKey = (driverId: string) => `driverpay:${driverId}`;

// Everything a driver's APPROVED "Other" payments have taken off their net balance, in one currency (the full payment amounts).
async function driverOtherPaid(tx: Prisma.TransactionClient, driverId: string, currency: string): Promise<number> {
  return (await tx.driverPayment.aggregate({ where: { driverId, currency, status: "approved" }, _sum: { amount: true } }))._sum.amount ?? 0;
}

// THE driver outstanding in one currency, from the authoritative rows — the same formula as applyDriverOpeningBalance:
//   Opening Balance + Transport costs (dispatches this driver carried) − approved Transport payments − approved "Other" payments (in full; may be negative).
async function driverOutstandingIn(tx: Prisma.TransactionClient, driverId: string, currency: string): Promise<number> {
  const [opening, costs, paid, other] = await Promise.all([
    tx.driverOpeningBalance.findUnique({ where: { driverId }, select: { amountCdf: true, amountUsd: true } }),
    tx.transport.aggregate({ where: { currency, dispatch: { driverId, status: "approved" } }, _sum: { amount: true } }),
    // A payment counts for the driver it was reassigned to, else for its dispatch's driver (the same rule as foldTransportByDriver).
    tx.transportPayment.aggregate({ where: { currency, status: "approved", OR: [{ driverId, transport: { dispatch: { status: "approved" } } }, { driverId: null, transport: { dispatch: { driverId, status: "approved" } } }] }, _sum: { amount: true } }),
    driverOtherPaid(tx, driverId, currency),
  ]);
  const openingAmount = currency === "USD" ? (opening?.amountUsd ?? 0) : (opening?.amountCdf ?? 0);
  return openingAmount + (costs._sum.amount ?? 0) - (paid._sum.amount ?? 0) - other;
}

export type DriverPaymentInput = { exchangeRate?: number; branchId?: string; driverId: string; amount: number; currency: string; date: string; method?: string; referenceNumber?: string; notes?: string; charges?: number };

function driverPaymentInputError(input: { amount: number; currency: string; notes?: string }): string | null {
  if (!Number.isFinite(input.amount) || input.amount <= 0) return "Payment amount must be greater than zero.";
  if (input.currency !== "CDF" && input.currency !== "USD") return "Currency must be CDF or USD.";
  // There is no dispatch to explain an "Other" payment, so the payment details ARE the explanation.
  if (!(input.notes ?? "").trim()) return "Enter the payment details (what this payment is for).";
  return null;
}
const driverPaymentAuditText = (p: { amount: number; currency: string; date: Date; seq: number }, driverName: string) => `${driverName} (${driverPaymentNumber(p.seq)}) · ${money(p.amount, p.currency as "CDF" | "USD")} · ${fmtDate(p.date)}`;

export async function createDriverPayment(input: DriverPaymentInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.driverId) return { ok: false, error: "Driver is required." };
  const inputError = driverPaymentInputError(input); if (inputError) return { ok: false, error: inputError };
  const driver = await prisma.driver.findUnique({ where: { id: input.driverId }, select: { id: true, name: true } });
  if (!driver) return { ok: false, error: "Driver not found." };
  const payCur: ChargeCurrency = input.currency === "USD" ? "USD" : "CDF";
  const chargesCheck = normalizePaymentCharges({ charges: input.charges, chargesCurrency: payCur }, [payCur], payCur);
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const branchError = await paidByBranchError(user, input.branchId || null);
  if (branchError) return branchError;
  const rate = await newPaymentRate(input.exchangeRate);
  if (!rate.ok) return rate;
  const date = parseBusinessDate(input.date);
  let p;
  try {
    p = await withAdvisoryLock(LOCK.CREATE_DEDUP, driverLockKey(input.driverId), async (tx) => {
      const dup = await tx.driverPayment.findFirst({ where: { driverId: input.driverId, amount: input.amount, currency: input.currency, createdAt: { gte: recentSubmitWindow() } } });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.driverPayment.create({
        data: { driverId: input.driverId, amount: input.amount, currency: input.currency, exchangeRate: rate.rate, date, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: (input.notes ?? "").trim(), createdById: user.id, status: "pending", locked: false, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, branchId: input.branchId || null, affectsBranchBalance: !!input.branchId },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "DriverPayment", `Driver payment recorded (pending approval) — ${driverPaymentAuditText(p, driver.name)}${rate.note}${await branchPaidNote(p.branchId, p.affectsBranchBalance)}`);
  revalidateSuppliers(); revalidatePath("/finance"); revalidatePath("/inventory/drivers");
  await notifyUsers(await resolveAdminTierUserIds(), {
    type: "transport-payment-pending", title: `Driver payment awaiting approval — ${driver.name}`,
    body: `${money(p.amount, p.currency as "CDF" | "USD")} recorded, not yet ${p.affectsBranchBalance ? "applied to the branch's balance" : "deducted from Available Cash"}.`, href: "/suppliers/transport",
  });
  return { ok: true, id: p.id };
}

export type DriverPaymentUpdateInput = { exchangeRate?: number; branchId?: string | null; id: string; version: number; amount: number; currency: string; date: string; method?: string; referenceNumber?: string; notes?: string; charges?: number };

// Edits the EXISTING pending payment (never creates another); an approved one must be unapproved first, which re-requires approval.
export async function updateDriverPayment(input: DriverPaymentUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "driverPayment", id: input.id });
  if (futureDateError) return { ok: false, error: futureDateError };
  const inputError = driverPaymentInputError(input); if (inputError) return { ok: false, error: inputError };
  const existing = await prisma.driverPayment.findUnique({ where: { id: input.id }, include: { driver: { select: { name: true } } } });
  if (!existing) return { ok: false, error: "Driver payment not found." };
  if (existing.locked || existing.status === "approved") return { ok: false, error: "This payment is approved and locked. Unapprove it first to make changes." };
  const payCur: ChargeCurrency = input.currency === "USD" ? "USD" : "CDF";
  const chargesCheck = normalizePaymentCharges({ charges: input.charges, chargesCurrency: payCur }, [payCur], payCur);
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const nextBranchId = input.branchId === undefined ? existing.branchId : input.branchId || null;
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  const branchError = await paidByBranchError(user, nextBranchId);
  if (branchError) return branchError;
  const nextAffects = editedBranchTreatment(existing, nextBranchId);
  if (input.exchangeRate !== undefined && !validRate(input.exchangeRate)) return { ok: false, error: INVALID_RATE_ERROR };
  const date = parseBusinessDate(input.date);
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, driverLockKey(existing.driverId), async (tx) => {
      const claim = await tx.driverPayment.updateMany({
        where: { id: input.id, version: input.version, locked: false, status: "pending" },
        data: { amount: input.amount, currency: input.currency, exchangeRate: validRate(input.exchangeRate) ?? existing.exchangeRate, date, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: (input.notes ?? "").trim(), charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, branchId: nextBranchId, affectsBranchBalance: nextAffects, version: { increment: 1 } },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  const p = await prisma.driverPayment.findUniqueOrThrow({ where: { id: input.id } });
  await auditChange(user.id, "update", "DriverPayment", `Driver payment updated — ${driverPaymentAuditText(p, existing.driver.name)}${await treatmentNote(existing, p)}`, paymentSnapshot(existing), paymentSnapshot(p));
  revalidateSuppliers(); revalidatePath("/finance"); revalidatePath("/inventory/drivers");
  return { ok: true, id: p.id };
}

// Hard delete — only a pending (unlocked) payment, behind the user's own password; it never moved a balance or cash.
export async function deleteDriverPayment(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.driverPayment.findUnique({ where: { id }, include: { driver: { select: { name: true } } } });
  if (!p) return { ok: false, error: "Driver payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, p.branchId);
  if (branchError) return branchError;
  if (p.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to delete." };
  // The payment's linked charge expense (always CANCELLED here: only an unapproved payment can be deleted) goes with it — it counts nowhere and would otherwise be left behind as an orphan.
  const gone = await prisma.$transaction(async (tx) => {
    const r = await tx.driverPayment.deleteMany({ where: { id, locked: false } });
    if (r.count > 0) await removeCancelledChargeExpense(tx, "driverPayment", id);
    return r;
  });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "DriverPayment", `Driver payment deleted — ${driverPaymentAuditText(p, p.driver.name)}`);
  revalidateSuppliers(); revalidatePath("/finance"); revalidatePath("/inventory/drivers");
  return { ok: true };
}

// Approval is the ONLY moment a balance or Available Cash moves, exactly once: the pending → approved claim is a compare-and-set inside the
// DRIVER's advisory lock, and the allocation is computed from the authoritative rows INSIDE that lock (never from anything the client sent).
export async function approveDriverPayment(id: string) {
  const user = await requirePermission("suppliers", "approve");
  const existing = await prisma.driverPayment.findUnique({ where: { id }, select: { driverId: true, branchId: true } });
  if (!existing) return { ok: false, error: "Driver payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let split = { applied: 0, excess: 0 };
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, driverLockKey(existing.driverId), async (tx) => {
      const current = await tx.driverPayment.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Driver payment not found.");
      if (current.status === "approved") throw new RejectedError("This payment was already approved.");
      const outstanding = await driverOutstandingIn(tx, current.driverId, current.currency);
      split = allocateDriverPayment(outstanding, current.amount);
      const claim = await tx.driverPayment.updateMany({
        where: { id, status: "pending" },
        data: { status: "approved", locked: true, approvedAt: new Date(), approvedById: user.id, appliedToOutstanding: split.applied, excessOwed: split.excess, version: { increment: 1 } },
      });
      if (claim.count === 0) throw new RejectedError("This payment was already approved by someone else.");
      // Payment CHARGES (2026-10-30): ONE linked expense in this same transaction (the cash outflow), exactly once. The allocation above is the
      // PRINCIPAL only — charges never reduce what the driver is owed.
      const drv = await tx.driver.findUniqueOrThrow({ where: { id: current.driverId }, select: { name: true } });
      chargeSync = await syncPaymentChargeExpense(tx, {
        sourceType: "driverPayment", sourceId: id, charges: current.charges, currency: current.chargesCurrency as ChargeCurrency,
        date: current.date, ...chargeFundingFor("driverPayment", current), method: current.method, reference: current.referenceNumber || driverPaymentNumber(current.seq),
        label: `Driver payment ${driverPaymentNumber(current.seq)} · ${drv.name}`, userId: user.id,
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  const p = await prisma.driverPayment.findUniqueOrThrow({ where: { id }, include: { driver: { select: { name: true } } } });
  await auditChargeSync(user.id, chargeSync, `${driverPaymentAuditText(p, p.driver.name)}${chargesText(p.charges, p.chargesCurrency)}`);
  const cur = p.currency as "CDF" | "USD";
  await audit(user.id, "approve", "DriverPayment", `Driver payment approved — ${driverPaymentAuditText(p, p.driver.name)} · reduced owed ${money(split.applied, cur)} · beyond owed (driver credit) ${money(split.excess, cur)}${await branchPaidNote(p.branchId, p.affectsBranchBalance)}`);
  revalidateSuppliers(); revalidatePath("/finance"); revalidatePath("/inventory/drivers"); revalidatePath("/dashboard");
  return { ok: true, applied: split.applied, excess: split.excess };
}

// Unapprove = unlock: back to pending and editable, the effect reversed (it stops counting once not approved), the snapshot cleared.
export async function unapproveDriverPayment(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.driverPayment.findUnique({ where: { id }, select: { driverId: true, branchId: true } });
  if (!existing) return { ok: false, error: "Driver payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, driverLockKey(existing.driverId), async (tx) => {
      const claim = await tx.driverPayment.updateMany({ where: { id, status: "approved" }, data: { status: "pending", locked: false, approvedAt: null, approvedById: null, appliedToOutstanding: 0, excessOwed: 0, version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("Only an approved payment can be unapproved.");
      chargeSync = await cancelPaymentChargeExpense(tx, "driverPayment", id, user.id); // the charges stop counting with the payment
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  const p = await prisma.driverPayment.findUniqueOrThrow({ where: { id }, include: { driver: { select: { name: true } } } });
  await auditChargeSync(user.id, chargeSync, driverPaymentAuditText(p, p.driver.name));
  await audit(user.id, "unapprove", "DriverPayment", `Driver payment unapproved — ${driverPaymentAuditText(p, p.driver.name)}`);
  revalidateSuppliers(); revalidatePath("/finance"); revalidatePath("/inventory/drivers"); revalidatePath("/dashboard");
  return { ok: true };
}

// ---- Branch Expense RECORDS (2026-10-01 "Branch Manager screen redesign") ----
// A branch manager's own bookkeeping row (Date, Category, Amount) for THEIR assigned branch.
// Recordkeeping only — see BranchExpenseRecord's schema comment: nothing financial reads it, so
// this action moves no balance and no cash. Gated on branches:create (the same grant Make Payment
// and Goods Settlement use) and, crucially, the branch is the authenticated user's ONE assigned
// branch (getSingleAssignedBranch) — a branch id from the client is never accepted.
export type BranchExpenseRecordInput = { date: string; categoryId: string; amount: number; currency: string; notes?: string };

export async function createBranchExpenseRecord(input: BranchExpenseRecordInput) {
  const user = await requirePermission("branches", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false as const, error: futureDateError };
  const branch = await getSingleAssignedBranch(user.id, user.roleRef?.key);
  if (!branch) return { ok: false as const, error: "Branch expenses are recorded for your own assigned branch — your account is not assigned to exactly one branch." };
  if (!input.date || !isValidBusinessDate(input.date)) return { ok: false as const, error: "Enter a valid date." };
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false as const, error: "Amount must be greater than zero." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { ok: false as const, error: "Currency must be CDF or USD." };
  if (!input.categoryId) return { ok: false as const, error: "Choose an expense category." };
  // The branch's OWN category (BranchExpenseCategory, 2026-10-02) — looked up by id AND branch, so a
  // category id from another branch (or a company-wide ExpenseCategory id) is simply unknown here.
  const category = await prisma.branchExpenseCategory.findFirst({ where: { id: input.categoryId, branchId: branch.id }, select: { id: true, name: true, status: true } });
  if (!category) return { ok: false as const, error: "Choose one of your branch's expense categories." };
  if (category.status !== "Active") return { ok: false as const, error: "That category is archived — restore it or choose an active one." };
  const notes = (input.notes ?? "").trim().slice(0, 500);
  const date = parseBusinessDate(input.date);
  // Double-submit guard (2026-10-02 "Complete Branch Expense"): the same user saving an IDENTICAL
  // row (branch, date, category, amount, currency, notes) within 15 seconds is one record, not two
  // — a double tap, a retried request or a re-submitted form gets the row already saved back.
  // Nothing else is de-duplicated: two genuinely separate identical expenses minutes apart both save.
  const recent = await prisma.branchExpenseRecord.findFirst({
    where: { branchId: branch.id, createdById: user.id, date, branchCategoryId: category.id, amount, currency: input.currency, notes, createdAt: { gte: new Date(Date.now() - 15_000) } },
    select: { id: true },
  });
  if (recent) return { ok: true as const, id: recent.id, duplicate: true as const };
  const row = await prisma.branchExpenseRecord.create({
    // categoryName is the snapshot the history/details/report display — see the schema comment.
    data: { branchId: branch.id, date, branchCategoryId: category.id, categoryName: category.name, amount, currency: input.currency, notes, createdById: user.id },
  });
  await audit(user.id, "create", "BranchExpenseRecord", `Branch expense recorded (recordkeeping only) — ${branch.name} · ${category.name} · ${money(amount, input.currency)} · ${input.date}`, undefined, branch.name);
  revalidatePath("/branch-manager/expense");
  return { ok: true as const, id: row.id };
}

// ---- Branch Expense CATEGORIES (2026-10-02 "Independent Branch Manager expense categories") ----
// A branch manager's OWN category list (BranchExpenseCategory — see its schema comment), completely
// separate from the company-wide ExpenseCategory. Every action here resolves the branch from the
// session's single assignment (getSingleAssignedBranch) and looks the category up by id AND that
// branch, so another branch's category can never be read, renamed, archived or used — a client
// branchId is never accepted. Same gate as recording the expense itself (branches:create); no new
// permission. Categories are archived, never deleted (records point at them). Nothing financial
// reads these tables, so none of this moves a balance or cash.
async function requireOwnBranchForCategories() {
  const user = await requirePermission("branches", "create");
  const branch = await getSingleAssignedBranch(user.id, user.roleRef?.key);
  if (!branch) return { user, branch: null, error: "Branch expense categories belong to your own assigned branch — your account is not assigned to exactly one branch." };
  return { user, branch, error: null };
}

export async function createBranchExpenseCategory(input: { name: string }) {
  const { user, branch, error } = await requireOwnBranchForCategories();
  if (!branch) return { ok: false as const, error: error! };
  const name = normalizeBranchCategoryName(input?.name ?? "");
  if (!name) return { ok: false as const, error: "Enter a category name." };
  const nameKey = branchCategoryNameKey(name);
  const existing = await prisma.branchExpenseCategory.findUnique({ where: { branchId_nameKey: { branchId: branch.id, nameKey } }, select: { id: true, name: true, status: true } });
  if (existing) return { ok: false as const, error: existing.status === "Archived" ? `"${existing.name}" already exists in your branch but is archived — restore it instead.` : `"${existing.name}" already exists in your branch.` };
  const row = await prisma.branchExpenseCategory.create({ data: { branchId: branch.id, name, nameKey, createdById: user.id } });
  await audit(user.id, "create", "BranchExpenseCategory", `Branch expense category created — ${branch.name} · ${name}`, undefined, branch.name);
  revalidatePath("/branch-manager/expense"); revalidatePath("/branch-manager/expense/categories");
  return { ok: true as const, id: row.id, name: row.name };
}

export async function updateBranchExpenseCategory(input: { id: string; name: string }) {
  const { user, branch, error } = await requireOwnBranchForCategories();
  if (!branch) return { ok: false as const, error: error! };
  const current = await prisma.branchExpenseCategory.findFirst({ where: { id: input?.id ?? "", branchId: branch.id } });
  if (!current) return { ok: false as const, error: "Category not found in your branch." };
  const name = normalizeBranchCategoryName(input.name ?? "");
  if (!name) return { ok: false as const, error: "Enter a category name." };
  const nameKey = branchCategoryNameKey(name);
  const clash = await prisma.branchExpenseCategory.findUnique({ where: { branchId_nameKey: { branchId: branch.id, nameKey } }, select: { id: true, name: true } });
  if (clash && clash.id !== current.id) return { ok: false as const, error: `"${clash.name}" already exists in your branch.` };
  if (name === current.name) return { ok: true as const, id: current.id, name };
  // Only the category row changes — every record keeps the categoryName it was saved with.
  await prisma.branchExpenseCategory.update({ where: { id: current.id }, data: { name, nameKey } });
  await audit(user.id, "update", "BranchExpenseCategory", `Branch expense category renamed — ${branch.name} · ${current.name} → ${name}`, undefined, branch.name);
  revalidatePath("/branch-manager/expense"); revalidatePath("/branch-manager/expense/categories");
  return { ok: true as const, id: current.id, name };
}

export async function setBranchExpenseCategoryStatus(input: { id: string; status: "Active" | "Archived" }) {
  const { user, branch, error } = await requireOwnBranchForCategories();
  if (!branch) return { ok: false as const, error: error! };
  if (input?.status !== "Active" && input?.status !== "Archived") return { ok: false as const, error: "Invalid status." };
  const current = await prisma.branchExpenseCategory.findFirst({ where: { id: input.id ?? "", branchId: branch.id } });
  if (!current) return { ok: false as const, error: "Category not found in your branch." };
  if (current.status === input.status) return { ok: true as const, id: current.id, status: current.status };
  await prisma.branchExpenseCategory.update({ where: { id: current.id }, data: { status: input.status } });
  await audit(user.id, "update", "BranchExpenseCategory", `Branch expense category ${input.status === "Archived" ? "archived" : "restored"} — ${branch.name} · ${current.name}`, undefined, branch.name);
  revalidatePath("/branch-manager/expense"); revalidatePath("/branch-manager/expense/categories");
  return { ok: true as const, id: current.id, status: input.status };
}

// ---- Transport Opening Balance (2026-09-22) ----
// One row per currency (TransportOpeningBalance.currency is @unique) — upsert, same convention as
// setBranchGoodsOpeningBalance/saveExpenseOpeningBalance. Gated under "suppliers" (the same module
// every other Transport action uses), "edit" (not "create") to match this app's own convention
// that adjusting a starting balance is an edit to the account, not a new transaction — mirrors
// setBranchGoodsOpeningBalance's own permission choice exactly.
export type TransportOpeningBalanceInput = { currency: string; amount: number; effectiveDate: string; notes?: string };

function transportOpeningBalanceSnapshot(row: { currency: string; amount: number; effectiveDate: Date; notes: string }) {
  return { currency: row.currency, amount: row.amount, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

export async function saveTransportOpeningBalance(input: TransportOpeningBalanceInput) {
  const user = await requirePermission("suppliers", "edit");
  if (input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  const amount = Number(input.amount);
  // Always "amount owed to transporters" — never a signed figure (see the model's own schema
  // comment for why this deliberately differs from OpeningCashBalance/BranchOpeningBalance).
  if (!Number.isFinite(amount) || amount < 0) return { ok: false, error: "Enter a valid amount (0 or more)." };
  if (!input.effectiveDate) return { ok: false, error: "Effective date is required." };
  const effectiveDate = parseBusinessDate(input.effectiveDate);
  const notes = input.notes || "";

  const existing = await prisma.transportOpeningBalance.findUnique({ where: { currency: input.currency } });
  const row = await prisma.transportOpeningBalance.upsert({
    where: { currency: input.currency },
    create: { currency: input.currency, amount, effectiveDate, notes, createdById: user.id },
    update: { amount, effectiveDate, notes, updatedById: user.id },
  });
  await auditChange(
    user.id, existing ? "update" : "create", "TransportOpeningBalance",
    `Transport Opening Balance (${input.currency}): ${money(amount, input.currency as "CDF" | "USD")} · effective ${input.effectiveDate}`,
    existing ? transportOpeningBalanceSnapshot(existing) : null,
    transportOpeningBalanceSnapshot({ currency: input.currency, amount, effectiveDate, notes }),
  );
  revalidateSuppliers();
  return { ok: true, id: row.id };
}

export async function getTransportOpeningBalancesAction() {
  await requirePermission("suppliers", "view");
  return getTransportOpeningBalances();
}

// A single transporter's own statement (2026-09-22 "System-wide Transport integration", §24) —
// reads the SAME getTransportPayableRows every other Transport surface reads, then folds it with
// buildTransporterStatement (lib/transport.ts) — never a second query or a second ledger formula.
export async function getTransporterStatementAction(transporterName: string) {
  await requirePermission("suppliers", "view");
  if (!transporterName.trim()) return [];
  const rows = await getTransportPayableRows();
  return buildTransporterStatement(transporterName, rows);
}

// Transport Details (2026-09-25) — the one obligation in full, gated on the SAME "suppliers:view"
// the Transport page itself requires; a transport id typed into a client call by someone without
// that permission gets nothing (server-side authorization, never UI hiding).
export async function getTransportDetailAction(id: string) {
  await requirePermission("suppliers", "view");
  if (!id) return null;
  return getTransportDetail(id);
}

export async function getTransportPayable() {
  await requirePermission("suppliers", "view");
  return getTransportPayableRows();
}

async function purchaseReferenceBlockers(id: string): Promise<string | null> {
  const p = await prisma.supplierPurchase.findUnique({ where: { id }, select: { _count: { select: { declarerPayments: true, transports: true } } } });
  if (!p) return null;
  const parts = [
    p._count.declarerPayments > 0 ? `${p._count.declarerPayments} declarer payment${p._count.declarerPayments === 1 ? "" : "s"}` : null,
    p._count.transports > 0 ? `${p._count.transports} transport record${p._count.transports === 1 ? "" : "s"}` : null,
  ].filter((x): x is string => !!x);
  if (parts.length === 0) return null;
  return `This voided purchase is still referenced by ${parts.join(" and ")} — it stays as voided history so those records keep their link. Delete or re-link those records first if it must be removed.`;
}

export async function deleteSupplierPurchase(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.supplierPurchase.findUnique({ where: { id }, include: { supplier: true } });
  if (!p) return { ok: false, error: "Purchase not found." };
  // A purchase has no draft/approval lifecycle — it's live the instant it's created, so a hard
  // delete is only ever safe on one that's already been voided (its financial effect already
  // reversed, its history already preserved via the void record). See voidSupplierPurchase.
  if (!p.voidedAt) return { ok: false, error: "This purchase has already affected the supplier's balance — void it first to preserve accounting history, then it can be deleted." };
  // 2026-10-19: a voided purchase can still be the "Related Purchase" of Declarer Payments and the
  // source of Transport records (both SetNull on delete — the rows would survive but lose their
  // link, i.e. payment allocation / transport attribution history would be corrupted). Such a
  // purchase stays as voided history; the delete is refused with the reason. The `none` conditions
  // make the check atomic with the delete, so a payment/transport saved concurrently can't slip in.
  const referenced = await purchaseReferenceBlockers(id);
  if (referenced) return { ok: false, error: referenced };
  let gone = { count: 0 };
  try {
    const remove = async (tx: Prisma.TransactionClient) => {
      const chargesHold = await guardEstablishedCharges(tx, p.declarerId ? [p.declarerId] : []);
      gone = await tx.supplierPurchase.deleteMany({ where: { id, voidedAt: { not: null }, declarerPayments: { none: {} }, transports: { none: {} } } });
      const chargeError = await chargesHold();
      if (chargeError) throw new RejectedError(chargeError);
    };
    if (p.declarerId) await withAdvisoryLock(LOCK.DECLARER_STOCK, p.declarerId, remove);
    else await prisma.$transaction(remove);
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  if (gone.count === 0) return { ok: false, error: (await purchaseReferenceBlockers(id)) ?? STALE_VERSION_ERROR };
  await audit(user.id, "delete", "SupplierPurchase", `${p.supplier.name} · ${p.invoiceNumber || "no invoice #"} (previously voided: ${p.voidReason})`);
  revalidateSuppliers();
  return { ok: true };
}

// 2026-10-19 "make Supplier Purchases deletable": when voiding is refused by a stock guard, name the
// supported reversal path. Declarer regime: the APPROVED Declarer Dispatches of that declarer that
// carry this purchase's products (authoritative DD numbers, dates, quantities — the records the user
// must unapprove/delete first). Central regime: the records that consume Central Stock. Returns
// undefined for any other refusal (wrong password, voided already, …) so unrelated errors never get
// stock guidance.
async function purchaseVoidHint(p: { declarerId: string | null; goodsReceiptId: string | null; lines: { productId: string | null }[] }, error: string): Promise<string | undefined> {
  if (p.declarerId && error.includes("would go negative in Declarer Stock")) {
    const productIds = p.lines.map((l) => l.productId).filter((x): x is string => !!x);
    const [dispatches, tz] = await Promise.all([
      prisma.declarerDispatch.findMany({
        where: { declarerId: p.declarerId, status: "approved", lines: { some: { productId: { in: productIds } } } },
        orderBy: [{ date: "asc" }, { seq: "asc" }],
        select: { seq: true, date: true, lines: { where: { productId: { in: productIds } }, select: { quantity: true, product: { select: { name: true, unit: true } } } } },
      }),
      getConfiguredTimezone(),
    ]);
    return declarerDispatchReversalHint(dispatches.map((d) => ({ number: `DD-${1000 + d.seq}`, date: formatLocalDate(d.date, tz), lines: d.lines.map((l) => ({ productName: l.product.name, quantity: l.quantity, unit: l.product.unit })) })));
  }
  if (!p.declarerId && !p.goodsReceiptId && error.includes("in Central Stock")) return CENTRAL_STOCK_REVERSAL_HINT;
  return undefined;
}

// The safe alternative to deleting a purchase that's already affected the supplier's balance —
// never removes the row (accounting history stays intact and queryable), just marks it excluded
// from every balance/statement calculation going forward (see getSupplierBalanceOnly,
// getSuppliersWithBalances, and getSupplierStatement's underlying query — all filter
// `voidedAt: null`), mirroring deleteCurrencyConversion's soft-delete convention.
export async function voidSupplierPurchase(id: string, reason: string, password: string) {
  return withPerf("action:voidSupplierPurchase", async () => {
    const user = await requirePermission("suppliers", "delete");
    if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
    if (!reason.trim()) return { ok: false, error: "A reason is required to void a purchase." };
    const existing = await prisma.supplierPurchase.findUnique({ where: { id }, include: { supplier: true, lines: true } });
    if (!existing) return { ok: false, error: "Purchase not found." };
    if (existing.voidedAt) return { ok: false, error: "This purchase has already been voided." };
    // Voiding removes this purchase's Central Stock contribution entirely (see
    // getWarehouseStockMaps' own comment — only unlinked, non-voided purchase lines ever
    // contribute) — reject if any product has already been partly dispatched below what voiding
    // would leave, exactly the same guard updateSupplierPurchase uses, under the same
    // LOCK.WAREHOUSE_STOCK advisory lock so this can't race a concurrent dispatch/edit/void.
    const centralBranch = await getCentralBranch();
    try {
      const runVoid = async (tx: Prisma.TransactionClient) => {
        const stockError = await checkPurchaseStockReduction(tx, existing.lines, existing.goodsReceiptId, existing.declarerId, [], null, null);
        if (stockError) throw new RejectedError(stockError);
        const chargesHold = await guardEstablishedCharges(tx, existing.declarerId ? [existing.declarerId] : []);
        await tx.supplierPurchase.update({ where: { id }, data: { voidedAt: new Date(), voidedById: user.id, voidReason: reason.trim() } });
        const chargeError = await chargesHold();
        if (chargeError) throw new RejectedError(chargeError);
      };
      // Stock locks (2026-10-19): the purchase's declarer (if any) FIRST, the Central Branch LAST —
      // LOCK.WAREHOUSE_STOCK is always the last lock taken (see lib/txRetry.ts), and a declarer-routed
      // purchase's void reduces that declarer's stock, so it must not race a concurrent Declarer
      // Dispatch approval (which holds LOCK.DECLARER_STOCK) past the negative-stock guard.
      const locks: [number, string][] = [];
      if (existing.declarerId) locks.push([LOCK.DECLARER_STOCK, existing.declarerId]);
      if (centralBranch) locks.push([LOCK.WAREHOUSE_STOCK, centralBranch.id]);
      if (locks.length > 0) await withAdvisoryLocks(locks, runVoid);
      else await prisma.$transaction(runVoid);
    } catch (err) {
      if (err instanceof RejectedError || err instanceof LineTransportError) {
        // The refusal text is the standardized guard message, untouched; `hint` carries what the user
        // can do about it (which Declarer Dispatch moved the goods, or which Central Stock records to
        // reverse) — see purchaseVoidHint. Nothing was written (the transaction rolled back).
        return { ok: false, error: err.message, hint: await purchaseVoidHint(existing, err.message) };
      }
      throw err;
    }
    await audit(user.id, "void", "SupplierPurchase", `${existing.supplier.name} · ${existing.invoiceNumber || "no invoice #"} · ${money(existing.totalAmount, existing.currency as "CDF" | "USD")} · reason: ${reason.trim()}`);
    revalidateSuppliers();
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true };
  });
}

// ============================================================================
// ---- Declarer (customs/import declaration agent) — 2026-09-11 inventory-flow redesign ----
// Declarer/DeclarerPayment CRUD mirrors Supplier/SupplierPayment exactly (same "suppliers"
// permission module — a Declarer is a financial party in the same domain as Suppliers). Declarer
// Dispatch/Stock, the physical inventory-movement half of this feature, uses "inventory"
// permissions instead (see DeclarerDispatch's own section below) — matching how this app already
// separates financial-party actions (Suppliers) from stock-movement actions (Stock Adjustment)
// elsewhere. See lib/declarers.ts for the one canonical place Declarer debt/stock is computed.
// ============================================================================

function revalidateDeclarers() {
  revalidatePath("/dashboard");
  revalidatePath("/suppliers/declarers");
  revalidatePath("/inventory");
  revalidatePath("/inventory/declarer-dispatch");
  revalidatePath("/suppliers/transport");
}

// One product line of a Declarer's Opening Goods Balance (2026-09-14) — a STARTING PHYSICAL
// QUANTITY the declarer already held before entering Faraj OS, completely separate from
// openingBalanceCdf/Usd below (that is money owed; this is inventory — see DeclarerOpeningStock's
// own schema comment). unitCost here is a real, user-entered landed cost (never looked up from
// today's catalog price), preserved exactly as entered.
// `exchangeRate` (2026-10-19): optional CDF-per-USD rate recorded with the line — see DeclarerOpeningStock's
// schema comment. Omitted/null = none recorded (the line is valued in its own currency only).
export type DeclarerOpeningStockLineInput = { productId: string; quantity: number; unitCost: number; currency: string; exchangeRate?: number | null };

export type DeclarerInput = {
  name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  // A declarer's balance carried forward as of a date — optional, mirrors SupplierInput's own
  // opening-balance fields exactly (§12 of the 2026-09-12 spec). Never a fake purchase/payment;
  // stored as its own DeclarerOpeningBalance row.
  openingBalanceCdf?: number; openingBalanceUsd?: number; openingBalanceEffectiveDate?: string; openingBalanceNote?: string;
  // Opening Goods Balance (2026-09-14) — optional, a full-replace set of DeclarerOpeningStock rows
  // (see saveDeclarerOpeningStock's own comment for why "full replace" is also this feature's own
  // Edit AND Delete mechanism, no separate endpoint for either).
  openingStockLines?: DeclarerOpeningStockLineInput[];
  openingStockDate?: string;
};

type ParsedDeclarerOpeningBalance = { amountCdf: number; amountUsd: number; effectiveDate: Date; effectiveDateStr: string; notes: string };

// Mirrors parseOpeningBalanceInput (Supplier) exactly — pure validation, no DB access, so a bad
// opening-balance field can never leave a declarer half-created.
function parseDeclarerOpeningBalanceInput(input: Pick<DeclarerInput, "openingBalanceCdf" | "openingBalanceUsd" | "openingBalanceEffectiveDate" | "openingBalanceNote">): { ok: true; data: ParsedDeclarerOpeningBalance | null } | { ok: false; error: string } {
  const amountCdf = Number(input.openingBalanceCdf) || 0;
  const amountUsd = Number(input.openingBalanceUsd) || 0;
  if (!Number.isFinite(amountCdf) || !Number.isFinite(amountUsd)) return { ok: false, error: "Enter valid opening balance amounts." };
  const effectiveDateStr = input.openingBalanceEffectiveDate || "";
  if (amountCdf === 0 && amountUsd === 0 && !effectiveDateStr) return { ok: true, data: null };
  if (!effectiveDateStr) return { ok: false, error: "Opening balance effective date is required." };
  const effectiveDate = parseBusinessDate(effectiveDateStr);
  if (Number.isNaN(effectiveDate.getTime())) return { ok: false, error: "Enter a valid opening balance effective date." };
  return { ok: true, data: { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes: input.openingBalanceNote || "" } };
}

function declarerOpeningBalanceSnapshot(row: { declarerId: string; amountCdf: number; amountUsd: number; effectiveDate: Date; notes: string }) {
  return { declarerId: row.declarerId, amountCdf: row.amountCdf, amountUsd: row.amountUsd, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// Upserts (never duplicates — declarerId is @unique) the one opening-balance row for a declarer —
// mirrors saveSupplierOpeningBalance exactly.
async function saveDeclarerOpeningBalance(userId: string, declarerId: string, declarerName: string, data: ParsedDeclarerOpeningBalance) {
  const { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes } = data;
  const existing = await prisma.declarerOpeningBalance.findUnique({ where: { declarerId } });
  await prisma.declarerOpeningBalance.upsert({
    where: { declarerId },
    create: { declarerId, amountCdf, amountUsd, effectiveDate, notes, createdById: userId },
    update: { amountCdf, amountUsd, effectiveDate, notes, updatedById: userId },
  });
  await auditChange(
    userId, existing ? "update" : "create", "DeclarerOpeningBalance",
    `${declarerName}: ${amountCdf.toLocaleString()} CDF / $${amountUsd.toLocaleString()} · effective ${effectiveDateStr}`,
    existing ? declarerOpeningBalanceSnapshot(existing) : null,
    declarerOpeningBalanceSnapshot({ declarerId, amountCdf, amountUsd, effectiveDate, notes }),
  );
}

// 2026-10-19 ("dec t" deletion investigation): clearing every opening-balance field in Edit
// Declarer (both amounts AND the effective date) used to be silently ignored — the row stayed,
// so the Delete dialog kept counting an "Opening Balance" the user could not get rid of. An
// explicit clear now removes the row, audited with the previous values. Nothing happens when the
// form still carries the date (the edit form pre-fills it from the real row), so an unrelated
// edit can never drop an opening balance by accident.
async function clearDeclarerOpeningBalance(userId: string, declarerId: string, declarerName: string) {
  const existing = await prisma.declarerOpeningBalance.findUnique({ where: { declarerId } });
  if (!existing) return;
  await prisma.declarerOpeningBalance.delete({ where: { declarerId } });
  await auditChange(userId, "delete", "DeclarerOpeningBalance", `${declarerName}: opening balance cleared`, declarerOpeningBalanceSnapshot(existing), null);
}

// Pure validation for Opening Goods lines — mirrors parseDeclarerOpeningBalanceInput's own "never
// touch the DB from validation" shape. Every line needs a real product and a positive quantity;
// unitCost/currency default to 0/CDF rather than erroring (a declarer might genuinely record a
// starting quantity with cost "unknown yet" — same tolerance createBranchGoodsSettlement's own
// resolveBranchSettlementLineCosts extends elsewhere, just without a lookup to fall back on here
// since this IS the source of the cost).
type DeclarerOpeningStockLineData = { productId: string; quantity: number; unitCost: number; currency: string; goodsValue: number; exchangeRate: number | null };
function parseDeclarerOpeningStockLines(lines: DeclarerOpeningStockLineInput[] | undefined): { ok: true; data: DeclarerOpeningStockLineData[] } | { ok: false; error: string } {
  const data: DeclarerOpeningStockLineData[] = [];
  const seen = new Set<string>();
  for (const l of lines ?? []) {
    if (!l.productId) continue;
    const quantity = Number(l.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return { ok: false, error: "Opening Goods quantity must be greater than zero for every product." };
    if (seen.has(l.productId)) return { ok: false, error: "Each product can only appear once in Opening Goods Balance — combine the quantities into one line." };
    seen.add(l.productId);
    const unitCost = Number(l.unitCost) || 0;
    const currency = l.currency === "USD" ? "USD" : "CDF";
    // Optional recorded rate: absent/null/empty → none; anything else must be a finite positive FC-per-$ figure.
    let exchangeRate: number | null = null;
    if (l.exchangeRate !== undefined && l.exchangeRate !== null && String(l.exchangeRate).trim() !== "") {
      const r = Number(l.exchangeRate);
      if (!Number.isFinite(r) || r <= 0) return { ok: false, error: "Opening Goods exchange rate must be a positive number (FC per $), or left empty." };
      exchangeRate = r;
    }
    data.push({ productId: l.productId, quantity, unitCost, currency, goodsValue: calculateLineTotal(quantity, unitCost), exchangeRate });
  }
  return { ok: true, data };
}

// Full-replace save of a declarer's Opening Goods Balance (2026-09-14) — deletes every existing
// DeclarerOpeningStock row for this declarer not present in the new set, then upserts each
// provided line by its @@unique([declarerId, productId]). This single mechanism IS this feature's
// Edit (change 100→80 on an existing product: upserted in place, same row, no new transaction)
// AND its Delete (omit a product that used to be there: its row is simply removed from the
// replace set) — deliberately never a separate delete endpoint, mirroring how
// DeclarerOpeningBalance itself has no delete action either (see this function's own caller,
// createDeclarer/updateDeclarer, for the exact same "one save call reconciles everything" shape).
// A no-op (nothing deleted, nothing upserted) when `lines` is empty AND the declarer never had any
// — never a spurious audit entry for a declarer with no Opening Goods at all.
// Returns null on success, or the standardized Declarer Stock error (lib/stockGuardMessages.ts) when the
// new set would REDUCE a product's opening quantity below what has since been dispatched — Opening Goods
// is part of Declarer Stock (getDeclarerStockMap), so removing or shrinking a line is a stock reduction
// exactly like voiding a purchase, guarded by the same checkDeclarerStockReduction under
// LOCK.DECLARER_STOCK (2026-10-19). The database is untouched when the guard refuses.
async function saveDeclarerOpeningStock(userId: string, declarerId: string, declarerName: string, dateStr: string, lines: DeclarerOpeningStockLineData[]): Promise<string | null> {
  const existing = await prisma.declarerOpeningStock.findMany({ where: { declarerId }, select: { id: true, productId: true, quantity: true } });
  if (existing.length === 0 && lines.length === 0) return null;
  // formatLocalDateStamp(tz), never fmtDateInput(new Date()) (2026-09-16 "Trace One Wrong Date
  // Against Audit Log") — `new Date()` is the real-world instant, not a business date, so a
  // UTC-getter read of it (fmtDateInput) silently gave the WRONG calendar day during the
  // ~2-hour daily window when the server's own UTC clock hasn't yet rolled into the company's
  // (Africa/Lubumbashi, UTC+2) new day. Same root cause as the client-side forms this ticket
  // fixed, just server-side (this function runs on the server, this fallback only fires when
  // the caller submits no explicit effective date).
  const date = parseBusinessDate(dateStr || formatLocalDateStamp(await getConfiguredTimezone()));
  const keepIds = new Set(lines.map((l) => l.productId));
  const toDelete = existing.filter((e) => !keepIds.has(e.productId));
  // Per-product quantity change of this replace-set: removed line → −existing, changed line → new − existing.
  const deltas = new Map<string, number>();
  for (const e of existing) deltas.set(e.productId, (deltas.get(e.productId) ?? 0) - e.quantity);
  for (const l of lines) deltas.set(l.productId, (deltas.get(l.productId) ?? 0) + l.quantity);
  try {
    await withAdvisoryLock(LOCK.DECLARER_STOCK, declarerId, async (tx) => {
      const stockError = await checkDeclarerStockReduction(tx, new Map([[declarerId, deltas]]));
      if (stockError) throw new RejectedError(stockError);
      const chargesHold = await guardEstablishedCharges(tx, [declarerId]);
      if (toDelete.length > 0) await tx.declarerOpeningStock.deleteMany({ where: { id: { in: toDelete.map((e) => e.id) } } });
      for (const l of lines) {
        await tx.declarerOpeningStock.upsert({
          where: { declarerId_productId: { declarerId, productId: l.productId } },
          create: { declarerId, productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency, goodsValue: l.goodsValue, exchangeRate: l.exchangeRate, date, createdById: userId },
          update: { quantity: l.quantity, unitCost: l.unitCost, currency: l.currency, goodsValue: l.goodsValue, exchangeRate: l.exchangeRate, date, updatedById: userId },
        });
      }
      const chargeError = await chargesHold();
      if (chargeError) throw new RejectedError(chargeError);
    });
  } catch (err) {
    if (err instanceof RejectedError) return err.message;
    throw err;
  }
  const totalValue = lines.reduce((a, l) => a + l.goodsValue, 0);
  await audit(userId, "update", "DeclarerOpeningStock", `${declarerName}: ${lines.length} product${lines.length === 1 ? "" : "s"}, opening goods value ${totalValue.toLocaleString()}`);
  return null;
}

export async function createDeclarer(input: DeclarerInput) {
  const user = await requirePermission("suppliers", "create");
  if (!input.name.trim()) return { ok: false, error: "Declarer name is required." };
  const parsedOpening = parseDeclarerOpeningBalanceInput(input);
  if (!parsedOpening.ok) return parsedOpening;
  const parsedStock = parseDeclarerOpeningStockLines(input.openingStockLines);
  if (!parsedStock.ok) return parsedStock;
  const d = await prisma.declarer.create({
    data: { name: input.name.trim(), company: input.company.trim(), contactPerson: input.contactPerson.trim(), phone: input.phone.trim(), status: input.status || "Active", notes: input.notes || "" },
  });
  if (parsedOpening.data) await saveDeclarerOpeningBalance(user.id, d.id, d.name, parsedOpening.data);
  // `openingStockLines` undefined (never provided at all) means "leave Opening Goods untouched" —
  // distinct from an explicit empty array, which means "clear it" (see saveDeclarerOpeningStock's
  // own comment on why an empty replace-set is this feature's Delete). Protects any future caller
  // that doesn't know about this field from silently wiping out existing Opening Goods.
  if (input.openingStockLines !== undefined) {
    const stockError = await saveDeclarerOpeningStock(user.id, d.id, d.name, input.openingStockDate ?? "", parsedStock.data);
    if (stockError) return { ok: false, error: stockError }; // a brand-new declarer has nothing dispatched, so this cannot fire — kept for symmetry
  }
  await audit(user.id, "create", "Declarer", d.name);
  revalidateDeclarers();
  revalidatePath("/products");
  return { ok: true, id: d.id };
}

export type DeclarerUpdateInput = DeclarerInput & { id: string };

export async function updateDeclarer(input: DeclarerUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  if (!input.name.trim()) return { ok: false, error: "Declarer name is required." };
  const parsedOpening = parseDeclarerOpeningBalanceInput(input);
  if (!parsedOpening.ok) return parsedOpening;
  const parsedStock = parseDeclarerOpeningStockLines(input.openingStockLines);
  if (!parsedStock.ok) return parsedStock;
  const current = await prisma.declarer.findUnique({ where: { id: input.id }, select: { id: true, name: true } });
  if (!current) return { ok: false, error: "Declarer not found." };
  // Opening Goods FIRST: it is the one step the Declarer Stock guard can refuse (removing or shrinking a line
  // whose goods were already dispatched) — refused, nothing else about the declarer is changed.
  if (input.openingStockLines !== undefined) {
    const stockError = await saveDeclarerOpeningStock(user.id, current.id, input.name.trim(), input.openingStockDate ?? "", parsedStock.data);
    if (stockError) return { ok: false, error: stockError };
  }
  const d = await prisma.declarer.update({
    where: { id: input.id },
    data: { name: input.name.trim(), company: input.company.trim(), contactPerson: input.contactPerson.trim(), phone: input.phone.trim(), status: input.status || "Active", notes: input.notes || "" },
  });
  if (parsedOpening.data) await saveDeclarerOpeningBalance(user.id, d.id, d.name, parsedOpening.data);
  else await clearDeclarerOpeningBalance(user.id, d.id, d.name);
  await audit(user.id, "update", "Declarer", d.name);
  revalidateDeclarers();
  revalidatePath("/products");
  return { ok: true, id: d.id };
}

// hasHistory covers every Declarer relation that onDelete:Cascade would silently destroy — same
// "every dependent relation, not just the obvious ones" philosophy as deleteSupplier. Previously
// this omitted openingBalance (DeclarerOpeningBalance is Cascade on Declarer, same as Supplier's
// own opening balance) — a declarer with ONLY an opening balance and no purchases/payments/
// dispatches passed as "no history" and its opening balance was silently destroyed on delete.
// 2026-10-19 ("dec t" deletion investigation): two relations were missing — StockPriceChange
// (Cascade: a Declarer Stock "Set New Price" record, silently destroyed by a hard delete) and
// GoodsReceipt (SetNull: receiving history would lose its declarer attribution; Supplier counts
// its own goodsReceipts for the same reason). Each dependency now carries a `hint` saying what
// the user can do about it: setup data (Opening Balance, Opening Goods) can be cleared from Edit
// Declarer, after which permanent deletion is allowed; transaction history cannot, so Mark
// Inactive is the only path. The dialog previously said only "must be preserved for accounting",
// which gave no way forward and read as "deletion doesn't work".
const DECLARER_HISTORY_HINT = "Transaction history is kept — mark the declarer Inactive instead.";
async function getDeclarerDependents(id: string) {
  const d = await prisma.declarer.findUnique({
    where: { id },
    include: { _count: { select: { purchases: true, payments: true, dispatches: true, openingStock: true, stockAdjustments: true, goodsReceipts: true, priceChanges: true } }, openingBalance: { select: { id: true } } },
  });
  if (!d) return null;
  const dependents = [
    { label: "Purchases", count: d._count.purchases, hint: DECLARER_HISTORY_HINT },
    { label: "Payments", count: d._count.payments, hint: DECLARER_HISTORY_HINT },
    { label: "Dispatches", count: d._count.dispatches, hint: DECLARER_HISTORY_HINT },
    { label: "Goods Received", count: d._count.goodsReceipts, hint: DECLARER_HISTORY_HINT },
    { label: "Price Changes", count: d._count.priceChanges, hint: DECLARER_HISTORY_HINT },
    { label: "Stock Adjustments", count: d._count.stockAdjustments, hint: DECLARER_HISTORY_HINT },
    { label: "Opening Balance", count: d.openingBalance ? 1 : 0, hint: "Clear the opening balance amounts and effective date in Edit Declarer, then permanent deletion becomes available." },
    { label: "Opening Goods Balance", count: d._count.openingStock, hint: "Remove the Opening Goods lines in Edit Declarer (allowed while none of that stock has been dispatched), then permanent deletion becomes available." },
  ].filter((dep) => dep.count > 0);
  return { name: d.name, dependents };
}

// Every dependent counted above is Cascade-linked financial/accounting history, so it's never
// safe to hard-delete a Declarer once any exist.
export async function getDeclarerDeletionPreview(id: string): Promise<{ ok: true; preview: EntityDeletionPreview } | { ok: false; error: string }> {
  await requirePermission("suppliers", "delete");
  const d = await getDeclarerDependents(id);
  if (!d) return { ok: false, error: "Declarer not found." };
  return { ok: true, preview: { name: d.name, hasDependents: d.dependents.length > 0, canHardDelete: false, dependents: d.dependents } };
}

export async function markDeclarerInactive(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const d = await prisma.declarer.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!d) return { ok: false, error: "Declarer not found." };
  await prisma.declarer.update({ where: { id }, data: { status: "Inactive" } });
  await audit(user.id, "update", "Declarer", `${d.name} marked Inactive`);
  revalidateDeclarers();
  return { ok: true };
}

export async function deleteDeclarer(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const d = await getDeclarerDependents(id);
  if (!d) return { ok: false, error: "Declarer not found." };
  if (d.dependents.length > 0) return { ok: false, error: `${d.name} has ${d.dependents.map((dep) => dep.label.toLowerCase()).join("/")} history — mark it Inactive instead of deleting.` };
  await prisma.declarer.delete({ where: { id } });
  await audit(user.id, "delete", "Declarer", d.name);
  revalidateDeclarers();
  return { ok: true };
}

export async function getDeclarersAction() {
  await requirePermission("suppliers", "view");
  return getDeclarersWithBalances();
}

// Every Active declarer, for the Purchase form's own picker — never forced (a purchase without a
// declarer just behaves exactly as it always has, straight into Central Stock).
export async function getActiveDeclarersAction() {
  await requirePermission("suppliers", "view");
  return prisma.declarer.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } });
}

// DeclarerForm's own lazy fetch of a declarer's Opening Goods Balance lines, on edit-open only
// (never bundled into getDeclarersWithBalances' own list load, which every declarer's row needs
// regardless of whether its edit form is ever opened).
export async function getDeclarerOpeningStockAction(declarerId: string) {
  await requirePermission("suppliers", "view");
  return getDeclarerOpeningStockRows(declarerId);
}

// The Declarer Payment form's own "Related Purchase / Declaration" picker (§6) — every purchase
// routed through the given declarer, with its own real Product/Qty/Declaration Fee breakdown.
export async function getDeclarerPurchaseOptionsAction(declarerId: string) {
  await requirePermission("suppliers", "view");
  if (!declarerId) return [];
  return getDeclarerPurchaseOptions(declarerId);
}

// One purchase's own declaration breakdown (§7/§32) — used by the Payment form's live preview
// once a purchase is selected, and by the Payment detail modal for an already-saved payment.
export async function getDeclarationLinesForPurchaseAction(purchaseId: string) {
  await requirePermission("suppliers", "view");
  return getDeclarationLinesForPurchase(purchaseId);
}

// The Declarer profile view (§14/§15) — one batched read, mirrors getSupplierDetailAction.
export async function getDeclarerDetailAction(declarerId: string) {
  await requirePermission("suppliers", "view");
  return getDeclarerDetail(declarerId);
}

export type DeclarerPaymentInput = {
  declarerId: string; date: string; amountUsd: number; amountCdf: number; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId?: string;
  // Which Purchase/Declaration this payment settles (§1/§6/§25) — optional (§8: one purchase per
  // payment, no multi-purchase allocation yet), but when set must belong to THIS declarer —
  // re-checked server-side below, never trusted from the client.
  purchaseId?: string;
  // Optional bank / transaction charges paid ON TOP of the payment (2026-10-30), in one of the payment's currencies.
  charges?: number; chargesCurrency?: string;
};

// Shared by createDeclarerPayment/updateDeclarerPayment.
async function validateDeclarerPaymentPurchase(declarerId: string, purchaseId: string | undefined): Promise<string | null> {
  if (!purchaseId) return null;
  const purchase = await prisma.supplierPurchase.findUnique({ where: { id: purchaseId }, select: { declarerId: true } });
  if (!purchase) return "Selected purchase/declaration not found.";
  if (purchase.declarerId !== declarerId) return "That purchase belongs to a different declarer.";
  return null;
}

// A payment / expense saved "paid by a branch" (2026-12-03): the caller must reach that branch, and it must be a real branch (never a warehouse). null = nothing to check.
async function paidByBranchError(user: { id: string; roleRef?: { key: string } | null }, branchId: string | null): Promise<{ ok: false; error: string } | null> {
  if (!branchId) return null;
  const accessError = await checkBranchAccess(user.id, user.roleRef?.key, branchId);
  if (accessError) return accessError;
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { type: true, active: true } });
  if (!branch || branch.type !== "branch") return { ok: false, error: "Select a valid branch." };
  return null;
}

// The branches a "Paid by branch" selector may offer this user (2026-12-03): active regular branches within their branch access — the same list the Supplier payment forms use.
export async function getPaidByBranchOptionsAction(): Promise<{ id: string; name: string }[]> {
  const user = await requirePermission("suppliers", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  return prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
}

// Approval audit text for a branch-paid payment (2026-11-29): names the branch whose money paid, so a balance change can be traced.
async function branchPaidNote(branchId: string | null, paidByBranch: boolean): Promise<string> {
  if (!paidByBranch || !branchId) return "";
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
  return ` · Paid with ${branch?.name ?? "branch"} money — branch outstanding reduced, no company cash moved`;
}

// Old / new values of a payment for its edit audit entry: every stored field that decides what it moves, from where, and how.
function paymentSnapshot(row: Record<string, unknown>): Record<string, unknown> {
  const keys = ["supplierId", "declarerId", "customerId", "driverId", "transportId", "kind", "date", "amount", "currency", "amountUsd", "amountCdf", "usdSettlesCdf", "cdfSettlesUsd", "exchangeRate", "branchId", "affectsBranchBalance", "purchaseId", "saleId", "method", "referenceNumber", "notes", "charges", "chargesCurrency", "status"];
  return Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k] instanceof Date ? fmtDateInput(row[k] as Date) : row[k]]));
}
// Said in the audit line only when an edit changed where the money comes from.
async function treatmentNote(before: { branchId: string | null; affectsBranchBalance: boolean }, after: { branchId: string | null; affectsBranchBalance: boolean }): Promise<string> {
  if (before.branchId === after.branchId && before.affectsBranchBalance === after.affectsBranchBalance) return "";
  const names = new Map((await prisma.branch.findMany({ where: { id: { in: [before.branchId, after.branchId].filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
  const text = (r: { branchId: string | null; affectsBranchBalance: boolean }) => r.affectsBranchBalance && r.branchId ? `${names.get(r.branchId) ?? "branch"} money` : `company cash${r.branchId ? ` (branch ${names.get(r.branchId) ?? "—"} as reference)` : ""}`;
  return ` · paid from: ${text(before)} → ${text(after)}`;
}

export async function createDeclarerPayment(input: DeclarerPaymentInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.declarerId) return { ok: false, error: "Declarer is required." };
  const amountError = validateBothCurrencyPaymentAmounts(amountUsd, amountCdf, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const declarer = await prisma.declarer.findUnique({ where: { id: input.declarerId } });
  if (!declarer) return { ok: false, error: "Declarer not found." };
  const purchaseError = await validateDeclarerPaymentPurchase(input.declarerId, input.purchaseId);
  if (purchaseError) return { ok: false, error: purchaseError };
  // Same rule as CompanyExpense/SupplierPayment — a branchId=null payment is "company-wide";
  // only an allBranches/admin-tier user may file one for a specific branch they don't own.
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
  if (branchError) return branchError;
  const payerError = await paidByBranchError(user, input.branchId || null);
  if (payerError) return payerError;

  let p;
  try {
    p = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.declarerId, async (tx) => {
      const dup = await tx.declarerPayment.findFirst({
        where: { declarerId: input.declarerId, date: parseBusinessDate(input.date), amountCdf, amountUsd, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.declarerPayment.create({
        data: {
          declarerId: input.declarerId, date: parseBusinessDate(input.date), amountUsd, amountCdf,
          usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: exchangeRate || null,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", createdById: user.id,
          branchId: input.branchId || null, affectsBranchBalance: !!input.branchId, purchaseId: input.purchaseId || null, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency,
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "DeclarerPayment", `${declarer.name} · ${describePaymentAmounts(amountUsd, amountCdf, true, exchangeRate, true)}`);
  revalidateDeclarers();

  const admins = await resolveAdminTierUserIds();
  await notifyUsers(admins, {
    type: "declarer-payment-pending",
    title: `Declarer payment awaiting approval — ${declarer.name}`,
    body: `${describePaymentAmounts(amountUsd, amountCdf, true, exchangeRate, true)} recorded, not yet deducted from Available Cash.`,
    href: "/suppliers/declarers",
  });
  return { ok: true, id: p.id };
}

export type DeclarerPaymentUpdateInput = DeclarerPaymentInput & { id: string; version: number };

export async function updateDeclarerPayment(input: DeclarerPaymentUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "declarerPayment", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.declarerId) return { ok: false, error: "Declarer is required." };
  const amountError = validateBothCurrencyPaymentAmounts(amountUsd, amountCdf, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const existing = await prisma.declarerPayment.findUnique({ where: { id: input.id }, include: { declarer: true } });
  if (!existing) return { ok: false, error: "Payment not found." };
  if (existing.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to make changes." };
  const purchaseError = await validateDeclarerPaymentPurchase(input.declarerId, input.purchaseId);
  if (purchaseError) return { ok: false, error: purchaseError };
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
  if (branchError) return branchError;
  const payerError = editedBranchTreatment(existing, input.branchId) ? await paidByBranchError(user, input.branchId || null) : null;
  if (payerError) return payerError;
  const claim = await prisma.declarerPayment.updateMany({
    where: { id: input.id, version: input.version, locked: false },
    data: { declarerId: input.declarerId, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, date: parseBusinessDate(input.date), amountUsd, amountCdf, exchangeRate: exchangeRate || null, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", branchId: input.branchId || null, affectsBranchBalance: editedBranchTreatment(existing, input.branchId), purchaseId: input.purchaseId || null, version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  const saved = await prisma.declarerPayment.findUniqueOrThrow({ where: { id: input.id }, include: { declarer: true } });
  await auditChange(user.id, "update", "DeclarerPayment", `${saved.declarer.name} · ${describePaymentAmounts(amountUsd, amountCdf, true, exchangeRate, true)}${await treatmentNote(existing, saved)}`, paymentSnapshot(existing), paymentSnapshot(saved));
  revalidateDeclarers();
  return { ok: true, id: input.id };
}

export async function deleteDeclarerPayment(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.declarerPayment.findUnique({ where: { id }, include: { declarer: true } });
  if (!p) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, p.branchId);
  if (branchError) return branchError;
  if (p.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to delete." };
  // The unapproved payment's cancelled charge row goes with it (as for Transport / Driver payments): nothing left pointing at a payment that no longer exists.
  const gone = await prisma.$transaction(async (tx) => {
    const r = await tx.declarerPayment.deleteMany({ where: { id, locked: false } });
    if (r.count > 0) await removeCancelledChargeExpense(tx, "declarerPayment", id);
    return r;
  });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "DeclarerPayment", `${p.declarer.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)}`);
  revalidateDeclarers();
  return { ok: true };
}

// 2026-09-17 "Cash Flow — Declarer Payments Missing" — approving a Declarer Payment now actually
// deducts Available Cash (it previously just flipped status, a financial no-op — see
// getDeclarerPaymentsTotal in lib/metrics.ts), mirroring approveCompanyExpense's exact pattern:
// the status flip and the "no one else beat us to it" check happen inside the SAME
// LOCK.AVAILABLE_CASH advisory lock getAvailableCash's other writers already use, and the
// before/after Available Cash figures are recorded in the audit trail.
export async function approveDeclarerPayment(id: string) {
  const user = await requirePermission("suppliers", "approve");
  const existing = await prisma.declarerPayment.findUnique({ where: { id }, include: { declarer: true } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  if (existing.status === "approved") return { ok: false, error: "This payment is already approved." };

  const before = await getAvailableCash(await getOverallCashCollected());
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.AVAILABLE_CASH, "global", async (tx) => {
      const claim = await tx.declarerPayment.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date() } });
      if (claim.count === 0) throw new RejectedError("This payment was already approved by someone else.");
      // Payment CHARGES (2026-10-30): recorded as ONE linked expense in this same transaction (the cash outflow), exactly once.
      const current = await tx.declarerPayment.findUniqueOrThrow({ where: { id } });
      chargeSync = await syncPaymentChargeExpense(tx, {
        sourceType: "declarerPayment", sourceId: id, charges: current.charges, currency: current.chargesCurrency as ChargeCurrency,
        date: current.date, ...chargeFundingFor("declarerPayment", current), method: current.method, reference: current.referenceNumber || `Declarer payment ${current.seq}`,
        label: `Declarer payment · ${existing.declarer.name}`, userId: user.id,
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  await auditChargeSync(user.id, chargeSync, `${existing.declarer.name} · ${money(existing.charges, existing.chargesCurrency as "CDF" | "USD")}`);
  const after = await getAvailableCash(await getOverallCashCollected());
  await audit(user.id, "approve", "DeclarerPayment", `${existing.declarer.name} · ${describePaymentAmounts(existing.amountUsd, existing.amountCdf, true, existing.exchangeRate, true)} · Available Cash USD ${money(before.usd, "USD")} → ${money(after.usd, "USD")}, CDF ${money(before.cdf, "CDF")} → ${money(after.cdf, "CDF")}${await branchPaidNote(existing.branchId, existing.affectsBranchBalance)}${negativeBalanceNote(after.cdf, after.usd)}`);
  revalidateDeclarers();
  return { ok: true };
}

export async function unapproveDeclarerPayment(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.declarerPayment.findUnique({ where: { id }, include: { declarer: true } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  const before = await getAvailableCash(await getOverallCashCollected());
  const chargeSync = await prisma.$transaction(async (tx) => {
    await tx.declarerPayment.update({ where: { id }, data: { status: "pending", locked: false, approvedAt: null } });
    return cancelPaymentChargeExpense(tx, "declarerPayment", id, user.id);
  });
  await auditChargeSync(user.id, chargeSync, `${existing.declarer.name}`);
  const after = await getAvailableCash(await getOverallCashCollected());
  await audit(user.id, "unapprove", "DeclarerPayment", `${existing.declarer.name} · ${describePaymentAmounts(existing.amountUsd, existing.amountCdf, true, existing.exchangeRate, true)} · Available Cash USD ${money(before.usd, "USD")} → ${money(after.usd, "USD")}, CDF ${money(before.cdf, "CDF")} → ${money(after.cdf, "CDF")}`);
  revalidateDeclarers();
  return { ok: true };
}

// ---- Driver (2026-09-14 "add driver to declarer dispatch") — pure shipment metadata for
// Declarer Dispatch, gated on "inventory" permissions (same module Declarer Dispatch itself
// uses), never "suppliers" — a driver has no accounting relationship to a Declarer/Supplier at
// all. No Delete-or-Inactivate choice screen (see Driver's own schema comment: deleting one is
// always safe since every dispatch that used it already snapshotted driverName/driverNo) — a
// plain password-gated hard delete, same pattern deleteSupplierPayment/deleteDeclarerPayment use
// for their own dependency-free leaf records.
//
// openingBalance* (2026-09-26 "move Driver Opening Balance into the Driver Edit form"): optional,
// mirrors DeclarerInput's own opening-balance fields exactly — never a fake Transport/
// TransportPayment row, stored as its own DriverOpeningBalance row. Gated by the SAME
// "inventory","edit" permission createDriver/updateDriver already require — there is no separate
// financial permission for a driver's own record.
export type DriverInput = {
  name: string; driverNo: string; status: string; notes: string;
  openingBalanceCdf?: number; openingBalanceUsd?: number; openingBalanceEffectiveDate?: string; openingBalanceNote?: string;
};

export async function getDriversAction() {
  await requirePermission("inventory", "view");
  return getDrivers();
}

export async function getActiveDriversAction() {
  await requirePermission("inventory", "view");
  return getActiveDrivers();
}

type ParsedDriverOpeningBalance = { amountCdf: number; amountUsd: number; effectiveDate: Date; effectiveDateStr: string; notes: string };

// Mirrors parseDeclarerOpeningBalanceInput exactly — pure validation, no DB access, so a bad
// opening-balance field can never leave a driver half-created/half-edited. `null` data means
// "nothing entered, leave the driver's existing opening balance (if any) untouched".
function parseDriverOpeningBalanceInput(input: Pick<DriverInput, "openingBalanceCdf" | "openingBalanceUsd" | "openingBalanceEffectiveDate" | "openingBalanceNote">): { ok: true; data: ParsedDriverOpeningBalance | null } | { ok: false; error: string } {
  const amountCdf = Number(input.openingBalanceCdf) || 0;
  const amountUsd = Number(input.openingBalanceUsd) || 0;
  if (!Number.isFinite(amountCdf) || !Number.isFinite(amountUsd)) return { ok: false, error: "Enter valid opening balance amounts." };
  const effectiveDateStr = input.openingBalanceEffectiveDate || "";
  if (amountCdf === 0 && amountUsd === 0 && !effectiveDateStr) return { ok: true, data: null };
  if (!effectiveDateStr) return { ok: false, error: "Opening balance effective date is required." };
  const effectiveDate = parseBusinessDate(effectiveDateStr);
  if (Number.isNaN(effectiveDate.getTime())) return { ok: false, error: "Enter a valid opening balance effective date." };
  return { ok: true, data: { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes: input.openingBalanceNote || "" } };
}

function driverOpeningBalanceSnapshot(row: { driverId: string; amountCdf: number; amountUsd: number; effectiveDate: Date; notes: string }) {
  return { driverId: row.driverId, amountCdf: row.amountCdf, amountUsd: row.amountUsd, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// Upserts (never duplicates — driverId is @unique) the one opening-balance row for a driver —
// mirrors saveDeclarerOpeningBalance exactly. Touches ONLY DriverOpeningBalance: never creates,
// edits or deletes a Transport, TransportPayment or any other transaction — editing a driver's
// opening balance can never change historical transport/payment records.
async function saveDriverOpeningBalance(userId: string, driverId: string, driverName: string, data: ParsedDriverOpeningBalance) {
  const { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes } = data;
  const existing = await prisma.driverOpeningBalance.findUnique({ where: { driverId } });
  await prisma.driverOpeningBalance.upsert({
    where: { driverId },
    create: { driverId, amountCdf, amountUsd, effectiveDate, notes, createdById: userId },
    update: { amountCdf, amountUsd, effectiveDate, notes, updatedById: userId },
  });
  await auditChange(
    userId, existing ? "update" : "create", "DriverOpeningBalance",
    `${driverName}: ${amountCdf.toLocaleString()} CDF / $${amountUsd.toLocaleString()} · effective ${effectiveDateStr}`,
    existing ? driverOpeningBalanceSnapshot(existing) : null,
    driverOpeningBalanceSnapshot({ driverId, amountCdf, amountUsd, effectiveDate, notes }),
  );
}

export async function createDriver(input: DriverInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const user = await requirePermission("inventory", "edit");
  if (!input.name.trim()) return { ok: false, error: "Driver name is required." };
  const parsedOpening = parseDriverOpeningBalanceInput(input);
  if (!parsedOpening.ok) return parsedOpening;
  const d = await prisma.driver.create({
    data: { name: input.name.trim(), driverNo: input.driverNo.trim(), status: input.status || "Active", notes: input.notes || "" },
  });
  if (parsedOpening.data) await saveDriverOpeningBalance(user.id, d.id, d.name, parsedOpening.data);
  await audit(user.id, "create", "Driver", d.name);
  revalidatePath("/inventory/drivers");
  revalidatePath("/inventory/declarer-dispatch");
  revalidatePath("/suppliers/transport");
  return { ok: true, id: d.id };
}

export type DriverUpdateInput = DriverInput & { id: string };

export async function updateDriver(input: DriverUpdateInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const user = await requirePermission("inventory", "edit");
  if (!input.name.trim()) return { ok: false, error: "Driver name is required." };
  const parsedOpening = parseDriverOpeningBalanceInput(input);
  if (!parsedOpening.ok) return parsedOpening;
  const d = await prisma.driver.update({
    where: { id: input.id },
    data: { name: input.name.trim(), driverNo: input.driverNo.trim(), status: input.status || "Active", notes: input.notes || "" },
  });
  if (parsedOpening.data) await saveDriverOpeningBalance(user.id, d.id, d.name, parsedOpening.data);
  await audit(user.id, "update", "Driver", d.name);
  revalidatePath("/inventory/drivers");
  revalidatePath("/inventory/declarer-dispatch");
  revalidatePath("/suppliers/transport");
  return { ok: true, id: d.id };
}

export async function deleteDriver(id: string, password: string) {
  const user = await requirePermission("inventory", "edit");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const d = await prisma.driver.findUnique({ where: { id }, include: { _count: { select: { payments: true, transportPayments: true } } } });
  if (!d) return { ok: false, error: "Driver not found." };
  // "Other" payments (DriverPayment, 2026-10-29) are financial history that must never be cascade-deleted — mark the driver Inactive instead.
  if (d._count.payments + d._count.transportPayments > 0) return { ok: false, error: `${d.name} has payment history — mark the driver Inactive instead of deleting.` };
  await prisma.driver.delete({ where: { id } });
  await audit(user.id, "delete", "Driver", d.name);
  revalidatePath("/inventory/drivers");
  revalidatePath("/inventory/declarer-dispatch");
  return { ok: true };
}

// ---- Declarer Dispatch — the ONE path that moves physical goods Declarer Stock -> Central
// Stock (§6-19 of the 2026-09-11 spec). Pure inventory movement — creates no Supplier/Declarer
// debt, no payment, of its own (that already happened at Purchase time). Destination is always
// THE canonical Central Branch (getCentralBranch) — never a user choice, matching GoodsReceipt's
// exact pending -> approved -> locked lifecycle and edit/void semantics. Gated on "inventory"
// permissions (not "suppliers") — see this section's own header comment above for why.
// transportPerUnit (2026-09-25): the form's per-unit transport; the SERVER derives the stored line
// amount as quantity × transportPerUnit (resolveLineTransportAmount, lib/lineTransport.ts) and
// ignores any client-supplied total when a per-unit figure is present.
export type DeclarerDispatchLineInput = { productId: string; quantity: number; unitCost: number; currency: string; transportCost?: number; transportPerUnit?: number };
export type DeclarerDispatchInput = {
  declarerId: string; driverId: string; date: string; arrivalDate?: string;
  // Driver advance (2026-09-14 "declarer dispatch: add driver details only", §6) — purely
  // informational dispatch metadata, never read by any accounting/payment/expense function. The
  // form no longer sends it (2026-10-09 simplification): omitted on create = 0 / CDF as before;
  // omitted on update = the dispatch's stored advance is left exactly as it was (never zeroed).
  advanceAmount?: number; advanceCurrency?: string;
  // FC per $1 saved on the dispatch itself (2026-11-04). The form prefills the active Finance rate; omitted / blank on create = the active Finance rate at that moment.
  exchangeRate?: number | null;
  // Same contract as SupplierPurchaseInput.transport — cost is per line, this is identity only.
  transport?: LineTransportMeta;
  reference: string; notes: string; lines: DeclarerDispatchLineInput[];
};

// driverName/driverNo are ALWAYS derived from the real Driver record here, never trusted from the
// client (same reasoning as resolveDeclarerDispatchLineCosts just below) — the client only ever
// controls WHICH driver is selected, never what gets snapshotted onto the dispatch for it.
async function resolveDeclarerDispatchDriver(driverId: string): Promise<{ ok: true; name: string; driverNo: string } | { ok: false; error: string }> {
  if (!driverId) return { ok: false, error: "Please select a driver." };
  const driver = await prisma.driver.findUnique({ where: { id: driverId }, select: { name: true, driverNo: true } });
  if (!driver) return { ok: false, error: "Selected driver not found." };
  return { ok: true, name: driver.name, driverNo: driver.driverNo };
}

function declarerDispatchDescribeLines(lines: { quantity: number; productName?: string }[]): string {
  return lines.map((l) => `${l.productName ?? "product"} ×${fmt(l.quantity)}`).join(", ");
}

// The real historical cost that must land on DeclarerDispatchLine.unitCost/currency — the ONE
// value getWarehouseStockRowsForWarehouses (lib/distribution.ts) later reads to value the
// declarer-sourced share of Central Stock (getCentralStockCostEvents), so a wrong value
// here is exactly how a purchase's real cost gets silently lost on its way into Central Stock.
// 2026-09-14 fix: createDeclarerDispatch/updateDeclarerDispatch used to trust input.lines[].unitCost/
// currency verbatim from the client — DeclarerDispatchForm.tsx does send the right figure in the
// normal case (opt?.landedCost from the same getDeclarerStockOptions this re-derives), but nothing
// stopped a stale options load, a race, or a direct API call from submitting 0/wrong values, which
// then landed on the stock movement itself. This re-derives from THIS declarer's own current
// Declarer Stock (the same weighted-average landed cost getDeclarerStockRows computes) instead —
// the client's own unitCost/currency values are never read at all, same "server is the final
// authority for cost-critical fields" rule resolveCustomerSaleAmounts already follows for sales.
// 2026-11-16 FIFO: the cost of a dispatch line is the cost of the units it ACTUALLY takes — the oldest remaining purchase layers first (lib/declarerFifo.ts) — not one pooled average. Lines of the same
// product are drawn in order, each seeing what the earlier ones took. A line that takes units bought in more than one currency is costed in the currency holding most of them, the rest at their own saved
// rate (else the dispatch's own rate) — see fifoLineCost; with no rate at all it is refused with that message. Central Stock's valuation is untouched: it still reads this one unitCost + currency per line.
async function resolveDeclarerDispatchLineCosts(declarerId: string, lines: { productId: string; quantity: number; transportCost?: number; transportPerUnit?: number }[], dispatchRate: number | null): Promise<{ ok: true; lines: { productId: string; quantity: number; unitCost: number; currency: string; transportCost: number }[] } | { ok: false; error: string }> {
  const options = await getDeclarerStockOptions(declarerId);
  const byProduct = new Map(options.map((o) => [o.productId, o]));
  const taken = new Map<string, number[]>(); // per product: the requested quantities, in line order
  for (const l of lines) taken.set(l.productId, [...(taken.get(l.productId) ?? []), l.quantity]);
  const draws = new Map<string, ReturnType<typeof previewFifoDraws>>();
  for (const [productId, qs] of taken) draws.set(productId, previewFifoDraws(byProduct.get(productId)?.layers ?? [], qs));
  const seen = new Map<string, number>(); const out: { productId: string; quantity: number; unitCost: number; currency: string; transportCost: number }[] = [];
  for (const l of lines) {
    const i = seen.get(l.productId) ?? 0; seen.set(l.productId, i + 1);
    const cost = fifoLineCost(draws.get(l.productId)![i].draws, dispatchRate);
    if (!cost.ok) return { ok: false, error: cost.error };
    const opt = byProduct.get(l.productId);
    // Transport is the one line field that IS the user's own entry (no server-side source) — validated by validateLineTransport, never part of unitCost; the stored value is always the LINE amount.
    out.push({ productId: l.productId, quantity: l.quantity, unitCost: cost.unitCost, currency: cost.currency || opt?.currency || "USD", transportCost: resolveLineTransportAmount(l) });
  }
  return { ok: true, lines: out };
}

export async function createDeclarerDispatch(input: DeclarerDispatchInput) {
  return withPerf("action:createDeclarerDispatch", async () => {
    const user = await requirePermission("inventory", "edit");
    const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
    if (futureDateError) return { ok: false, error: futureDateError };
    const requestedLines = input.lines.filter((l) => l.productId && l.quantity > 0);
    if (!input.declarerId || requestedLines.length === 0) return { ok: false, error: "Declarer and at least one product/quantity line are required." };
    const transportError = validateLineTransport(input.lines ?? [], input.transport);
    if (transportError) return { ok: false, error: transportError };
    // Transport is a money action gated under "suppliers" (see createTransport) — the dispatch's own
    // "inventory" permission alone must never be enough to create a payable.
    if (input.transport && !(await hasPermission(user.id, "suppliers", "create"))) return { ok: false, error: "You don't have permission to record transport." };
const driverResolved = await resolveDeclarerDispatchDriver(input.driverId);
    if (!driverResolved.ok) return driverResolved;
    const declarer = await prisma.declarer.findUnique({ where: { id: input.declarerId } });
    if (!declarer) return { ok: false, error: "Declarer not found." };
    const date = parseBusinessDate(input.date);
    const arrivalDate = input.arrivalDate ? parseBusinessDate(input.arrivalDate) : null;
    // The dispatch's own historical rate snapshot (FC per $1): the one entered, else the active Finance rate now; invalid input is refused, never clamped.
    if (input.exchangeRate != null && validRate(input.exchangeRate) === null) return { ok: false, error: "Enter a valid exchange rate (FC per $1) — it must be greater than zero." };
    const dispatchRate = validRate(input.exchangeRate) ?? (await getActiveFinanceRate());
    const costed = await resolveDeclarerDispatchLineCosts(input.declarerId, requestedLines, dispatchRate);
    if (!costed.ok) return { ok: false, error: costed.error };
    const lines = costed.lines;

    let dispatch;
    let recordedTransport: LineTransportResult | null = null;
    try {
      // Two locks, same declarer, fixed order (CREATE_DEDUP then DECLARER_STOCK — see
      // withAdvisoryLocks' own comment on why every caller must agree on one order) — the dup check
      // and the stock check are independent concerns, but both must serialize against any other
      // create/edit/approve for THIS declarer so a true concurrent double-submit can't slip past
      // either one (2026-09-13 over-dispatch fix, §8).
      dispatch = await withAdvisoryLocks([[LOCK.CREATE_DEDUP, input.declarerId], [LOCK.DECLARER_STOCK, input.declarerId]], async (tx) => {
        const dup = await tx.declarerDispatch.findFirst({
          where: { declarerId: input.declarerId, date, createdAt: { gte: recentSubmitWindow() } },
          include: { lines: { select: { productId: true, quantity: true } } },
        });
        const incomingFingerprint = lineFingerprint(lines);
        if (dup && lineFingerprint(dup.lines) === incomingFingerprint) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
        // Server is the final authority (§1) — re-validates against THIS transaction's own live
        // read of Declarer Stock, never the browser's possibly-stale snapshot, and never a second
        // stock formula (checkDeclarerDispatchStock reuses getDeclarerStockMap, the same source the
        // Declarer Stock UI/Central Stock/Inventory reports already read).
        const stockCheck = await checkDeclarerDispatchStock(input.declarerId, requestedLines, { client: tx });
        if (!stockCheck.ok) throw new RejectedError(stockCheck.error);
        const created = await tx.declarerDispatch.create({
          data: {
            declarerId: input.declarerId, driverId: input.driverId, driverName: driverResolved.name, driverNo: driverResolved.driverNo,
            date, arrivalDate, advanceAmount: Number(input.advanceAmount) || 0, advanceCurrency: input.advanceCurrency || "CDF",
            reference: input.reference || "", notes: input.notes || "", createdById: user.id,
            exchangeRate: dispatchRate,
            lines: { create: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency || "USD", transportCost: input.transport ? l.transportCost : 0 })) },
          },
          include: { lines: { include: { product: true } } },
        });
        if (input.transport) recordedTransport = await syncLineTransport(tx, { dispatchId: created.id }, lineTransportTotal(lines), input.transport, date, user.id);
        return created;
      });
    } catch (err) {
      if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
      throw err;
    }
    await auditLineTransport(user.id, recordedTransport);
    await audit(user.id, "create", "DeclarerDispatch", `${declarer.name} → ${driverResolved.name} — ${declarerDispatchDescribeLines(dispatch.lines.map((l) => ({ quantity: l.quantity, productName: l.product.name })))}`);
    revalidateDeclarers();
    return { ok: true, id: dispatch.id };
  });
}

// Replaces this dispatch's own lines outright (delete-then-recreate, same pattern as
// updateGoodsReceipt) rather than trying to reconcile deltas — only while pending (same rule as
// approval-gated edits elsewhere): once approved/locked, unapprove first. Since Declarer/Central
// Stock are both computed live from these rows (never a separately-stored balance), replacing
// them IS the reversal — no separate "reverse then reapply" step needed, unlike a stored-ledger
// design would require.
const APPROVED_DISPATCH_EDIT_NEEDS_APPROVE = "Editing an approved dispatch requires both Inventory: Edit and Inventory: Approve permissions. Ask an inventory approver to make this change.";

export async function updateDeclarerDispatch(input: DeclarerDispatchInput & { id: string }) {
  const user = await requirePermission("inventory", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "declarerDispatch", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const requestedLines = input.lines.filter((l) => l.productId && l.quantity > 0);
  if (!input.declarerId || requestedLines.length === 0) return { ok: false, error: "Declarer and at least one product/quantity are required." };
  const transportError = validateLineTransport(input.lines ?? [], input.transport);
  if (transportError) return { ok: false, error: transportError };
  // Transport is a money action gated under "suppliers" (see createTransport) — the dispatch's own
  // "inventory" permission alone must never be enough to create a payable.
  if (input.transport && !(await hasPermission(user.id, "suppliers", "create"))) return { ok: false, error: "You don't have permission to record transport." };
const driverResolved = await resolveDeclarerDispatchDriver(input.driverId);
  if (!driverResolved.ok) return driverResolved;
  const existing = await prisma.declarerDispatch.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  // EDITING AFTER APPROVAL (2026-11-05): an approved dispatch is edited through the protected reconciliation below (same permission unapprove already needs: inventory:edit). The record keeps its
  // id, number, creator, approval history and saved exchange-rate snapshot; its lines are replaced exactly once under the Declarer + Central Stock locks, Central/Declarer Stock are re-validated,
  // the linked Transport obligation is updated in place (never duplicated; approved payments are protected), and the whole change is audited with old and new values — or nothing changes at all.
  const approvedEdit = existing.locked || existing.status === "approved";
  // STRONGER AUTHORIZATION (2026-11-05): a PENDING dispatch needs inventory:edit (already enforced above); an APPROVED one needs BOTH inventory:edit AND inventory:approve — editing it changes goods
  // and money that were approved, so only someone who may approve may do it. Enforced here on the server (the Edit button is hidden for others too, with the reason).
  if (approvedEdit && !(await hasPermission(user.id, "inventory", "approve"))) return { ok: false, error: APPROVED_DISPATCH_EDIT_NEEDS_APPROVE };
  if (approvedEdit && input.declarerId !== existing.declarerId) return { ok: false, error: "The declarer of an approved dispatch can't be changed — its goods already left that declarer's stock. Unapprove it first, or record a new dispatch." };
  const central = approvedEdit ? await getCentralBranch() : null;
  if (approvedEdit && !central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  const declarer = await prisma.declarer.findUnique({ where: { id: input.declarerId } });
  if (!declarer) return { ok: false, error: "Declarer not found." };
  const date = parseBusinessDate(input.date);
  const arrivalDate = input.arrivalDate ? parseBusinessDate(input.arrivalDate) : null;
  if (input.exchangeRate != null && validRate(input.exchangeRate) === null) return { ok: false, error: "Enter a valid exchange rate (FC per $1) — it must be greater than zero." };
  const costed = await resolveDeclarerDispatchLineCosts(input.declarerId, requestedLines, validRate(input.exchangeRate) ?? existing.exchangeRate ?? (await getActiveFinanceRate()));
  if (!costed.ok) return { ok: false, error: costed.error };
  const lines = costed.lines;
  let dispatch;
  let recordedTransport: LineTransportResult | null = null;
  let priorLinesSnap: { productId: string; quantity: number; unitCost: number; currency: string }[] = [];
  let priorCharge: ChargeUnits[] = [], newCharge: ChargeUnits[] = [];
  try {
    // Locked to the DESTINATION declarer (input.declarerId) — see checkDeclarerDispatchStock's
    // own comment on why excludeDispatchId is a no-op today (this dispatch is guaranteed pending,
    // so it was never subtracted from available stock in the first place) but kept for safety.
    const run = async (tx: Prisma.TransactionClient) => {
      // Inside the lock: re-read what is actually saved NOW (a concurrent edit / unapprove may have run since the early read), so the reconciliation is computed against the truth, once.
      const fresh = approvedEdit ? await tx.declarerDispatch.findUnique({ where: { id: input.id }, select: { status: true, declarerId: true, exchangeRate: true } }) : null;
      if (approvedEdit && (!fresh || fresh.status !== "approved" || fresh.declarerId !== input.declarerId)) throw new RejectedError("This dispatch changed while you were editing it (it was unapproved or edited by someone else). Reload it and try again.");
      const oldLines = approvedEdit ? await tx.declarerDispatchLine.findMany({ where: { dispatchId: input.id }, select: { productId: true, quantity: true, unitCost: true, currency: true, transportCost: true } }) : [];
      priorLinesSnap = oldLines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency }));
      if (approvedEdit && central) {
        // CENTRAL STOCK may never go negative: this dispatch's goods are already counted there, so each product changes by (new − old) — a cut larger than what is still on hand is refused.
        const delta = new Map<string, number>();
        for (const l of requestedLines) delta.set(l.productId, (delta.get(l.productId) ?? 0) + l.quantity);
        for (const l of oldLines) delta.set(l.productId, (delta.get(l.productId) ?? 0) - l.quantity);
        const reducing = [...delta].filter(([, d]) => d < -1e-9);
        if (reducing.length > 0) {
          const [maps, products] = await Promise.all([getWarehouseStockMaps([central.id], tx), tx.product.findMany({ where: { id: { in: reducing.map(([id]) => id) } }, select: { id: true, name: true, unit: true, openingQuantity: true } })]);
          const map = maps.get(central.id) ?? new Map<string, number>();
          for (const [productId, d] of reducing) {
            const product = products.find((x) => x.id === productId) ?? { id: productId, name: "a product", unit: "", openingQuantity: 0 };
            const onHand = centralStockQuantity(map, product); const after = onHand + d;
            if (after < -1e-9) throw new RejectedError(`Cannot reduce this approved dispatch — ${product.name} would have ${qtyText(after)}${product.unit ? ` ${product.unit}` : ""} in Central Stock (available: ${qtyText(onHand)}${product.unit ? ` ${product.unit}` : ""}); goods from it have since been dispatched, sold, settled or adjusted away.`);
          }
        }
      }
      // The original cost snapshot is kept for every product already on the dispatch (never silently re-valued at today's declarer average); only a product ADDED by this edit is costed now.
      const oldCost = new Map(oldLines.map((l) => [l.productId, l]));
      const costedLines = approvedEdit ? lines.map((l) => { const o = oldCost.get(l.productId); return o ? { ...l, unitCost: o.unitCost, currency: o.currency } : l; }) : lines;
      const stockCheck = await checkDeclarerDispatchStock(input.declarerId, requestedLines, { excludeDispatchId: input.id, client: tx });
      if (!stockCheck.ok) throw new RejectedError(stockCheck.error);
      // Same rule as updateSupplierPurchase: no `transport` in the input leaves every allocation
      // (and the Transport obligation) exactly as it was.
      const savedLines = input.transport ? costedLines : carryOverLineTransport(await tx.declarerDispatchLine.findMany({ where: { dispatchId: input.id }, select: { productId: true, transportCost: true } }), costedLines);
      // The established declaration charge follows an approved edit (lib/declarerCharges.ts amendAllocation); captured before the lines are replaced.
      const chargesHold = approvedEdit ? await guardEstablishedCharges(tx, [input.declarerId], { removing: input.id }) : null;
      const amendment = approvedEdit ? await prepareDeclarationAmendment(tx, input.declarerId, input.id) : null;
      await tx.declarerDispatchLine.deleteMany({ where: { dispatchId: input.id } });
      const updated = await tx.declarerDispatch.update({
        where: { id: input.id },
        data: {
          declarerId: input.declarerId, driverId: input.driverId, driverName: driverResolved.name, driverNo: driverResolved.driverNo,
          date, arrivalDate,
          ...(input.advanceAmount !== undefined ? { advanceAmount: Number(input.advanceAmount) || 0, advanceCurrency: input.advanceCurrency || "CDF" } : {}),
          reference: input.reference || "", notes: input.notes || "",
          // Only a rate that was actually sent (and is valid) changes the saved snapshot; omitted leaves it exactly as saved.
          ...(validRate(input.exchangeRate) ? { exchangeRate: validRate(input.exchangeRate) } : {}),
          lines: { create: savedLines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency || "USD", transportCost: l.transportCost })) },
        },
        include: { lines: { include: { product: true } } },
      });
      if (input.transport) recordedTransport = await syncLineTransport(tx, { dispatchId: input.id }, lineTransportTotal(lines), input.transport, date, user.id);
      if (amendment && chargesHold) {
        const allocation = await amendment.next();
        await tx.declarerDispatch.update({ where: { id: input.id }, data: { declarationAllocation: allocation } });
        const chargeError = await chargesHold(); // never moves ANOTHER dispatch's charge
        if (chargeError) throw new RejectedError(chargeError);
        priorCharge = amendment.previous; newCharge = allocation;
      }
      return updated;
    };
    dispatch = approvedEdit && central
      ? await withAdvisoryLocks([[LOCK.DECLARER_STOCK, input.declarerId], [LOCK.WAREHOUSE_STOCK, central.id]], run)
      : await withAdvisoryLock(LOCK.DECLARER_STOCK, input.declarerId, run);
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await auditLineTransport(user.id, recordedTransport);
  // A driver change is called out explicitly (2026-09-25): the dispatch's Transport obligation
  // resolves its transporter THROUGH this relationship, so the audit trail must show the hand-over.
  const driverChange = existing.driverId !== input.driverId ? ` · driver changed: ${existing.driverName || "none"} → ${driverResolved.name}` : "";
  await audit(user.id, "update", "DeclarerDispatch", `${declarer.name} → ${driverResolved.name} — ${declarerDispatchDescribeLines(dispatch.lines.map((l) => ({ quantity: l.quantity, productName: l.product.name })))}${driverChange}`);
  if (approvedEdit) {
    // Old vs new values of the approved record, with who and when (the audit row carries the editor and timestamp; the original creator, approver and approval time are untouched on the record itself).
    const snap = (d: { date: Date; arrivalDate: Date | null; driverName: string; reference: string; notes: string; exchangeRate: number | null }, lines: { productId: string; quantity: number; unitCost: number; currency: string }[]) => ({
      dispatch: declarerDispatchNumber(existing.seq), status: "approved", date: fmtDateInput(d.date), arrivalDate: d.arrivalDate ? fmtDateInput(d.arrivalDate) : null, driver: d.driverName, reference: d.reference, notes: d.notes, exchangeRate: d.exchangeRate,
      lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency })),
    });
    const rateNote = validRate(input.exchangeRate) && validRate(input.exchangeRate) !== existing.exchangeRate ? ` · exchange rate ${existing.exchangeRate ?? "none"} → ${validRate(input.exchangeRate)}` : "";
    await auditChange(user.id, "update-approved", "DeclarerDispatch", `DD-${1000 + existing.seq} (approved) edited — ${declarer.name}${rateNote}${driverChange} · declaration charge ${declarationTotals(priorCharge) || "none"} → ${declarationTotals(newCharge) || "none"}`, snap(existing, priorLinesSnap), snap(dispatch, dispatch.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency }))));
    revalidatePath("/inventory"); revalidatePath("/products"); revalidatePath("/suppliers/transport");
  }
  revalidateDeclarers();
  return { ok: true, id: dispatch.id };
}

// Only while pending, same rule as edit — an approved/locked dispatch already counts toward
// Central Stock; deleting it out from under that would silently vanish inventory a branch
// dispatch may already have drawn against. Unapprove first (see unapproveDeclarerDispatch).
export async function deleteDeclarerDispatch(id: string, password: string) {
  const user = await requirePermission("inventory", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.declarerDispatch.findUnique({ where: { id }, include: { declarer: true, lines: { include: { product: true } } } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  if (existing.locked) return { ok: false, error: "This dispatch is approved and locked — unapprove it first to delete it." };
  // A pending dispatch's transport was never an obligation; with the dispatch gone it must not resurface as an unlinked one (Transport.dispatchId is
  // SetNull). Unpaid rows go with it; one that somehow has payments stays as unlinked history, as before.
  // Integration audit (2026-10-29): a transport that carries only PENDING payments (they stay attached, hidden, while the dispatch is unapproved)
  // goes with the dispatch too, payments included — otherwise it would resurface as an unlinked obligation. One with an APPROVED payment is real
  // history (cash left): the dispatch can't be deleted over it.
  if (await prisma.transportPayment.count({ where: { status: "approved", transport: { dispatchId: id } } }) > 0) return { ok: false, error: "This dispatch's transport has an approved payment — it can't be deleted. Unapprove that payment first." };
  await prisma.$transaction(async (tx) => {
    for (const p of await tx.transportPayment.findMany({ where: { transport: { dispatchId: id } }, select: { id: true } })) await removeCancelledChargeExpense(tx, "transportPayment", p.id);
    await tx.transportPayment.deleteMany({ where: { transport: { dispatchId: id } } });
    await tx.transport.deleteMany({ where: { dispatchId: id } });
    await tx.declarerDispatch.delete({ where: { id } });
  });
  await audit(user.id, "delete", "DeclarerDispatch", `${existing.declarer.name} — ${declarerDispatchDescribeLines(existing.lines.map((l) => ({ quantity: l.quantity, productName: l.product.name })))}`);
  revalidateDeclarers();
  return { ok: true };
}

// Pending -> approved lifecycle for DeclarerDispatch (see schema.prisma) — only lines on an
// APPROVED dispatch count toward Central Stock or reduce Declarer Stock (see
// getWarehouseStockMaps/lib/declarers.ts). Nothing else about this record changes.
//
// This is the ONE point a dispatch's inventory effect actually crystallizes, so it's also the
// final, authoritative stock check (§7/§8 of the 2026-09-13 over-dispatch fix) — a draft that was
// valid when created can still become invalid by approval time if another dispatch for the same
// declarer was approved in between (see checkDeclarerDispatchStock's own comment on why this must
// run inside the SAME advisory-locked transaction as the status flip: reading Declarer Stock, then
// deciding, then writing "approved" as three separate steps would let two concurrent approvals for
// the same declarer both read a "safe" snapshot and jointly over-approve, exactly the race
// LOCK.DECLARER_STOCK exists to close).
// APPROVAL-TIME COSTING (2026-11-16 FIFO). A pending dispatch's saved cost is only a PREVIEW taken when it was created (two pending dispatches of the same product can preview the same layer). The moment a dispatch
// is approved — inside the same transaction and under the same per-declarer lock that re-checks stock — its lines are re-costed from the layers the replay says THEY consume, so the snapshot that Central Stock values
// is the cost of the units that really left. Only the dispatch being approved is touched; every already-approved (historical) dispatch keeps its snapshot exactly as saved. A line whose cost cannot be established
// (stock bought in two currencies with no rate anywhere) keeps its preview cost. Returns what changed, for the audit line.
async function recostApprovedDispatchFromFifo(client: Prisma.TransactionClient, declarerId: string, dispatchId: string, dispatchRate: number | null): Promise<{ lineId: string; productId: string; from: { unitCost: number; currency: string }; to: { unitCost: number; currency: string } }[]> {
  const lines = await client.declarerDispatchLine.findMany({ where: { dispatchId }, select: { id: true, productId: true, quantity: true, unitCost: true, currency: true } });
  if (lines.length === 0) return [];
  const inputs = await loadDeclarerFifoInputs([declarerId], client);
  const changes: Awaited<ReturnType<typeof recostApprovedDispatchFromFifo>> = [];
  const replays = new Map<string, FifoResult>();
  for (const l of lines) {
    const v = inputs.get(`${declarerId}|${l.productId}`); if (!v) continue;
    let res = replays.get(l.productId); if (!res) { res = replayFifo(v.inflows, v.outflows, v.reprices); replays.set(l.productId, res); }
    const draws: FifoDraw[] = res.consumptions.filter((c) => c.outflowKey === `dispatch:${l.id}`).map((c) => ({ currency: c.currency, quantity: c.quantity, landedUnitCost: c.landedUnitCost, exchangeRate: c.exchangeRate, costKnown: c.costKnown, layerKey: c.layerKey }));
    if (draws.length === 0) continue;
    const cost = fifoLineCost(draws, dispatchRate);
    if (!cost.ok) continue;
    if (Math.abs(cost.unitCost - l.unitCost) > 1e-9 || cost.currency !== l.currency) {
      await client.declarerDispatchLine.update({ where: { id: l.id }, data: { unitCost: cost.unitCost, currency: cost.currency } });
      changes.push({ lineId: l.id, productId: l.productId, from: { unitCost: l.unitCost, currency: l.currency }, to: { unitCost: cost.unitCost, currency: cost.currency } });
    }
  }
  return changes;
}

// The charge an approval established / an unapproval reverses / an edit changed, for the audit trail: one total per currency, never converted.
type ChargeUnits = { source: string; quantity: number; declarationFee: number; currency: string };
function declarationTotals(allocation: ChargeUnits[]): string {
  const totals = new Map<string, number>();
  for (const a of allocation) if (a.source === "purchase" && a.declarationFee > 0) totals.set(a.currency, (totals.get(a.currency) ?? 0) + a.quantity * a.declarationFee);
  return [...totals].sort().map(([c, n]) => money(n, c === "USD" ? "USD" : "CDF")).join(" + ");
}
const declarationChargeText = (allocation: ChargeUnits[]): string => { const t = declarationTotals(allocation); return t ? ` · declaration charge ${t}` : " · no declaration charge"; };

export async function approveDeclarerDispatch(id: string) {
  return withPerf("action:approveDeclarerDispatch", async () => {
    const user = await requirePermission("inventory", "approve");
    const existing = await prisma.declarerDispatch.findUnique({ where: { id }, include: { declarer: true, lines: { include: { product: true } }, transports: { where: { lineAllocated: true }, select: { currency: true } } } });
    if (!existing) return { ok: false, error: "Dispatch not found." };
    if (existing.status === "approved") return { ok: false, error: "This dispatch is already approved." };
    // THE RATE THE GOODS ENTER CENTRAL STOCK AT (2026-10-07 "Declarer → Central transport costing"):
    // Central Stock values each line at its snapshotted landed cost plus this dispatch's own
    // transport share (getCentralStockCostEvents, lib/distribution.ts). Whenever that needs a
    // currency conversion — the transport is in a different currency than the goods' landed cost,
    // or the landed cost is in a different currency than the product's catalog currency — the
    // company rate in force NOW is captured on the dispatch (DeclarerDispatch.exchangeRate) and
    // used forever, instead of whatever rate applies when the stock is later read. With no company
    // rate configured such a dispatch cannot be valued (the transport would silently contribute 0),
    // so approval is refused with the reason — never a guessed rate, never a silent omission.
    const transportCurrency = existing.transports[0]?.currency ?? null;
    const needsRate = existing.lines.some((l) => (l.transportCost > 0 && transportCurrency !== null && transportCurrency !== l.currency) || l.product.currency !== l.currency);
    // The dispatch's OWN saved rate (set when it was recorded, 2026-11-04) is the one used and kept; only a legacy / rate-less pending dispatch falls back to the active Finance rate now.
    const currentRate = validRate(existing.exchangeRate) ?? (await getCurrentExchangeRate())?.rate ?? null;
    if (needsRate && !(currentRate && currentRate > 0)) {
      const example = existing.lines.find((l) => (l.transportCost > 0 && transportCurrency !== null && transportCurrency !== l.currency) || l.product.currency !== l.currency)!;
      return { ok: false, error: `No company exchange rate is set, so this dispatch's ${example.transportCost > 0 && transportCurrency && transportCurrency !== example.currency ? `${transportCurrency} transport` : `${example.currency} landed cost`} can't be expressed in ${example.transportCost > 0 && transportCurrency && transportCurrency !== example.currency ? example.currency : example.product.currency} for Central Stock. Set the rate in Settings → Exchange Rate, then approve.` };
    }
    let recosted: Awaited<ReturnType<typeof recostApprovedDispatchFromFifo>> = [];
    let charged: Awaited<ReturnType<typeof declarationAllocationFor>> = [];
    try {
      await withAdvisoryLock(LOCK.DECLARER_STOCK, existing.declarerId, async (tx) => {
        const stockCheck = await checkDeclarerDispatchStock(existing.declarerId, existing.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })), { excludeDispatchId: existing.id, client: tx });
        if (!stockCheck.ok) throw new RejectedError(stockCheck.error);
        const claim = await tx.declarerDispatch.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date(), approvedById: user.id, exchangeRate: currentRate && currentRate > 0 ? currentRate : null } });
        if (claim.count === 0) throw new RejectedError("This dispatch was already approved by someone else.");
        // FIFO (2026-11-16): re-cost THIS dispatch's lines from the layers they really consume — same transaction, same lock — so Central Stock receives the cost of the units that actually left.
        recosted = await recostApprovedDispatchFromFifo(tx, existing.declarerId, id, currentRate && currentRate > 0 ? currentRate : null);
        // DEFINITIVE DECLARER WORKFLOW (2026-12-03): a dispatch is an inventory movement only — it NEVER creates, moves or reverses a declaration charge (the purchase does).
        // An explicit EMPTY snapshot is stored so a later reading can never derive a charge for it.
        charged = [];
        await tx.declarerDispatch.update({ where: { id }, data: { declarationAllocation: charged } });
      });
    } catch (err) {
      if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
      throw err;
    }
    await audit(user.id, "approve", "DeclarerDispatch", `${existing.declarer.name} → Central Stock — ${declarerDispatchDescribeLines(existing.lines.map((l) => ({ quantity: l.quantity, productName: l.product.name })))}${recosted.length ? ` · cost re-derived from the FIFO layers consumed: ${recosted.map((c) => `${existing.lines.find((l) => l.id === c.lineId)?.product.name ?? "product"} ${c.from.unitCost.toFixed(2)} ${c.from.currency} → ${c.to.unitCost.toFixed(2)} ${c.to.currency}`).join("; ")}` : ""}${declarationChargeText(charged)}`);
    revalidateDeclarers();
    revalidatePath("/products");
    return { ok: true };
  });
}

// Reverses approveDeclarerDispatch — exactly restores the pre-approval state, since Declarer/
// Central Stock are both computed live from this dispatch's own (still-intact) lines, gated
// purely by `status`/`dispatch.status` in getDeclarerStockMap/getWarehouseStockMaps. Gated by
// "inventory:edit" (not "inventory:approve"), same asymmetry as unapproveGoodsReceipt.
export async function unapproveDeclarerDispatch(id: string) {
  const user = await requirePermission("inventory", "approve");
  const existing = await prisma.declarerDispatch.findUnique({ where: { id }, include: { declarer: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  if (existing.status === "pending") return { ok: false, error: "This dispatch is already pending." };
  // Unapproving removes its transport from every balance, so it can't be done once an approved payment has settled part of it.
  if (await prisma.transportPayment.count({ where: { status: "approved", transport: { dispatchId: id } } }) > 0) return { ok: false, error: "Cannot unapprove — an approved transport payment already exists for this dispatch. Unapprove that payment first." };
  // 2026-10-19: unapproving takes this dispatch's goods back OUT of Central Stock (only approved
  // dispatches count there — getWarehouseStockMaps). It is the supported first step for reversing a
  // purchase whose goods were already dispatched, so it must itself respect the Central Stock
  // protection: refused, with the exact figures, when goods from it have since been dispatched to
  // branches, sold, settled or adjusted away. Same lock order as every stock write (declarer, then
  // Central Branch last) so it can't race a concurrent Goods Dispatch past the check.
  const central = await getCentralBranch();
  const lines = await prisma.declarerDispatchLine.findMany({ where: { dispatchId: id }, select: { productId: true, quantity: true } });
  let reversed: Awaited<ReturnType<typeof getDeclarerCharges>> extends Map<string, infer C> ? C : never = [];
  try {
    const run = async (tx: Prisma.TransactionClient) => {
      if (central && lines.length > 0) {
        const byProduct = new Map<string, number>();
        for (const l of lines) byProduct.set(l.productId, (byProduct.get(l.productId) ?? 0) + l.quantity);
        const [maps, products] = await Promise.all([
          getWarehouseStockMaps([central.id], tx),
          tx.product.findMany({ where: { id: { in: [...byProduct.keys()] } }, select: { id: true, name: true, unit: true, openingQuantity: true } }),
        ]);
        const map = maps.get(central.id) ?? new Map<string, number>();
        for (const [productId, removing] of byProduct) {
          const product = products.find((x) => x.id === productId) ?? { id: productId, name: "a product", unit: "", openingQuantity: 0 };
          const onHand = centralStockQuantity(map, product); const after = onHand - removing;
          if (after < -1e-9) throw new RejectedError(`Cannot unapprove this dispatch — ${product.name} would have ${qtyText(after)}${product.unit ? ` ${product.unit}` : ""} in Central Stock (available: ${qtyText(onHand)}, this change would remove ${qtyText(removing)}). Goods from it have already been dispatched, sold, settled or adjusted out of Central Stock.`);
        }
      }
      const chargesHold = await guardEstablishedCharges(tx, [existing.declarerId], { removing: id });
      reversed = (await getDeclarerCharges([existing.declarerId], tx)).get(existing.declarerId)?.filter((c) => c.dispatchId === id) ?? [];
      await tx.declarerDispatch.update({ where: { id }, data: { status: "pending", locked: false, approvedAt: null, approvedById: null, declarationAllocation: Prisma.DbNull } });
      const chargeError = await chargesHold();
      if (chargeError) throw new RejectedError(chargeError);
      // Re-checked AFTER the dispatch row is locked by the update above (2026-10-30 transport audit): an approved payment that landed since the early check
      // would otherwise be left on an obligation that just stopped counting. A payment approval reads this row FOR SHARE, so one of the two always loses.
      if (await tx.transportPayment.count({ where: { status: "approved", transport: { dispatchId: id } } }) > 0) throw new RejectedError("Cannot unapprove — an approved transport payment already settles part of this dispatch's transport. Unapprove the payment first.");
    };
    const locks: [number, string][] = [[LOCK.DECLARER_STOCK, existing.declarerId]];
    if (central) locks.push([LOCK.WAREHOUSE_STOCK, central.id]);
    await withAdvisoryLocks(locks, run);
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "unapprove", "DeclarerDispatch", `${existing.declarer.name} unapproved · ${declarerDispatchNumber(existing.seq)}${declarationChargeText(reversed.map((c) => ({ ...c, source: "purchase" })))} reversed`);
  revalidateDeclarers();
  return { ok: true };
}

export async function getDeclarerStockOptionsAction(declarerId: string, includeProductIds: string[] = []) {
  await requirePermission("inventory", "view");
  return getDeclarerStockOptions(declarerId, includeProductIds);
}

// Powers DeclarerStockDetailModal's "View" action on the Inventory page's Declarer Stock section
// (2026-09-14 "Declarer Stock — complete fix", §10) — the full Opening/Purchases/Dispatches audit
// trail behind ONE declarer's ONE product, never a second stock calculation.
export async function getDeclarerProductStockDetailAction(declarerId: string, productId: string) {
  await requirePermission("inventory", "view");
  return getDeclarerProductStockDetail(declarerId, productId);
}

export type SupplierPaymentInput = {
  supplierId: string; date: string; amountUsd: number; amountCdf: number;
  // "receive_cash" (2026-09-21) = Receive Cash: the supplier hands cash TO Faraj. Same effect on the
  // supplier's balance as a payment, opposite cash direction — see SupplierPayment.kind's own
  // schema comment. Omitted = an ordinary Pay Supplier. Set on create only, never changed by edit.
  kind?: "payment" | "receive_cash";
  // Every payment now uses the "both" settlement direction (2026-09-06 — see
  // applyCurrencySettlementDirection's own comment): amountUsd and amountCdf are both real
  // portions of the SAME payment, each also converting into the other currency via exchangeRate
  // (always required, never optional). The form no longer offers any per-direction choice — this
  // reuses SupplierPayment's existing usdSettlesCdf/cdfSettlesUsd booleans (both set true) rather
  // than a new field; createSupplierPayment/updateSupplierPayment always write both true.
  exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId?: string;
  // Optional bank / transaction charges paid ON TOP of the payment (2026-10-30) — in one of the payment's currencies; ignored for a Receive Cash.
  charges?: number; chargesCurrency?: string;
};

// Shared audit-log phrasing — shows only the currencies actually present on the payment (never
// a "0" for the one that wasn't used). When usdSettlesCdf/cdfSettlesUsd, also shows the rate and
// the converted value the settled portion produced, so the audit trail is self-contained without
// needing to cross-reference the raw amount/rate fields.
function describePaymentAmounts(amountUsd: number, amountCdf: number, usdSettlesCdf = false, exchangeRate: number | null = null, cdfSettlesUsd = false): string {
  const parts: string[] = [];
  if (amountCdf > 0) {
    // convertOneWay (lib/currencySettlementMath.ts) — the same conversion every balance fold
    // uses — rather than a second hand-written amountCdf/exchangeRate here.
    const usdEquivalent = cdfSettlesUsd ? convertOneWay(amountCdf, "CDF", exchangeRate) : null;
    parts.push(usdEquivalent !== null ? `${amountCdf} CDF @ ${exchangeRate} FC/$ → $${fmt(usdEquivalent, 2)}` : `${amountCdf} CDF`);
  }
  if (amountUsd > 0) {
    const cdfEquivalent = usdSettlesCdf ? convertOneWay(amountUsd, "USD", exchangeRate) : null;
    parts.push(cdfEquivalent !== null ? `$${amountUsd} @ ${exchangeRate} FC/$ → ${fmt(cdfEquivalent)} CDF` : `$${amountUsd}`);
  }
  return parts.join(" + ") || "0";
}

// A payment must have at least one currency amount greater than zero, and neither may be
// negative — enforced here rather than relying on the form, since these are also the rules
// for any future API/import path into the same table. Every payment now uses the "both"
// settlement direction (2026-09-06 — see applyCurrencySettlementDirection's own comment):
// amountUsd/amountCdf are both real portions of the SAME payment, each converting into the other
// currency via the entered rate, so a rate is always required — never optional, unlike the
// legacy usdSettlesCdf/cdfSettlesUsd-gated requirement this replaces.
// Audit entity for a SupplierPayment row — a Receive Cash is never logged as a "SupplierPayment".
function supplierPaymentAuditEntity(kind: string | null | undefined): string {
  return kind === "receive_cash" ? "SupplierReceiveCash" : "SupplierPayment";
}

function validatePaymentAmounts(amountUsd: number, amountCdf: number, exchangeRate: number): string | null {
  return validateBothCurrencyPaymentAmounts(amountUsd, amountCdf, exchangeRate);
}

export async function createSupplierPayment(input: SupplierPaymentInput) {
  return withPerf("action:createSupplierPayment", async () => {
    const user = await requirePermission("suppliers", "create");
    const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
    if (futureDateError) return { ok: false, error: futureDateError };
    const amountUsd = Number(input.amountUsd) || 0;
    const amountCdf = Number(input.amountCdf) || 0;
    const exchangeRate = Number(input.exchangeRate) || 0;
    // Every new payment uses the "both" settlement direction (2026-09-06) — reuses the existing
    // usdSettlesCdf/cdfSettlesUsd booleans (both true) rather than a new field; see
    // applyCurrencySettlementDirection's own comment for the shared math this feeds.
    const usdSettlesCdf = true;
    const cdfSettlesUsd = true;
    // Never trusted as free text — anything other than the one known value is an ordinary payment.
    const kind = input.kind === "receive_cash" ? "receive_cash" : "payment";
    if (!input.supplierId) return { ok: false, error: "Supplier is required." };
    const amountError = validatePaymentAmounts(amountUsd, amountCdf, exchangeRate);
    if (amountError) return { ok: false, error: amountError };
    const chargesCheck = kind === "receive_cash"
      ? { ok: true as const, charges: 0, chargesCurrency: defaultChargeCurrency(amountCdf, amountUsd) }
      : normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
    if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
    const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) return { ok: false, error: "Supplier not found." };
    // A branchId=null payment is "company-wide" — same rule as CompanyExpense: only an
    // allBranches/admin-tier user may file one.
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
    if (branchError) return branchError;
    const payerError = kind === "payment" ? await paidByBranchError(user, input.branchId || null) : null;
    if (payerError) return payerError;
    // The duplicate check and the create must run inside the SAME advisory lock — a plain
    // findFirst-then-create (no lock) is a check-then-act race: two truly concurrent submissions
    // for this supplier can both pass "no duplicate yet" before either commits, and both create a
    // row (proven with a real two-context test during the production-readiness audit). The lock
    // only serializes creates for THIS supplier; unrelated suppliers never block each other.
    let p;
    try {
      p = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.supplierId, async (tx) => {
        const dup = await tx.supplierPayment.findFirst({
          where: { supplierId: input.supplierId, kind, date: parseBusinessDate(input.date), amountUsd, amountCdf, usdSettlesCdf, cdfSettlesUsd, exchangeRate, createdAt: { gte: recentSubmitWindow() } },
        });
        if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
        // A supplier payment is always allowed regardless of the current outstanding balance —
        // paying more than what's owed (or paying while already in credit) is a valid overpayment,
        // never blocked, clamped, or silently adjusted. See getSupplierBalanceOnly/
        // foldOpeningBalance for the one canonical balance calculation this feeds into everywhere
        // else in the app.
        return tx.supplierPayment.create({
          data: {
            supplierId: input.supplierId, kind, date: parseBusinessDate(input.date), amountUsd, amountCdf, usdSettlesCdf, cdfSettlesUsd, exchangeRate,
            method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "",
            branchId: input.branchId || null, affectsBranchBalance: !!input.branchId && kind === "payment", createdById: user.id, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency,
          },
        });
      });
    } catch (err) {
      if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
      throw err;
    }
    await audit(user.id, "create", supplierPaymentAuditEntity(kind), kind === "receive_cash"
      ? `Receive Cash ${paymentNumber(p.seq)}: ${supplier.name} · ${describePaymentAmounts(amountUsd, amountCdf, usdSettlesCdf, exchangeRate, cdfSettlesUsd)} · ${fmtDate(p.date)}${p.referenceNumber ? ` · ref ${p.referenceNumber}` : ""}${p.notes ? ` · ${p.notes}` : ""}`
      : `${supplier.name} · ${describePaymentAmounts(amountUsd, amountCdf, usdSettlesCdf, exchangeRate, cdfSettlesUsd)}`);
    revalidateSuppliers();
    revalidatePath("/finance");

    const admins = await resolveAdminTierUserIds();
    await notifyUsers(admins, {
      type: "supplier-payment-pending",
      title: `Payment awaiting approval — ${supplier.name}`,
      body: `${describePaymentAmounts(amountUsd, amountCdf, usdSettlesCdf, exchangeRate, cdfSettlesUsd)} recorded, not yet deducted from Available Cash.`,
      href: "/suppliers/payments",
    });
    return { ok: true, id: p.id };
  });
}

export type SupplierPaymentUpdateInput = SupplierPaymentInput & { id: string; version: number };

export async function updateSupplierPayment(input: SupplierPaymentUpdateInput) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "supplierPayment", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  // The settlement direction saved with the payment is never re-derived by an edit (2026-11-30); balances are recomputed from the row wherever they are folded.
  if (!input.supplierId) return { ok: false, error: "Supplier is required." };
  const amountError = validatePaymentAmounts(amountUsd, amountCdf, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) return { ok: false, error: "Supplier not found." };
  const existing = await prisma.supplierPayment.findUnique({ where: { id: input.id } });
  if (existing?.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to make changes." };
  const chargesCheck = existing?.kind === "receive_cash"
    ? { ok: true as const, charges: 0, chargesCurrency: defaultChargeCurrency(amountCdf, amountUsd) }
    : normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  if (existing) {
    const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
    if (existingBranchError) return existingBranchError;
  }
  const newBranchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
  if (newBranchError) return newBranchError;
  // Overpayment is always allowed here too — same rule as createSupplierPayment above.
  if (!existing) return { ok: false, error: "Payment not found." };
  // The saved cash treatment is kept unless the branch selection itself changes (lib/paymentTreatment.ts). Receive Cash is money in — never attributed.
  const attributesToBranch = existing.kind !== "receive_cash" && editedBranchTreatment(existing, input.branchId);
  const payerError = attributesToBranch ? await paidByBranchError(user, input.branchId || null) : null;
  if (payerError) return payerError;
  const claim = await prisma.supplierPayment.updateMany({
    where: { id: input.id, version: input.version, locked: false },
    data: { supplierId: input.supplierId, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, date: parseBusinessDate(input.date), amountUsd, amountCdf, exchangeRate, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", branchId: input.branchId || null, affectsBranchBalance: attributesToBranch, version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  const p = await prisma.supplierPayment.findUniqueOrThrow({ where: { id: input.id }, include: { supplier: true } });
  await auditChange(user.id, "update", supplierPaymentAuditEntity(p.kind), `${p.kind === "receive_cash" ? "Receive Cash · " : ""}${p.supplier.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)}${await treatmentNote(existing, p)}`, paymentSnapshot(existing), paymentSnapshot(p));
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true, id: p.id };
}

export async function deleteSupplierPayment(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.supplierPayment.findUnique({ where: { id }, include: { supplier: true } });
  if (!p) return { ok: false, error: "Payment not found." };
  if (p.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to delete." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, p.branchId);
  if (branchError) return branchError;
  // The unapproved payment's cancelled charge row goes with it (as for Transport / Driver payments): nothing left pointing at a payment that no longer exists.
  const gone = await prisma.$transaction(async (tx) => {
    const r = await tx.supplierPayment.deleteMany({ where: { id, locked: false } });
    if (r.count > 0) await removeCancelledChargeExpense(tx, "supplierPayment", id);
    return r;
  });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", supplierPaymentAuditEntity(p.kind), `${p.kind === "receive_cash" ? "Receive Cash · " : ""}${p.supplier.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)}`);
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true };
}

// Approving a payment is what actually deducts it from Available Cash and settles the
// supplier's Outstanding Balance (see getSupplierPaymentsTotal / getSuppliersWithBalances) —
// recording one only puts it in the pending queue. Mirrors approveReport/unlockReport's
// status+locked+approvedAt pattern.
export async function approveSupplierPayment(id: string) {
  return withPerf("action:approveSupplierPayment", async () => {
    const user = await requirePermission("suppliers", "approve");
    const existing = await prisma.supplierPayment.findUnique({ where: { id } });
    if (!existing) return { ok: false, error: "Payment not found." };
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
    if (branchError) return branchError;

    // Locked per-SUPPLIER (not the global Available Cash lock) — a supplier's outstanding balance
    // is its own concurrency domain, so approving payments to two different suppliers at the same
    // instant never blocks each other (see LOCK.SUPPLIER_BALANCE in lib/txRetry.ts). Available
    // Cash itself is never checked/blocked here (see the Negative Balance business rule); overpaying
    // the supplier is never checked/blocked either — this section's real job is just the
    // double-approval race. balanceBefore is still captured (pre-approval) purely for the audit
    // log's before/after figures below, not to gate the approval.
    let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
    let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
    try {
      await withAdvisoryLock(LOCK.SUPPLIER_BALANCE, existing.supplierId, async (tx) => {
        const current = await tx.supplierPayment.findUnique({ where: { id } });
        if (!current) throw new RejectedError("Payment not found.");
        if (current.status === "approved") throw new RejectedError("This payment was already approved.");

        balanceBefore = await getSupplierBalanceOnly(current.supplierId, tx);

        const claim = await tx.supplierPayment.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date() } });
        if (claim.count === 0) throw new RejectedError("This payment was already approved by someone else.");
        // Payment CHARGES (2026-10-30): the same transaction records them as ONE linked expense (the cash outflow), exactly once — see lib/paymentCharges.ts.
        chargeSync = await syncPaymentChargeExpense(tx, {
          sourceType: "supplierPayment", sourceId: id, charges: current.kind === "receive_cash" ? 0 : current.charges, currency: current.chargesCurrency as ChargeCurrency,
          date: current.date, ...chargeFundingFor("supplierPayment", current), method: current.method, reference: current.referenceNumber || paymentNumber(current.seq),
          label: `${current.kind === "receive_cash" ? "Receive Cash" : "Supplier payment"} ${paymentNumber(current.seq)}`, userId: user.id,
        });
      });
    } catch (err) {
      if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
      console.error(err);
      return { ok: false, error: "Something went wrong. Please try again." };
    }

    const p = await prisma.supplierPayment.findUniqueOrThrow({ where: { id }, include: { supplier: true } });
    await auditChargeSync(user.id, chargeSync, `${p.supplier.name} · ${paymentNumber(p.seq)} · ${money(p.charges, p.chargesCurrency as "CDF" | "USD")}`);
    const [balanceAfter, availableCashAfter] = await Promise.all([
      getSupplierBalanceOnly(p.supplierId),
      getAvailableCash(await getOverallCashCollected()),
    ]);
    await audit(
      user.id, "approve", supplierPaymentAuditEntity(p.kind),
      `${p.kind === "receive_cash" ? "Receive Cash · " : ""}${p.supplier.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)} · Outstanding CDF: ${money(balanceBefore.balanceCdf, "CDF")} → ${money(balanceAfter.balanceCdf, "CDF")}${await branchPaidNote(p.branchId, p.affectsBranchBalance)}${negativeBalanceNote(availableCashAfter.cdf, availableCashAfter.usd)}`,
    );
    revalidateSuppliers();
    revalidatePath("/finance");
    return { ok: true };
  });
}

export async function unapproveSupplierPayment(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.supplierPayment.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // The payment and its charges expense reverse together, in one transaction (2026-10-30).
  const [p, chargeSync] = await prisma.$transaction(async (tx) => {
    const row = await tx.supplierPayment.update({ where: { id }, data: { status: "pending", locked: false, approvedAt: null }, include: { supplier: true } });
    return [row, await cancelPaymentChargeExpense(tx, "supplierPayment", id, user.id)] as const;
  });
  await auditChargeSync(user.id, chargeSync, `${p.supplier.name} · ${paymentNumber(p.seq)}`);
  await audit(user.id, "unapprove", supplierPaymentAuditEntity(p.kind), `${p.kind === "receive_cash" ? "Receive Cash · " : ""}${p.supplier.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)}`);
  revalidateSuppliers();
  revalidatePath("/finance");
  return { ok: true };
}

// ---- Supplier Goods Settlements ----
// A supplier takes physical goods instead of a cash payment, reducing their outstanding balance
// by the goods' value — but only once approved (see approveSupplierGoodsSettlement).
//
// 2026-09-27 "Supplier Goods Settlement — Central Stock + Supplier balance": the itemized goods are
// now REAL. A settlement with product lines is `goodsAccounted`:
//   * the server computes the goods' value (Σ quantity × unit value, lib/goodsSettlementTotals) and
//     stores it, plus any additional amount the user typed, in amountCdf/amountUsd — the ONE pair
//     foldOpeningBalance already folds (settleGoodsSettlements, sign from lib/accountSigns.ts), so
//     the supplier's balance drops by the goods' value exactly once and no second formula exists;
//   * while the settlement is APPROVED the lines' quantities leave Central Stock — read live from
//     the approved lines (supplierSettlementOut in getWarehouseStockMaps), never a second write, so
//     approval can't deduct twice and unapproving restores the stock by construction. Like every
//     other Central stock-out (Goods Dispatch) it is never blocked by the current on-hand figure.
// A settlement WITHOUT lines is a plain cash-style record, and every settlement saved before this
// column existed (goodsAccounted = false) keeps its old behaviour: descriptive lines, amounts as
// typed, Central Stock untouched — no historical balance or stock figure changes.
// Draft/Submitted/Approved/Rejected/Cancelled, mirroring
// CompanyExpense's exact lifecycle (not the simpler Pending/Approved-only shape used by
// SupplierPayment/GoodsReceipt) specifically because it needs distinct Reject and Cancel
// terminal states. No branch is involved (2026-09-27 "Remove branch selection"): the settlement is
// between the supplier and the company and the stock leaves the ONE Central Branch — branchId is
// stored null; a settlement saved before then keeps the branch it was recorded under, as history
// only (its own branch-access gate still applies to that row — see checkSettlementBranchAccess).
// `value` is the agreed PER-UNIT value of goods taken for that product — the line's financial
// effect is Quantity × Value (see settlementLineData below), same convention as
// SupplierPurchaseLine.unitCost/BranchGoodsDispatchLine.unitPrice. Every line must be a
// REGISTERED product (productId) — the server takes the name from the Products table.
export type SupplierGoodsSettlementLineInput = { productId?: string; productName: string; quantity: number; value: number };
export type SupplierGoodsSettlementInput = {
  supplierId: string; date: string; currency: string; notes: string;
  // With product lines (2026-09-27): the ADDITIONAL settlement amount, on top of the goods' own
  // value — optional, either can be 0. The client never sends a total: the server sums the lines
  // and stores goods value + these amounts as the settlement's effect (see
  // validateGoodsSettlementInput). WITHOUT lines: the actual settlement effect exactly as before
  // (2026-09-08 — mirrors SupplierPayment's amountCdf/amountUsd: both real, either can be 0 but
  // not both). exchangeRate cross-converts each into the OTHER currency too
  // (applyCurrencySettlementDirection's "both" formula, same as Branch/Supplier Payment) —
  // required, and never today's current rate: always this settlement's own.
  amountCdf: number; amountUsd: number; exchangeRate?: number;
  // The goods taken, in ONE currency (`currency` above). Every line is a registered product; the
  // lines' value (Σ quantity × value) is computed on the server and is part of the settlement's
  // effect, and — once approved — their quantities leave Central Stock. Optional: a settlement can
  // still be saved with no line items, exactly like a plain cash Supplier Payment.
  lines: SupplierGoodsSettlementLineInput[];
};

function settlementLineData(l: SupplierGoodsSettlementLineInput) {
  return { productId: l.productId || null, productName: l.productName.trim(), quantity: l.quantity, unitValue: l.value, lineTotal: calculateLineTotal(l.quantity, l.value) };
}

// Shape/field validation plus the server-side value computation. No balance sufficiency check (a
// settlement is allowed regardless of the supplier's balance); the Central Stock sufficiency check
// runs inside each write's stock-locked transaction (checkCentralStockAvailability, 2026-10-07). The goods' value, the settlement's
// effect and each line's product name are all derived HERE from the Products table and the
// submitted quantities/values — never a client-supplied total.
async function validateGoodsSettlementInput(input: SupplierGoodsSettlementInput) {
  if (!input.supplierId) return { error: "Supplier is required." };
  if (!input.date) return { error: "Date is required." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  const additionalCdf = Number.isFinite(input.amountCdf) ? input.amountCdf : 0;
  const additionalUsd = Number.isFinite(input.amountUsd) ? input.amountUsd : 0;
  const rateError = input.exchangeRate ? validateOptionalExchangeRate(input.exchangeRate) : null;
  if (rateError) return { error: rateError };
  const rate = input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : null;
  const rawLines = (input.lines ?? []).filter((l) => l.productId || l.productName?.trim());
  for (const l of rawLines) {
    if (!l.productId) return { error: "Choose every product from the product list — goods settled to a supplier leave Central Stock, so each line must be a registered product." };
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) return { error: "Quantity must be greater than zero for every product." };
    if (!Number.isFinite(l.value) || l.value <= 0) return { error: "Each product's unit value must be greater than zero." };
  }
  const products = rawLines.length > 0 ? await prisma.product.findMany({ where: { id: { in: rawLines.map((l) => l.productId!) } }, select: { id: true, name: true } }) : [];
  const nameById = new Map(products.map((p) => [p.id, p.name]));
  for (const l of rawLines) if (!nameById.has(l.productId!)) return { error: `Product not found: ${l.productName?.trim() || l.productId}.` };
  const lines = rawLines.map((l) => ({ productId: l.productId!, productName: nameById.get(l.productId!)!, quantity: l.quantity, value: l.value }));
  const goodsCurrency: "CDF" | "USD" = input.currency;
  const goodsValue = goodsReturnedValue(lines.map((l) => ({ quantity: l.quantity, unitCost: l.value })));
  const error = goodsSettlementError({ goodsValue, hasLines: lines.length > 0, additionalCdf, additionalUsd, rate, goodsLabel: "goods taken" });
  if (error) return { error };
  const accounted = lines.length > 0;
  const effect = accounted ? settlementEffectAmounts(goodsValue, goodsCurrency, additionalCdf, additionalUsd) : { amountCdf: additionalCdf, amountUsd: additionalUsd };
  // totalValue/currency describe the itemized goods (see the type's own comment); without lines
  // they're derived from whichever amount is actually being settled, as before.
  const totalValue = accounted ? goodsValue : (effect.amountCdf > 0 ? effect.amountCdf : effect.amountUsd);
  const currency = accounted ? goodsCurrency : (effect.amountCdf > 0 ? "CDF" : "USD");
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) return { error: "Supplier not found." };
  return { date: parseBusinessDate(input.date), lines, totalValue, currency, amountCdf: effect.amountCdf, amountUsd: effect.amountUsd, goodsValue, accounted, supplier };
}

// A settlement recorded under a branch (historical rows only) keeps that branch's access gate; a
// branchless one — every settlement since 2026-09-27 — is a supplier/company record, gated by the
// suppliers module permission the calling action already required. Never checkBranchAccess(null),
// whose "company-wide = admin-tier only" rule belongs to CompanyExpense, not here.
async function checkSettlementBranchAccess(userId: string, roleKey: string | null | undefined, branchId: string | null) {
  return branchId ? checkBranchAccess(userId, roleKey, branchId) : null;
}

function describeSettlementLines(lines: unknown[]): string {
  return `${lines.length} line item${lines.length === 1 ? "" : "s"}`;
}

// Powers the form's live "Current Outstanding Balance" display — fetched the moment a supplier
// is selected/changed, from the exact same canonical balance function every other Supplier
// screen reads (getSupplierBalanceOnly), never a separate calculation.
// The "Available: N" figure the Goods Dispatch and Goods Settlement forms show beside each chosen
// product — the canonical Central Stock quantity for every product (getCentralStockAvailability).
// Courtesy only: the server-side gate in each write is the rule.
export async function getCentralStockAvailabilityAction(): Promise<Record<string, number>> {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (!(await hasPermission(user.id, "branches", "view")) && !(await hasPermission(user.id, "suppliers", "view")) && !(await hasPermission(user.id, "daily-reports", "create")) && !(await hasPermission(user.id, "customers", "create"))) throw new Error("You do not have permission to do this.");
  return getCentralStockAvailability();
}

export async function getSupplierBalanceForSettlement(supplierId: string) {
  await requirePermission("suppliers", "view");
  // currentRate is a convenience default for this form's own Exchange Rate field (editable,
  // never forced) — same company-wide ExchangeRate timeline getBranchGoodsBalanceForForm's own
  // currentRate already uses (2026-09-08).
  const [balance, rate] = await Promise.all([getSupplierBalanceOnly(supplierId), getCurrentExchangeRate()]);
  return { ...balance, currentRate: rate?.rate ?? null };
}

// Central Stock on-hand (the SAME figure the Central Stock screen shows — centralStockQuantity)
// for the given products, keyed by product name — used only for the approval audit line.
async function centralOnHandByProductName(client: PrismaOrTx, productIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const central = await getCentralBranch(client);
  if (!central || productIds.length === 0) return out;
  const [maps, products] = await Promise.all([
    getWarehouseStockMaps([central.id], client),
    client.product.findMany({ where: { id: { in: [...new Set(productIds)] } }, select: { id: true, name: true, openingQuantity: true } }),
  ]);
  const map = maps.get(central.id) ?? new Map<string, number>();
  for (const p of products) out.set(p.name, centralStockQuantity(map, p));
  return out;
}

export async function createSupplierGoodsSettlement(input: SupplierGoodsSettlementInput) {
  const user = await requirePermission("suppliers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const v = await validateGoodsSettlementInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  // CENTRAL STOCK GATE (2026-10-07): goods taken by the supplier leave Central Stock, so the
  // lines must fit what Central Stock holds — checked inside the same transaction that writes
  // them, under the Central Branch's stock lock (lock order: CREATE_DEDUP, then WAREHOUSE_STOCK).
  // A settlement with no goods lines (an amount-only settlement) touches no stock and takes no lock.
  const central = v.accounted ? await getCentralBranch() : null;
  if (v.accounted && !central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  const locks: [number, string][] = [[LOCK.CREATE_DEDUP, input.supplierId], ...(central ? [[LOCK.WAREHOUSE_STOCK, central.id] as [number, string]] : [])];
  let s;
  try {
    s = await withAdvisoryLocks(locks, async (tx) => {
      if (v.accounted) {
        const stock = await checkCentralStockAvailability(v.lines, { client: tx });
        if (!stock.ok) throw new RejectedError(stock.error);
      }
      // Two submissions are the same submission only when the header AND the goods match.
      const candidates = await tx.supplierGoodsSettlement.findMany({
        where: { supplierId: input.supplierId, date: v.date, amountCdf: v.amountCdf, amountUsd: v.amountUsd, createdAt: { gte: recentSubmitWindow() } },
        select: { lines: { select: { productId: true, quantity: true } } },
      });
      const incoming = settlementLinesSignature(v.lines);
      if (candidates.some((c) => settlementLinesSignature(c.lines) === incoming)) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.supplierGoodsSettlement.create({
        data: {
          supplierId: input.supplierId, branchId: null, date: v.date, currency: v.currency, totalValue: v.totalValue, notes: input.notes || "",
          amountCdf: v.amountCdf, amountUsd: v.amountUsd, exchangeRate: input.exchangeRate ?? null, goodsAccounted: v.accounted,
          createdById: user.id,
          lines: { create: v.lines.map(settlementLineData) },
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "SupplierGoodsSettlement", `${goodsSettlementNumber(s.seq)}: ${v.supplier.name} · ${describePaymentAmounts(v.amountUsd, v.amountCdf, true, input.exchangeRate ?? null, true)} (draft)${v.lines.length ? ` · ${describeSettlementLines(v.lines)} · goods ${money(v.goodsValue, v.currency as "CDF" | "USD")}` : ""}`);
  revalidateSuppliers();
  return { ok: true, id: s.id };
}

export async function updateSupplierGoodsSettlement(input: SupplierGoodsSettlementInput & { id: string; version: number }) {
  const user = await requirePermission("suppliers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "supplierGoodsSettlement", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (!["draft", "rejected"].includes(existing.status)) return { ok: false, error: "Only draft or rejected settlements can be edited." };
  const existingBranchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  const v = await validateGoodsSettlementInput(input);
  if ("error" in v) return { ok: false, error: v.error };

  // CENTRAL STOCK GATE (2026-10-07) — same as createSupplierGoodsSettlement: the edited lines must
  // fit Central Stock, checked inside the same stock-locked transaction that rewrites them.
  const central = v.accounted ? await getCentralBranch() : null;
  if (v.accounted && !central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  const runUpdate = async (tx: PrismaOrTx) => {
      if (v.accounted) {
        const stock = await checkCentralStockAvailability(v.lines, { client: tx });
        if (!stock.ok) throw new RejectedError(stock.error);
      }
      // The version check must be the WHERE clause of the actual write, not a separate read
      // beforehand — otherwise two concurrent saves can both pass a prior check before either
      // commits (see STALE_VERSION_ERROR's comment for the bug this closes).
      const claim = await tx.supplierGoodsSettlement.updateMany({
        where: { id: input.id, version: input.version, status: { in: ["draft", "rejected"] } },
        data: {
          // branchId is deliberately NOT written: a historical row keeps the branch it was recorded under.
          supplierId: input.supplierId, date: v.date, currency: v.currency, totalValue: v.totalValue, notes: input.notes || "",
          amountCdf: v.amountCdf, amountUsd: v.amountUsd, exchangeRate: input.exchangeRate ?? null, goodsAccounted: v.accounted,
          // Editing a rejected settlement resets it to draft, same rule as CompanyExpense.
          status: "draft", rejectedById: null, rejectedAt: null, rejectionReason: "",
          version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await tx.supplierGoodsSettlementLine.deleteMany({ where: { settlementId: input.id } });
      if (v.lines.length > 0) await tx.supplierGoodsSettlementLine.createMany({ data: v.lines.map((l) => ({ settlementId: input.id, ...settlementLineData(l) })) });
      return tx.supplierGoodsSettlement.findUniqueOrThrow({ where: { id: input.id } });
  };
  let s;
  try {
    s = central ? await withAdvisoryLock(LOCK.WAREHOUSE_STOCK, central.id, runUpdate) : await prisma.$transaction(runUpdate);
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "update", "SupplierGoodsSettlement", `${goodsSettlementNumber(s.seq)}: ${v.supplier.name} · ${describePaymentAmounts(v.amountUsd, v.amountCdf, true, input.exchangeRate ?? null, true)}${v.lines.length ? ` · ${describeSettlementLines(v.lines)} · goods ${money(v.goodsValue, v.currency as "CDF" | "USD")}` : ""}`);
  revalidateSuppliers();
  return { ok: true, id: s.id };
}

export async function submitSupplierGoodsSettlement(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id }, include: { supplier: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (existing.status !== "draft") return { ok: false, error: "Only draft settlements can be submitted." };
  const branchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.supplierGoodsSettlement.update({ where: { id }, data: { status: "submitted", submittedAt: new Date() } });
  await audit(user.id, "submit", "SupplierGoodsSettlement", `${goodsSettlementNumber(existing.seq)}: ${existing.supplier.name} submitted for approval`);
  revalidateSuppliers();
  return { ok: true };
}

// The real commitment point — a submitted settlement has no effect on the supplier's outstanding
// balance or on Central Stock until this runs. Approving flips the status under the supplier's
// advisory lock with a compare-and-swap; both effects are READ from that approved status (the
// balance fold reads the stored amounts, supplierSettlementOut in getWarehouseStockMaps reads the
// lines), so they land together in the one commit, exactly once, and a repeated or concurrent
// approval loses the compare-and-swap and changes nothing. A settlement is always allowed
// regardless of the supplier's current balance — settling more than what's owed (or settling while
// already in credit) is a valid overpayment, never blocked, clamped, or silently adjusted (same
// rule as Supplier/Branch Payments). Since 2026-10-07 (owner decision) the Central Stock stock-out
// IS gated: approval is where supplierSettlementOut starts counting, so the lines are checked
// against Central Stock inside the same transaction, under the Central Branch's stock lock as well
// as the supplier's (fixed order SUPPLIER_BALANCE then WAREHOUSE_STOCK) — two approvals racing
// for the same units serialize and the second is refused (checkCentralStockAvailability). Also
// validated inside the transaction: the stored settlement still matches its lines — every line a
// registered product and the stored goods value equal to Σ quantity × unit value.
export async function approveSupplierGoodsSettlement(id: string) {
  const user = await requirePermission("suppliers", "approve");
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id }, include: { supplier: true, lines: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  const branchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
  let stockBefore = new Map<string, number>();
  const central = existing.goodsAccounted ? await getCentralBranch() : null;
  if (existing.goodsAccounted && !central) return { ok: false, error: "No Central Branch is configured, so the settled goods can't be deducted from Central Stock." };
  const locks: [number, string][] = [[LOCK.SUPPLIER_BALANCE, existing.supplierId], ...(central ? [[LOCK.WAREHOUSE_STOCK, central.id] as [number, string]] : [])];
  try {
    await withAdvisoryLocks(locks, async (tx) => {
      const current = await tx.supplierGoodsSettlement.findUnique({ where: { id }, include: { lines: true } });
      if (!current) throw new RejectedError("Settlement not found.");
      if (current.status !== "submitted") throw new RejectedError("Only submitted settlements can be approved.");
      if (current.goodsAccounted) {
        // The stock deduction and the balance effect both come from what is STORED — refuse to
        // approve a settlement whose lines no longer support them.
        if (current.lines.length === 0 || current.lines.some((l) => !l.productId)) throw new RejectedError("This settlement's goods must all be registered products before it can be approved — edit it and choose each product from the list.");
        const linesValue = goodsReturnedValue(current.lines.map((l) => ({ quantity: l.quantity, unitCost: l.unitValue })));
        if (linesValue - current.totalValue > 1e-6 || current.totalValue - linesValue > 1e-6) throw new RejectedError("This settlement's goods value doesn't match its lines — edit and save it again before approving.");
        if (!(await getCentralBranch(tx))) throw new RejectedError("No Central Branch is configured, so the settled goods can't be deducted from Central Stock.");
        // CENTRAL STOCK GATE — the decisive, serialized check (see this function's comment).
        const stock = await checkCentralStockAvailability(current.lines, { client: tx });
        if (!stock.ok) throw new RejectedError(stock.error);
        stockBefore = await centralOnHandByProductName(tx, current.lines.map((l) => l.productId!));
      }

      balanceBefore = await getSupplierBalanceOnly(current.supplierId, tx);

      const claim = await tx.supplierGoodsSettlement.updateMany({ where: { id, status: "submitted" }, data: { status: "approved", approvedById: user.id, approvedAt: new Date() } });
      if (claim.count === 0) throw new RejectedError("This settlement was already processed by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  const balanceAfter = await getSupplierBalanceOnly(existing.supplierId);
  let stockNote = "";
  if (existing.goodsAccounted) {
    const stockAfter = await centralOnHandByProductName(prisma, existing.lines.flatMap((l) => (l.productId ? [l.productId] : [])));
    stockNote = ` · Central Stock: ${[...stockAfter.entries()].map(([name, after]) => `${name} ${fmtQty(stockBefore.get(name) ?? 0)} → ${fmtQty(after)}`).join(", ")}`;
  }
  await audit(
    user.id, "approve", "SupplierGoodsSettlement",
    `${goodsSettlementNumber(existing.seq)}: ${existing.supplier.name} · ${describePaymentAmounts(existing.amountUsd, existing.amountCdf, true, existing.exchangeRate, true)}${existing.lines.length ? ` · ${describeSettlementLines(existing.lines)}` : ""}${stockNote} · Outstanding CDF: ${money(balanceBefore.balanceCdf, "CDF")} → ${money(balanceAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(balanceBefore.balanceUsd, "USD")} → ${money(balanceAfter.balanceUsd, "USD")}`,
  );
  revalidateSuppliers();
  return { ok: true };
}

// Same "back to editable" escape hatch as unapproveBranchGoodsDispatch — reverts to "submitted"
// (not all the way to "draft"), so the settlement isn't silently editable again without a
// second explicit step: reject it first, then edit. Mirrors the identical 5-state
// draft/submitted/approved/rejected/cancelled lifecycle both features share.
export async function unapproveSupplierGoodsSettlement(id: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id }, include: { supplier: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (existing.status !== "approved") return { ok: false, error: "Only approved settlements can be unapproved." };
  const branchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
  try {
    await withAdvisoryLock(LOCK.SUPPLIER_BALANCE, existing.supplierId, async (tx) => {
      const current = await tx.supplierGoodsSettlement.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Settlement not found.");
      if (current.status !== "approved") throw new RejectedError("Only approved settlements can be unapproved.");
      balanceBefore = await getSupplierBalanceOnly(current.supplierId, tx);
      const claim = await tx.supplierGoodsSettlement.updateMany({ where: { id, status: "approved" }, data: { status: "submitted", approvedById: null, approvedAt: null } });
      if (claim.count === 0) throw new RejectedError("This settlement was already changed by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  const balanceAfter = await getSupplierBalanceOnly(existing.supplierId);
  const cur = existing.currency as "CDF" | "USD";
  const beforeInCurrency = cur === "USD" ? balanceBefore.balanceUsd : balanceBefore.balanceCdf;
  const afterInCurrency = cur === "USD" ? balanceAfter.balanceUsd : balanceAfter.balanceCdf;
  await audit(
    user.id, "unapprove", "SupplierGoodsSettlement",
    `${goodsSettlementNumber(existing.seq)}: ${existing.supplier.name} · ${money(existing.totalValue, cur)} restored to editable (reject then edit to change it)${existing.goodsAccounted ? " · settled goods returned to Central Stock" : ""} · Outstanding ${cur}: ${money(beforeInCurrency, cur)} → ${money(afterInCurrency, cur)}`,
  );
  revalidateSuppliers();
  return { ok: true };
}

export async function rejectSupplierGoodsSettlement(id: string, reason?: string) {
  const user = await requirePermission("suppliers", "approve");
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id }, include: { supplier: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (existing.status !== "submitted") return { ok: false, error: "Only submitted settlements can be rejected." };
  const branchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.supplierGoodsSettlement.update({ where: { id }, data: { status: "rejected", rejectedById: user.id, rejectedAt: new Date(), rejectionReason: reason || "" } });
  await audit(user.id, "reject", "SupplierGoodsSettlement", `${goodsSettlementNumber(existing.seq)}: ${existing.supplier.name} rejected${reason ? ` — ${reason}` : ""}`);
  revalidateSuppliers();
  return { ok: true };
}

export async function cancelSupplierGoodsSettlement(id: string, reason?: string) {
  const user = await requirePermission("suppliers", "edit");
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id }, include: { supplier: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (!["draft", "submitted"].includes(existing.status)) return { ok: false, error: "Only draft or submitted settlements can be cancelled." };
  const branchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.supplierGoodsSettlement.update({ where: { id }, data: { status: "cancelled", cancelledById: user.id, cancelledAt: new Date(), cancellationReason: reason || "" } });
  await audit(user.id, "cancel", "SupplierGoodsSettlement", `${goodsSettlementNumber(existing.seq)}: ${existing.supplier.name} cancelled${reason ? ` — ${reason}` : ""}`);
  revalidateSuppliers();
  return { ok: true };
}

export async function deleteSupplierGoodsSettlement(id: string, password: string) {
  const user = await requirePermission("suppliers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.supplierGoodsSettlement.findUnique({ where: { id }, include: { supplier: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (!["draft", "rejected", "cancelled"].includes(existing.status)) return { ok: false, error: "Only draft, rejected, or cancelled settlements can be deleted." };
  const branchError = await checkSettlementBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  const gone = await prisma.supplierGoodsSettlement.deleteMany({ where: { id, status: existing.status } });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "SupplierGoodsSettlement", `${goodsSettlementNumber(existing.seq)}: ${existing.supplier.name} deleted`);
  revalidateSuppliers();
  return { ok: true };
}

export async function getSupplierDetailAction(supplierId: string) {
  await requirePermission("suppliers", "view");
  return getSupplierDetailData(supplierId);
}

// Powers the "Load more" button on Purchases/Payments/Goods Received — each list page's first
// 300 rows are still fetched server-side exactly as before; these fetch subsequent pages the
// same PAGE_SIZE at a time so older records are never silently hidden once a supplier/branch
// passes the original hardcoded cap.
const SUPPLIER_LIST_PAGE_SIZE = 300;

export async function getSupplierPurchasesPage(offset: number, filters: SupplierPurchasesExportFilters = {}) {
  await requirePermission("suppliers", "view");
  const [purchases, balanceSupplierIds] = await Promise.all([
    prisma.supplierPurchase.findMany({
    where: supplierPurchasesWhere(filters),
      orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, declarer: true, createdBy: true, lines: true, transports: { select: { id: true, transporterName: true, amount: true, currency: true, lineAllocated: true } } },
      skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
    }),
    getSupplierIdsWithBalance(),
  ]);
  const hasMore = purchases.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = purchases.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((p) => ({
    id: p.id, version: p.version, supplierId: p.supplierId, supplierName: p.supplier.name, date: fmtDateInput(p.date), invoiceNumber: p.invoiceNumber,
    totalAmount: p.totalAmount, currency: p.currency, exchangeRate: p.exchangeRate, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    dueDate: p.dueDate ? fmtDateInput(p.dueDate) : null, attachment: p.attachment, goodsReceiptId: p.goodsReceiptId, declarerId: p.declarerId, declarerName: p.declarer?.name ?? null,
    lines: p.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: l.transportCost })),
    supplierHasBalance: balanceSupplierIds.has(p.supplierId),
    voided: !!p.voidedAt, voidReason: p.voidReason, transports: p.transports,
  }));
  return { items, hasMore };
}

export async function getSupplierPaymentsPage(offset: number, filters: SupplierPaymentsExportFilters = {}) {
  const user = await requirePermission("suppliers", "view");
  // branchWhere(access) — a branch-restricted user's first page (the page's own server
  // component query) already applies this; without it here too, "Load more" past page 1 would
  // silently leak every other branch's payments to them.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const payments = await prisma.supplierPayment.findMany({
    where: supplierPaymentsWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, createdBy: true, branch: true },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = payments.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = payments.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((p) => ({
    id: p.id, version: p.version, seq: p.seq, supplierId: p.supplierId, supplierName: p.supplier.name, date: fmtDateInput(p.date),
    amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—", charges: p.charges, chargesCurrency: p.chargesCurrency,
    status: p.status, locked: p.locked, branchId: p.branchId, branchName: p.branch?.name ?? null, affectsBranchBalance: p.affectsBranchBalance, kind: p.kind,
  }));
  return { items, hasMore };
}

export async function getGoodsReceiptsPage(offset: number, filters: GoodsReceivedExportFilters = {}) {
  const user = await requirePermission("suppliers", "view");
  // Same branch-scoping gap as getSupplierPaymentsPage above — this page's own initial query
  // already applies branchWhere(access); "Load more" must match it exactly.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const receipts = await prisma.goodsReceipt.findMany({
    where: goodsReceivedWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, branch: true, createdBy: true, declarer: true, receipts: { include: { product: true } }, purchases: { select: { id: true } } },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = receipts.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = receipts.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((r) => ({
    id: r.id, date: fmtDateInput(r.date), supplierId: r.supplierId, supplierName: r.supplier.name, branchId: r.branchId, branchName: r.branch.name,
    note: r.note, attachment: r.attachment, createdByName: r.createdBy?.name ?? "—", status: r.status, locked: r.locked,
    hasLinkedPurchase: r.purchases.length > 0, linkedPurchaseId: r.purchases[0]?.id ?? null, declarerId: r.declarerId, declarerName: r.declarer?.name ?? null,
    lines: r.receipts.map((l) => ({ productId: l.productId, productName: l.product.name, quantity: l.quantity })),
  }));
  return { items, hasMore };
}

// The "Load more" counterpart to the goods-settlement page's own hard-capped (take: 300) initial
// query — without this, a branch/supplier pair with more than 300 settlements had no way to ever
// see the rest (Phase 3 Item 9).
export async function getGoodsSettlementsPage(offset: number, filters: GoodsSettlementsExportFilters = {}) {
  const user = await requirePermission("suppliers", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const settlements = await prisma.supplierGoodsSettlement.findMany({
    where: goodsSettlementsWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, branch: { select: { name: true } }, lines: true },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = settlements.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = settlements.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((s) => ({
    id: s.id, version: s.version, seq: s.seq, supplierId: s.supplierId, supplierName: s.supplier.name, branchName: s.branch?.name ?? null,
    date: fmtDateInput(s.date), currency: s.currency, totalValue: s.totalValue, notes: s.notes, status: s.status,
    amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate, goodsAccounted: s.goodsAccounted,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, value: l.unitValue, lineTotal: l.lineTotal })),
  }));
  return { items, hasMore };
}


// The full-filtered-dataset counterpart to getGoodsSettlementsPage above, mirroring
// getGoodsReceivedExportData's own comment: GoodsSettlementsTable's totals row and Export
// toolbar must reflect every matching row, not just whatever pages have been "Load more"'d into
// the browser so far. Filter semantics mirror the table's own client-side filter exactly.
export async function getGoodsSettlementsExportData(filters: GoodsSettlementsExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: Date; supplierName: string; branchName: string; totalValue: number; currency: string; amountCdf: number; amountUsd: number; exchangeRate: number | null; lineCount: number; goodsSummary: string; status: string; notes: string }[];
}> {
  const user = await requirePermission("suppliers", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = goodsSettlementsWhere(filters, access);
  const settlements = await prisma.supplierGoodsSettlement.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, branch: true, lines: true }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = settlements.map((s) => {
    // Legacy rows (amountCdf===amountUsd===0, the column default before the 2026-09-08
    // dual-currency redesign) fall back to the old single-currency totalValue/currency reading —
    // same fallback settleGoodsSettlements (lib/metrics.ts) uses for the balance math.
    const isLegacy = s.amountCdf === 0 && s.amountUsd === 0;
    const rowCdf = isLegacy ? (s.currency === "CDF" ? s.totalValue : 0) : s.amountCdf;
    const rowUsd = isLegacy ? (s.currency === "USD" ? s.totalValue : 0) : s.amountUsd;
    totalCdf += rowCdf;
    totalUsd += rowUsd;
    // Compact "Product ×Qty" summary (2026-09-09) — the goods a settlement actually covers were
    // previously invisible from this export (only lineCount, a bare number, was exposed) even
    // though `lines` was already being fetched above; this was a missing field in the returned
    // row, never a missing relationship or query.
    const goodsSummary = s.lines.length > 0 ? s.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ") : "—";
    return { seq: s.seq, date: s.date, supplierName: s.supplier.name, branchName: s.branch?.name ?? "—", totalValue: s.totalValue, currency: s.currency, amountCdf: rowCdf, amountUsd: rowUsd, exchangeRate: s.exchangeRate, lineCount: s.lines.length, goodsSummary, status: s.status, notes: s.notes };
  });
  return { totalCdf, totalUsd, rows };
}

// The "Load more" counterpart to the Branch Goods Dispatch page's own hard-capped (take: 300)
// initial query — without this, a branch with more than 300 dispatches ever had no way to see
// the rest (matching the exact bug class already fixed for Supplier Purchases/Payments/Goods
// Received/Goods Settlements).
export async function getBranchGoodsDispatchesPage(offset: number, filters: BranchGoodsDispatchExportFilters = {}) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  // receivedAt is the instant the branch confirmed receipt — its calendar day is read in the
  // business timezone (businessDateOfInstant), never with the UTC-getter business-date formatter.
  const tz = await getConfiguredTimezone();
  const dispatches = await prisma.branchGoodsDispatch.findMany({
    where: branchGoodsDispatchesWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, warehouse: true, lines: true, receivedBy: { select: { name: true } } },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = dispatches.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = dispatches.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((d) => ({
    id: d.id, version: d.version, seq: d.seq, branchId: d.branchId, branchName: d.branch.name,
    warehouseId: d.warehouseId, warehouseName: d.warehouse ? warehouseDisplayName(d.warehouse.name, d.warehouse.type) : null,
    date: fmtDateInput(d.date), currency: d.currency, totalValue: d.totalValue, exchangeRate: d.exchangeRate, notes: d.notes, status: d.status,
    lines: d.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    receivedAt: d.receivedAt ? businessDateOfInstant(d.receivedAt, tz) : null, receivedByName: d.receivedBy?.name ?? null,
  }));
  return { items, hasMore };
}


// The full-filtered-dataset counterpart to getBranchGoodsDispatchesPage above — used by
// BranchDispatchesTable for BOTH its totals row and its Export toolbar, never for the on-screen
// paginated list itself. Filter semantics mirror the table's own client-side filter exactly.
export async function getBranchGoodsDispatchesExportData(filters: BranchGoodsDispatchExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: Date; branchName: string; warehouseName: string | null; totalValue: number; currency: string; exchangeRate: number | null; usdAmount: number; cdfAmount: number; lineCount: number; goodsSummary: string; status: string; notes: string }[];
}> {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = branchGoodsDispatchesWhere(filters, access);
  const dispatches = await prisma.branchGoodsDispatch.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, warehouse: true, lines: true }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = dispatches.map((d) => {
    // usdAmount/cdfAmount (2026-09-09) — the dispatch's REAL dual-currency effect via its own
    // stored exchangeRate (never today's), the exact same shared applyCurrencySettlementDirection
    // "both" formula foldBranchGoodsBalance uses for the balance math — never a second formula.
    // Replaces the old native-amount + informational "Equivalent" string pair with two real
    // numeric columns, matching PurchasesTable/PaymentsTable/GoodsSettlementsTable's own shape.
    const applied = applyCurrencySettlementDirection(d.currency === "CDF" ? d.totalValue : 0, d.currency === "USD" ? d.totalValue : 0, "both", d.exchangeRate);
    totalCdf += applied.cdf; totalUsd += applied.usd;
    const goodsSummary = d.lines.length > 0 ? d.lines.map((l) => `${l.productName} ×${l.quantity}`).join(", ") : "—";
    return { seq: d.seq, date: d.date, branchName: d.branch.name, warehouseName: d.warehouse ? warehouseDisplayName(d.warehouse.name, d.warehouse.type) : null, totalValue: d.totalValue, currency: d.currency, exchangeRate: d.exchangeRate, usdAmount: applied.usd, cdfAmount: applied.cdf, lineCount: d.lines.length, goodsSummary, status: d.status, notes: d.notes };
  });
  return { totalCdf, totalUsd, rows };
}

// fetchMergedBranchPayments/BranchPaymentMergedRow live in lib/branchPaymentsList.ts (2026-09-23
// "Fix duplicate Branch Payment display") so the Branch Payments page's own initial query and the
// "Load more"/totals/export below read the exact same function — never a second copy of the query.

// The "Load more" counterpart to the Branch Payments page's own hard-capped (take: 300, on EACH
// of the two merged sources) initial query. Re-fetches BOTH sources up to `offset + PAGE_SIZE`
// each time (rather than a per-source cursor) so the two independently-sorted streams always
// merge into a correct, deterministic combined order — cheap at this app's real data volumes,
// and self-correcting on every call rather than accumulating drift.
const BRANCH_PAYMENT_PAGE_SIZE = 300;

export async function getBranchPaymentsPage(offset: number, filters: BranchPaymentsExportFilters = {}) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  // A filtered list has to be filtered BEFORE it is paged (the two merged sources can't be
  // pre-limited without knowing which rows will match), so it reads the same full merged set the
  // totals/export already read for the same filters; the unfiltered list is unchanged.
  const hasFilters = !!(filters.q || filters.from || filters.to || (filters.status && filters.status !== "all") || (filters.branchId && filters.branchId !== "all"));
  const merged = hasFilters
    ? (await fetchMergedBranchPayments(access, SUPPLIER_LIST_EXPORT_CAP)).filter((r) => branchPaymentMatches(r, filters))
    : await fetchMergedBranchPayments(access, offset + BRANCH_PAYMENT_PAGE_SIZE + 1);
  const hasMore = merged.length > offset + BRANCH_PAYMENT_PAGE_SIZE;
  const items = merged.slice(offset, offset + BRANCH_PAYMENT_PAGE_SIZE);
  return { items, hasMore };
}

// ONE filter predicate shared by getBranchPaymentsPage (the on-screen list) and
// getBranchPaymentsExportData (totals + export).
function branchPaymentMatches(r: BranchPaymentMergedRow, filters: BranchPaymentsExportFilters): boolean {
  if (filters.branchId && filters.branchId !== "all" && r.branchId !== filters.branchId) return false;
  if (filters.status && filters.status !== "all" && r.status !== filters.status) return false;
  if (filters.q && !`${r.branchName} ${r.referenceNumber} ${r.method}`.toLowerCase().includes(filters.q.toLowerCase())) return false;
  if (filters.from && parseBusinessDate(r.date) < parseBusinessDate(filters.from)) return false;
  if (filters.to && parseBusinessDate(r.date) > parseBusinessDate(filters.to)) return false;
  return true;
}

export type BranchPaymentsExportFilters = { q?: string; status?: string; from?: string; to?: string; branchId?: string };

// The full-filtered-dataset counterpart to getBranchPaymentsPage above — used by
// BranchPaymentsTable for both its totals row and its Export toolbar. Reference (Daily Report)
// rows are excluded from the total, matching the table's own existing rule (they represent the
// branch's separate daily cash collection, not a real payment toward the goods-ledger balance).
export async function getBranchPaymentsExportData(filters: BranchPaymentsExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: string; branchName: string; amountCdf: number; amountUsd: number; settlementDirection: SettlementDirection; flowDirection: string; exchangeRate: number | null; method: string; referenceNumber: string; status: string; createdByName: string; isReference: boolean }[];
}> {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const merged = await fetchMergedBranchPayments(access, SUPPLIER_LIST_EXPORT_CAP);
  const filtered = merged.filter((r) => branchPaymentMatches(r, filters));
  let totalCdf = 0, totalUsd = 0;
  for (const r of filtered) { if (!r.isReference) { totalCdf += r.amountCdf; totalUsd += r.amountUsd; } }
  return {
    totalCdf, totalUsd,
    rows: filtered.map((r) => ({ seq: r.seq, date: r.date, branchName: r.branchName, amountCdf: r.amountCdf, amountUsd: r.amountUsd, settlementDirection: r.settlementDirection as SettlementDirection, flowDirection: r.flowDirection, exchangeRate: r.exchangeRate, method: r.method, referenceNumber: r.referenceNumber, status: r.status, createdByName: r.createdByName, isReference: r.isReference })),
  };
}

// "Load more"/totals/export for Give Cash (BranchCashGiven) — 2026-09-22 "Branch Payment vs Give
// Cash — completely separate lists". BranchCashGiven is its own Prisma model (never merged with
// BranchPayment anywhere — see fetchMergedBranchPayments above, which only ever reads
// branchPayment/dailyReport), so this query can structurally never return a Branch Payment row.
// Same Page/ExportData pair shape as getBranchGoodsSettlementsPage/ExportData — a single-model
// list needs no merge step the way Branch Payments does.
export async function getBranchCashGivenPage(offset: number, filters: BranchCashGivenExportFilters = {}) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const given = await prisma.branchCashGiven.findMany({
    where: branchCashGivenWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = given.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = given.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((g) => ({
    id: g.id, seq: g.seq, branchId: g.branchId, branchName: g.branch.name, date: fmtDateInput(g.date),
    amountCdf: g.amountCdf, amountUsd: g.amountUsd, exchangeRate: g.exchangeRate,
    method: g.method, referenceNumber: g.referenceNumber, notes: g.notes, createdByName: g.createdBy?.name ?? "—",
    version: g.version, status: g.status, locked: g.locked, charges: g.charges, chargesCurrency: g.chargesCurrency,
  }));
  return { items, hasMore };
}

// The full-filtered-dataset counterpart to getBranchCashGivenPage above — used by
// BranchCashGivenTable for both its totals row and its Export toolbar, same convention as every
// other list's *ExportData action (never just the currently-loaded page(s)).
export async function getBranchCashGivenExportData(filters: BranchCashGivenExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: string; branchName: string; amountCdf: number; amountUsd: number; exchangeRate: number | null; method: string; referenceNumber: string; createdByName: string; status: string }[];
}> {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = branchCashGivenWhere(filters, access);
  const given = await prisma.branchCashGiven.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, createdBy: true }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = given.map((g) => {
    if (g.status === "approved") { totalCdf += g.amountCdf; totalUsd += g.amountUsd; } // only APPROVED records are 'given' — a pending one has moved nothing
    return { seq: g.seq, date: fmtDateInput(g.date), branchName: g.branch.name, amountCdf: g.amountCdf, amountUsd: g.amountUsd, exchangeRate: g.exchangeRate, method: g.method, referenceNumber: g.referenceNumber, createdByName: g.createdBy?.name ?? "—", status: g.status };
  });
  return { totalCdf, totalUsd, rows };
}

// Safety ceiling for full-dataset export/total queries only — a single deliberate export click,
// never a background job, so this stays generous but bounded rather than literally unlimited.
const SUPPLIER_LIST_EXPORT_CAP = 50_000;

// The full-filtered-dataset counterpart to getSupplierPurchasesPage/getSupplierPaymentsPage/
// getGoodsReceiptsPage above — used by PurchasesTable/PaymentsTable/GoodsReceivedTable for BOTH
// their totals row and their Export toolbar, never for the on-screen paginated list itself (which
// keeps its existing "Load more" behavior unchanged). Without this, both totals and exports only
// ever reflected whichever page(s) had been loaded into the browser so far — silently wrong (or
// incomplete) the moment a supplier/branch's real record count passed one page. Filter semantics
// (case-insensitive substring match, from/to as a closed [00:00, 23:59:59] day range) deliberately
// mirror each table's own existing client-side filter exactly, so "UI total = export total" holds
// for identical filter values on both sides.

export async function getSupplierPurchasesExportData(filters: SupplierPurchasesExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { date: string; supplierName: string; declarerName: string | null; invoiceNumber: string; dueDate: string | null; totalAmount: number; currency: string; exchangeRate: number | null; usdAmount: number; cdfAmount: number; createdByName: string; voided: boolean }[];
}> {
  await requirePermission("suppliers", "view");
  const where = supplierPurchasesWhere(filters);
  const purchases = await prisma.supplierPurchase.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, declarer: true, createdBy: true }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = purchases.map((p) => {
    // usdAmount/cdfAmount (2026-09-09) — the purchase's REAL dual-currency effect via its own
    // stored exchangeRate (never today's), the exact same shared applyCurrencySettlementDirection
    // "both" formula settlePurchases (lib/metrics.ts) and the Statement of Account use — never a
    // second formula. Replaces the old native-amount + informational "Equivalent" string pair
    // (both purely display) with two real numeric columns, matching PaymentsTable/
    // GoodsSettlementsTable's own dual-currency shape.
    const applied = applyCurrencySettlementDirection(p.currency === "CDF" ? p.totalAmount : 0, p.currency === "USD" ? p.totalAmount : 0, "both", p.exchangeRate);
    if (!p.voidedAt) { totalCdf += applied.cdf; totalUsd += applied.usd; }
    return { date: fmtDateInput(p.date), supplierName: p.supplier.name, declarerName: p.declarer?.name ?? null, invoiceNumber: p.invoiceNumber, dueDate: p.dueDate ? fmtDateInput(p.dueDate) : null, totalAmount: p.totalAmount, currency: p.currency, exchangeRate: p.exchangeRate, usdAmount: applied.usd, cdfAmount: applied.cdf, createdByName: p.createdBy?.name ?? "—", voided: !!p.voidedAt };
  });
  return { totalCdf, totalUsd, rows };
}


export async function getSupplierPaymentsExportData(filters: SupplierPaymentsExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: string; supplierName: string; amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; method: string; referenceNumber: string; branchName: string | null; status: string; createdByName: string; kind: string }[];
}> {
  const user = await requirePermission("suppliers", "view");
  // Same branch-scoping requirement as getSupplierPaymentsPage — an export/total must never
  // include payments from a branch this user can't see on-screen.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = supplierPaymentsWhere(filters, access);
  const payments = await prisma.supplierPayment.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, createdBy: true, branch: true }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = payments.map((p) => {
    // `where` above already scopes to exactly one SupplierPayment.kind (see supplierPaymentsWhere,
    // lib/listFilters.ts — every caller of this function passes its own fixed `kind`), so this is
    // simply the total amount paid/received for THAT kind, never netted against the other one —
    // there is nothing of the other kind in `payments` to net against (2026-09-22 "Pay Supplier vs
    // Receive Cash — completely separate lists"; before the split this summed a signed amount, using
    // the account-sign helper, to net a Receive Cash off a mixed total).
    totalCdf += p.amountCdf; totalUsd += p.amountUsd;
    return { seq: p.seq, date: fmtDateInput(p.date), supplierName: p.supplier.name, amountCdf: p.amountCdf, amountUsd: p.amountUsd, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate, method: p.method, referenceNumber: p.referenceNumber, branchName: p.branch?.name ?? null, status: p.status, createdByName: p.createdBy?.name ?? "—", kind: p.kind };
  });
  return { totalCdf, totalUsd, rows };
}

// Declarer Payment — the exact Page/Export pair as getSupplierPaymentsPage/
// getSupplierPaymentsExportData above, never a second formula/shape. DeclarerPayment has no
// branch-scoping requirement the way SupplierPayment's branchWhere(access) does (a Declarer
// Payment's optional branchId is purely descriptive, not an access boundary — see
// checkBranchAccess's own call sites in createDeclarerPayment/updateDeclarerPayment, which only
// gate WRITES, not reads), so both of these are unfiltered by branch, matching how
// getDeclarersWithBalances/getDeclarerStockRows already read company-wide.
// A payment's own "what am I looking at" summary (§3) — Supplier name + a compact
// "FROMA (2,400), AFRICA (1,200)" product list, both derived from the linked Purchase, never
// re-entered on the payment itself. Blank/"—" when no purchase is linked (§8 — still optional).
function describeDeclarerPaymentPurchase(purchase: { invoiceNumber: string; supplier: { name: string }; lines: { productName: string; quantity: number }[] } | null) {
  if (!purchase) return { supplierName: null as string | null, products: null as string | null };
  return {
    supplierName: purchase.supplier.name,
    products: purchase.lines.map((l) => `${l.productName} (${fmt(l.quantity)})`).join(", ") || "—",
  };
}

const DECLARER_PAYMENT_PURCHASE_INCLUDE = { purchase: { include: { supplier: { select: { name: true } }, lines: { select: { productName: true, quantity: true } } } } } as const;

export async function getDeclarerPaymentsPage(offset: number, filters: DeclarerPaymentsExportFilters = {}) {
  await requirePermission("suppliers", "view");
  const payments = await prisma.declarerPayment.findMany({
    where: declarerPaymentsWhere(filters),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { declarer: true, createdBy: true, branch: true, ...DECLARER_PAYMENT_PURCHASE_INCLUDE },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = payments.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = payments.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((p) => {
    const { supplierName, products } = describeDeclarerPaymentPurchase(p.purchase);
    return {
      id: p.id, version: p.version, seq: p.seq, declarerId: p.declarerId, declarerName: p.declarer.name, date: fmtDateInput(p.date),
      amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
      method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—", charges: p.charges, chargesCurrency: p.chargesCurrency,
      status: p.status, locked: p.locked, branchId: p.branchId, branchName: p.branch?.name ?? null, affectsBranchBalance: p.affectsBranchBalance,
      purchaseId: p.purchaseId, supplierName, products,
    };
  });
  return { items, hasMore };
}


export async function getDeclarerPaymentsExportData(filters: DeclarerPaymentsExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: string; declarerName: string; supplierName: string | null; products: string | null; amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; method: string; referenceNumber: string; branchName: string | null; status: string; createdByName: string }[];
}> {
  await requirePermission("suppliers", "view");
  const where = declarerPaymentsWhere(filters);
  const payments = await prisma.declarerPayment.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { declarer: true, createdBy: true, branch: true, ...DECLARER_PAYMENT_PURCHASE_INCLUDE }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = payments.map((p) => {
    totalCdf += p.amountCdf; totalUsd += p.amountUsd;
    const { supplierName, products } = describeDeclarerPaymentPurchase(p.purchase);
    return { seq: p.seq, date: fmtDateInput(p.date), declarerName: p.declarer.name, supplierName, products, amountCdf: p.amountCdf, amountUsd: p.amountUsd, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate, method: p.method, referenceNumber: p.referenceNumber, branchName: p.branch?.name ?? null, status: p.status, createdByName: p.createdBy?.name ?? "—" };
  });
  return { totalCdf, totalUsd, rows };
}


export async function getGoodsReceivedExportData(filters: GoodsReceivedExportFilters = {}): Promise<{
  totalCount: number;
  rows: { date: string; supplierName: string; declarerName: string | null; branchName: string; lines: { productName: string; quantity: number }[]; status: string; createdByName: string }[];
}> {
  const user = await requirePermission("suppliers", "view");
  // Same branch-scoping requirement as getGoodsReceiptsPage — an export/total must never
  // include receipts from a branch this user can't see on-screen.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = goodsReceivedWhere(filters, access);
  const receipts = await prisma.goodsReceipt.findMany({
    where, orderBy: [{ date: "desc" }, { id: "desc" }], take: SUPPLIER_LIST_EXPORT_CAP,
    include: { supplier: true, declarer: true, branch: true, createdBy: true, receipts: { include: { product: true } } },
  });
  const rows = receipts.map((r) => ({
    date: fmtDateInput(r.date), supplierName: r.supplier.name, declarerName: r.declarer?.name ?? null, branchName: r.branch.name,
    lines: r.receipts.map((l) => ({ productName: l.product.name, quantity: l.quantity })),
    status: r.status, createdByName: r.createdBy?.name ?? "—",
  }));
  return { totalCount: rows.length, rows };
}

export async function getProductStockStatsAction(productId: string) {
  await requirePermission("products", "view");
  return getProductStockStats(productId);
}

const PRODUCT_HISTORY_PAGE_SIZE = 100;

export async function getProductTransactionHistoryPageAction(productId: string, offset: number) {
  await requirePermission("products", "view");
  return getProductTransactionHistoryPage(productId, offset, PRODUCT_HISTORY_PAGE_SIZE);
}

// Feeds ProductQuickEntry inside the Daily Report wizard, which — unlike the other three
// ProductQuickEntry locations — mounts once in the root app layout rather than a per-page
// server component, so it has no page-loaded `products` prop to start from. Fetched lazily only
// when the wizard is actually opened, not on every navigation.
export async function getProductOptionsForDailyReport() {
  await requirePermission("daily-reports", "view");
  return prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } });
}

// ============================================================================
// OPENING CASH BALANCE — one company-wide starting cash position, restricted to admin-tier
// roles regardless of a user's own "finance" permission grant (see canManageOpeningBalance).
// Never counted in Cash Collected Today / Total Cash Collected / Daily Reports — only fed
// into Available Cash (see lib/metrics.ts getAvailableCash/getCashLedger).
// ============================================================================

export type OpeningCashBalanceInput = { amountUsd: number; amountCdf: number; effectiveDate: string; notes: string; exchangeRate?: number | null };
// Optional historical rate for a CDF opening (2026-11-04): omitted / null = none; otherwise it must be a positive finite number. Stored only with a CDF amount.
function openingRate(input: OpeningCashBalanceInput, amountCdf: number): { error: string } | { rate: number | null } {
  if (input.exchangeRate == null) return { rate: null };
  const r = Number(input.exchangeRate);
  if (!(Number.isFinite(r) && r > 0)) return { error: "Enter a valid exchange rate (CDF per 1 USD), or leave it blank." };
  return { rate: amountCdf !== 0 ? r : null };
}

// Unlike a supplier payment, the opening balance may legitimately be negative — it represents
// the company's actual starting position, which can be an outstanding liability/debt rather
// than cash on hand (e.g. -164,890,000 CDF). Only rejects non-finite input (never silently
// clamped to zero), so a real negative value always reaches the database as-is.
function validateOpeningBalanceAmounts(amountUsd: number, amountCdf: number): string | null {
  if (!Number.isFinite(amountUsd) || !Number.isFinite(amountCdf)) return "Enter valid amounts.";
  return null;
}

function openingBalanceSnapshot(row: { amountUsd: number; amountCdf: number; effectiveDate: Date; notes: string }) {
  return { amountUsd: row.amountUsd, amountCdf: row.amountCdf, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

export async function createOpeningCashBalance(input: OpeningCashBalanceInput) {
  const user = await requirePermission("finance", "edit");
  if (!canManageOpeningBalance(user.roleRef?.key)) return { ok: false, error: "Only Administrators can set the opening cash balance." };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const amountError = validateOpeningBalanceAmounts(amountUsd, amountCdf);
  if (amountError) return { ok: false, error: amountError };
  if (!input.effectiveDate) return { ok: false, error: "Effective date is required." };
  const effectiveDate = parseBusinessDate(input.effectiveDate);
  const notes = input.notes || "";
  const rateResult = openingRate(input, amountCdf);
  if ("error" in rateResult) return { ok: false, error: rateResult.error };

  // The singleton check and the create must run inside the SAME advisory lock — a plain
  // findFirst-then-create race let two concurrent submissions (double-click, two tabs) both pass
  // "none exists yet" and both create a row, silently breaking the one-row invariant this model
  // has no DB-level unique constraint to enforce. Same fixed-key pattern as
  // createCurrencyConversion above (no natural per-entity key for a company-wide singleton).
  let row;
  try {
    row = await withAdvisoryLock(LOCK.CREATE_DEDUP, "opening-cash-balance", async (tx) => {
      const existing = await tx.openingCashBalance.findFirst();
      if (existing) throw new RejectedError("An opening cash balance already exists — edit it instead of creating a new one.");
      return tx.openingCashBalance.create({
        data: { amountUsd, amountCdf, effectiveDate, notes, createdById: user.id, exchangeRate: rateResult.rate },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await auditChange(user.id, "create", "OpeningCashBalance", `$${amountUsd} · ${amountCdf} CDF · effective ${input.effectiveDate}`, null, openingBalanceSnapshot({ amountUsd, amountCdf, effectiveDate, notes }));
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true, id: row.id };
}

export async function updateOpeningCashBalance(input: OpeningCashBalanceInput & { id: string }) {
  const user = await requirePermission("finance", "edit");
  if (!canManageOpeningBalance(user.roleRef?.key)) return { ok: false, error: "Only Administrators can edit the opening cash balance." };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const amountError = validateOpeningBalanceAmounts(amountUsd, amountCdf);
  if (amountError) return { ok: false, error: amountError };
  if (!input.effectiveDate) return { ok: false, error: "Effective date is required." };
  const existing = await prisma.openingCashBalance.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Opening balance record not found." };
  const effectiveDate = parseBusinessDate(input.effectiveDate);
  const notes = input.notes || "";
  const rateResult = openingRate(input, amountCdf);
  if ("error" in rateResult) return { ok: false, error: rateResult.error };
  // `exchangeRate` undefined (a caller that never sends it) keeps the stored snapshot untouched; null/blank clears it; a valid number sets it. Never back-filled from today's rate.
  await prisma.openingCashBalance.update({
    where: { id: input.id },
    data: { amountUsd, amountCdf, effectiveDate, notes, updatedById: user.id, ...(input.exchangeRate === undefined ? {} : { exchangeRate: rateResult.rate }) },
  });
  await auditChange(
    user.id, "update", "OpeningCashBalance",
    `$${amountUsd} · ${amountCdf} CDF · effective ${input.effectiveDate}`,
    openingBalanceSnapshot(existing),
    openingBalanceSnapshot({ amountUsd, amountCdf, effectiveDate, notes }),
  );
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true };
}

// ============================================================================
// CURRENCY CONVERSION — a manual record of a physical currency exchange done outside the
// system. 2026-09-17 "Currency Exchange — both sides": both CDF -> USD and USD -> CDF are
// supported (`type`, defaulting to "CDF_TO_USD" so every existing caller/record keeps behaving
// byte-identically) — `amount` is always the SOURCE currency's amount, `convertedAmount` always
// the DESTINATION currency's amount, `exchangeRate` always CDF-per-1-USD regardless of direction.
// Never automatic, never a percentage of "remaining" balance — the user decides the exact amount
// converted. Once approved, a conversion deducts `amount` from the source currency's Available
// Cash and adds `convertedAmount` to the destination currency's — exactly like a real currency
// exchange (see getCurrencyConversionCashImpact/getAvailableCash in lib/metrics.ts). Pending (not
// yet approved) conversions affect neither currency. Editing is allowed while pending (to correct
// a typo after the fact) but every edit is fully audited — see updateCurrencyConversion — with
// the complete before/after snapshot, not just a summary line.
// ============================================================================

export type CurrencyConversionInput = { date: string; type?: ConversionType; amount: number; exchangeRate: number; convertedAmount: number; notes: string };

function conversionSnapshot(row: { date: Date; type: ConversionType; amount: number; exchangeRate: number; convertedAmount: number; notes: string }) {
  return { date: fmtDateInput(row.date), type: row.type, amount: row.amount, exchangeRate: row.exchangeRate, convertedAmount: row.convertedAmount, notes: row.notes };
}

export async function createCurrencyConversion(input: CurrencyConversionInput) {
  const user = await requirePermission("finance", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };

  const type = input.type ?? DEFAULT_CONVERSION_TYPE;
  const amount = Number(input.amount);
  const exchangeRate = Number(input.exchangeRate);
  const convertedAmount = Number(input.convertedAmount);
  const amountError = validateConversionAmounts(type, amount, exchangeRate, convertedAmount);
  if (amountError) return { ok: false, error: amountError };
  if (!input.date) return { ok: false, error: "Conversion date is required." };
  const date = parseBusinessDate(input.date);

  // The duplicate check and the create must run inside the SAME advisory lock — a plain
  // findFirst-then-create (no lock) is a check-then-act race: two truly concurrent submissions
  // (double-click, two tabs) can both pass "no duplicate yet" before either commits, and both
  // create a row, matching the exact pattern already proven for
  // createSupplierPayment/createSupplierPurchase/createBranchPayment/
  // createBranchGoodsDispatch/createSupplierGoodsSettlement. CurrencyConversion has no
  // supplier/branch to key the lock on (it's a company-wide record), so this serializes against
  // a single fixed key — acceptable since conversion creation is a low-frequency, admin-only
  // action, not a high-throughput path. `type` is part of the duplicate key — a CDF->USD and a
  // USD->CDF conversion with otherwise-identical numbers are never treated as duplicates.
  const notes = input.notes || "";
  let row;
  try {
    row = await withAdvisoryLock(LOCK.CREATE_DEDUP, "currency-conversion", async (tx) => {
      const existing = await tx.currencyConversion.findFirst({ where: { date, type, amount, convertedAmount, exchangeRate, deletedAt: null } });
      if (existing) throw new RejectedError("An identical conversion for this date already exists — this looks like a duplicate entry.");
      return tx.currencyConversion.create({
        data: { date, type, amount, exchangeRate, convertedAmount, notes, createdById: user.id, status: "pending" },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await auditChange(
    user.id, "create", "CurrencyConversion",
    `${conversionDirectionLabel(type)}: ${fmt(amount)} → ${fmt(convertedAmount, 2)} @ ${exchangeRate} (pending approval)`,
    null, conversionSnapshot({ date, type, amount, exchangeRate, convertedAmount, notes }),
  );
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true, id: row.id };
}

export async function updateCurrencyConversion(input: CurrencyConversionInput & { id: string; version: number }) {
  const user = await requirePermission("finance", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "currencyConversion", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const existing = await prisma.currencyConversion.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Conversion record not found." };
  if (existing.locked) return { ok: false, error: "This conversion is approved and locked — unapprove it first to make changes." };

  const type = input.type ?? DEFAULT_CONVERSION_TYPE;
  const amount = Number(input.amount);
  const exchangeRate = Number(input.exchangeRate);
  const convertedAmount = Number(input.convertedAmount);
  const amountError = validateConversionAmounts(type, amount, exchangeRate, convertedAmount);
  if (amountError) return { ok: false, error: amountError };
  if (!input.date) return { ok: false, error: "Conversion date is required." };
  const date = parseBusinessDate(input.date);

  // Same duplicate guard as create, excluding this record itself — editing one conversion to
  // exactly match another existing one would otherwise silently create an indistinguishable
  // pair. Runs inside the SAME advisory lock as create (and as this same function's own
  // version-checked write) so a concurrent create/edit can't slip a matching duplicate in
  // between this check and the update below — same race this file's create path just closed.
  const notes = input.notes || "";
  let claimCount;
  try {
    claimCount = await withAdvisoryLock(LOCK.CREATE_DEDUP, "currency-conversion", async (tx) => {
      const duplicate = await tx.currencyConversion.findFirst({ where: { date, type, amount, convertedAmount, exchangeRate, deletedAt: null, NOT: { id: input.id } } });
      if (duplicate) throw new RejectedError("Another conversion already has these exact date/amounts — this would be a duplicate.");
      const claim = await tx.currencyConversion.updateMany({
        where: { id: input.id, version: input.version, locked: false },
        data: { date, type, amount, exchangeRate, convertedAmount, notes, updatedById: user.id, updatedAt: new Date(), version: { increment: 1 } },
      });
      return claim.count;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  if (claimCount === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await auditChange(
    user.id, "update", "CurrencyConversion",
    `${conversionDirectionLabel(type)}: ${fmt(amount)} → ${fmt(convertedAmount, 2)} @ ${exchangeRate}`,
    conversionSnapshot({ ...existing, type: existing.type as ConversionType }),
    conversionSnapshot({ date, type, amount, exchangeRate, convertedAmount, notes }),
  );
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true };
}

// Soft-delete only — a clean, symmetric reversal: Available Cash is always recomputed live
// from whichever rows are still approved and not soft-deleted (see
// getCurrencyConversionCashImpact), so excluding this row here automatically restores the
// source-currency amount it had deducted and removes the destination-currency amount it had
// added. Restricted to "finance:delete", which only admin-tier roles get by default (see
// ROLE_DEFAULTS in lib/permissionTypes.ts) — the same effect as "Administrators only" without
// a hardcoded role check.
export async function deleteCurrencyConversion(id: string, reason?: string) {
  const user = await requirePermission("finance", "delete");
  const existing = await prisma.currencyConversion.findFirst({ where: { id, deletedAt: null } });
  if (!existing) return { ok: false, error: "Conversion record not found." };
  if (existing.locked) return { ok: false, error: "This conversion is approved and locked — unapprove it first to delete it." };

  const deletionReason = reason || "";
  const claim = await prisma.currencyConversion.updateMany({
    where: { id, locked: false, deletedAt: null },
    data: { deletedAt: new Date(), deletedById: user.id, deletionReason },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  // A pending (never-approved) conversion never touched Available Cash in the first place —
  // the detail message should say so rather than implying money that was never moved is being
  // "restored."
  const deleteType = existing.type as ConversionType;
  const sourceCurrency = deleteType === "USD_TO_CDF" ? "USD" : "CDF";
  const destCurrency = deleteType === "USD_TO_CDF" ? "CDF" : "USD";
  const impactNote = existing.status === "approved"
    ? `${fmt(existing.amount, 2)} ${sourceCurrency} restored, ${fmt(existing.convertedAmount, 2)} ${destCurrency} removed from Available Cash`
    : `was still pending approval — no impact on Available Cash`;
  await auditChange(
    user.id, "delete", "CurrencyConversion",
    `Deleted conversion ${id} — ${impactNote}${deletionReason ? ` · Reason: ${deletionReason}` : ""}`,
    { ...conversionSnapshot({ ...existing, type: deleteType }), recordId: id, amountRestored: existing.status === "approved" ? existing.amount : 0, currencyRestored: sourceCurrency, amountRemoved: existing.status === "approved" ? existing.convertedAmount : 0, currencyRemoved: destCurrency, deletionReason },
    null,
  );
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true };
}

// Gated by "finance:approve" — a hard business rule ROLE_DEFAULTS only grants to admin-tier
// roles by default (see lib/permissionTypes.ts), same slot Daily Reports/Supplier Payments use
// on their own modules. Approving locks the record (edits/deletes require unapproving first)
// and is the moment it starts affecting Available Cash — deducting its entered amount from
// Available CDF Cash and adding the converted amount to Available USD Cash, exactly like a real
// currency exchange. See getCurrencyConversionCashImpact in lib/metrics.ts.
export async function approveCurrencyConversion(id: string) {
  const user = await requirePermission("finance", "approve");
  const existing = await prisma.currencyConversion.findFirst({ where: { id, deletedAt: null } });
  if (!existing) return { ok: false, error: "Conversion record not found." };
  if (existing.status === "approved") return { ok: false, error: "This conversion is already approved." };

  // Faraj Trading Limited allows Available CDF Cash to go negative — an exchange is never
  // blocked for exceeding it (see the Negative Balance business rule) — so this critical section
  // only guards the double-approval race via the status-gated updateMany below, not a balance check.
  try {
    await withAdvisoryLock(LOCK.AVAILABLE_CASH, "global", async (tx) => {
      const current = await tx.currencyConversion.findFirst({ where: { id, deletedAt: null } });
      if (!current) throw new RejectedError("Conversion record not found.");
      if (current.status === "approved") throw new RejectedError("This conversion is already approved.");

      const claim = await tx.currencyConversion.updateMany({ where: { id, status: { not: "approved" } }, data: { status: "approved", locked: true, approvedAt: new Date(), approvedById: user.id } });
      if (claim.count === 0) throw new RejectedError("This conversion was already approved by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  const after = await getAvailableCash(await getOverallCashCollected());
  const type = existing.type as ConversionType;
  const sourceLabel = type === "USD_TO_CDF" ? `${fmt(existing.amount, 2)} USD deducted, ${fmt(existing.convertedAmount, 2)} CDF added` : `${fmt(existing.amount, 2)} CDF deducted, ${fmt(existing.convertedAmount, 2)} USD added`;
  await audit(user.id, "approve", "CurrencyConversion", `${conversionDirectionLabel(type)}: ${sourceLabel} to Available Cash${negativeBalanceNote(after.cdf, after.usd)}`);
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true };
}

// Reverses approveCurrencyConversion — gated by "finance:edit" (not "finance:approve"), same
// asymmetry as Supplier Payments' unapprove: reopening a record for correction is a lower bar
// than approving one in the first place. Immediately reverses both sides of the conversion's
// effect on Available Cash (CDF restored, USD removed) until it's re-approved.
export async function unapproveCurrencyConversion(id: string) {
  const user = await requirePermission("finance", "edit");
  const existing = await prisma.currencyConversion.findFirst({ where: { id, deletedAt: null } });
  if (!existing) return { ok: false, error: "Conversion record not found." };
  if (existing.status === "pending") return { ok: false, error: "This conversion is already pending." };

  await prisma.currencyConversion.update({
    where: { id },
    data: { status: "pending", locked: false, approvedAt: null, approvedById: null },
  });
  const unapproveType = existing.type as ConversionType;
  const restoreLabel = unapproveType === "USD_TO_CDF" ? `${fmt(existing.amount, 2)} USD restored, ${fmt(existing.convertedAmount, 2)} CDF removed` : `${fmt(existing.amount, 2)} CDF restored, ${fmt(existing.convertedAmount, 2)} USD removed`;
  await audit(user.id, "unapprove", "CurrencyConversion", `${conversionDirectionLabel(unapproveType)}: ${restoreLabel} pending re-approval`);
  revalidatePath("/finance");
  revalidatePath("/dashboard");
  return { ok: true };
}

// ============================================================================
// FINANCIAL DATA RESET — Super Administrator only. Available Cash, Overall Cash
// Collected, Today's Cash Collected, and the Cash Ledger are never stored; they're
// always computed live from DailyReport + SupplierPayment + OpeningCashBalance +
// CurrencyConversion (see getAvailableCash in lib/metrics.ts) — BranchExpense is
// deliberately NOT one of these inputs (2026-09-22 "Branch Expenses must be
// reporting-only"), it's reporting data only and never affects Available Cash.
// There is nothing to "reset" independently of those tables — this action deletes
// (or, for OpeningCashBalance, zeroes) the real underlying records, and the computed
// figures read as zero/empty as a direct consequence. The "expenses" scope here still
// exists to let an admin clear BranchExpense reporting history on its own. Every
// BranchExpense has a required (non-nullable) reportId with onDelete: Cascade, so
// deleting Daily Reports always deletes their BranchExpenses too, regardless of
// whether "expenses" is separately selected.
// ============================================================================

export type CashResetScope = "reports" | "expenses" | "payments" | "purchases" | "openingBalance" | "conversions" | "products";

async function requireSuperAdmin() {
  const user = await requireUser();
  if (user.roleRef.key !== "super_admin") throw new Error("Only the Super Administrator can perform this action.");
  return user;
}

export async function getCashResetPreview(): Promise<{ reports: number; expenses: number; payments: number; purchases: number; openingBalance: number; conversions: number; products: number }> {
  await requireSuperAdmin();
  const [reports, expenses, payments, purchases, openingBalance, conversions, products] = await Promise.all([
    prisma.dailyReport.count(),
    prisma.branchExpense.count(),
    prisma.supplierPayment.count(),
    prisma.supplierPurchase.count(),
    prisma.openingCashBalance.count(),
    prisma.currencyConversion.count(),
    prisma.product.count(),
  ]);
  return { reports, expenses, payments, purchases, openingBalance, conversions, products };
}

const RESET_CONFIRM_PHRASE = "RESET FINANCIAL DATA";

export async function resetFinancialData(input: {
  scopes: CashResetScope[];
  confirmPhrase: string;
  password: string;
  reason?: string;
}): Promise<
  | { ok: true; deletedReports: number; deletedExpenses: number; deletedPayments: number; deletedPurchases: number; zeroedOpeningBalance: number; deletedConversions: number; deletedProducts: number; totalDeleted: number }
  | { ok: false; error: string }
> {
  const user = await requireSuperAdmin();

  const scopes = new Set(input.scopes);
  if (scopes.size === 0) return { ok: false, error: "Select at least one category to reset." };
  if (input.confirmPhrase !== RESET_CONFIRM_PHRASE) return { ok: false, error: `Type "${RESET_CONFIRM_PHRASE}" exactly to confirm.` };
  const passwordOk = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordOk) return { ok: false, error: "Password is incorrect." };

  // Recomputed fresh here rather than trusting any count the client sent — this is what
  // actually gets deleted and what goes in the audit log.
  const resettingReports = scopes.has("reports");
  const resettingExpenses = scopes.has("expenses") || resettingReports; // cascade makes these inseparable
  const resettingPayments = scopes.has("payments");
  const resettingPurchases = scopes.has("purchases");
  const resettingOpeningBalance = scopes.has("openingBalance");
  const resettingConversions = scopes.has("conversions");
  const resettingProducts = scopes.has("products");

  const [reportsCount, expensesCount, paymentsCount, purchasesCount, existingOpeningBalance, conversionsCount, productsCount] = await Promise.all([
    resettingReports ? prisma.dailyReport.count() : Promise.resolve(0),
    resettingExpenses ? prisma.branchExpense.count() : Promise.resolve(0),
    resettingPayments ? prisma.supplierPayment.count() : Promise.resolve(0),
    resettingPurchases ? prisma.supplierPurchase.count() : Promise.resolve(0),
    resettingOpeningBalance ? prisma.openingCashBalance.findFirst() : Promise.resolve(null),
    resettingConversions ? prisma.currencyConversion.count() : Promise.resolve(0),
    resettingProducts ? prisma.product.count() : Promise.resolve(0),
  ]);
  // Only counts as "affected" if there was actually a nonzero amount to clear — zeroing an
  // already-zero (or nonexistent) balance isn't a real change worth reporting as one.
  const openingBalanceCount = existingOpeningBalance && (existingOpeningBalance.amountCdf !== 0 || existingOpeningBalance.amountUsd !== 0) ? 1 : 0;

  await prisma.$transaction(async (tx) => {
    if (resettingExpenses && !resettingReports) await tx.branchExpense.deleteMany({});
    if (resettingReports) await tx.dailyReport.deleteMany({}); // cascades Expense rows
    if (resettingPayments) {
      await removeAllChargeExpenses(tx, "supplierPayment"); // a payment's charge never outlives it
      await tx.supplierPayment.deleteMany({});
    }
    // Cascades SupplierPurchaseLine rows. Never touches GoodsReceipt/StockReceipt — a purchase
    // only ever holds a nullable, SetNull-on-delete reference to the goods receipt it was
    // invoiced against, never the other way around, so warehouse stock/inventory movements are
    // completely unaffected by wiping purchase/invoice history.
    if (resettingPurchases) await tx.supplierPurchase.deleteMany({});
    // Zeroes the amount rather than deleting the row — the record (effective date, notes, who
    // set it) stays intact and auditable; it just no longer contributes anything to Available
    // Cash. Contrast with reports/payments/purchases/conversions, which are real transaction
    // history and get fully removed.
    if (resettingOpeningBalance && existingOpeningBalance) {
      await tx.openingCashBalance.update({ where: { id: existingOpeningBalance.id }, data: { amountCdf: 0, amountUsd: 0, updatedById: user.id } });
    }
    // A full, permanent wipe (unlike deleteCurrencyConversion's soft-delete) — this is the
    // one path that genuinely erases a conversion's CDF impact too, since resetting is meant
    // to zero everything out, not just reverse the USD side.
    if (resettingConversions) await tx.currencyConversion.deleteMany({});
    // Unlike a single-product deletion, this does NOT check for dependents first — it's a
    // deliberate full wipe, not a safe catalog cleanup. Product's own relations
    // (see schema.prisma) mean this cascades at the database level: every StockReceipt and
    // DistributionLine row for a deleted product is deleted right along with it (their
    // product relation is onDelete: Cascade), while StockMovement/SupplierPurchaseLine/
    // SupplierGoodsSettlementLine/BranchGoodsDispatchLine/DailyReportReceiptLine/BranchPrice
    // rows either have productId set to null (onDelete: SetNull) or are cascaded too
    // (BranchPrice) — the ledger/history rows themselves are not otherwise touched here.
    if (resettingProducts) await tx.product.deleteMany({});
  });

  const totalDeleted = reportsCount + expensesCount + paymentsCount + purchasesCount + openingBalanceCount + conversionsCount + productsCount;
  const parts: string[] = [];
  if (resettingReports) parts.push(`${reportsCount} daily report(s)`);
  if (resettingExpenses) parts.push(`${expensesCount} expense(s)`);
  if (resettingPayments) parts.push(`${paymentsCount} supplier payment(s)`);
  if (resettingPurchases) parts.push(`${purchasesCount} supplier purchase(s)`);
  if (resettingOpeningBalance) parts.push(openingBalanceCount ? "opening cash balance zeroed" : "opening cash balance already zero");
  if (resettingConversions) parts.push(`${conversionsCount} currency conversion(s)`);
  if (resettingProducts) parts.push(`${productsCount} product(s) (including all inventory receipt/distribution history for them)`);
  const detail = `Deleted ${parts.join(", ")} — ${totalDeleted} record(s) total.${input.reason ? ` Reason: ${input.reason}` : ""}`;

  await audit(user.id, "financial-reset", "FinancialData", detail);
  if (resettingOpeningBalance && existingOpeningBalance && openingBalanceCount) {
    await auditChange(
      user.id, "reset", "OpeningCashBalance",
      `Zeroed via Financial Data Reset (was ${existingOpeningBalance.amountCdf} CDF / $${existingOpeningBalance.amountUsd})${input.reason ? ` · Reason: ${input.reason}` : ""}`,
      openingBalanceSnapshot(existingOpeningBalance),
      openingBalanceSnapshot({ ...existingOpeningBalance, amountCdf: 0, amountUsd: 0 }),
    );
  }

  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/reports-daily/trash");
  revalidatePath("/finance");
  revalidatePath("/reports");
  // getSuppliersWithBalances() reads SupplierPayment/SupplierPurchase directly for its
  // Outstanding Balance figures — deleting either here needs to reach the main Suppliers list
  // too, not just the Payments/Purchases/Reports sub-pages below.
  revalidatePath("/suppliers");
  revalidatePath("/suppliers/payments");
  revalidatePath("/suppliers/purchases");
  revalidatePath("/suppliers/reports");
  revalidatePath("/settings");
  // getBranchMetrics (/branches) and getBranchMonthlyPerformance (/monthly-branch-profit) both
  // read DailyReport directly for their own per-branch figures — deleting reports here needs to
  // reach them too, not just the Daily Reports/Finance/Reports pages above.
  revalidatePath("/branches");
  revalidatePath("/monthly-branch-profit");
  // Products deletion cascades into the inventory receipt/distribution ledger (see comment
  // above) — both the catalog page and every inventory view need to reflect that.
  if (resettingProducts) {
    revalidatePath("/products");
    revalidatePath("/inventory");
  }

  return {
    ok: true, deletedReports: reportsCount, deletedExpenses: expensesCount, deletedPayments: paymentsCount,
    deletedPurchases: purchasesCount, zeroedOpeningBalance: openingBalanceCount, deletedConversions: conversionsCount,
    deletedProducts: productsCount, totalDeleted,
  };
}

// ============================================================================
// COMPLETE SYSTEM RESET — Super Administrator only. The "factory reset" counterpart to the
// scoped Financial Data Reset above: one action that wipes every operational/transactional
// table in the schema (see database/prisma/schema.prisma — every model here was checked
// against it directly, not guessed), while leaving the application itself fully configured
// and usable:
//   PRESERVED — User, Session, Role, UserPermission, UserBranch, LoginAttempt, Branch,
//   Category, Product, BranchPrice, Supplier, ExpenseCategory, Setting. These are catalog/
//   configuration/authentication data, not business transactions — the same distinction the
//   schema itself already draws: DailyReport/StockReceipt/StockMovement/BranchOpeningBalance/
//   MonthlyBranchProfit all use onDelete: Restrict on their Branch relation specifically so a
//   branch can never be deleted out from under its own history, which only makes sense if
//   Branch (and by the same logic Product/Supplier/ExpenseCategory) is meant to be permanent
//   structure, not something this reset touches.
//   WIPED — every table in the "genuinely operational" list below.
// Audit Log is deliberately its own opt-in flag (default OFF), not bundled into the single
// action — it's the only category where wiping it removes accountability for what just
// happened, so an admin has to choose that specifically rather than get it silently as part of
// "reset everything".
// ============================================================================

export type SystemResetPreview = {
  dailyReports: number; expenses: number; stockReceipts: number; stockMovements: number; inventoryValuations: number;
  distributions: number; distributionLines: number;
  goodsReceipts: number; supplierPurchases: number; supplierPayments: number; supplierGoodsSettlements: number;
  companyExpenses: number; monthlyBranchProfits: number; currencyConversions: number; currencySettlements: number;
  branchGoodsDispatches: number; branchPayments: number;
  tasks: number; goals: number; dismissedAttentionItems: number; aiFeedback: number;
  generatedReports: number; savedStatements: number; notifications: number; auditLogs: number;
  branchOpeningBalancesSet: number; branchGoodsOpeningBalancesSet: number; openingCashBalanceSet: number; supplierOpeningBalancesSet: number;
  total: number; // excludes auditLogs — shown/added separately since it's opt-in
};

export async function getSystemResetPreview(): Promise<SystemResetPreview> {
  await requireSuperAdmin();
  const [
    dailyReports, expenses, stockReceipts, stockMovements, inventoryValuations,
    distributions, distributionLines,
    goodsReceipts, supplierPurchases, supplierPayments, supplierGoodsSettlements,
    companyExpenses, monthlyBranchProfits, currencyConversions, currencySettlements,
    branchGoodsDispatches, branchPayments,
    tasks, goals, dismissedAttentionItems, aiFeedback,
    generatedReports, savedStatements, notifications, auditLogs,
    branchOpeningBalances, branchGoodsOpeningBalances, openingCashBalance, supplierOpeningBalances,
  ] = await Promise.all([
    prisma.dailyReport.count(), prisma.branchExpense.count(), prisma.stockReceipt.count(), prisma.stockMovement.count(), prisma.inventoryValuation.count(),
    prisma.distribution.count(), prisma.distributionLine.count(),
    prisma.goodsReceipt.count(), prisma.supplierPurchase.count(), prisma.supplierPayment.count(), prisma.supplierGoodsSettlement.count(),
    prisma.companyExpense.count(), prisma.monthlyBranchProfit.count(), prisma.currencyConversion.count(), prisma.currencySettlement.count(),
    prisma.branchGoodsDispatch.count(), prisma.branchPayment.count(),
    prisma.task.count(), prisma.goal.count(), prisma.dismissedAttentionItem.count(), prisma.aiFeedback.count(),
    prisma.generatedReport.count(), prisma.savedStatement.count(), prisma.notification.count(), prisma.auditLog.count(),
    prisma.branchOpeningBalance.findMany({ select: { amountCdf: true, amountUsd: true } }),
    prisma.branchGoodsOpeningBalance.findMany({ select: { amountCdf: true, amountUsd: true } }),
    prisma.openingCashBalance.findFirst(),
    prisma.supplierOpeningBalance.findMany({ select: { amountCdf: true, amountUsd: true } }),
  ]);
  const branchOpeningBalancesSet = branchOpeningBalances.filter((b) => b.amountCdf !== 0 || b.amountUsd !== 0).length;
  const branchGoodsOpeningBalancesSet = branchGoodsOpeningBalances.filter((b) => b.amountCdf !== 0 || b.amountUsd !== 0).length;
  const openingCashBalanceSet = openingCashBalance && (openingCashBalance.amountCdf !== 0 || openingCashBalance.amountUsd !== 0) ? 1 : 0;
  const supplierOpeningBalancesSet = supplierOpeningBalances.filter((b) => b.amountCdf !== 0 || b.amountUsd !== 0).length;
  const total = dailyReports + expenses + stockReceipts + stockMovements + inventoryValuations + distributions + goodsReceipts
    + supplierPurchases + supplierPayments + supplierGoodsSettlements
    + companyExpenses + monthlyBranchProfits + currencyConversions + currencySettlements
    + branchGoodsDispatches + branchPayments + tasks + goals + dismissedAttentionItems + aiFeedback
    + generatedReports + savedStatements + notifications
    + branchOpeningBalancesSet + branchGoodsOpeningBalancesSet + openingCashBalanceSet + supplierOpeningBalancesSet;
  return {
    dailyReports, expenses, stockReceipts, stockMovements, inventoryValuations,
    distributions, distributionLines,
    goodsReceipts, supplierPurchases, supplierPayments, supplierGoodsSettlements,
    companyExpenses, monthlyBranchProfits, currencyConversions, currencySettlements,
    branchGoodsDispatches, branchPayments,
    tasks, goals, dismissedAttentionItems, aiFeedback,
    generatedReports, savedStatements, notifications, auditLogs,
    branchOpeningBalancesSet, branchGoodsOpeningBalancesSet, openingCashBalanceSet, supplierOpeningBalancesSet,
    total,
  };
}

const SYSTEM_RESET_CONFIRM_PHRASE = "DELETE ALL DATA";

export async function resetSystemData(input: {
  confirmPhrase: string;
  password: string;
  includeAuditLog: boolean;
  reason?: string;
}): Promise<{ ok: true; preview: SystemResetPreview } | { ok: false; error: string }> {
  const user = await requireSuperAdmin();

  if (input.confirmPhrase !== SYSTEM_RESET_CONFIRM_PHRASE) return { ok: false, error: `Type "${SYSTEM_RESET_CONFIRM_PHRASE}" exactly to confirm.` };
  const passwordOk = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordOk) return { ok: false, error: "Password is incorrect." };

  // Recomputed fresh here, not trusted from the client, and captured BEFORE the delete — this
  // is what actually gets removed and what goes in the audit log/return value.
  const preview = await getSystemResetPreview();

  await prisma.$transaction(async (tx) => {
    if (input.includeAuditLog) await tx.auditLog.deleteMany({});
    await tx.notification.deleteMany({});
    await tx.generatedReport.deleteMany({});
    await tx.savedStatement.deleteMany({});
    await tx.aiFeedback.deleteMany({});
    await tx.dismissedAttentionItem.deleteMany({});
    // StockReceipt/StockMovement first — both are pure leaf tables (nothing has a required FK
    // into them) but deleting them ahead of the rows that optionally reference them (DailyReport
    // via reportId, GoodsReceipt via goodsReceiptId, DistributionLine via distributionLineId —
    // all SetNull, never Cascade) means those parents never even briefly hold a dangling
    // reference mid-transaction.
    await tx.stockReceipt.deleteMany({});
    await tx.stockMovement.deleteMany({});
    await tx.declarerStockAdjustment.deleteMany({}); // Declarer Stock Adjustments — transactional stock history, same as StockMovement
    await tx.inventoryValuation.deleteMany({});
    await tx.distribution.deleteMany({}); // cascades DistributionLine
    // Before BranchPayment/DailyReport below — CurrencySettlement references both (SetNull).
    await tx.currencySettlement.deleteMany({});
    await tx.branchGoodsDispatch.deleteMany({}); // cascades BranchGoodsDispatchLine
    await tx.branchPayment.deleteMany({});
    await tx.branchCashGiven.deleteMany({}); // "Give Cash" — transactional data, same as Branch Payments
    await tx.supplierGoodsSettlement.deleteMany({}); // cascades SupplierGoodsSettlementLine
    await tx.supplierPurchase.deleteMany({}); // cascades SupplierPurchaseLine
    await tx.supplierPayment.deleteMany({});
    await tx.goodsReceipt.deleteMany({});
    await tx.companyExpense.deleteMany({});
    await tx.monthlyBranchProfit.deleteMany({});
    await tx.currencyConversion.deleteMany({});
    await tx.task.deleteMany({}); // cascades TaskActivityLog
    await tx.goal.deleteMany({}); // cascades GoalActivityLog
    await tx.dailyReport.deleteMany({}); // cascades Expense
    // Zeroed, not deleted — same "record kept, amount cleared" convention resetFinancialData
    // already uses for the company-wide OpeningCashBalance, applied consistently here to every
    // other opening-position record. The row (effective date, notes, who set it) stays intact
    // and auditable; it simply no longer contributes anything to any Opening Balance figure.
    await tx.branchOpeningBalance.updateMany({ data: { amountCdf: 0, amountUsd: 0, updatedById: user.id } });
    await tx.branchGoodsOpeningBalance.updateMany({ data: { amountCdf: 0, amountUsd: 0, convention: OPENING_CONVENTION_BUSINESS, updatedById: user.id } }); // 0 is 0 in both conventions
    await tx.openingCashBalance.updateMany({ data: { amountCdf: 0, amountUsd: 0, updatedById: user.id } });
    await tx.supplierOpeningBalance.updateMany({ data: { amountCdf: 0, amountUsd: 0, updatedById: user.id } });
  });

  const detail = `Complete system reset — ${preview.total} record(s): ${preview.dailyReports} daily report(s), ${preview.expenses} expense(s), `
    + `${preview.stockReceipts} stock receipt(s), ${preview.stockMovements} stock movement(s), ${preview.inventoryValuations} inventory valuation(s), `
    + `${preview.distributions} distribution(s), `
    + `${preview.goodsReceipts} goods receipt(s), ${preview.supplierPurchases} supplier purchase(s), ${preview.supplierPayments} supplier payment(s), `
    + `${preview.supplierGoodsSettlements} supplier goods settlement(s), `
    + `${preview.companyExpenses} company expense(s), ${preview.monthlyBranchProfits} monthly profit record(s), `
    + `${preview.currencyConversions} currency conversion(s), ${preview.currencySettlements} currency settlement(s), `
    + `${preview.branchGoodsDispatches} branch goods dispatch(es), ${preview.branchPayments} cash collection(s), `
    + `${preview.tasks} task(s), ${preview.goals} goal(s), ${preview.dismissedAttentionItems} dismissed attention item(s), ${preview.aiFeedback} AI feedback entrie(s), `
    + `${preview.generatedReports} generated report(s), ${preview.savedStatements} saved statement(s), ${preview.notifications} notification(s), `
    + `${preview.branchOpeningBalancesSet} branch opening balance(s) zeroed, ${preview.branchGoodsOpeningBalancesSet} branch goods opening balance(s) zeroed, `
    + `${preview.openingCashBalanceSet} opening cash balance zeroed, ${preview.supplierOpeningBalancesSet} supplier opening balance(s) zeroed`
    + (input.includeAuditLog ? `, ${preview.auditLogs} audit log entrie(s)` : "")
    + `.${input.reason ? ` Reason: ${input.reason}` : ""}`;
  await audit(user.id, "system-reset", "SystemData", detail);

  for (const path of [
    "/", "/reports-daily", "/reports-daily/trash", "/finance", "/finance/expenses", "/finance/expenses/categories",
    "/reports", "/reports/history", "/reports/statement-history", "/suppliers", "/suppliers/payments", "/suppliers/purchases",
    "/suppliers/reports", "/suppliers/goods-received", "/suppliers/goods-settlement",
    "/inventory", "/products", "/branches", "/branches/accounts",
    "/tasks-goals", "/tasks-goals/tasks", "/tasks-goals/goals",
    "/monthly-branch-profit", "/settings", "/audit-log", "/users",
  ]) revalidatePath(path);

  return { ok: true, preview };
}

// Management Reports dashboard's own "Faraj Cash Flow" chart (2026-09-15 redesign) — reads
// getCashLedger (lib/metrics.ts), the EXACT SAME function the "cash" report itself calls
// (cashTable, lib/reports.ts) — never a second cash calculation. Returns plain-serializable rows
// (date as "YYYY-MM-DD", never a raw Date — see fmtDateInput's own comment elsewhere in this file
// for why a Date crossing into a "use client" component can shift by a day) for the dashboard's
// own day-bucketed Inflow/Outflow chart; the Print/PDF/Excel/CSV buttons on that same card go
// through the ordinary "cash" report export routes instead, so the on-screen chart and the
// exported document are never two different calculations of the same period.
// 2026-09-14 "match the reference accounting worksheet" redesign — now returns the FULL ledger
// row (type/description/running balances too, not just in/out) so the Faraj Cash Flow worksheet
// table (Date/Description/Debit $/Debit CDF/Credit $/Credit CDF/Balance $/Balance CDF) can render
// directly from it. Still the exact same getCashLedger call, never a second cash calculation —
// "Debit" = inCdf/inUsd (cash received) and "Credit" = outCdf/outUsd (cash paid out), the same
// traditional cash-book convention the reference report uses; this is a column RELABELING for
// display, not a new figure.
// 2026-09-25 "Cash Report / Dashboard date-window parity": an EMPTY `from` means "no lower bound"
// — exactly how getCanonicalCashWindow expresses "no effective Opening Cash Balance yet" (its
// `from` is null) and how cashTable/getCashLedger already treat a missing lower bound. `to` is
// still the inclusive business date the picker shows, made exclusive (+1 day) here, the same
// convention parseReportFilters applies for Print/PDF/Excel/CSV of the same range.
export async function getCashFlowChartDataAction(from: string, to: string) {
  await requirePermission("reports", "view");
  const fromDate = from ? parseBusinessDate(from) : undefined;
  const toExclusive = addDays(parseBusinessDate(to), 1);
  const rows = await getCashLedger({ from: fromDate, to: toExclusive });
  return rows.map((r) => ({
    date: fmtDateInput(r.date), type: r.type, description: r.description,
    inCdf: r.inCdf, outCdf: r.outCdf, inUsd: r.inUsd, outUsd: r.outUsd,
    balanceCdf: r.balanceCdf, balanceUsd: r.balanceUsd,
  }));
}

// Generates a report from the Report Toolbar's filter state and immediately files it into
// Report History (see GeneratedReport in schema.prisma) — every "Generate Report" click
// produces one persisted, reopenable snapshot. filterState mirrors the toolbar's own string
// shape (from/to as yyyy-mm-dd, empty string = not set), converted the same way the print/PDF
// routes already convert a query string into ReportFilters, so all three paths stay in sync.
export async function generateReport(slug: string, filterState: Record<string, string>, filterLabel: string) {
  return withPerf(`action:generateReport:${slug}`, async () => {
    const user = await requirePermission(reportRequiredModule(slug), "view");
    // Same hard rule every preview/export/print route enforces: view access alone isn't enough
    // to generate (and permanently file into Report History) a report snapshot.
    if (!(await canAccessReportExport(slug, user.id, user.roleRef?.key))) {
      return { ok: false as const, error: "Generating reports is restricted to Super Administrator and General Administrator." };
    }
    // Report generation runs real, potentially-heavy queries and writes a full snapshot to the
    // database — a generous per-user cap here is just a backstop against a runaway script/loop,
    // not something a person clicking "Generate Report" would ever actually hit.
    const rateLimit = checkRateLimit(`generate-report:${user.id}`, 30, 60_000);
    if (!rateLimit.ok) {
      return { ok: false as const, error: `Too many reports generated in a short time. Please wait ${rateLimit.retryAfterSeconds}s and try again.` };
    }
    const usp = new URLSearchParams(Object.entries(filterState).filter(([, v]) => v));
    let filters: ReportFilters = parseReportFilters(usp);
    let table;
    try {
      // Resolved once, here, and reused for BOTH the table build and the save below — the
      // table build must see the caller's real branch scope, and the save must persist that
      // SAME resolved scope (not the raw, pre-resolution filters), or a later re-open of this
      // exact snapshot (getGeneratedReport) checks a branchId/branchIds that was never actually
      // set and incorrectly treats the report as unauthorized. See resolveReportBranchFilters's
      // own doc comment in lib/reports.ts for the full story.
      const access = await getBranchAccess(user.id, user.roleRef?.key);
      filters = resolveReportBranchFilters(filters, access);
      table = await getReportTable(slug, filters, access);
    } catch (err) {
      if (err instanceof ReportBranchAccessError) return { ok: false as const, error: err.message };
      console.error(err);
      return { ok: false as const, error: "Something went wrong. Please try again." };
    }
    const { id } = await saveGeneratedReport({ table, filters, filterLabel, userId: user.id });
    await audit(user.id, "generate", "GeneratedReport", `${slug} report generated${filterLabel ? ` — ${filterLabel}` : ""}`, undefined, undefined);
    revalidatePath("/reports/history");
    return { ok: true as const, id, table };
  });
}

// Soft-delete only, mirroring CurrencyConversion — the snapshot stays for audit purposes.
// Gated by the same hardcoded admin-tier rule as every other report export/print action
// (canExportReports), not the per-user permission matrix, so "delete with permission" means
// exactly the same people who can already generate/download/print reports — EXCEPT for a
// Purchase report ("purchase" slug) specifically, where anyone with the Suppliers module's own
// suppliers:delete permission is also allowed, so the Delete option surfaced inside the Suppliers
// Reports workspace follows that module's own permission system rather than requiring admin-tier
// (see components/reports/ReportsCenter.tsx). A saved report is a locked, read-only snapshot —
// deleting one can never affect Supplier Outstanding, Goods Received, Inventory, Stock, or
// Payments (see GeneratedReport's own schema comment); this only ever removes the snapshot row.
export async function deleteGeneratedReport(id: string, reason?: string) {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Not authenticated." };
  const report = await prisma.generatedReport.findUnique({ where: { id }, select: { slug: true, deletedAt: true } });
  if (!report || report.deletedAt) return { ok: false, error: "Report not found." };
  const allowedByPurchaseException = report.slug === "purchase" && (await hasPermission(user.id, "suppliers", "delete"));
  if (!canExportReports(user.roleRef?.key) && !allowedByPurchaseException) {
    return { ok: false, error: "You don't have permission to delete this report." };
  }
  await softDeleteGeneratedReport(id, user.id, reason || "");
  await audit(user.id, "delete", "GeneratedReport", `Report deleted${reason ? ` — ${reason}` : ""}`, undefined, undefined);
  revalidatePath("/reports/history");
  revalidatePath("/suppliers/reports");
  return { ok: true as const };
}

// Shared across every purely-informational exchange-rate field added alongside Stock Adjustment/
// Branch Goods Dispatch/Supplier Purchase (2026-09-03) — same validation Branch/Supplier Payment
// already apply to their own `exchangeRate` (positive finite number, or omitted entirely; never
// 0/negative/NaN/Infinity). Returns `null` (valid) or an error message.
function validateOptionalExchangeRate(rate: number | undefined | null): string | null {
  if (rate === undefined || rate === null) return null;
  if (!Number.isFinite(rate) || rate <= 0) return "Exchange rate must be a positive number.";
  return null;
}

export type StockAdjustmentInput = {
  branchId: string; productId: string; quantity: number; note: string;
  // Purely informational valuation (2026-09-03) — never affects the quantity/stock-on-hand math
  // above. `value`/`currency` must both be present together or both omitted; `exchangeRate` is
  // meaningless without them.
  value?: number; currency?: "CDF" | "USD"; exchangeRate?: number;
};

// The documented manual mechanism for any stock correction — a single signed StockMovement of
// type "adjustment". See getWarehouseStockMaps in lib/distribution.ts.
// SET NEW PRICE (2026-10-07) — Central Stock (declarerId null) or one declarer's stock. The rules,
// the lock and the stale/duplicate guards live in lib/stockPriceChange.ts (one writer); this is the
// permission + audit + revalidation wrapper, same shape as createStockAdjustment below.
export async function setStockPrice(input: StockPriceChangeInput) {
  const user = await requirePermission("inventory", "edit");
  const res = await recordStockPriceChange(input, user.id);
  if (!res.ok) return res;
  await audit(user.id, "create", "StockPriceChange", `Set New Price: ${res.productName}${res.declarerName ? ` (Declarer Stock — ${res.declarerName})` : " (Central Stock)"} · ${unitMoney(res.previousUnitCost, res.currency as "CDF" | "USD")} → ${unitMoney(res.unitCost, res.currency as "CDF" | "USD")} · ${fmt(res.quantity)} on hand${input.notes?.trim() ? ` — ${input.notes.trim()}` : ""}`);
  revalidatePath("/dashboard");
  revalidatePath("/inventory");
  revalidatePath("/products");
  revalidatePath("/reports");
  return { ok: true as const, id: res.id };
}

export async function createStockAdjustment(input: StockAdjustmentInput) {
  const user = await requirePermission("inventory", "edit");
  if (!input.branchId || !input.productId || !input.quantity) return { ok: false, error: "Branch, product, and a non-zero quantity are required." };
  if (input.value !== undefined && (!Number.isFinite(input.value) || input.value <= 0)) return { ok: false, error: "Value must be a positive number." };
  if (input.value !== undefined && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  const rateError = validateOptionalExchangeRate(input.exchangeRate);
  if (rateError) return { ok: false, error: rateError };
  const [branch, product] = await Promise.all([
    prisma.branch.findUnique({ where: { id: input.branchId } }),
    prisma.product.findUnique({ where: { id: input.productId } }),
  ]);
  if (!branch || !product) return { ok: false, error: "Branch or product not found." };
  const branchError = await checkRegularBranchAccess(user.id, user.roleRef?.key, branch);
  if (branchError) return branchError;
  // Same duplicate-submit guard every other stock/financial creator uses — an identical adjustment
  // re-sent within the submit window (double-click, retry) must not move stock twice.
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId, async (tx) => {
      const dup = await tx.stockMovement.findFirst({
        where: { branchId: input.branchId, productId: input.productId, type: "adjustment", quantity: input.quantity, note: input.note || "", date: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      await tx.stockMovement.create({
        data: {
          branchId: input.branchId, productId: input.productId, type: "adjustment", quantity: input.quantity,
          fromName: "Manual Adjustment", toName: branch.name, note: input.note || "", date: new Date(), // datetime-audit: reviewed — an adjustment stores the INSTANT it was made (the duplicate guard above needs it; StockMovement has no createdAt). Every reader converts it with storedDateToBusinessDate / a zoned range.
          value: input.value ?? null, currency: input.value !== undefined ? input.currency : null,
          exchangeRate: input.value !== undefined ? input.exchangeRate ?? null : null,
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "StockMovement", `Adjustment: ${input.quantity > 0 ? "+" : ""}${input.quantity} ${product.name} at ${branch.name}${input.note ? ` — ${input.note}` : ""}`, undefined, branch.name);
  // getWarehouseStockMaps folds "adjustment" movements into warehouse stock, which feeds the
  // Dashboard's Warehouse Stock KPI.
  revalidatePath("/dashboard");
  revalidatePath("/inventory");
  return { ok: true };
}

// ---- Declarer Stock Adjustment (2026-11-02) ----
// Increase or decrease ONE declarer's stock of ONE product by a signed quantity, with a reason, notes and a business date. Immediate (no approval step — owner
// decision), authorized by inventory:edit (the permission Central Stock adjustments and Set New Price use) and confirmed in the form's confirmation step. QUANTITY ONLY:
// it never touches a unit cost, purchase, payment, expense, cash figure or Central Stock. The record is immutable (corrected by a new opposite adjustment), the
// quantity before/after is snapshotted on it, and a decrease that would take the declarer's stock below zero is refused. The whole check-and-write runs under the
// declarer's stock lock — the same LOCK.DECLARER_STOCK dispatch create/approve take — so it can't race a dispatch past the availability check.
export type DeclarerStockAdjustmentInput = { declarerId: string; productId: string; direction: "increase" | "decrease"; quantity: number; reason: string; notes?: string; date: string };

// Read-only: the declarer's current on-hand quantity of a product, for the form's live preview (the same getDeclarerStockMap figure everything else reads).
export async function getDeclarerStockQuantityAction(declarerId: string, productId: string): Promise<{ available: number; unit: string; productName: string }> {
  await requirePermission("inventory", "view");
  const [maps, product] = await Promise.all([getDeclarerStockMap([declarerId]), prisma.product.findUnique({ where: { id: productId }, select: { name: true, unit: true } })]);
  return { available: maps.get(declarerId)?.get(productId) ?? 0, unit: product?.unit ?? "units", productName: product?.name ?? "" };
}

export async function createDeclarerStockAdjustment(input: DeclarerStockAdjustmentInput) {
  const user = await requirePermission("inventory", "edit");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const quantity = Number(input.quantity);
  const notes = (input.notes ?? "").trim();
  const [declarer, product] = await Promise.all([
    prisma.declarer.findUnique({ where: { id: input.declarerId }, select: { id: true, name: true } }),
    prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, name: true, unit: true } }),
  ]);
  if (!declarer) return { ok: false, error: "Declarer not found." };
  if (!product) return { ok: false, error: "Product not found." };
  const shape = declarerAdjustmentError({ declarerId: input.declarerId, productId: input.productId, direction: input.direction, quantity, reason: input.reason, notes, date: input.date }, Number.POSITIVE_INFINITY, product.name, product.unit);
  if (shape) return { ok: false, error: shape };
  const date = parseBusinessDate(input.date);
  const signed = signedAdjustmentQuantity(input.direction, quantity);
  let row;
  try {
    row = await withAdvisoryLock(LOCK.DECLARER_STOCK, input.declarerId, async (tx) => {
      const available = (await getDeclarerStockMap([input.declarerId], tx)).get(input.declarerId)?.get(input.productId) ?? 0;
      const problem = declarerAdjustmentError({ declarerId: input.declarerId, productId: input.productId, direction: input.direction, quantity, reason: input.reason, notes, date: input.date }, available, product.name, product.unit);
      if (problem) throw new RejectedError(problem);
      const dup = await tx.declarerStockAdjustment.findFirst({ where: { declarerId: input.declarerId, productId: input.productId, quantity: signed, reason: input.reason, date, createdAt: { gte: recentSubmitWindow() } } });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.declarerStockAdjustment.create({
        data: { declarerId: input.declarerId, productId: input.productId, quantity: signed, quantityBefore: available, quantityAfter: available + signed, reason: input.reason, notes, date, createdById: user.id },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "DeclarerStockAdjustment", `Declarer Stock Adjustment ${declarerStockAdjustmentNumber(row.seq)}: ${declarer.name} · ${product.name} ${signed > 0 ? "+" : ""}${signed} ${product.unit} (${row.quantityBefore} → ${row.quantityAfter}) · ${input.reason} · ${fmtDate(row.date)}${notes ? ` — ${notes}` : ""}`);
  revalidateDeclarers();
  revalidatePath("/inventory");
  revalidatePath("/dashboard");
  revalidatePath("/products");
  return { ok: true, id: row.id, quantityBefore: row.quantityBefore, quantityAfter: row.quantityAfter };
}

// ============================================================================
// ---- Customer (2026-09-12) — buyers of Faraj's products/services, a COMPLETELY SEPARATE
// financial party from Supplier/Declarer/Branch. Customer/CustomerSale/CustomerPayment CRUD
// mirrors Supplier/SupplierPurchase/SupplierPayment's shape exactly (own "customers" permission
// module, own foldCustomerBalance in lib/customers.ts — never a competing formula), scoped to its
// own module rather than reusing "suppliers" — see permissionTypes.ts's own comment on why.
// ============================================================================

function revalidateCustomers() {
  revalidatePath("/dashboard");
  revalidatePath("/customers");
  revalidatePath("/customers/sales");
  revalidatePath("/customers/payments");
  revalidatePath("/customers/reports");
}

export type CustomerInput = {
  name: string; company: string; phone: string; email: string; address: string; customerType: string; status: string; notes: string;
  // A customer's balance carried forward as of a date — optional, mirrors SupplierInput's own
  // opening-balance fields exactly. Never a fake CustomerSale/CustomerPayment; stored as its own
  // CustomerOpeningBalance row.
  openingBalanceCdf?: number; openingBalanceUsd?: number; openingBalanceEffectiveDate?: string; openingBalanceNote?: string;
};

type ParsedCustomerOpeningBalance = { amountCdf: number; amountUsd: number; effectiveDate: Date; effectiveDateStr: string; notes: string };

// Mirrors parseOpeningBalanceInput (Supplier) exactly — pure validation, no DB access.
function parseCustomerOpeningBalanceInput(input: Pick<CustomerInput, "openingBalanceCdf" | "openingBalanceUsd" | "openingBalanceEffectiveDate" | "openingBalanceNote">): { ok: true; data: ParsedCustomerOpeningBalance | null } | { ok: false; error: string } {
  // BUSINESS value, stored as typed (positive = the customer owes Faraj) and marked
  // convention "business" by saveCustomerOpeningBalance — no translation on the way in.
  const amountCdf = Number(input.openingBalanceCdf) || 0;
  const amountUsd = Number(input.openingBalanceUsd) || 0;
  if (!Number.isFinite(amountCdf) || !Number.isFinite(amountUsd)) return { ok: false, error: "Enter valid opening balance amounts." };
  const effectiveDateStr = input.openingBalanceEffectiveDate || "";
  if (amountCdf === 0 && amountUsd === 0 && !effectiveDateStr) return { ok: true, data: null };
  if (!effectiveDateStr) return { ok: false, error: "Opening balance effective date is required." };
  const effectiveDate = parseBusinessDate(effectiveDateStr);
  if (Number.isNaN(effectiveDate.getTime())) return { ok: false, error: "Enter a valid opening balance effective date." };
  return { ok: true, data: { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes: input.openingBalanceNote || "" } };
}

function customerOpeningBalanceSnapshot(row: { customerId: string; amountCdf: number; amountUsd: number; effectiveDate: Date; notes: string; convention?: string }) {
  return { customerId: row.customerId, amountCdf: row.amountCdf, amountUsd: row.amountUsd, convention: row.convention ?? OPENING_CONVENTION_BUSINESS, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// Upserts (never duplicates — customerId is @unique) the one opening-balance row for a customer —
// mirrors saveSupplierOpeningBalance/saveDeclarerOpeningBalance exactly.
async function saveCustomerOpeningBalance(userId: string, customerId: string, customerName: string, data: ParsedCustomerOpeningBalance) {
  const { amountCdf, amountUsd, effectiveDate, effectiveDateStr, notes } = data;
  const existing = await prisma.customerOpeningBalance.findUnique({ where: { customerId } });
  await prisma.customerOpeningBalance.upsert({
    where: { customerId },
    // Always written in the BUSINESS convention — re-saving a legacy row therefore also normalises it.
    create: { customerId, amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS, effectiveDate, notes, createdById: userId },
    update: { amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS, effectiveDate, notes, updatedById: userId },
  });
  await auditChange(
    userId, existing ? "update" : "create", "CustomerOpeningBalance",
    `${customerName}: ${amountCdf.toLocaleString()} CDF / $${amountUsd.toLocaleString()} (positive = owes Faraj) · effective ${effectiveDateStr}`,
    existing ? customerOpeningBalanceSnapshot(existing) : null,
    customerOpeningBalanceSnapshot({ customerId, amountCdf, amountUsd, effectiveDate, notes }),
  );
}

export async function createCustomer(input: CustomerInput) {
  return withPerf("action:createCustomer", async () => {
    const user = await requirePermission("customers", "create");
    if (!input.name.trim()) return { ok: false, error: "Customer name is required." };
    const parsedOpening = parseCustomerOpeningBalanceInput(input);
    if (!parsedOpening.ok) return parsedOpening;

    const c = await prisma.customer.create({
      data: {
        name: input.name.trim(), company: input.company.trim(), phone: input.phone.trim(), email: input.email.trim(), address: input.address.trim(),
        customerType: input.customerType || "Individual", status: input.status || "Active", notes: input.notes || "",
      },
    });
    if (parsedOpening.data) await saveCustomerOpeningBalance(user.id, c.id, c.name, parsedOpening.data);
    await audit(user.id, "create", "Customer", c.name);
    revalidateCustomers();
    return { ok: true, id: c.id };
  });
}

export type CustomerUpdateInput = CustomerInput & { id: string };

export async function updateCustomer(input: CustomerUpdateInput) {
  return withPerf("action:updateCustomer", async () => {
    const user = await requirePermission("customers", "edit");
    if (!input.name.trim()) return { ok: false, error: "Customer name is required." };
    const parsedOpening = parseCustomerOpeningBalanceInput(input);
    if (!parsedOpening.ok) return parsedOpening;

    const c = await prisma.customer.update({
      where: { id: input.id },
      data: {
        name: input.name.trim(), company: input.company.trim(), phone: input.phone.trim(), email: input.email.trim(), address: input.address.trim(),
        customerType: input.customerType || "Individual", status: input.status || "Active", notes: input.notes || "",
      },
    });
    if (parsedOpening.data) await saveCustomerOpeningBalance(user.id, c.id, c.name, parsedOpening.data);
    await audit(user.id, "update", "Customer", c.name);
    revalidateCustomers();
    return { ok: true, id: c.id };
  });
}

// hasHistory must cover EVERY Customer relation that onDelete:Cascade would silently destroy —
// mirrors deleteSupplier's own philosophy exactly (see that function's own comment).
async function getCustomerDependents(id: string) {
  const c = await prisma.customer.findUnique({
    where: { id },
    include: { _count: { select: { sales: true, payments: true } }, openingBalance: { select: { id: true } } },
  });
  if (!c) return null;
  const dependents = [
    { label: "Sales", count: c._count.sales },
    { label: "Payments", count: c._count.payments },
    { label: "Opening Balance", count: c.openingBalance ? 1 : 0 },
  ].filter((d) => d.count > 0);
  return { name: c.name, dependents };
}

// Every dependent counted above is Cascade-linked financial/accounting history, so it's never
// safe to hard-delete a Customer once any exist.
export async function getCustomerDeletionPreview(id: string): Promise<{ ok: true; preview: EntityDeletionPreview } | { ok: false; error: string }> {
  await requirePermission("customers", "delete");
  const c = await getCustomerDependents(id);
  if (!c) return { ok: false, error: "Customer not found." };
  return { ok: true, preview: { name: c.name, hasDependents: c.dependents.length > 0, canHardDelete: false, dependents: c.dependents } };
}

export async function markCustomerInactive(id: string, password: string) {
  const user = await requirePermission("customers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const c = await prisma.customer.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!c) return { ok: false, error: "Customer not found." };
  await prisma.customer.update({ where: { id }, data: { status: "Inactive" } });
  await audit(user.id, "update", "Customer", `${c.name} marked Inactive`);
  revalidateCustomers();
  return { ok: true };
}

export async function deleteCustomer(id: string, password: string) {
  return withPerf("action:deleteCustomer", async () => {
    const user = await requirePermission("customers", "delete");
    if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
    const c = await getCustomerDependents(id);
    if (!c) return { ok: false, error: "Customer not found." };
    if (c.dependents.length > 0) return { ok: false, error: `${c.name} has ${c.dependents.map((d) => d.label.toLowerCase()).join("/")} history — mark it Inactive instead of deleting.` };
    await prisma.customer.delete({ where: { id } });
    await audit(user.id, "delete", "Customer", c.name);
    revalidateCustomers();
    return { ok: true };
  });
}

// ---- Customer Sale ----

export type CustomerSaleLineInput = { productId?: string; productName: string; quantity: number; unit?: string; unitPrice: number };
export type CustomerSaleInput = {
  customerId: string; date: string; referenceNumber: string;
  // Which currency the product lines' own Unit Price/Total are denominated in — display/
  // interpretation only as of the 2026-09-13 dual-currency redesign (see CustomerSale's own
  // schema comment). Drives which of amountCdf/amountUsd below is server-computed from the
  // lines (never trusted from the client for that side).
  currency: string; exchangeRate?: number | null; notes: string;
  // The dual sale amount, same shape as CustomerPaymentInput's own amountCdf/amountUsd — a sale
  // can carry a genuine amount in EITHER or BOTH currencies. Whichever one matches `currency` is
  // ALWAYS overwritten server-side with the real product-line total; the other is trusted as a
  // genuinely independent amount with no line-level detail behind it (mirrors how a Payment's
  // dual amounts are both trusted, since neither has "lines").
  amountCdf?: number; amountUsd?: number;
  // The branch this sale belongs to (2026-11-05). A branch-restricted user MUST send one of their assigned branches; an all-branches user may send one or none (company-wide). On EDIT, omitted
  // = keep the saved branch; only an all-branches user may change or clear it.
  branchId?: string | null;
  lines: CustomerSaleLineInput[];
};

// The product lines ALWAYS determine the sale amount in their OWN pricing currency (never an
// independently-entered figure for that side — the spec's own worked example, FROMA 100×$20 +
// AFRICA 50×$10 = Sale Total $2,500, has no other total to enter for USD here). Computed
// server-side, never trusted from the client for the line-matching currency.
function customerSaleLineTotal(lines: { quantity: number; unitPrice: number }[]): number {
  return lines.reduce((a, l) => a + calculateLineTotal(l.quantity, l.unitPrice), 0);
}

// Shared by createCustomerSale/updateCustomerSale — the line-matching currency's amount is
// ALWAYS the real product-line total (server-authoritative); the other currency's amount is
// whatever the client sent (a genuinely independent value, same trust level as a Payment's own
// dual amounts, which have no lines to validate against either).
function resolveCustomerSaleAmounts(currency: string, lines: { quantity: number; unitPrice: number }[], clientCdf: number, clientUsd: number): { amountCdf: number; amountUsd: number } {
  const lineTotal = customerSaleLineTotal(lines);
  return {
    amountCdf: currency === "CDF" ? lineTotal : clientCdf,
    amountUsd: currency === "USD" ? lineTotal : clientUsd,
  };
}

export async function createCustomerSale(input: CustomerSaleInput) {
  const user = await requirePermission("customers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.customerId) return { ok: false, error: "Customer is required." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  const rateError = validateOptionalExchangeRate(input.exchangeRate ?? null);
  if (rateError) return { ok: false, error: rateError };
  const lines = (input.lines ?? []).filter((l) => l.productName?.trim() && l.quantity > 0);
  if (lines.length === 0) return { ok: false, error: "At least one product line with a quantity greater than zero is required." };
  if (lines.some((l) => l.unitPrice < 0)) return { ok: false, error: "Selling price can't be negative." };
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
  if (!customer) return { ok: false, error: "Customer not found." };
  // BRANCH ASSIGNMENT (2026-11-05): a branch-restricted user must pick one of THEIR branches (no company-wide sale); an all-branches user may pick any real branch or none.
  const saleBranchId = input.branchId || null;
  const saleAccess = await getBranchAccess(user.id, user.roleRef?.key);
  if (!saleAccess.allBranches && !saleBranchId) return { ok: false, error: "Select the branch this sale belongs to." };
  if (saleBranchId) {
    const saleBranch = await prisma.branch.findUnique({ where: { id: saleBranchId }, select: { id: true, type: true } });
    if (!saleBranch || saleBranch.type !== "branch") return { ok: false, error: "Branch not found." };
    const saleBranchError = await checkBranchAccess(user.id, user.roleRef?.key, saleBranchId);
    if (saleBranchError) return saleBranchError;
  }
  const currency = input.currency || "CDF";
  const { amountCdf, amountUsd } = resolveCustomerSaleAmounts(currency, lines, Number(input.amountCdf) || 0, Number(input.amountUsd) || 0);
  // CENTRAL STOCK (2026-10-07): goods sold leave Central Stock, and a sale is live the instant it
  // is created (no draft/approval state), so creation IS the authoritative stock-out event. The
  // lines must fit what Central Stock holds — checked by the ONE canonical gate inside the same
  // transaction that writes them, under the Central Branch's stock lock (lock order: CREATE_DEDUP,
  // then WAREHOUSE_STOCK — always last). The deduction itself is read live from the sale's own
  // lines (getWarehouseStockMaps' customerSaleOut bucket, `stockAccounted: true`) — nothing is
  // written to stock here, so a retry, a refresh or a re-read can never deduct twice; the
  // duplicate-submission guard below keeps a double-click from creating a second sale at all.
  const central = await getCentralBranch();
  if (!central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };

  let sale;
  try {
    sale = await withAdvisoryLocks([[LOCK.CREATE_DEDUP, input.customerId], [LOCK.WAREHOUSE_STOCK, central.id]], async (tx) => {
      const stock = await checkCentralStockAvailability(lines, { client: tx });
      if (!stock.ok) throw new RejectedError(stock.error);
      const dup = await tx.customerSale.findFirst({
        where: { customerId: input.customerId, date: parseBusinessDate(input.date), amountCdf, amountUsd, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.customerSale.create({
        data: {
          customerId: input.customerId, date: parseBusinessDate(input.date), referenceNumber: input.referenceNumber || "", branchId: saleBranchId,
          currency, amountCdf, amountUsd, exchangeRate: input.exchangeRate ?? null, notes: input.notes || "", createdById: user.id, stockAccounted: true,
          lines: { create: lines.map((l) => ({ productId: l.productId || null, productName: l.productName.trim(), quantity: l.quantity, unit: l.unit || "", unitPrice: l.unitPrice, lineTotal: calculateLineTotal(l.quantity, l.unitPrice) })) },
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "CustomerSale", `${customer.name} · ${input.referenceNumber || "no reference"} · ${lines.length} product${lines.length === 1 ? "" : "s"} · ${describePaymentAmounts(amountUsd, amountCdf, true, input.exchangeRate ?? null, true)}`);
  revalidateCustomers();
  return { ok: true, id: sale.id };
}

export type CustomerSaleUpdateInput = CustomerSaleInput & { id: string; version: number };

export async function updateCustomerSale(input: CustomerSaleUpdateInput) {
  const user = await requirePermission("customers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "customerSale", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  if (!input.customerId) return { ok: false, error: "Customer is required." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };
  const rateError = validateOptionalExchangeRate(input.exchangeRate ?? null);
  if (rateError) return { ok: false, error: rateError };
  const lines = (input.lines ?? []).filter((l) => l.productName?.trim() && l.quantity > 0);
  if (lines.length === 0) return { ok: false, error: "At least one product line with a quantity greater than zero is required." };
  if (lines.some((l) => l.unitPrice < 0)) return { ok: false, error: "Selling price can't be negative." };
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
  if (!customer) return { ok: false, error: "Customer not found." };
  const voidCheck = await prisma.customerSale.findUnique({ where: { id: input.id }, select: { voidedAt: true, stockAccounted: true, branchId: true, lines: { select: { productId: true, quantity: true } } } });
  if (!voidCheck) return { ok: false, error: "Sale not found." };
  // BRANCH SCOPE (2026-11-05): a branch-restricted user can edit only sales of their own branches — never another branch's, never a historical company-wide (branchId NULL) sale.
  const saleScopeError = await checkBranchAccess(user.id, user.roleRef?.key, voidCheck.branchId);
  if (saleScopeError) return saleScopeError;
  // The branch is kept unless an ALL-branches user explicitly changes (or clears) it; a restricted user can neither move a sale to another branch nor remove its branch.
  let nextSaleBranchId: string | null = voidCheck.branchId;
  if (input.branchId !== undefined && (input.branchId || null) !== voidCheck.branchId) {
    const sa = await getBranchAccess(user.id, user.roleRef?.key);
    if (!sa.allBranches) return { ok: false, error: "You can't move a sale to another branch or remove its branch." };
    if (input.branchId) {
      const target = await prisma.branch.findUnique({ where: { id: input.branchId }, select: { id: true, type: true } });
      if (!target || target.type !== "branch") return { ok: false, error: "Branch not found." };
    }
    nextSaleBranchId = input.branchId || null;
  }
  if (voidCheck.voidedAt) return { ok: false, error: "This sale has been voided and can no longer be edited." };
  const currency = input.currency || "CDF";
  const { amountCdf, amountUsd } = resolveCustomerSaleAmounts(currency, lines, Number(input.amountCdf) || 0, Number(input.amountUsd) || 0);
  // CENTRAL STOCK (2026-10-07) — same gate as createCustomerSale, inside the same stock-locked
  // transaction that rewrites the lines. This sale's OWN current lines are already deducted from
  // the live figure, so they are released before the comparison (the edit replaces them): only
  // the final saved quantities ever count, never old + new. A sale saved before stock accounting
  // existed (stockAccounted false) stays a purely financial record — its edit takes no lock and
  // runs no gate, and it is never retroactively deducted.
  const central = voidCheck.stockAccounted ? await getCentralBranch() : null;
  if (voidCheck.stockAccounted && !central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };

  let sale;
  try {
    const runUpdate = async (tx: PrismaOrTx) => {
      if (voidCheck.stockAccounted) {
        const stock = await checkCentralStockAvailability(lines, { client: tx, release: voidCheck.lines });
        if (!stock.ok) throw new RejectedError(stock.error);
      }
      const claim = await tx.customerSale.updateMany({
        where: { id: input.id, version: input.version, voidedAt: null },
        data: {
          customerId: input.customerId, date: parseBusinessDate(input.date), referenceNumber: input.referenceNumber || "", branchId: nextSaleBranchId,
          currency, amountCdf, amountUsd, exchangeRate: input.exchangeRate ?? null, notes: input.notes || "", version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await tx.customerSaleLine.deleteMany({ where: { saleId: input.id } });
      await tx.customerSaleLine.createMany({ data: lines.map((l) => ({ saleId: input.id, productId: l.productId || null, productName: l.productName.trim(), quantity: l.quantity, unit: l.unit || "", unitPrice: l.unitPrice, lineTotal: calculateLineTotal(l.quantity, l.unitPrice) })) });
      return tx.customerSale.findUniqueOrThrow({ where: { id: input.id } });
    };
    sale = central ? await withAdvisoryLock(LOCK.WAREHOUSE_STOCK, central.id, runUpdate) : await prisma.$transaction(runUpdate);
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "update", "CustomerSale", `${customer.name} · ${sale.referenceNumber || "no reference"} · ${lines.length} product${lines.length === 1 ? "" : "s"} · ${describePaymentAmounts(amountUsd, amountCdf, true, input.exchangeRate ?? null, true)}${nextSaleBranchId !== voidCheck.branchId ? ` · branch changed: ${voidCheck.branchId ?? "company-wide"} → ${nextSaleBranchId ?? "company-wide"}` : ""}`);
  revalidateCustomers();
  return { ok: true, id: sale.id };
}

// Same "hard delete only after voiding" convention as deleteSupplierPurchase — a sale is live the
// instant it's created, so deleting one that hasn't been voided first would silently erase real
// accounting history.
export async function deleteCustomerSale(id: string, password: string) {
  const user = await requirePermission("customers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const s = await prisma.customerSale.findUnique({ where: { id }, include: { customer: true } });
  if (!s) return { ok: false, error: "Sale not found." };
  const saleScopeError = await checkBranchAccess(user.id, user.roleRef?.key, s.branchId); // branch scope (2026-11-05)
  if (saleScopeError) return saleScopeError;
  if (!s.voidedAt) return { ok: false, error: "This sale has already affected the customer's balance — void it first to preserve accounting history, then it can be deleted." };
  const gone = await prisma.customerSale.deleteMany({ where: { id, voidedAt: { not: null } } });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "CustomerSale", `${s.customer.name} · ${s.referenceNumber || "no reference"} (previously voided: ${s.voidReason})`);
  revalidateCustomers();
  return { ok: true };
}

// The safe alternative to deleting a sale that's already affected the customer's balance — never
// removes the row (history stays intact and queryable), just marks it excluded from every
// balance/statement calculation going forward (see foldCustomerBalance's callers, all of which
// filter `voidedAt: null`). Mirrors voidSupplierPurchase's soft-void convention exactly. No stock
// write here either: a stock-accounted sale's units are read live from its lines while
// `voidedAt` is null (getWarehouseStockMaps' customerSaleOut bucket), so voiding releases them
// back to Central Stock by the same switch that reverses its receivable effect — never a second,
// compensating movement, and nothing to double-reverse on a retry.
export async function voidCustomerSale(id: string, reason: string, password: string) {
  const user = await requirePermission("customers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  if (!reason.trim()) return { ok: false, error: "A reason is required to void a sale." };
  const existing = await prisma.customerSale.findUnique({ where: { id }, include: { customer: true } });
  if (!existing) return { ok: false, error: "Sale not found." };
  const saleScopeError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId); // branch scope (2026-11-05)
  if (saleScopeError) return saleScopeError;
  if (existing.voidedAt) return { ok: false, error: "This sale has already been voided." };
  await prisma.customerSale.update({ where: { id }, data: { voidedAt: new Date(), voidedById: user.id, voidReason: reason.trim() } });
  await audit(user.id, "void", "CustomerSale", `${existing.customer.name} · ${existing.referenceNumber || "no reference"} · ${describePaymentAmounts(existing.amountUsd, existing.amountCdf, true, existing.exchangeRate, true)} · reason: ${reason.trim()}`);
  revalidateCustomers();
  return { ok: true };
}

// ---- Customer Payment ----

export type CustomerPaymentInput = {
  customerId: string; date: string; amountUsd: number; amountCdf: number; exchangeRate: number | null;
  method: string; referenceNumber: string; notes: string; branchId?: string;
  // Which Sale this payment settles — optional (a customer may carry a single running balance
  // across several sales), but when set must belong to THIS customer — re-checked server-side,
  // never trusted from the client. Mirrors validateDeclarerPaymentPurchase exactly.
  saleId?: string;
};

async function validateCustomerPaymentSale(customerId: string, saleId: string | undefined, actor: { id: string; roleKey?: string | null }): Promise<string | null> {
  if (!saleId) return null;
  const sale = await prisma.customerSale.findUnique({ where: { id: saleId }, select: { customerId: true, branchId: true } });
  if (!sale) return "Selected sale not found.";
  if (sale.customerId !== customerId) return "That sale belongs to a different customer.";
  if (await checkBranchAccess(actor.id, actor.roleKey, sale.branchId)) return "That sale belongs to a branch you are not assigned to.";
  return null;
}

export async function createCustomerPayment(input: CustomerPaymentInput) {
  const user = await requirePermission("customers", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  // Every new payment uses the "both" settlement direction, same standard as every other payment
  // type in this app (see applyCurrencySettlementDirection's own comment).
  const usdSettlesCdf = true;
  const cdfSettlesUsd = true;
  if (!input.customerId) return { ok: false, error: "Customer is required." };
  const amountError = validatePaymentAmounts(amountUsd, amountCdf, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
  if (!customer) return { ok: false, error: "Customer not found." };
  const saleError = await validateCustomerPaymentSale(input.customerId, input.saleId, { id: user.id, roleKey: user.roleRef?.key });
  if (saleError) return { ok: false, error: saleError };
  // A branchId=null payment is "company-wide" — same rule as SupplierPayment/DeclarerPayment.
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
  if (branchError) return branchError;

  let p;
  try {
    p = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.customerId, async (tx) => {
      const dup = await tx.customerPayment.findFirst({
        where: { customerId: input.customerId, date: parseBusinessDate(input.date), amountUsd, amountCdf, usdSettlesCdf, cdfSettlesUsd, exchangeRate, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      // A customer payment is always allowed regardless of the current outstanding balance — an
      // advance/overpayment is a valid credit, never blocked, clamped, or silently adjusted. Same
      // rule as createSupplierPayment/createDeclarerPayment.
      return tx.customerPayment.create({
        data: {
          customerId: input.customerId, date: parseBusinessDate(input.date), amountUsd, amountCdf, usdSettlesCdf, cdfSettlesUsd, exchangeRate,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "",
          branchId: input.branchId || null, saleId: input.saleId || null, createdById: user.id,
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "CustomerPayment", `${customer.name} · ${describePaymentAmounts(amountUsd, amountCdf, usdSettlesCdf, exchangeRate, cdfSettlesUsd)}`);
  revalidateCustomers();

  // Recording alone still does nothing to Available Cash or the customer's own receivable — both
  // only move once this is approved (approveCustomerPayment, 2026-09-17 "Cash Flow — Customer
  // Payments Missing" — see foldCustomerBalance's callers, which all filter status:"approved", and
  // getCustomerPaymentsTotal in lib/metrics.ts). The earlier "§27" rule that kept a Customer
  // Payment permanently disconnected from Available Cash/Cash Collection has been superseded: that
  // rule was waiting for "an explicit existing accounting transaction that connects them," which
  // this ticket's own requirement to show Customer Payments in Cash Flow now is. This notification
  // is purely the same "awaiting approval" queue every other payment type already has.
  const admins = await resolveAdminTierUserIds();
  await notifyUsers(admins, {
    type: "customer-payment-pending",
    title: `Customer payment awaiting approval — ${customer.name}`,
    body: `${describePaymentAmounts(amountUsd, amountCdf, usdSettlesCdf, exchangeRate, cdfSettlesUsd)} received, not yet applied to the customer's balance.`,
    href: "/customers/payments",
  });
  return { ok: true, id: p.id };
}

export type CustomerPaymentUpdateInput = CustomerPaymentInput & { id: string; version: number };

export async function updateCustomerPayment(input: CustomerPaymentUpdateInput) {
  const user = await requirePermission("customers", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "customerPayment", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountUsd = Number(input.amountUsd) || 0;
  const amountCdf = Number(input.amountCdf) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.customerId) return { ok: false, error: "Customer is required." };
  const amountError = validatePaymentAmounts(amountUsd, amountCdf, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
  if (!customer) return { ok: false, error: "Customer not found." };
  const existing = await prisma.customerPayment.findUnique({ where: { id: input.id } });
  if (existing?.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to make changes." };
  const saleError = await validateCustomerPaymentSale(input.customerId, input.saleId, { id: user.id, roleKey: user.roleRef?.key });
  if (saleError) return { ok: false, error: saleError };
  if (existing) {
    const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
    if (existingBranchError) return existingBranchError;
  }
  const newBranchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
  if (newBranchError) return newBranchError;
  const claim = await prisma.customerPayment.updateMany({
    where: { id: input.id, version: input.version, locked: false },
    data: { customerId: input.customerId, date: parseBusinessDate(input.date), amountUsd, amountCdf, exchangeRate, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", branchId: input.branchId || null, saleId: input.saleId || null, version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  const p = await prisma.customerPayment.findUniqueOrThrow({ where: { id: input.id } });
  await auditChange(user.id, "update", "CustomerPayment", `${customer.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)}`, existing ? paymentSnapshot(existing) : null, paymentSnapshot(p));
  revalidateCustomers();
  return { ok: true, id: p.id };
}

export async function deleteCustomerPayment(id: string, password: string) {
  const user = await requirePermission("customers", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.customerPayment.findUnique({ where: { id }, include: { customer: true } });
  if (!p) return { ok: false, error: "Payment not found." };
  if (p.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to delete." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, p.branchId);
  if (branchError) return branchError;
  const gone = await prisma.customerPayment.deleteMany({ where: { id, locked: false } });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "CustomerPayment", `${p.customer.name} · ${describePaymentAmounts(p.amountUsd, p.amountCdf, p.usdSettlesCdf, p.exchangeRate, p.cdfSettlesUsd)}`);
  revalidateCustomers();
  return { ok: true };
}

// Approving is what actually applies a Customer Payment to the receivable (see
// foldCustomerBalance's callers) — recording one only puts it in the pending queue.
// 2026-09-17 "Cash Flow — Customer Payments Missing" — approving a Customer Payment now also
// credits Available Cash (real physical cash Faraj received), reversing the earlier "§27" rule
// (createCustomerPayment's own comment) that deliberately kept Customer Payment
// disconnected from Cash Collection absent an explicit connecting transaction — this ticket is
// that transaction. Mirrors approveCompanyExpense/approveDeclarerPayment's exact pattern: the
// status flip happens inside the same LOCK.AVAILABLE_CASH advisory lock getAvailableCash's other
// writers already use, with before/after Available Cash recorded in the audit trail.
export async function approveCustomerPayment(id: string) {
  const user = await requirePermission("customers", "approve");
  const existing = await prisma.customerPayment.findUnique({ where: { id }, include: { customer: true } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  const before = await getAvailableCash(await getOverallCashCollected());
  try {
    await withAdvisoryLock(LOCK.AVAILABLE_CASH, "global", async (tx) => {
      const claim = await tx.customerPayment.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedAt: new Date() } });
      if (claim.count === 0) throw new RejectedError("This payment was already approved by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  const after = await getAvailableCash(await getOverallCashCollected());
  await audit(user.id, "approve", "CustomerPayment", `${existing.customer.name} · ${describePaymentAmounts(existing.amountUsd, existing.amountCdf, true, existing.exchangeRate, true)} · Available Cash USD ${money(before.usd, "USD")} → ${money(after.usd, "USD")}, CDF ${money(before.cdf, "CDF")} → ${money(after.cdf, "CDF")}`);
  revalidateCustomers();
  return { ok: true };
}

export async function unapproveCustomerPayment(id: string) {
  const user = await requirePermission("customers", "approve");
  const existing = await prisma.customerPayment.findUnique({ where: { id }, include: { customer: true } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  const before = await getAvailableCash(await getOverallCashCollected());
  await prisma.customerPayment.update({ where: { id }, data: { status: "pending", locked: false, approvedAt: null } });
  const after = await getAvailableCash(await getOverallCashCollected());
  await audit(user.id, "unapprove", "CustomerPayment", `${existing.customer.name} · ${describePaymentAmounts(existing.amountUsd, existing.amountCdf, true, existing.exchangeRate, true)} · Available Cash USD ${money(before.usd, "USD")} → ${money(after.usd, "USD")}, CDF ${money(before.cdf, "CDF")} → ${money(after.cdf, "CDF")}`);
  revalidateCustomers();
  return { ok: true };
}

// ---- Customer read/detail/pagination actions ----

export async function getCustomerDetailAction(customerId: string) {
  const user = await requirePermission("customers", "view");
  return getCustomerDetail(customerId, await getBranchAccess(user.id, user.roleRef?.key));
}

export async function getCustomerSaleOptionsAction(customerId: string) {
  await requirePermission("customers", "view");
  if (!customerId) return [];
  const user = await requireUser();
  return getCustomerSaleOptions(customerId, await getBranchAccess(user.id, user.roleRef?.key));
}

export async function getSaleLinesForSaleAction(saleId: string) {
  const user = await requirePermission("customers", "view");
  return getSaleLinesForSale(saleId, await getBranchAccess(user.id, user.roleRef?.key));
}

const CUSTOMER_LIST_PAGE_SIZE = 300;
const CUSTOMER_LIST_EXPORT_CAP = 50_000;

export async function getCustomerSalesPage(offset: number, filters: CustomerSalesExportFilters = {}) {
  const user = await requirePermission("customers", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const sales = await prisma.customerSale.findMany({
    where: customerSalesWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { customer: true, createdBy: true, lines: true, branch: { select: { name: true } } },
    skip: offset, take: CUSTOMER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = sales.length > CUSTOMER_LIST_PAGE_SIZE;
  const items = sales.slice(0, CUSTOMER_LIST_PAGE_SIZE).map((s) => ({
    id: s.id, version: s.version, seq: s.seq, customerId: s.customerId, customerName: s.customer.name, date: fmtDateInput(s.date),
    referenceNumber: s.referenceNumber, amountCdf: s.amountCdf, amountUsd: s.amountUsd, currency: s.currency, exchangeRate: s.exchangeRate, notes: s.notes,
    createdByName: s.createdBy?.name ?? "—", branchId: s.branchId, branchName: s.branch?.name ?? null,
    stockAccounted: s.stockAccounted,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    voided: !!s.voidedAt, voidReason: s.voidReason,
  }));
  return { items, hasMore };
}

export async function getCustomerPaymentsPage(offset: number, filters: CustomerPaymentsExportFilters = {}) {
  await requirePermission("customers", "view");
  const payments = await prisma.customerPayment.findMany({
    where: customerPaymentsWhere(filters),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { customer: true, createdBy: true, branch: true, sale: { select: { referenceNumber: true, lines: { select: { productName: true, quantity: true } } } } },
    skip: offset, take: CUSTOMER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = payments.length > CUSTOMER_LIST_PAGE_SIZE;
  const items = payments.slice(0, CUSTOMER_LIST_PAGE_SIZE).map((p) => ({
    id: p.id, version: p.version, seq: p.seq, customerId: p.customerId, customerName: p.customer.name, date: fmtDateInput(p.date),
    amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    status: p.status, locked: p.locked, branchId: p.branchId, branchName: p.branch?.name ?? null,
    saleId: p.saleId, saleReference: p.sale?.referenceNumber ?? null,
    products: p.sale ? p.sale.lines.map((l) => `${l.productName} (${fmt(l.quantity)})`).join(", ") || "—" : null,
  }));
  return { items, hasMore };
}


export async function getCustomerSalesExportData(filters: CustomerSalesExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { date: string; customerName: string; referenceNumber: string; products: string; currency: string; exchangeRate: number | null; usdAmount: number; cdfAmount: number; createdByName: string; voided: boolean; lines: { productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number }[] }[];
}> {
  const user = await requirePermission("customers", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = customerSalesWhere(filters, access);
  const sales = await prisma.customerSale.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { customer: true, createdBy: true, lines: true }, take: CUSTOMER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = sales.map((s) => {
    // usdAmount/cdfAmount — the sale's REAL dual-currency effect via its own stored exchangeRate
    // (never today's), the exact same shared applyCurrencySettlementDirection "both" formula
    // settleSales (lib/customers.ts) uses — never a second formula. A sale now carries genuine
    // dual amounts directly (2026-09-13 redesign), same shape as a Payment — no more
    // currency-conditional single-amount trick.
    const applied = applyCurrencySettlementDirection(s.amountCdf, s.amountUsd, "both", s.exchangeRate);
    if (!s.voidedAt) { totalCdf += applied.cdf; totalUsd += applied.usd; }
    return {
      date: fmtDateInput(s.date), customerName: s.customer.name, referenceNumber: s.referenceNumber,
      products: s.lines.map((l) => `${l.productName} (${fmt(l.quantity)})`).join(", ") || "—",
      currency: s.currency, exchangeRate: s.exchangeRate, usdAmount: applied.usd, cdfAmount: applied.cdf,
      createdByName: s.createdBy?.name ?? "—", voided: !!s.voidedAt,
      lines: s.lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    };
  });
  return { totalCdf, totalUsd, rows };
}

// The New Sale form's own live "before/after" balance preview (§8/§9 of the 2026-09-13
// dual-currency redesign) — same "fold every prior transaction as of this sale's own date, then
// apply this sale's own effect" method as getCustomerPaymentBalanceContext, via the ONE canonical
// foldCustomerBalance. A Sale SUBTRACTS (matches foldCustomerBalance's own "opening - sold + paid"
// convention) — the mirror image of a Payment's own "after = before + applied".
export async function getCustomerSaleBalanceContext(saleId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null> {
  const user = await requirePermission("customers", "view");
  const sale = await prisma.customerSale.findUnique({ where: { id: saleId } });
  if (!sale) return null;
  if (await checkBranchAccess(user.id, user.roleRef?.key, sale.branchId)) return null; // not in the caller's branches
  const customer = await prisma.customer.findUnique({
    where: { id: sale.customerId },
    include: {
      sales: { where: { voidedAt: null, date: { lte: sale.date }, id: { not: saleId } }, select: { amountCdf: true, amountUsd: true, exchangeRate: true, date: true } },
      payments: { where: { status: "approved", date: { lte: sale.date } }, select: { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true, date: true } },
      openingBalance: true,
    },
  });
  if (!customer) return null;
  const before = foldCustomerBalance(relevantSinceCustomer(customer.sales, customer.openingBalance), relevantSinceCustomer(customer.payments, customer.openingBalance), openingAmountsAsOf(customer.openingBalance, await businessDayEndNow()));
  const applied = applyCurrencySettlementDirection(sale.amountCdf, sale.amountUsd, "both", sale.exchangeRate);
  // Sale = + (positive = the customer owes Faraj) — the same helper the New Sale form previews with.
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, ...computeCustomerSaleEffect(before.balanceCdf, before.balanceUsd, applied) };
}


export async function getCustomerPaymentsExportData(filters: CustomerPaymentsExportFilters = {}): Promise<{
  totalCdf: number; totalUsd: number;
  rows: { seq: number; date: string; customerName: string; saleReference: string | null; amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; usdEffect: number; cdfEffect: number; method: string; referenceNumber: string; branchName: string | null; status: string; createdByName: string }[];
}> {
  await requirePermission("customers", "view");
  const where = customerPaymentsWhere(filters);
  const payments = await prisma.customerPayment.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { customer: true, createdBy: true, branch: true, sale: { select: { referenceNumber: true } } }, take: CUSTOMER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  const rows = payments.map((p) => {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    if (p.status === "approved") { totalCdf += applied.cdf; totalUsd += applied.usd; }
    return {
      seq: p.seq, date: fmtDateInput(p.date), customerName: p.customer.name, saleReference: p.sale?.referenceNumber ?? null,
      amountCdf: p.amountCdf, amountUsd: p.amountUsd, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
      usdEffect: applied.usd, cdfEffect: applied.cdf,
      method: p.method, referenceNumber: p.referenceNumber, branchName: p.branch?.name ?? null, status: p.status, createdByName: p.createdBy?.name ?? "—",
    };
  });
  return { totalCdf, totalUsd, rows };
}

// The Receive Payment form's own live "before/after" balance preview (§10/§11) — same "fold every
// prior transaction as of this payment's own date, then apply this payment's own effect" method
// as getSupplierPaymentBalanceContext/getDeclarerPaymentBalanceContext, via the ONE canonical
// foldCustomerBalance. Customer follows Supplier's (and, since the 2026-09-14 accounting fix,
// Declarer's) "after = before + applied" convention — a payment always ADDS.
export async function getCustomerPaymentBalanceContext(paymentId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null> {
  await requirePermission("customers", "view");
  const payment = await prisma.customerPayment.findUnique({ where: { id: paymentId } });
  if (!payment) return null;
  const customer = await prisma.customer.findUnique({
    where: { id: payment.customerId },
    include: {
      sales: { where: { voidedAt: null, date: { lte: payment.date } }, select: { amountCdf: true, amountUsd: true, exchangeRate: true, date: true } },
      payments: { where: { status: "approved", date: { lte: payment.date }, id: { not: paymentId } }, select: { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true, date: true } },
      openingBalance: true,
    },
  });
  if (!customer) return null;
  const before = foldCustomerBalance(relevantSinceCustomer(customer.sales, customer.openingBalance), relevantSinceCustomer(customer.payments, customer.openingBalance), openingAmountsAsOf(customer.openingBalance, await businessDayEndNow()));
  const direction: SettlementDirection = payment.usdSettlesCdf && payment.cdfSettlesUsd ? "both" : payment.usdSettlesCdf ? "usd_to_cdf" : payment.cdfSettlesUsd ? "cdf_to_usd" : "none";
  const applied = applyCurrencySettlementDirection(payment.amountCdf, payment.amountUsd, direction, payment.exchangeRate);
  // Customer Payment = − (it reduces what the customer owes) — the same helper the form previews with.
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, ...computeCustomerPaymentEffect(before.balanceCdf, before.balanceUsd, applied) };
}

// ---- Branch Selling Prices ----
// Each branch sets its own selling price per product — separate from Inventory's Unit Cost/Stock
// Value, which is always valued at cost, never at what a branch chooses to sell for.
// Each branch sets its own selling price per product (BranchPrice, unique on
// [branchId, productId], upserted here) — the Warehouse Manager (inventory_officer) has no grant
// on the "branch-pricing" module at all (see ROLE_DEFAULTS in lib/permissionTypes.ts), and a
// Branch Manager can only ever touch their OWN branch's prices, enforced the same way every
// other branch-scoped action does: allBranches or admin-tier bypasses, otherwise a UserBranch
// membership row is required.
export type BranchPriceInput = { branchId: string; productId: string; sellingPrice: number; currency: string };

export async function setBranchPrice(input: BranchPriceInput) {
  const user = await requirePermission("branch-pricing", "edit");
  if (!input.branchId || !input.productId) return { ok: false, error: "Branch and product are required." };
  if (!Number.isFinite(input.sellingPrice) || input.sellingPrice < 0) return { ok: false, error: "Selling price can't be negative." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { ok: false, error: "Currency must be CDF or USD." };

  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
  if (branchError) return branchError;

  const [branch, product] = await Promise.all([
    prisma.branch.findUnique({ where: { id: input.branchId } }),
    prisma.product.findUnique({ where: { id: input.productId } }),
  ]);
  if (!branch || !product) return { ok: false, error: "Branch or product not found." };

  const existing = await prisma.branchPrice.findUnique({ where: { branchId_productId: { branchId: input.branchId, productId: input.productId } } });
  const price = await prisma.branchPrice.upsert({
    where: { branchId_productId: { branchId: input.branchId, productId: input.productId } },
    create: { branchId: input.branchId, productId: input.productId, sellingPrice: input.sellingPrice, currency: input.currency },
    update: { sellingPrice: input.sellingPrice, currency: input.currency },
  });
  await auditChange(
    user.id, existing ? "update" : "create", "BranchPrice", `${branch.name} · ${product.name}: ${money(input.sellingPrice, input.currency as "CDF" | "USD")}`,
    existing ? { sellingPrice: existing.sellingPrice, currency: existing.currency } : null,
    { sellingPrice: price.sellingPrice, currency: price.currency },
  );
  revalidatePath("/inventory");
  return { ok: true };
}

// ---- Notifications (thin wrappers — the Topbar bell is a client component) ----

// Grouped, action-focused bell content — "Requires Action" (live counts, see
// getRequiresActionItems' own comment on why these are never derived from the notification log
// itself) + "Recent" (last 50 notification rows grouped by type, see
// getRecentNotificationTypeCounts). Polled by the Topbar bell every 60s.
export async function getNotificationsAction() {
  const user = await requireUser();
  const [unread, requiresAction, recent] = await Promise.all([
    getUnreadCount(user.id),
    getRequiresActionItems(user.id),
    getRecentNotificationTypeCounts(user.id),
  ]);
  return { unread, requiresAction, recent };
}

export async function markNotificationRead(id: string) {
  const user = await requireUser();
  await markRead(id, user.id);
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function markAllNotificationsRead() {
  const user = await requireUser();
  await markAllRead(user.id);
  revalidatePath("/dashboard");
  return { ok: true };
}

const NOTIFICATION_HISTORY_PAGE_SIZE = 50;

export async function getNotificationHistoryPageAction(offset: number) {
  const user = await requireUser();
  return getNotificationHistoryPage(user.id, offset, NOTIFICATION_HISTORY_PAGE_SIZE);
}

// ---- Expense Management (Head Office / company expenses, outside the Daily Report) ----

function revalidateExpenseManagement() {
  revalidatePath("/dashboard");
  revalidatePath("/finance");
  revalidatePath("/finance/expenses");
  // A branch-scoped expense moves that branch's outstanding balance once approved (2026-09-27) —
  // the same screens a Give Cash refreshes.
  revalidatePath("/branches");
  revalidatePath("/branches/accounts");
  revalidatePath("/branches/accounts/payments");
  revalidatePath("/branches/accounts/report");
}

function companyExpenseSnapshot(row: { date: Date; categoryId: string; description: string; vendorName: string; branchId: string | null; currency: string; amount: number; paymentMethod: string; notes: string; exchangeRate: number | null; affectsBranchBalance: boolean; paidByBranchId?: string | null; balanceEffect: string }) {
  return {
    paidByBranchId: row.paidByBranchId ?? null,
    date: fmtDateInput(row.date), categoryId: row.categoryId, description: row.description, balanceEffect: row.balanceEffect,
    vendorName: row.vendorName, branchId: row.branchId, currency: row.currency, amount: row.amount,
    paymentMethod: row.paymentMethod, notes: row.notes, exchangeRate: row.exchangeRate, affectsBranchBalance: row.affectsBranchBalance,
  };
}

// ---- Expense Categories ----

export type ExpenseCategoryInput = { name: string; code: string; description: string; icon: string; color: string };

// Used by the Categories page AND by the New Expense form's inline "Add Category" (2026-09-27), so
// both get the same server-enforced rules: the "expense-management:create" permission, a required
// name of at most EXPENSE_CATEGORY_NAME_MAX characters, stored trimmed with internal whitespace
// collapsed, and a duplicate check that ignores case and extra whitespace (an archived category
// with the same name is reported as such rather than silently re-created). Returns the created
// category's name too so a caller can select it without another fetch.
export async function createExpenseCategory(input: ExpenseCategoryInput) {
  const user = await requirePermission("expense-management", "create");
  const nameError = categoryNameError(input.name);
  if (nameError) return { ok: false, error: nameError };
  const name = normalizeCategoryName(input.name);
  const duplicate = findDuplicateCategory(await prisma.expenseCategory.findMany({ select: { name: true, status: true } }), name);
  if (duplicate) return { ok: false, error: duplicate.status === "Active" ? "A category with this name already exists." : "A category with this name already exists but is archived — reactivate it from Manage Categories." };
  let c;
  try {
    c = await prisma.expenseCategory.create({
      data: { name, code: input.code || null, description: input.description || "", icon: input.icon || null, color: input.color || null, createdById: user.id },
    });
  } catch (err) {
    // Two identical creates racing past the check above: the database's own unique constraint on
    // `name` decides, and the loser gets the same clear message instead of an unhandled error.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { ok: false, error: "A category with this name already exists." };
    throw err;
  }
  await audit(user.id, "create", "ExpenseCategory", c.name);
  revalidateExpenseManagement();
  return { ok: true, id: c.id, name: c.name };
}

export type ExpenseCategoryUpdateInput = ExpenseCategoryInput & { id: string };

function expenseCategorySnapshot(c: { name: string; code: string | null; description: string; icon: string | null; color: string | null; status: string }) {
  return { name: c.name, code: c.code, description: c.description, icon: c.icon, color: c.color, status: c.status };
}

// Same rule set as createExpenseCategory (2026-09-28 "Expense Category Management" — previously
// this path only trimmed and did an exact-case lookup, so renaming "rent" to "RENT" beside an
// existing "Rent" slipped through a check the create path would have rejected). A rename never
// touches any expense or opening balance: both reference the category by id (see the schema —
// CompanyExpense.categoryId and ExpenseOpeningBalance.categoryId, both onDelete: Restrict) and every
// list/report reads the name live through that relation, so history follows the new name with its
// amounts, statuses and dates untouched. Audited with a before/after snapshot so a rename is traceable.
export async function updateExpenseCategory(input: ExpenseCategoryUpdateInput) {
  const user = await requirePermission("expense-management", "edit");
  const nameError = categoryNameError(input.name);
  if (nameError) return { ok: false, error: nameError };
  const name = normalizeCategoryName(input.name);
  const existing = await prisma.expenseCategory.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Category not found." };
  const others = await prisma.expenseCategory.findMany({ where: { NOT: { id: input.id } }, select: { name: true, status: true } });
  const duplicate = findDuplicateCategory(others, name);
  if (duplicate) return { ok: false, error: duplicate.status === "Active" ? "Another category already has this name." : "Another category already has this name but is archived — reactivate that one instead." };
  let c;
  try {
    c = await prisma.expenseCategory.update({
      where: { id: input.id },
      data: { name, code: input.code || null, description: input.description || "", icon: input.icon || null, color: input.color || null, updatedById: user.id, updatedAt: new Date() },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { ok: false, error: "Another category already has this name." };
    throw err;
  }
  await auditChange(user.id, "update", "ExpenseCategory", existing.name === c.name ? c.name : `${existing.name} → ${c.name}`, expenseCategorySnapshot(existing), expenseCategorySnapshot(c));
  revalidateExpenseManagement();
  return { ok: true, name: c.name };
}

// Category Details (View, 2026-10-30): the selected category's CURRENT saved values, read fresh from the database each time the dialog opens — full description
// (never truncated), status, per-currency balance (the same getExpenseCategoryTotals the table's Balance column uses), creator and created date. Read-only; the
// same view permission as the Manage Expense Categories page itself. null when the category no longer exists.
export async function getExpenseCategoryDetailAction(id: string) {
  await requirePermission("expense-management", "view");
  const c = await prisma.expenseCategory.findUnique({ where: { id }, include: { createdBy: { select: { name: true } } } });
  if (!c) return null;
  const totals = await getExpenseCategoryTotals();
  return { id: c.id, name: c.name, code: c.code, description: c.description, status: c.status, createdByName: c.createdBy?.name ?? "—", createdAt: c.createdAt, balances: totals.get(c.id) ?? [] };
}

export async function archiveExpenseCategory(id: string) {
  const user = await requirePermission("expense-management", "edit");
  const c = await prisma.expenseCategory.update({ where: { id }, data: { status: "Inactive", updatedById: user.id, updatedAt: new Date() } });
  await audit(user.id, "archive", "ExpenseCategory", c.name);
  revalidateExpenseManagement();
  return { ok: true };
}

export async function reactivateExpenseCategory(id: string) {
  const user = await requirePermission("expense-management", "edit");
  const c = await prisma.expenseCategory.update({ where: { id }, data: { status: "Active", updatedById: user.id, updatedAt: new Date() } });
  await audit(user.id, "restore", "ExpenseCategory", c.name);
  revalidateExpenseManagement();
  return { ok: true };
}

// Hard delete, only when unused (also enforced at the DB level — CompanyExpense.categoryId
// uses onDelete: Restrict — this app-layer check just gives a clean error message instead of
// a raw FK-violation error).
export async function deleteExpenseCategory(id: string, password: string) {
  const user = await requirePermission("expense-management", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const c = await prisma.expenseCategory.findUnique({ where: { id }, include: { _count: { select: { expenses: true, openingBalances: true } } } });
  if (!c) return { ok: false, error: "Category not found." };
  // ExpenseOpeningBalance.categoryId is onDelete: Restrict (unlike expenses' own Cascade) —
  // previously uncounted here, so a category with zero expenses but an opening balance passed
  // this check and the delete below then failed with a raw, unhandled FK-constraint error
  // instead of this clean message.
  if (c._count.expenses > 0 || c._count.openingBalances > 0) return { ok: false, error: `${c.name} has expense or opening-balance history — archive it instead of deleting.` };
  await prisma.expenseCategory.delete({ where: { id } });
  await audit(user.id, "delete", "ExpenseCategory", c.name);
  revalidateExpenseManagement();
  return { ok: true };
}

// ---- Company Expenses ----

// Two expense types on ONE model (2026-09-27 "Separate Expense Settlement and General Expense"),
// told apart by the existing CompanyExpense.affectsBranchBalance column — no schema change:
//   • "settlement" (affectsBranchBalance = true): an EXPENSE SETTLEMENT — charged to a branch. A branch
//     and an exchange rate are required; once approved it INCREASES that branch's outstanding balance
//     (foldBranchGoodsBalance's `expenses` term) and NOTHING else — no cash effect, ever.
//   • "general" (affectsBranchBalance = false, branchId null): a GENERAL EXPENSE — paid by the company.
//     No branch; once approved it is deducted from Available Cash in its own currency and appears in
//     the company Cash Flow (the canonical cash ledger) — exactly the behaviour every historical
//     expense already has, so a historical row IS a General Expense and nothing is reclassified.
// The type is decided and enforced HERE from `type`, never from what the client happens to send in
// branchId, and an existing record's type can never be changed by an edit.
export type CompanyExpenseType = "settlement" | "general";
export type CompanyExpenseInput = {
  type: CompanyExpenseType;
  date: string; categoryId: string;
  // Expense Settlement only — ignored (stored null) for a General Expense.
  branchId: string;
  // General Expense only (2026-12-03): the branch whose own money paid it — approving reduces THAT branch's outstanding balance and moves no company cash; blank = company cash.
  // Needs an exchange rate (the branch balance is reduced in both currencies, as an Expense Settlement increases it). Ignored for a settlement.
  paidByBranchId?: string;
  currency: string; amount: number; paymentMethod: string; receiptImage: string; notes: string;
  // Settlement: required — the rate its single amount converts at for the branch's OTHER-currency
  // balance (see CompanyExpense.exchangeRate's schema comment). General: optional, informational only
  // (the cash side is single-currency and never converted).
  exchangeRate?: number | null;
  // General Expense only, optional free text; blank → the category name (the same default an Expense
  // Settlement always gets — its description IS its category).
  description?: string;
  // Which way this expense moves its CATEGORY's balance in the Expenses Report (2026-10-06):
  // "increase" (default when omitted) or "decrease". See expenseBalanceEffect, lib/expenses.ts.
  balanceEffect?: string;
};

// Module-private on purpose: a "use server" file may export only async functions (types are fine).
function expenseTypeOf(row: { affectsBranchBalance: boolean }): CompanyExpenseType { return row.affectsBranchBalance ? "settlement" : "general"; }
const EXPENSE_TYPE_LABEL: Record<CompanyExpenseType, string> = { settlement: "Expense Settlement", general: "General Expense" };

// Every rule the form also applies, decided again here from the raw input — never trusting the
// client's projected balance or converted amount, which are previews only.
async function validateCompanyExpenseInput(input: CompanyExpenseInput) {
  if (input.type !== "settlement" && input.type !== "general") return { error: "Expense type must be Expense Settlement or General Expense." };
  const settlement = input.type === "settlement";
  if (!input.categoryId) return { error: "Category is required." };
  if (settlement && !input.branchId) return { error: "Select the branch this expense belongs to." };
  if ((input.notes ?? "").length > EXPENSE_NOTES_MAX) return { error: `Notes can't be longer than ${EXPENSE_NOTES_MAX} characters.` };
  const description = settlement ? "" : (input.description ?? "").replace(/\s+/g, " ").trim();
  if (description.length > EXPENSE_DESCRIPTION_MAX) return { error: `Description can't be longer than ${EXPENSE_DESCRIPTION_MAX} characters.` };
  if (input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { error: "Enter an amount greater than zero." };
  if (!input.date) return { error: "Date is required." };
  // A settlement increases the branch's balance in BOTH currencies (its own amount plus the
  // equivalent at this rate), so its rate is required and must be valid — the same rule Give Cash /
  // Branch Payment enforce. A general expense's rate is optional (a blank/0 is simply "none"), but
  // when given it must be valid. Never today's rate silently: only what was entered.
  const rawRate = input.exchangeRate == null ? null : Number(input.exchangeRate);
  const rateInput = !settlement && rawRate === 0 ? null : rawRate;
  const paidByBranchId = !settlement && input.paidByBranchId ? input.paidByBranchId : null;
  if (settlement && (rateInput === null || rateInput === 0)) return { error: "Enter the exchange rate — a branch expense affects the branch's balance in both currencies." };
  if (paidByBranchId && (rateInput === null || rateInput === 0)) return { error: "Enter the exchange rate — an expense paid by a branch reduces the branch's balance in both currencies." };
  const rateError = validateOptionalExchangeRate(rateInput);
  if (rateError) return { error: rateError };
  const category = await prisma.expenseCategory.findUnique({ where: { id: input.categoryId } });
  if (!category) return { error: "Category not found." };
  if (category.status !== "Active") return { error: "This category is archived — reactivate it or choose another." };
  if (settlement) {
    const branch = await prisma.branch.findUnique({ where: { id: input.branchId }, select: { id: true, type: true, active: true } });
    if (!branch) return { error: "Branch not found." };
    if (branch.type !== "branch") return { error: "An expense can only be recorded against a regular branch, not a warehouse." };
  }
  if (paidByBranchId) {
    const payer = await prisma.branch.findUnique({ where: { id: paidByBranchId }, select: { type: true } });
    if (!payer) return { error: "Branch not found." };
    if (payer.type !== "branch") return { error: "An expense can only be paid by a regular branch, not a warehouse." };
  }
  // A General Expense has no category-balance control (2026-12-03): whatever a client sends, a NEW one is stored with the neutral default every expense has always had ("increase"); an edit keeps
  // what the record already stored (updateCompanyExpense). Only an Expense Settlement form still carries the field.
  const balanceEffect = settlement ? (input.balanceEffect ?? "increase") : "increase";
  if (balanceEffect !== "increase" && balanceEffect !== "decrease") return { error: "Effect on the category balance must be Increase or Decrease." };
  return {
    date: parseBusinessDate(input.date), category, exchangeRate: rateInput,
    affectsBranchBalance: settlement, branchId: settlement ? input.branchId : null, paidByBranchId,
    description: description || category.name, balanceEffect,
  };
}

export async function createCompanyExpense(input: CompanyExpenseInput) {
  return withPerf("action:createCompanyExpense", async () => {
    const user = await requirePermission("expense-management", "create");
    const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
    if (futureDateError) return { ok: false, error: futureDateError };
    // Authorize against the caller's OWN requested target — the branch for a settlement, or
    // company-wide (null) for a general expense — BEFORE any deeper validation runs. Validation
    // below can reveal a branch's existence/type (e.g. "not a regular branch"); that must never
    // happen for a target the caller isn't authorized for in the first place. Settlement: the
    // caller must actually be assigned to the branch. General: only an allBranches/admin-tier user
    // may file one — the same rule checkBranchAccess has always applied to a branchless expense.
    const requestedBranchId = input.type === "settlement" ? (input.branchId || null) : null;
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, requestedBranchId);
    if (branchError) return branchError;
    // A General Expense paid by a branch is that branch's own money: the caller must reach that branch (an admin-tier user reaches every one).
    const payerError = input.type === "general" && input.paidByBranchId ? await checkBranchAccess(user.id, user.roleRef?.key, input.paidByBranchId) : null;
    if (payerError) return payerError;
    const v = await validateCompanyExpenseInput(input);
    if ("error" in v) return { ok: false, error: v.error };
    let e;
    try {
      e = await withAdvisoryLock(LOCK.CREATE_DEDUP, v.branchId ?? "company-wide", async (tx) => {
        const dup = await tx.companyExpense.findFirst({
          where: { date: v.date, categoryId: input.categoryId, branchId: v.branchId, currency: input.currency, amount: input.amount, createdAt: { gte: recentSubmitWindow() } },
        });
        if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
        return tx.companyExpense.create({
          data: {
            date: v.date, categoryId: input.categoryId, description: v.description, vendorName: "",
            branchId: v.branchId, currency: input.currency, amount: input.amount, paymentMethod: input.paymentMethod || "Cash",
            receiptImage: input.receiptImage || null, notes: input.notes || "", createdById: user.id,
            // The rate is captured AT CREATION: what the form sent, else (a CDF expense saved without one) the Finance rate in force ON THE EXPENSE'S DATE — saved on the record, never recomputed later. None on that date = none saved.
            exchangeRate: v.exchangeRate ?? (input.currency === "CDF" ? financeRateOn(await getFinanceRateHistory(tx), fmtDateInput(v.date))?.rate ?? null : null), affectsBranchBalance: v.affectsBranchBalance, paidByBranchId: v.paidByBranchId, balanceEffect: v.balanceEffect,
          },
        });
      });
    } catch (err) {
      if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
      throw err;
    }
    await auditChange(user.id, "create", "CompanyExpense", `${companyExpenseNumber(e.seq)} (${EXPENSE_TYPE_LABEL[input.type]}): ${v.category.name} — ${money(input.amount, input.currency as "CDF" | "USD")} (draft)`, null, companyExpenseSnapshot(e));
    revalidateExpenseManagement();
    return { ok: true, id: e.id };
  });
}

export async function updateCompanyExpense(input: CompanyExpenseInput & { id: string; version: number }) {
  const user = await requirePermission("expense-management", "edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "companyExpense", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const existing = await prisma.companyExpense.findUnique({ where: { id: input.id }, include: { category: { select: { name: true } } } });
  if (!existing) return { ok: false, error: "Expense not found." };
  if (!["draft", "rejected"].includes(existing.status)) return { ok: false, error: "Only draft or rejected expenses can be edited." };
  // Authorize against the EXISTING record's branch first — before revealing anything about the
  // record (its type) or the requested target (a new branch's existence/type) to a caller who
  // isn't authorized to touch this record at all.
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  // A record's type is fixed at creation — an Expense Settlement can never be turned into a General
  // Expense (or the reverse) by an edit, since that would move it between two accounting surfaces.
  if (input.type !== expenseTypeOf(existing)) return { ok: false, error: `This is ${existing.affectsBranchBalance ? "an Expense Settlement" : "a General Expense"} — its type can't be changed.` };
  // Then authorize against the REQUESTED target, again before deeper validation can reveal
  // anything about a branch the caller isn't authorized for.
  const requestedBranchId = input.type === "settlement" ? (input.branchId || null) : null;
  const newBranchError = await checkBranchAccess(user.id, user.roleRef?.key, requestedBranchId);
  if (newBranchError) return newBranchError;
  // Paid-by branch (2026-12-03): omitted = keep what was saved; the stored payer is also access-checked, so nobody can edit another branch's expense.
  const nextPaidBy = input.type === "general" ? (input.paidByBranchId === undefined ? existing.paidByBranchId : input.paidByBranchId || null) : null;
  const existingPayerError = await checkBranchAccess(user.id, user.roleRef?.key, existing.paidByBranchId);
  if (existingPayerError && existing.paidByBranchId) return existingPayerError;
  const payerError = nextPaidBy ? await checkBranchAccess(user.id, user.roleRef?.key, nextPaidBy) : null;
  if (payerError) return payerError;
  const v = await validateCompanyExpenseInput({ ...input, paidByBranchId: nextPaidBy ?? undefined });
  if ("error" in v) return { ok: false, error: v.error };

  const claim = await prisma.companyExpense.updateMany({
    where: { id: input.id, version: input.version, status: { in: ["draft", "rejected"] } },
    data: {
      // Settlement: no description field — a stored one is kept as it is, and only a description that
      // was just the old category's name (the auto default) follows a category change. General: the
      // typed description (blank → category name).
      date: v.date, categoryId: input.categoryId,
      description: v.affectsBranchBalance ? (existing.description.trim() === existing.category.name ? v.category.name : existing.description) : v.description,
      branchId: v.branchId, currency: input.currency, amount: input.amount, paymentMethod: input.paymentMethod || "Cash",
      receiptImage: input.receiptImage || null, notes: input.notes || "",
      // (only ever a draft/rejected row here — an approved row's effect is never changed by an edit).
      exchangeRate: v.exchangeRate, affectsBranchBalance: v.affectsBranchBalance, paidByBranchId: v.paidByBranchId, balanceEffect: input.type === "general" ? existing.balanceEffect : v.balanceEffect, // a General Expense's stored effect is never changed by an edit
      // Editing a rejected expense resets it to draft so it can be corrected and resubmitted —
      // there's no separate "resubmit" concept, this is the simplest coherent rule.
      status: "draft", rejectedById: null, rejectedAt: null, rejectionReason: "",
      version: { increment: 1 },
    },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  const e = await prisma.companyExpense.findUniqueOrThrow({ where: { id: input.id } });
  await auditChange(user.id, "update", "CompanyExpense", `${companyExpenseNumber(e.seq)} (${EXPENSE_TYPE_LABEL[input.type]}): ${v.category.name} — ${money(input.amount, input.currency as "CDF" | "USD")}`, companyExpenseSnapshot(existing), companyExpenseSnapshot(e));
  revalidateExpenseManagement();
  return { ok: true };
}

export async function submitCompanyExpense(id: string) {
  const user = await requirePermission("expense-management", "edit");
  const existing = await prisma.companyExpense.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Expense not found." };
  if (existing.status !== "draft") return { ok: false, error: "Only draft expenses can be submitted." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.companyExpense.update({ where: { id }, data: { status: "submitted", submittedAt: new Date() } });
  await audit(user.id, "submit", "CompanyExpense", `${companyExpenseNumber(existing.seq)} submitted for approval`);
  revalidateExpenseManagement();
  return { ok: true };
}

// The real commitment point.
//
// Branch expense (2026-09-27 "Correct Branch Expense accounting" — affectsBranchBalance, every
// expense created through the branch-only form): approval INCREASES the selected branch's
// outstanding balance and NOTHING ELSE. The balance is folded live from approved rows
// (foldBranchGoodsBalance's `expenses` term), so the status compare-and-swap below IS the one write
// that applies the effect — exactly once, never stored separately, never counted twice on a
// repeated or concurrent approval (the loser of the compare-and-swap changes nothing), all under
// the branch's own advisory lock. It has NO cash effect: it takes no Available Cash lock, reads no
// cash, and is excluded from the cash ledger (getCashLedger), so Available Cash and company Cash
// Flow are untouched by approving, unapproving or deleting it.
//
// Historical expense (affectsBranchBalance false — saved before that rule): behaves exactly as it
// always did — a company cash outflow deducted from Available Cash (never blocked by insufficient
// cash, which is allowed to go negative), with the before/after Available Cash in the audit detail.
export async function approveCompanyExpense(id: string) {
  const user = await requirePermission("expense-management", "approve");
  const existing = await prisma.companyExpense.findUnique({ where: { id }, include: { category: true, branch: { select: { name: true } } } });
  if (!existing) return { ok: false, error: "Expense not found." };
  if (existing.status !== "submitted") return { ok: false, error: "Only submitted expenses can be approved." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  const cur = existing.currency as "CDF" | "USD";
  const affectsBranch = existing.affectsBranchBalance && !!existing.branchId;
  // General Expense paid with a branch's own money (2026-12-03): approving reduces THAT branch's outstanding balance and moves no company cash — one lock (the branch's), no cash read.
  const paidBy = existing.paidByBranchId;
  const payerError = paidBy ? await checkBranchAccess(user.id, user.roleRef?.key, paidBy) : null;
  if (payerError) return payerError;
  let beforeInCurrency = 0;
  let branchBefore = { balanceCdf: 0, balanceUsd: 0 };
  try {
    const locks: [number, string][] = affectsBranch ? [[LOCK.BRANCH_GOODS_BALANCE, existing.branchId!]] : paidBy ? [[LOCK.BRANCH_GOODS_BALANCE, paidBy]] : [[LOCK.AVAILABLE_CASH, "global"]];
    await withAdvisoryLocks(locks, async (tx) => {
      const current = await tx.companyExpense.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Expense not found.");
      if (current.status !== "submitted") throw new RejectedError("Only submitted expenses can be approved.");
      if (affectsBranch) {
        // The stored row is what will be folded — refuse to approve one whose stored facts can't
        // produce a correct balance effect (a missing/invalid rate means the other currency's
        // equivalent would silently be 0, never a fabricated figure).
        if (!current.branchId) throw new RejectedError("This expense is no longer tied to a branch — edit it before approving.");
        if (!(current.exchangeRate && current.exchangeRate > 0)) throw new RejectedError("This branch expense has no valid exchange rate — edit it and enter the rate before approving.");
        if (!(current.amount > 0) || (current.currency !== "CDF" && current.currency !== "USD")) throw new RejectedError("This expense's amount or currency is invalid — edit it before approving.");
        branchBefore = await getBranchGoodsBalanceOnly(current.branchId, tx);
      }
      if (paidBy) {
        // Re-judged on the stored row inside the lock: the branch balance is reduced in both currencies at this stored rate, never a fabricated one.
        if (current.paidByBranchId !== paidBy) throw new RejectedError("This expense's paying branch changed — reload and try again.");
        if (!(current.exchangeRate && current.exchangeRate > 0)) throw new RejectedError("This expense has no valid exchange rate — edit it and enter the rate before approving.");
        branchBefore = await getBranchGoodsBalanceOnly(paidBy, tx);
      }

      if (!affectsBranch && !paidBy) {
        const before = await getAvailableCash(await getOverallCashCollected());
        beforeInCurrency = cur === "USD" ? before.usd : before.cdf;
      }

      const claim = await tx.companyExpense.updateMany({ where: { id, status: "submitted" }, data: { status: "approved", approvedById: user.id, approvedAt: new Date() } });
      if (claim.count === 0) throw new RejectedError("This expense was already processed by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  if (affectsBranch) {
    const branchAfter = await getBranchGoodsBalanceOnly(existing.branchId!);
    await audit(user.id, "approve", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — ${money(existing.amount, cur)} added to ${existing.branch?.name ?? "the branch"}'s outstanding balance (no cash effect) · Outstanding CDF: ${money(branchBefore.balanceCdf, "CDF")} → ${money(branchAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(branchBefore.balanceUsd, "USD")} → ${money(branchAfter.balanceUsd, "USD")}`);
  } else if (paidBy) {
    const branchAfter = await getBranchGoodsBalanceOnly(paidBy);
    const payer = await prisma.branch.findUnique({ where: { id: paidBy }, select: { name: true } });
    await audit(user.id, "approve", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — ${money(existing.amount, cur)} paid with ${payer?.name ?? "branch"} money — branch outstanding reduced, no company cash moved · Outstanding CDF: ${money(branchBefore.balanceCdf, "CDF")} → ${money(branchAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(branchBefore.balanceUsd, "USD")} → ${money(branchAfter.balanceUsd, "USD")}`);
  } else {
    const after = await getAvailableCash(await getOverallCashCollected());
    const afterInCurrency = cur === "USD" ? after.usd : after.cdf;
    await audit(user.id, "approve", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — ${money(existing.amount, cur)} deducted · Available Cash ${money(beforeInCurrency, cur)} → ${money(afterInCurrency, cur)}${negativeBalanceNote(afterInCurrency)}`);
  }
  revalidateExpenseManagement();
  return { ok: true };
}

export async function rejectCompanyExpense(id: string, reason?: string) {
  const user = await requirePermission("expense-management", "approve");
  const existing = await prisma.companyExpense.findUnique({ where: { id }, include: { category: true } });
  if (!existing) return { ok: false, error: "Expense not found." };
  if (existing.status !== "submitted") return { ok: false, error: "Only submitted expenses can be rejected." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.companyExpense.update({ where: { id }, data: { status: "rejected", rejectedById: user.id, rejectedAt: new Date(), rejectionReason: reason || "" } });
  await audit(user.id, "reject", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} rejected${reason ? ` — ${reason}` : ""}`);
  revalidateExpenseManagement();
  return { ok: true };
}

// Reverses approveCompanyExpense — gated by "expense-management:edit" (not "approve"), same
// asymmetry as CurrencyConversion/GoodsReceipt: reopening a record for correction is a lower
// bar than approving one in the first place. Reverses whatever approval applied, exactly once: a
// branch expense's increase to its branch's balance (no cash effect), or a historical expense's
// deduction from Available Cash.
export async function unapproveCompanyExpense(id: string) {
  const user = await requirePermission("expense-management", "edit");
  const existing = await prisma.companyExpense.findUnique({ where: { id }, include: { category: true } });
  if (!existing) return { ok: false, error: "Expense not found." };
  if (existing.status !== "approved") return { ok: false, error: "Only approved expenses can be unapproved." };
  if (existing.sourceType) return { ok: false, error: PAYMENT_CHARGE_MANAGED_ERROR };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  const cur = existing.currency as "CDF" | "USD";
  const affectsBranch = existing.affectsBranchBalance && !!existing.branchId;
  const paidBy = existing.paidByBranchId; // paid with a branch's money (2026-12-03): reversing it restores that branch's outstanding, no cash effect
  const payerError = paidBy ? await checkBranchAccess(user.id, user.roleRef?.key, paidBy) : null;
  if (payerError) return payerError;
  // A branch expense has no cash effect to reverse — only a historical (cash-outflow) one reads/reports Available Cash.
  const before = affectsBranch || paidBy ? null : await getAvailableCash(await getOverallCashCollected());
  const beforeInCurrency = before ? (cur === "USD" ? before.usd : before.cdf) : 0;
  const branchBefore = affectsBranch ? await getBranchGoodsBalanceOnly(existing.branchId!) : paidBy ? await getBranchGoodsBalanceOnly(paidBy) : null;
  // Status-gated, so a repeated reversal changes nothing (and never reverses twice) — reverting to
  // "submitted" is what takes the effect back out of both Available Cash and the branch balance,
  // since both are folded live from approved rows only.
  const claim = await prisma.companyExpense.updateMany({ where: { id, status: "approved" }, data: { status: "submitted", approvedById: null, approvedAt: null } });
  if (claim.count === 0) return { ok: false, error: "This expense was already changed by someone else." };
  if (paidBy && branchBefore) {
    const branchAfter = await getBranchGoodsBalanceOnly(paidBy);
    await audit(user.id, "unapprove", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — ${money(existing.amount, cur)} paid-by-branch effect reversed (no cash effect) · Outstanding CDF: ${money(branchBefore.balanceCdf, "CDF")} → ${money(branchAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(branchBefore.balanceUsd, "USD")} → ${money(branchAfter.balanceUsd, "USD")}`);
  } else if (affectsBranch && branchBefore) {
    const branchAfter = await getBranchGoodsBalanceOnly(existing.branchId!);
    await audit(user.id, "unapprove", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — ${money(existing.amount, cur)} removed from the branch's outstanding balance (no cash effect) · Outstanding CDF: ${money(branchBefore.balanceCdf, "CDF")} → ${money(branchAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(branchBefore.balanceUsd, "USD")} → ${money(branchAfter.balanceUsd, "USD")}`);
  } else {
    const after = await getAvailableCash(await getOverallCashCollected());
    const afterInCurrency = cur === "USD" ? after.usd : after.cdf;
    await audit(user.id, "unapprove", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — ${money(existing.amount, cur)} restored · Available Cash ${money(beforeInCurrency, cur)} → ${money(afterInCurrency, cur)}`);
  }
  revalidateExpenseManagement();
  return { ok: true };
}

export async function cancelCompanyExpense(id: string, reason?: string) {
  const user = await requirePermission("expense-management", "edit");
  const existing = await prisma.companyExpense.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Expense not found." };
  if (!["draft", "submitted"].includes(existing.status)) return { ok: false, error: "Only draft or submitted expenses can be cancelled — unapprove an approved expense first." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.companyExpense.update({ where: { id }, data: { status: "cancelled", cancelledById: user.id, cancelledAt: new Date(), cancellationReason: reason || "" } });
  await audit(user.id, "cancel", "CompanyExpense", `${companyExpenseNumber(existing.seq)} cancelled${reason ? ` — ${reason}` : ""}`);
  revalidateExpenseManagement();
  return { ok: true };
}

// Hard delete — draft/rejected/cancelled expenses never had a live Available Cash effect to
// preserve for audit reversal. An APPROVED expense may also be deleted directly (2026-09-05,
// requested explicitly) rather than requiring unapprove-then-delete first — safe because
// Available Cash is always live-computed from currently-existing approved rows (see
// getApprovedCompanyExpensesTotal in lib/metrics.ts, "compute, don't store"), so removing the
// row automatically and correctly reverses its effect with no separate bookkeeping. Unlike the
// non-approved cases, this one logs the before/after Available Cash delta (same convention
// unapproveCompanyExpense already uses), since a real, approved financial transaction is being
// undone, not just a draft/rejected/cancelled row that was never counted.
export async function deleteCompanyExpense(id: string, password: string) {
  return withPerf("action:deleteCompanyExpense", async () => {
    const user = await requirePermission("expense-management", "delete");
    if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
    const existing = await prisma.companyExpense.findUnique({ where: { id }, include: { category: true } });
    if (!existing) return { ok: false, error: "Expense not found." };
    if (!["draft", "rejected", "cancelled", "approved"].includes(existing.status)) {
      return { ok: false, error: "This expense can't be deleted in its current status." };
    }
    if (existing.sourceType) return { ok: false, error: PAYMENT_CHARGE_MANAGED_ERROR };
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
    if (branchError) return branchError;

    if (existing.status === "approved") {
      const cur = existing.currency as "CDF" | "USD";
      // A branch expense (affectsBranchBalance) leaves the BRANCH balance when deleted and has no cash
      // effect at all; a historical one leaves Available Cash. Either way the effect is folded live from
      // the approved row, so removing the row reverses it exactly once — recorded in the audit.
      const affectsBranch = existing.affectsBranchBalance && !!existing.branchId;
      const paidBy = existing.paidByBranchId; // paid with a branch's money: leaving the books restores that branch's outstanding, no cash effect
      const payerError = paidBy ? await checkBranchAccess(user.id, user.roleRef?.key, paidBy) : null;
      if (payerError) return payerError;
      const before = affectsBranch || paidBy ? null : await getAvailableCash(await getOverallCashCollected());
      const beforeInCurrency = before ? (cur === "USD" ? before.usd : before.cdf) : 0;
      const branchBefore = affectsBranch ? await getBranchGoodsBalanceOnly(existing.branchId!) : paidBy ? await getBranchGoodsBalanceOnly(paidBy) : null;
      const gone = await prisma.companyExpense.deleteMany({ where: { id, status: existing.status } });
      if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
      if (paidBy && branchBefore) {
        const branchAfter = await getBranchGoodsBalanceOnly(paidBy);
        await audit(user.id, "delete", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — approved expense paid by a branch deleted (no cash effect) · branch Outstanding CDF: ${money(branchBefore.balanceCdf, "CDF")} → ${money(branchAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(branchBefore.balanceUsd, "USD")} → ${money(branchAfter.balanceUsd, "USD")}`);
      } else if (affectsBranch && branchBefore) {
        const branchAfter = await getBranchGoodsBalanceOnly(existing.branchId!);
        await audit(user.id, "delete", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — approved expense deleted (no cash effect) · branch Outstanding CDF: ${money(branchBefore.balanceCdf, "CDF")} → ${money(branchAfter.balanceCdf, "CDF")} · Outstanding USD: ${money(branchBefore.balanceUsd, "USD")} → ${money(branchAfter.balanceUsd, "USD")}`);
      } else {
        const after = await getAvailableCash(await getOverallCashCollected());
        const afterInCurrency = cur === "USD" ? after.usd : after.cdf;
        await audit(user.id, "delete", "CompanyExpense", `${companyExpenseNumber(existing.seq)}: ${existing.category.name} — approved expense deleted · Available Cash ${money(beforeInCurrency, cur)} → ${money(afterInCurrency, cur)}`);
      }
    } else {
      const gone = await prisma.companyExpense.deleteMany({ where: { id, status: existing.status } });
      if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
      await audit(user.id, "delete", "CompanyExpense", `${companyExpenseNumber(existing.seq)} deleted`);
    }
    revalidateExpenseManagement();
    return { ok: true };
  });
}

// Powers the Expense form's live "Current Outstanding Balance" the moment a branch is picked — the
// SAME canonical reader every Branch Accounts screen uses (getBranchGoodsBalanceOnly), gated by
// this module's own permission plus the caller's branch access (never a second calculation).
// currentRate is a convenience prefill for the form's Exchange Rate field (editable, never forced).
export async function getBranchGoodsBalanceForExpenseForm(branchId: string): Promise<{ ok: true; balanceCdf: number; balanceUsd: number; currentRate: number | null } | { ok: false; error: string }> {
  const user = await requirePermission("expense-management", "view");
  if (!branchId) return { ok: false, error: "Branch is required." };
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), branchId)) return { ok: false, error: "You are not assigned to this branch." };
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const [balance, rate] = await Promise.all([getBranchGoodsBalanceOnly(branchId), getCurrentExchangeRate()]);
  return { ok: true, ...balance, currentRate: rate?.rate ?? null };
}

// Expense Detail's "Outstanding Before" / "Balance After" for a branch-scoped expense — the same
// day-only definition getBranchPaymentBalanceContext uses (before = every OTHER approved,
// balance-affecting transaction on-or-before this expense's date, folded via the ONE
// foldBranchGoodsBalance), then THIS expense's own effect through computeBranchExpenseEffect —
// exactly the fold's own term, never a second formula. Works for a pending expense (a preview of
// what approving will do) and an approved one alike. null for a Head Office / legacy expense.
export async function getCompanyExpenseBalanceContext(expenseId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number; appliedCdf: number; appliedUsd: number } | null> {
  const user = await requirePermission("expense-management", "view");
  const e = await prisma.companyExpense.findUnique({ where: { id: expenseId } });
  if (!e || !e.branchId || !e.affectsBranchBalance) return null;
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), e.branchId)) return null;
  const branch = await prisma.branch.findUnique({
    where: { id: e.branchId },
    include: {
      goodsDispatches: { where: { status: "approved", date: { lte: e.date } }, select: { totalValue: true, currency: true, date: true, exchangeRate: true } },
      payments: { where: { status: "approved", date: { lte: e.date } }, select: { amountCdf: true, amountUsd: true, date: true, settlementDirection: true, flowDirection: true, exchangeRate: true } },
      branchGoodsSettlements: { where: { status: "approved", date: { lte: e.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true, totalValue: true, currency: true } },
      cashGiven: { where: { status: "approved", date: { lte: e.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      transfersOut: { where: { status: "approved", date: { lte: e.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      transfersIn: { where: { status: "approved", date: { lte: e.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      companyExpenses: { where: { ...BRANCH_EXPENSE_FOLD_WHERE, date: { lte: e.date }, id: { not: expenseId } }, select: { amount: true, currency: true, date: true, exchangeRate: true } },
      goodsOpeningBalance: true,
    },
  });
  if (!branch) return null;
  const attributed = await loadBranchAttributedPayments([e.branchId], prisma, e.date);
  const before = foldBranchGoodsBalance(branch.goodsDispatches, [...branch.payments, ...attributed], openingAmountsAsOf(branch.goodsOpeningBalance, await businessDayEndNow()), branch.branchGoodsSettlements, branch.cashGiven, branch.transfersOut, branch.transfersIn, branch.companyExpenses);
  const effect = computeBranchExpenseEffect(before.balanceCdf, before.balanceUsd, e.amount, e.currency === "USD" ? "USD" : "CDF", e.exchangeRate);
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, afterCdf: effect.afterCdf, afterUsd: effect.afterUsd, appliedCdf: effect.appliedCdf, appliedUsd: effect.appliedUsd };
}

export async function getCompanyExpenseDetailAction(id: string) {
  const user = await requirePermission("expense-management", "view");
  const detail = await getCompanyExpenseDetailData(id);
  if (!detail) return null;
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  if (!canAccessBranch(access, detail.branchId)) return null;
  return detail;
}

// ---- Expense Opening Balances ----
// A category+scope's own starting expense balance — see the ExpenseOpeningBalance model's own
// schema comment for the full architecture (never a fake CompanyExpense row; folded in
// separately by getExpenseCategoryBalances in lib/expenses.ts, which is the ONLY place this
// combines with real expense activity — Expense Count/Total Expenses on the Expenses page and
// Dashboard stay purely transaction-based, exactly as before this feature). Same RBAC as every
// other Expense Management action (requirePermission("expense-management", ...) — no new
// hardcoded admin-tier-only restriction), and the same branch-access check createCompanyExpense
// already uses (a branchId=null / Head Office balance requires allBranches access).

export type ExpenseOpeningBalanceInput = {
  id?: string; categoryId: string; branchId: string; currency: string; amount: number; effectiveDate: string; notes: string;
};

function expenseOpeningBalanceSnapshot(row: { categoryId: string; branchId: string | null; currency: string; amount: number; effectiveDate: Date; notes: string }) {
  return { categoryId: row.categoryId, branchId: row.branchId, currency: row.currency, amount: row.amount, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// Pure shape/field validation — mirrors validateOpeningBalanceAmounts' own permissive rule
// (Number.isFinite only, negative and zero both allowed — a category can legitimately start
// already over-committed) rather than CompanyExpense's own stricter ">0" rule, since this is an
// opening BALANCE, not a transaction amount.
async function validateExpenseOpeningBalanceInput(input: ExpenseOpeningBalanceInput) {
  if (!input.categoryId) return { error: "Category is required." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  const amount = Number(input.amount);
  if (!Number.isFinite(amount)) return { error: "Enter a valid amount." };
  if (!input.effectiveDate) return { error: "Effective date is required." };
  const category = await prisma.expenseCategory.findUnique({ where: { id: input.categoryId } });
  if (!category) return { error: "Category not found." };
  let branch: { id: string; name: string } | null = null;
  if (input.branchId) {
    branch = await prisma.branch.findUnique({ where: { id: input.branchId }, select: { id: true, name: true } });
    if (!branch) return { error: "Branch not found." };
  }
  // Local midnight, never bare `new Date(input.effectiveDate)` — the exact same convention every
  // other date-only field in this app uses (see setBranchOpeningBalance), so "01 Sep 2026"
  // entered in the form can never shift to "31 Aug 2026" in a negative-UTC-offset timezone.
  return { amount, effectiveDate: parseBusinessDate(input.effectiveDate), category, branch };
}

// Scoped to the caller's own branch access, EXACTLY the same rule getCompanyExpenses already
// applies — `{ in: access.branchIds }` doesn't match a null branchId, so a branch-restricted
// caller never sees a Head-Office-scoped opening balance either (same intended exclusion
// getCompanyExpenses' own comment documents), not a new/different visibility rule invented here.
export async function getExpenseOpeningBalances() {
  const user = await requirePermission("expense-management", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const rows = await prisma.expenseOpeningBalance.findMany({
    where: access.allBranches ? {} : { branchId: { in: access.branchIds } },
    include: { category: true, branch: true },
    orderBy: [{ category: { name: "asc" } }, { currency: "asc" }],
  });
  return rows.map((r) => ({
    id: r.id, categoryId: r.categoryId, categoryName: r.category.name, branchId: r.branchId, branchName: r.branch?.name ?? "Head Office",
    currency: r.currency, amount: r.amount, effectiveDate: fmtDateInput(r.effectiveDate), notes: r.notes,
  }));
}

// Create (no id) or update (id present) — the SAME action either way, so the UI doesn't need a
// separate code path per mode (mirrors NewExpenseForm's own create/edit split, just combined into
// one server action here since there's no draft/submit lifecycle to gate). A create is rejected
// (never silently merged) when a row for the exact same (category, branch, currency) already
// exists — "edit it instead" — so re-saving the SAME combination can never produce two rows for
// what the UI/report would otherwise treat as the same opening balance; an edit is free to change
// category/branch/currency as long as the NEW combination doesn't collide with a DIFFERENT
// existing row. The dedup check runs under the same advisory-lock pattern every other
// create-dedup check in this app uses (LOCK.CREATE_DEDUP) — a plain findFirst-then-write is a
// check-then-act race between two truly concurrent saves for the same combination.
export async function saveExpenseOpeningBalance(input: ExpenseOpeningBalanceInput) {
  const editing = !!input.id;
  const user = await requirePermission("expense-management", editing ? "edit" : "create");
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId || null);
  if (branchError) return branchError;
  const v = await validateExpenseOpeningBalanceInput(input);
  if ("error" in v) return { ok: false, error: v.error };

  const dedupKey = `expense-opening-balance:${input.categoryId}|${input.branchId || "hq"}|${input.currency}`;
  try {
    const result = await withAdvisoryLock(LOCK.CREATE_DEDUP, dedupKey, async (tx) => {
      const clash = await tx.expenseOpeningBalance.findFirst({
        where: {
          categoryId: input.categoryId, branchId: input.branchId || null, currency: input.currency,
          ...(editing ? { id: { not: input.id } } : {}),
        },
      });
      if (clash) throw new RejectedError("An opening balance for this category, branch, and currency already exists — edit it instead of creating a new one.");
      if (editing) {
        const existing = await tx.expenseOpeningBalance.findUnique({ where: { id: input.id } });
        if (!existing) throw new RejectedError("Opening balance not found.");
        const row = await tx.expenseOpeningBalance.update({
          where: { id: input.id },
          data: {
            categoryId: input.categoryId, branchId: input.branchId || null, currency: input.currency,
            amount: v.amount, effectiveDate: v.effectiveDate, notes: input.notes || "", updatedById: user.id,
          },
        });
        return { row, existing };
      }
      const row = await tx.expenseOpeningBalance.create({
        data: {
          categoryId: input.categoryId, branchId: input.branchId || null, currency: input.currency,
          amount: v.amount, effectiveDate: v.effectiveDate, notes: input.notes || "", createdById: user.id,
        },
      });
      return { row, existing: null };
    });
    await auditChange(
      user.id, editing ? "update" : "create", "ExpenseOpeningBalance",
      `${v.category.name} · ${v.branch?.name ?? "Head Office"} · ${money(v.amount, input.currency as "CDF" | "USD")} · effective ${input.effectiveDate}`,
      result.existing ? expenseOpeningBalanceSnapshot(result.existing) : null,
      expenseOpeningBalanceSnapshot(result.row),
    );
    revalidateExpenseManagement();
    return { ok: true, id: result.row.id };
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
}

// Hard delete — no soft-delete/void flag on this model (see its own schema comment for why): a
// stale category/branch/currency combination should be removable outright, not left behind as a
// zeroed row a reader has to mentally filter out. Password-confirmed, same pattern
// deleteCompanyExpense/deleteSupplierPurchase already use for a real, unrecoverable delete.
export async function deleteExpenseOpeningBalance(id: string, password: string) {
  const user = await requirePermission("expense-management", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.expenseOpeningBalance.findUnique({ where: { id }, include: { category: true, branch: true } });
  if (!existing) return { ok: false, error: "Opening balance not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.expenseOpeningBalance.delete({ where: { id } });
  await audit(user.id, "delete", "ExpenseOpeningBalance", `${existing.category.name} · ${existing.branch?.name ?? "Head Office"} · ${money(existing.amount, existing.currency as "CDF" | "USD")} deleted`);
  revalidateExpenseManagement();
  return { ok: true };
}

// ---- Monthly Branch Profit (Administrator-recorded, official figure — never computed from
// Daily Reports/inventory; see MonthlyBranchProfit's schema comment). Every action below checks
// canManageMonthlyProfit() IN ADDITION to the normal requirePermission() call — a hard rule
// restricting this module to Super Administrator + General Administrator only, unlike every
// other admin-tier privilege in this app (which also includes IT Admin), mirroring exactly how
// canAccessReportExport layers canExportReports on top of the regular permission check. ----

function revalidateMonthlyProfit() {
  revalidatePath("/dashboard");
  revalidatePath("/monthly-branch-profit");
  revalidatePath("/monthly-branch-profit/trash");
}

function monthlyProfitSnapshot(row: { branchId: string; month: number; year: number; amount: number; currency: string; notes: string }) {
  return { branchId: row.branchId, month: row.month, year: row.year, amount: row.amount, currency: row.currency, notes: row.notes };
}

const MAX_PROFIT_IMAGE_LENGTH = 3_000_000; // ~2.2MB decoded — same cap as the company logo
const MAX_PROFIT_PDF_LENGTH = 6_000_000; // uncompressed, so a larger cap than the resized-JPEG images elsewhere

function validateProfitAttachment(attachment: string | undefined | null): { error: string } | null {
  if (!attachment) return null;
  if (attachment.startsWith("data:image/")) {
    if (attachment.length > MAX_PROFIT_IMAGE_LENGTH) return { error: "Supporting image is too large." };
    return null;
  }
  if (attachment.startsWith("data:application/pdf")) {
    if (attachment.length > MAX_PROFIT_PDF_LENGTH) return { error: "Supporting PDF is too large." };
    return null;
  }
  return { error: "Supporting document must be an image or a PDF." };
}

export type MonthlyBranchProfitInput = {
  branchId: string; month: number; year: number; amount: number; currency: string;
  notes: string; attachment?: string;
};

async function validateMonthlyBranchProfitInput(input: MonthlyBranchProfitInput) {
  if (!input.branchId) return { error: "Branch is required." };
  if (!Number.isInteger(input.month) || input.month < 1 || input.month > 12) return { error: "Enter a valid month." };
  const thisYear = new Date().getFullYear(); // datetime-audit: reviewed — a plausibility window (−15 / +1 years), not a business date; the +1 already covers any timezone.
  if (!Number.isInteger(input.year) || input.year < thisYear - 15 || input.year > thisYear + 1) return { error: "Enter a valid year." };
  // A month can be a genuine loss, not just a profit — negative is allowed (a real branch
  // result, not clamped or stored as an absolute value), same "may legitimately be negative"
  // rule already applied to Opening Cash Balance/Branch Opening Balance. Only exactly zero is
  // still rejected, matching the original "must actually report something" intent.
  if (!Number.isFinite(input.amount) || input.amount === 0) return { error: "Enter a profit amount — positive for a profit, negative for a loss." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  const attachmentError = validateProfitAttachment(input.attachment);
  if (attachmentError) return attachmentError;
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { error: "Branch not found." };
  return { branch };
}

export async function createMonthlyBranchProfit(input: MonthlyBranchProfitInput) {
  const user = await requirePermission("monthly-branch-profit", "create");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false, error: "Only Super Administrator and General Administrator can manage Monthly Branch Profit." };
  const v = await validateMonthlyBranchProfitInput(input);
  if ("error" in v) return { ok: false, error: v.error };

  const existing = await prisma.monthlyBranchProfit.findUnique({ where: { branchId_month_year: { branchId: input.branchId, month: input.month, year: input.year } } });
  if (existing) return { ok: false, error: "A profit entry for this branch and month already exists — edit it instead." };

  const p = await prisma.monthlyBranchProfit.create({
    data: {
      branchId: input.branchId, month: input.month, year: input.year, amount: input.amount, currency: input.currency,
      notes: input.notes || "", attachment: input.attachment || null, createdById: user.id,
    },
  });
  await auditChange(user.id, "create", "MonthlyBranchProfit", `${v.branch.name} ${input.month}/${input.year}: ${money(input.amount, input.currency as "CDF" | "USD")}`, null, monthlyProfitSnapshot(p));
  revalidateMonthlyProfit();
  return { ok: true, id: p.id };
}

export async function updateMonthlyBranchProfit(input: MonthlyBranchProfitInput & { id: string }) {
  const user = await requirePermission("monthly-branch-profit", "edit");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false, error: "Only Super Administrator and General Administrator can manage Monthly Branch Profit." };
  const existing = await prisma.monthlyBranchProfit.findUnique({ where: { id: input.id } });
  if (!existing || existing.deletedAt) return { ok: false, error: "Profit entry not found." };
  const v = await validateMonthlyBranchProfitInput(input);
  if ("error" in v) return { ok: false, error: v.error };

  const dupe = await prisma.monthlyBranchProfit.findUnique({ where: { branchId_month_year: { branchId: input.branchId, month: input.month, year: input.year } } });
  if (dupe && dupe.id !== input.id) return { ok: false, error: "A profit entry for this branch and month already exists." };

  const p = await prisma.monthlyBranchProfit.update({
    where: { id: input.id },
    data: {
      branchId: input.branchId, month: input.month, year: input.year, amount: input.amount, currency: input.currency,
      notes: input.notes || "", attachment: input.attachment || null, updatedById: user.id, updatedAt: new Date(),
    },
  });
  await auditChange(
    user.id, "update", "MonthlyBranchProfit",
    `${v.branch.name} ${input.month}/${input.year}: ${money(existing.amount, existing.currency as "CDF" | "USD")} → ${money(input.amount, input.currency as "CDF" | "USD")}`,
    monthlyProfitSnapshot(existing), monthlyProfitSnapshot(p),
  );
  revalidateMonthlyProfit();
  return { ok: true };
}

// Soft-delete only — a submitted month's profit/loss feeds getBranchTotalPosition's running
// Balance After chain for every later month too (see that function in lib/metrics.ts and
// MonthlyBranchProfit's own schema comment), so a hard delete would silently reshape Branch
// Performance history it doesn't own. The row, its original amount/currency, and every other
// financial field stay intact; only deletedAt/deletedById change, and every read path that folds
// this into Branch Performance (getBranchTotalPosition, getMonthlyBranchProfits,
// getMonthlyBranchProfitList) filters deletedAt: null so a soft-deleted entry stops participating
// immediately.
export async function deleteMonthlyBranchProfit(id: string, password: string) {
  const user = await requirePermission("monthly-branch-profit", "delete");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false, error: "Only Super Administrator and General Administrator can manage Monthly Branch Profit." };
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.monthlyBranchProfit.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Profit entry not found." };
  if (existing.deletedAt) return { ok: false, error: "This profit entry is already in the Trash." };
  const deletedAt = new Date();
  await prisma.monthlyBranchProfit.update({ where: { id }, data: { deletedAt, deletedById: user.id } });
  await auditChange(
    user.id, "delete", "MonthlyBranchProfit",
    `${existing.branch.name} ${existing.month}/${existing.year}: ${money(existing.amount, existing.currency as "CDF" | "USD")} moved to Trash`,
    monthlyProfitSnapshot(existing), { ...monthlyProfitSnapshot(existing), deletedAt, deletedById: user.id },
  );
  revalidateMonthlyProfit();
  return { ok: true };
}

export type DeletedMonthlyBranchProfitRow = {
  id: string; branchId: string; branchName: string;
  month: number; year: number; amount: number; currency: string; notes: string;
  deletedAt: Date; deletedByName: string;
};

// The soft-deleted counterpart to getMonthlyBranchProfitList — every read path that folds this
// model into Branch Performance filters deletedAt: null, so a row reaching this state would
// otherwise have zero UI path once deleted.
export async function getDeletedMonthlyBranchProfits(): Promise<DeletedMonthlyBranchProfitRow[]> {
  const user = await requirePermission("monthly-branch-profit", "delete");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return [];
  const rows = await prisma.monthlyBranchProfit.findMany({
    where: { NOT: { deletedAt: null } },
    orderBy: { deletedAt: "desc" },
    include: { branch: true, deletedBy: true },
  });
  return rows.map((r) => ({
    id: r.id, branchId: r.branchId, branchName: r.branch.name,
    month: r.month, year: r.year, amount: r.amount, currency: r.currency, notes: r.notes,
    deletedAt: r.deletedAt as Date, deletedByName: r.deletedBy?.name ?? "—",
  }));
}

export async function getDeletedMonthlyBranchProfitCount(): Promise<number> {
  const user = await requirePermission("monthly-branch-profit", "delete");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return 0;
  return prisma.monthlyBranchProfit.count({ where: { NOT: { deletedAt: null } } });
}

// Restoring re-enters this entry into getBranchTotalPosition's running chain exactly where it
// was — no separate re-entry logic, since that function (and every other reader) simply reads
// deletedAt: null again; nothing about the amount/currency/month/year was ever touched.
export async function restoreMonthlyBranchProfit(id: string) {
  const user = await requirePermission("monthly-branch-profit", "delete");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false, error: "Only Super Administrator and General Administrator can manage Monthly Branch Profit." };
  const existing = await prisma.monthlyBranchProfit.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Profit entry not found." };
  if (!existing.deletedAt) return { ok: false, error: "This profit entry isn't in the Trash." };
  await prisma.monthlyBranchProfit.update({ where: { id }, data: { deletedAt: null, deletedById: null } });
  await audit(user.id, "restore", "MonthlyBranchProfit", `${existing.branch.name} ${existing.month}/${existing.year}: ${money(existing.amount, existing.currency as "CDF" | "USD")} restored`);
  revalidateMonthlyProfit();
  return { ok: true };
}

// ============================================================================
// MONTHLY BRANCH PROFIT ADJUSTMENT (2026-09-24) — a Head Office MANAGEMENT adjustment to a
// branch's recorded monthly profit ("deduct 10,000,000 CDF from every branch's September
// profit"). Management reporting only: creates NO cash, payment, expense, goods, inventory or
// ledger record of any kind, and no accounting read path ever consults BranchProfitAdjustment
// (see its schema comment). The recorded MonthlyBranchProfit row is never touched — Adjusted
// Profit = Recorded + Σ adjustments via lib/profitAdjustmentMath.ts, the one canonical copy.
// Gated exactly like every other Monthly Branch Profit action: the existing
// "monthly-branch-profit" permission PLUS the hard canManageMonthlyProfit rule (Super/General
// Administrator only) — no new permission, so a Branch Manager can never reach these.
// ============================================================================
export type ProfitAdjustmentApplyInput = {
  month: number; year: number;
  type: string;            // "deduction" | "addition" — validated server-side
  currency: string;        // "CDF" | "USD"
  reason: string;
  // One key per form submission, generated client-side once when the form opens (a fresh key
  // per genuinely new submission). Stored as batchId; `${key}:${branchId}` is each row's unique
  // submitKey — a resubmission of the SAME submission (double-click, network retry, refresh,
  // second tab, two admins racing on the same form key) can only ever replay, never duplicate.
  submitKey: string;
  // Positive magnitudes per branch — the server derives the SIGN from `type` (a deduction is
  // stored negative), never the client. Every branchId is re-validated server-side.
  lines: { branchId: string; amount: number }[];
};
const SUBMIT_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_ADJUSTMENT_REASON = 300;
const PROFIT_ADJUSTMENT_MANAGE_ERROR = "Only Super Administrator and General Administrator can manage Monthly Branch Profit adjustments.";

function profitAdjustmentSnapshot(row: { branchId: string; month: number; year: number; amount: number; currency: string; type: string; reason: string; batchId: string }) {
  return { branchId: row.branchId, month: row.month, year: row.year, amount: row.amount, currency: row.currency, type: row.type, reason: row.reason, batchId: row.batchId };
}
function profitAdjustmentPeriodError(month: number, year: number): string | null {
  if (!Number.isInteger(month) || month < 1 || month > 12) return "Enter a valid month.";
  const thisYear = new Date().getFullYear(); // datetime-audit: reviewed — a plausibility window (−15 / +1 years), not a business date; the +1 already covers any timezone.
  if (!Number.isInteger(year) || year < thisYear - 15 || year > thisYear + 1) return "Enter a valid year.";
  return null;
}
function signedMoneyLabel(amount: number, currency: string): string {
  return `${amount > 0 ? "+" : ""}${money(amount, currency as "CDF" | "USD")}`;
}

export async function applyProfitAdjustments(input: ProfitAdjustmentApplyInput) {
  const user = await requirePermission("monthly-branch-profit", "create");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false as const, error: PROFIT_ADJUSTMENT_MANAGE_ERROR };
  const periodError = profitAdjustmentPeriodError(input.month, input.year);
  if (periodError) return { ok: false as const, error: periodError };
  if (!(PROFIT_ADJUSTMENT_TYPES as readonly string[]).includes(input.type)) return { ok: false as const, error: "Adjustment type must be Deduction or Addition." };
  const type = input.type as ProfitAdjustmentType;
  if (input.currency !== "CDF" && input.currency !== "USD") return { ok: false as const, error: "Currency must be CDF or USD." };
  const reason = (input.reason ?? "").trim();
  if (!reason) return { ok: false as const, error: "Enter a reason for this adjustment." };
  if (reason.length > MAX_ADJUSTMENT_REASON) return { ok: false as const, error: `Reason must be ${MAX_ADJUSTMENT_REASON} characters or fewer.` };
  if (typeof input.submitKey !== "string" || !SUBMIT_KEY_RE.test(input.submitKey)) return { ok: false as const, error: "Invalid submission key — please close and reopen the form." };
  if (!Array.isArray(input.lines) || input.lines.length === 0) return { ok: false as const, error: "Add at least one branch." };
  const lines = input.lines.map((l) => ({ branchId: String(l?.branchId ?? ""), amount: Number(l?.amount) }));
  if (lines.some((l) => !l.branchId)) return { ok: false as const, error: "Every line needs a branch." };
  if (new Set(lines.map((l) => l.branchId)).size !== lines.length) return { ok: false as const, error: "Each branch can appear only once per submission." };
  if (lines.some((l) => !Number.isFinite(l.amount) || l.amount <= 0)) return { ok: false as const, error: "Enter a positive amount for every branch — the Adjustment Type decides the direction." };

  // Only real, active, regular branches the caller is authorized for — never a client-supplied
  // id taken on trust. (canManageMonthlyProfit already makes the caller admin-tier, so
  // getBranchAccess resolves allBranches:true today; threaded through anyway, like the page.)
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const branches = await prisma.branch.findMany({ where: { id: { in: lines.map((l) => l.branchId) }, type: "branch", active: true }, select: { id: true, name: true } });
  const branchById = new Map(branches.map((b) => [b.id, b]));
  for (const l of lines) {
    if (!branchById.has(l.branchId)) return { ok: false as const, error: "One of the selected branches was not found or is inactive." };
    if (!canAccessBranch(access, l.branchId)) return { ok: false as const, error: "You don't have access to one of the selected branches." };
  }

  const rowsData = lines.map((l) => ({
    branchId: l.branchId, month: input.month, year: input.year,
    amount: signedAdjustmentAmount(type, l.amount), currency: input.currency, type, reason,
    batchId: input.submitKey, submitKey: `${input.submitKey}:${l.branchId}`, createdById: user.id,
  }));

  let outcome: { created: number; replayed: boolean };
  try {
    // Advisory lock on the reporting month (LOCK.CREATE_DEDUP, same primitive as every other
    // create-dedup guard in this file) — serializes concurrent submissions for the same month so
    // the two checks below always see the other's committed rows. The submitKey unique index is
    // the DB-level backstop the whole thing rests on even without the lock.
    outcome = await withAdvisoryLock(LOCK.CREATE_DEDUP, `profit-adjustment:${input.year}-${input.month}`, async (tx) => {
      // 1. Idempotent replay: this exact submission already exists → nothing to create, report
      //    success (a retried request must not fail the user, and must not double-apply).
      const existing = await tx.branchProfitAdjustment.count({ where: { batchId: input.submitKey } });
      if (existing > 0) return { created: 0, replayed: true };
      // 2. A DIFFERENT submission that is an exact repeat (same branch/month/amount/currency/
      //    reason) seconds ago — the "two administrators / two tabs" case with different keys.
      //    Only a repeat within the short window is blocked; a deliberate second adjustment for
      //    the same branch and month later is legitimate (the UI shows the existing count).
      const dup = await tx.branchProfitAdjustment.findFirst({
        where: {
          month: input.month, year: input.year, currency: input.currency, reason, deletedAt: null,
          createdAt: { gte: recentSubmitWindow() },
          OR: rowsData.map((r) => ({ branchId: r.branchId, amount: r.amount })),
        },
        select: { id: true },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      const result = await tx.branchProfitAdjustment.createMany({ data: rowsData });
      return { created: result.count, replayed: false };
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false as const, error: err.message };
    // The unique submitKey index fired (a concurrent replay slipped past the lock's count) —
    // the submission exists exactly once, which is the outcome the caller wanted.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") outcome = { created: 0, replayed: true };
    else throw err;
  }

  if (!outcome.replayed) {
    const total = rowsData.reduce((a, r) => a + r.amount, 0);
    const sameAmount = rowsData.every((r) => r.amount === rowsData[0].amount);
    await auditChange(
      user.id, "PROFIT_ADJUSTMENT_CREATED", "BranchProfitAdjustment",
      `${MONTH_NAMES[input.month - 1]} ${input.year}: ${PROFIT_ADJUSTMENT_TYPE_LABELS[type]} ${sameAmount ? `${signedMoneyLabel(rowsData[0].amount, input.currency)} per branch` : "varying per branch"} × ${rowsData.length} branch${rowsData.length === 1 ? "" : "es"} (total ${signedMoneyLabel(total, input.currency)}) — ${reason}`,
      null,
      {
        batchId: input.submitKey, month: input.month, year: input.year, type, currency: input.currency, reason, totalAmount: total,
        branches: rowsData.map((r) => ({ branchId: r.branchId, branchName: branchById.get(r.branchId)?.name ?? "", amount: r.amount })),
      },
    );
    revalidateMonthlyProfit();
  }
  return { ok: true as const, batchId: input.submitKey, created: outcome.created, replayed: outcome.replayed };
}

export type ProfitAdjustmentUpdateInput = { id: string; type: string; amount: number; reason: string };

// Edits ONE adjustment line's direction/magnitude/reason. Branch and reporting month are fixed
// (delete and re-apply to move one — same rule as updateMonthlyBranchProfit). The write is a
// guarded updateMany on `deletedAt: null`, so a line deleted by someone else between the read
// and the write is never resurrected/edited.
export async function updateProfitAdjustment(input: ProfitAdjustmentUpdateInput) {
  const user = await requirePermission("monthly-branch-profit", "edit");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false as const, error: PROFIT_ADJUSTMENT_MANAGE_ERROR };
  if (!(PROFIT_ADJUSTMENT_TYPES as readonly string[]).includes(input.type)) return { ok: false as const, error: "Adjustment type must be Deduction or Addition." };
  const type = input.type as ProfitAdjustmentType;
  const magnitude = Number(input.amount);
  if (!Number.isFinite(magnitude) || magnitude <= 0) return { ok: false as const, error: "Enter a positive amount — the Adjustment Type decides the direction." };
  const reason = (input.reason ?? "").trim();
  if (!reason) return { ok: false as const, error: "Enter a reason for this adjustment." };
  if (reason.length > MAX_ADJUSTMENT_REASON) return { ok: false as const, error: `Reason must be ${MAX_ADJUSTMENT_REASON} characters or fewer.` };
  const existing = await prisma.branchProfitAdjustment.findUnique({ where: { id: input.id }, include: { branch: { select: { name: true } } } });
  if (!existing || existing.deletedAt) return { ok: false as const, error: "Profit adjustment not found." };
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), existing.branchId)) return { ok: false as const, error: "You don't have access to this branch." };
  const amount = signedAdjustmentAmount(type, magnitude);
  const claimed = await prisma.branchProfitAdjustment.updateMany({
    where: { id: input.id, deletedAt: null },
    data: { amount, type, reason, updatedById: user.id, updatedAt: new Date() },
  });
  if (claimed.count !== 1) return { ok: false as const, error: STALE_VERSION_ERROR };
  const next = { ...profitAdjustmentSnapshot(existing), amount, type, reason };
  await auditChange(
    user.id, "PROFIT_ADJUSTMENT_UPDATED", "BranchProfitAdjustment",
    `${existing.branch.name} ${MONTH_NAMES[existing.month - 1]} ${existing.year}: ${signedMoneyLabel(existing.amount, existing.currency)} → ${signedMoneyLabel(amount, existing.currency)} — ${reason}`,
    profitAdjustmentSnapshot(existing), next,
  );
  revalidateMonthlyProfit();
  return { ok: true as const };
}

// Soft-deletes ONE adjustment line (a single branch's row), never a hard delete — it feeds the
// management Balance After chain for every later month, exactly like MonthlyBranchProfit.
export async function deleteProfitAdjustment(id: string, password: string) {
  const user = await requirePermission("monthly-branch-profit", "delete");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false as const, error: PROFIT_ADJUSTMENT_MANAGE_ERROR };
  if (!(await verifyOwnPassword(user, password))) return { ok: false as const, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.branchProfitAdjustment.findUnique({ where: { id }, include: { branch: { select: { name: true } } } });
  if (!existing) return { ok: false as const, error: "Profit adjustment not found." };
  if (existing.deletedAt) return { ok: false as const, error: "This profit adjustment was already deleted." };
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), existing.branchId)) return { ok: false as const, error: "You don't have access to this branch." };
  const deletedAt = new Date();
  const claimed = await prisma.branchProfitAdjustment.updateMany({ where: { id, deletedAt: null }, data: { deletedAt, deletedById: user.id } });
  if (claimed.count !== 1) return { ok: false as const, error: "This profit adjustment was already deleted." };
  await auditChange(
    user.id, "PROFIT_ADJUSTMENT_DELETED", "BranchProfitAdjustment",
    `${existing.branch.name} ${MONTH_NAMES[existing.month - 1]} ${existing.year}: ${signedMoneyLabel(existing.amount, existing.currency)} removed — ${existing.reason}`,
    profitAdjustmentSnapshot(existing), { ...profitAdjustmentSnapshot(existing), deletedAt, deletedById: user.id },
  );
  revalidateMonthlyProfit();
  return { ok: true as const };
}

// Soft-deletes a whole submission (every still-live line of the batch, e.g. all 9 branches of
// one "Apply to all branches" deduction) in ONE transaction, so a batch is never left half
// deleted. Lines already deleted individually are simply not part of it.
export async function deleteProfitAdjustmentBatch(batchId: string, password: string) {
  const user = await requirePermission("monthly-branch-profit", "delete");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false as const, error: PROFIT_ADJUSTMENT_MANAGE_ERROR };
  if (!(await verifyOwnPassword(user, password))) return { ok: false as const, error: WRONG_PASSWORD_ERROR };
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const rows = await prisma.branchProfitAdjustment.findMany({ where: { batchId, deletedAt: null }, include: { branch: { select: { name: true } } } });
  if (rows.length === 0) return { ok: false as const, error: "Profit adjustment not found, or already deleted." };
  if (rows.some((r) => !canAccessBranch(access, r.branchId))) return { ok: false as const, error: "You don't have access to every branch in this adjustment." };
  const deletedAt = new Date();
  const deleted = await prisma.$transaction(async (tx) => {
    const claimed = await tx.branchProfitAdjustment.updateMany({ where: { batchId, deletedAt: null }, data: { deletedAt, deletedById: user.id } });
    return claimed.count;
  });
  const total = rows.reduce((a, r) => a + r.amount, 0);
  const first = rows[0];
  await auditChange(
    user.id, "PROFIT_ADJUSTMENT_DELETED", "BranchProfitAdjustment",
    `${MONTH_NAMES[first.month - 1]} ${first.year}: ${PROFIT_ADJUSTMENT_TYPE_LABELS[first.type as ProfitAdjustmentType]} × ${rows.length} branch${rows.length === 1 ? "" : "es"} (total ${signedMoneyLabel(total, first.currency)}) removed — ${first.reason}`,
    { batchId, month: first.month, year: first.year, currency: first.currency, reason: first.reason, totalAmount: total, branches: rows.map((r) => ({ branchId: r.branchId, branchName: r.branch.name, amount: r.amount })) },
    { batchId, deletedAt, deletedById: user.id, deletedLines: deleted },
  );
  revalidateMonthlyProfit();
  return { ok: true as const, deleted };
}

// ============================================================================
// BRANCH OPENING BALANCE — a branch's own starting cash position, the per-branch counterpart
// to OpeningCashBalance above. Gated the same as every other Monthly Branch Profit action
// (Super/General Administrator only, on top of the normal permission check) since it lives on
// the same restricted Branch Performance page and feeds the same Opening Balance display —
// see getBranchOpeningPositionForMonthlyProfit/getBranchTotalPosition in lib/metrics.ts for how
// it's used.
// ============================================================================

export type BranchOpeningBalanceInput = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: string; notes: string };

function branchOpeningBalanceSnapshot(row: { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: Date; notes: string }) {
  return { branchId: row.branchId, amountCdf: row.amountCdf, amountUsd: row.amountUsd, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// One row per branch (branchId is unique on the model) — upsert rather than separate
// create/update actions, so the UI doesn't need to know in advance whether a branch already
// has an opening balance recorded. Amounts may legitimately be negative, same reasoning as
// validateOpeningBalanceAmounts above (a branch can start with a liability, not just cash).
export async function setBranchOpeningBalance(input: BranchOpeningBalanceInput) {
  const user = await requirePermission("monthly-branch-profit", "edit");
  if (!canManageMonthlyProfit(user.roleRef?.key)) return { ok: false, error: "Only Super Administrator and General Administrator can set a branch's opening balance." };
  if (!input.branchId) return { ok: false, error: "Branch is required." };
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  if (!Number.isFinite(amountCdf) || !Number.isFinite(amountUsd)) return { ok: false, error: "Enter valid amounts." };
  if (!input.effectiveDate) return { ok: false, error: "Effective date is required." };
  const effectiveDate = parseBusinessDate(input.effectiveDate);
  const notes = input.notes || "";

  const existing = await prisma.branchOpeningBalance.findUnique({ where: { branchId: input.branchId } });
  const row = await prisma.branchOpeningBalance.upsert({
    where: { branchId: input.branchId },
    create: { branchId: input.branchId, amountCdf, amountUsd, effectiveDate, notes, createdById: user.id },
    update: { amountCdf, amountUsd, effectiveDate, notes, updatedById: user.id },
  });
  await auditChange(
    user.id, existing ? "update" : "create", "BranchOpeningBalance",
    `${branch.name}: ${amountCdf} CDF / $${amountUsd} · effective ${input.effectiveDate}`,
    existing ? branchOpeningBalanceSnapshot(existing) : null,
    branchOpeningBalanceSnapshot({ branchId: input.branchId, amountCdf, amountUsd, effectiveDate, notes }),
  );
  revalidateMonthlyProfit();
  return { ok: true, id: row.id };
}

// ============================================================================
// BRANCH GOODS DISPATCH / PAYMENT ("Branch Accounts") — tracks goods sent from the warehouse to
// a branch as a financial commitment the branch owes for, and the branch's payments against it.
// Gated under the existing "branches" permission module (create/edit/approve/delete/export) —
// no new access-control system, reusing checkBranchAccess/getBranchAccess/branchWhere/
// branchIdWhere exactly as every other branch-scoped feature does. Purely financial: never
// checks/touches real inventory — see BranchGoodsDispatchLine's schema comment.
// ============================================================================

function revalidateBranchAccounts() {
  revalidatePath("/dashboard");
  revalidatePath("/branches/accounts");
  revalidatePath("/branches/accounts/dispatch");
  revalidatePath("/branches/accounts/payments");
  revalidatePath("/branches/accounts/report");
}

export type BranchGoodsOpeningBalanceInput = { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: string; notes: string };

function branchGoodsOpeningBalanceSnapshot(row: { branchId: string; amountCdf: number; amountUsd: number; effectiveDate: Date; notes: string; convention?: string }) {
  return { branchId: row.branchId, amountCdf: row.amountCdf, amountUsd: row.amountUsd, convention: row.convention ?? OPENING_CONVENTION_BUSINESS, effectiveDate: fmtDateInput(row.effectiveDate), notes: row.notes };
}

// One row per branch (branchId is unique on the model) — upsert, same convention as
// setBranchOpeningBalance. A branch's goods-account opening figure may legitimately be negative
// (it started already owing more than it had paid) — never clamped or abs()'d.
export async function setBranchGoodsOpeningBalance(input: BranchGoodsOpeningBalanceInput) {
  const user = await requirePermission("branches", "approve");
  if (!input.branchId) return { ok: false, error: "Branch is required." };
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
  if (branchError) return branchError;
  // `input` is the BUSINESS value (positive = the branch owes Faraj — the form's "Branch owes us"
  // toggle sends +amount). Stored as-is and marked convention "business": no translation.
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  if (!Number.isFinite(amountCdf) || !Number.isFinite(amountUsd)) return { ok: false, error: "Enter valid amounts." };
  if (!input.effectiveDate) return { ok: false, error: "Effective date is required." };
  const effectiveDate = parseBusinessDate(input.effectiveDate);
  const notes = input.notes || "";

  const existing = await prisma.branchGoodsOpeningBalance.findUnique({ where: { branchId: input.branchId } });
  const row = await prisma.branchGoodsOpeningBalance.upsert({
    where: { branchId: input.branchId },
    // Always written in the BUSINESS convention — re-saving a legacy row therefore also normalises it.
    create: { branchId: input.branchId, amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS, effectiveDate, notes, createdById: user.id },
    update: { amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS, effectiveDate, notes, updatedById: user.id },
  });
  await auditChange(
    user.id, existing ? "update" : "create", "BranchGoodsOpeningBalance",
    `${branch.name}: ${money(amountCdf, "CDF")}${amountUsd ? ` / ${money(amountUsd, "USD")}` : ""} (positive = owes Faraj) · effective ${input.effectiveDate}`,
    existing ? branchGoodsOpeningBalanceSnapshot(existing) : null,
    branchGoodsOpeningBalanceSnapshot({ branchId: input.branchId, amountCdf, amountUsd, effectiveDate, notes }),
  );
  revalidateBranchAccounts();
  return { ok: true, id: row.id };
}

// Powers the Goods Dispatch/Payment forms' live "Current Outstanding Balance" display — fetched
// the moment a branch is selected, from the exact same canonical balance function every other
// Branch Accounts screen reads (getBranchGoodsBalanceOnly), never a separate calculation. A
// Server Action is directly callable with any branchId regardless of what the branch dropdown
// offers client-side, so this re-checks access itself — same pattern as getBranchDetail.
// Gate (2026-09-23 "Branch Manager Daily Report balance parity"): "branches:view" as before, OR
// "daily-reports:create" — the Daily Report wizard's Step 2 (embedded Goods Dispatched form) and
// Step 3 (Branch Payment banner) call THIS action for the balance, and a Branch Manager account
// whose Branches-module view was switched off saw "…" / no banner because both callers swallow a
// rejected promise. Own-branch scoping below is unchanged: any other branch still yields zeros.
export async function getBranchGoodsBalanceForForm(branchId: string) {
  const { user } = await requireBranchDispatchRecorder("view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  if (!canAccessBranch(access, branchId)) return { balanceCdf: 0, balanceUsd: 0, currentRate: null };
  const [balance, rate] = await Promise.all([getBranchGoodsBalanceOnly(branchId), getCurrentExchangeRate()]);
  // currentRate is a convenience default for the Branch Payment form's Currency Settlement rate
  // field (editable, never forced) — same company-wide ExchangeRate timeline the (retired)
  // Branch currency-settlement feature already used, just surfaced here as a prefill instead of a
  // separate approval workflow. RecordBranchGoodsDispatchForm, this function's other caller,
  // simply ignores this extra field.
  return { ...balance, currentRate: rate?.rate ?? null };
}

// Powers Branch Payment Detail's "Outstanding Before" / "Balance After Payment" (§12) — the
// balance immediately before/after THIS specific payment, not just today's live balance (which
// would already reflect every payment made since, if any). Dates in this system are day-only, so
// "before" is defined as every OTHER approved transaction dated on-or-before this payment's own
// date (this payment's own row excluded), folded via the exact same foldBranchGoodsBalance the
// rest of Branch Accounts uses — never a second formula. "After" adds back this payment's own
// effect, computed via the same shared applyCurrencySettlementDirection, so it works identically
// whether the payment is pending (a preview of what approving it will do) or already approved.
export async function getBranchPaymentBalanceContext(paymentId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null> {
  const user = await requirePermission("branches", "view");
  const payment = await prisma.branchPayment.findUnique({ where: { id: paymentId } });
  if (!payment) return null;
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), payment.branchId)) return null;
  const branch = await prisma.branch.findUnique({
    where: { id: payment.branchId },
    include: {
      goodsDispatches: { where: { status: "approved", date: { lte: payment.date } }, select: { totalValue: true, currency: true, date: true, exchangeRate: true } },
      payments: { where: { status: "approved", date: { lte: payment.date }, id: { not: paymentId } }, select: { amountCdf: true, amountUsd: true, date: true, settlementDirection: true, flowDirection: true, exchangeRate: true } },
      branchGoodsSettlements: { where: { status: "approved", date: { lte: payment.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true, totalValue: true, currency: true } },
      cashGiven: { where: { status: "approved", date: { lte: payment.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      transfersOut: { where: { status: "approved", date: { lte: payment.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      transfersIn: { where: { status: "approved", date: { lte: payment.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      companyExpenses: { where: { ...BRANCH_EXPENSE_FOLD_WHERE, date: { lte: payment.date } }, select: { amount: true, currency: true, date: true, exchangeRate: true } },
      goodsOpeningBalance: true,
    },
  });
  if (!branch) return null;
  const attributed = await loadBranchAttributedPayments([payment.branchId], prisma, payment.date);
  const before = foldBranchGoodsBalance(branch.goodsDispatches, [...branch.payments, ...attributed], openingAmountsAsOf(branch.goodsOpeningBalance, await businessDayEndNow()), branch.branchGoodsSettlements, branch.cashGiven, branch.transfersOut, branch.transfersIn, branch.companyExpenses);
  const applied = applyCurrencySettlementDirection(payment.amountCdf, payment.amountUsd, (payment.settlementDirection ?? "none") as SettlementDirection, payment.exchangeRate);
  // Same flowDirection sign as foldBranchGoodsBalance itself (lib/metrics.ts) — never a second
  // formula for which way this specific payment moves the balance.
  const sign = branchPaymentAccountSign(payment.flowDirection);
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, afterCdf: before.balanceCdf + sign * applied.cdf, afterUsd: before.balanceUsd + sign * applied.usd };
}

// Supplier Payment's own equivalent of getBranchPaymentBalanceContext above — same day-only
// "before = every other approved transaction on-or-before this date" definition, folded via
// foldOpeningBalance (never a second formula). Balance ADDS a payment's effect (2026-09-07 —
// same direction as Branch Payment now; see foldOpeningBalance's own sign-convention comment),
// so After = Before + applied, regardless of Before's current sign.
export async function getSupplierPaymentBalanceContext(paymentId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null> {
  await requirePermission("suppliers", "view");
  const payment = await prisma.supplierPayment.findUnique({ where: { id: paymentId } });
  if (!payment) return null;
  const supplier = await prisma.supplier.findUnique({
    where: { id: payment.supplierId },
    include: {
      purchases: { where: { voidedAt: null, date: { lte: payment.date } }, select: { totalAmount: true, currency: true, exchangeRate: true, date: true } },
      payments: { where: { status: "approved", date: { lte: payment.date }, id: { not: paymentId } }, select: { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true, date: true, kind: true } },
      goodsSettlements: { where: { status: "approved", date: { lte: payment.date } }, select: { totalValue: true, currency: true, amountCdf: true, amountUsd: true, exchangeRate: true, date: true } },
      openingBalance: true,
    },
  });
  if (!supplier) return null;
  const before = foldOpeningBalance(supplier.purchases, supplier.payments, supplier.goodsSettlements, openingAmountsAsOf(supplier.openingBalance, await businessDayEndNow()));
  const direction: SettlementDirection = payment.usdSettlesCdf && payment.cdfSettlesUsd ? "both" : payment.usdSettlesCdf ? "usd_to_cdf" : payment.cdfSettlesUsd ? "cdf_to_usd" : "none";
  const applied = applyCurrencySettlementDirection(payment.amountCdf, payment.amountUsd, direction, payment.exchangeRate);
  // Same sign foldOpeningBalance applies: a payment is + on the supplier account, a Receive Cash is −.
  const sign = supplierPaymentAccountSign(payment.kind);
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, afterCdf: before.balanceCdf + sign * applied.cdf, afterUsd: before.balanceUsd + sign * applied.usd };
}

// Declarer counterpart to getSupplierPaymentBalanceContext above — same shape, same "fold every
// prior transaction as of this payment's own date, then apply this payment's own effect" method,
// via the ONE canonical foldDeclarerBalance (never a second Declarer balance formula).
export async function getDeclarerPaymentBalanceContext(paymentId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null> {
  await requirePermission("suppliers", "view");
  const payment = await prisma.declarerPayment.findUnique({ where: { id: paymentId } });
  if (!payment) return null;
  const declarer = await prisma.declarer.findUnique({
    where: { id: payment.declarerId },
    include: {
      payments: { where: { status: "approved", date: { lte: payment.date }, id: { not: paymentId } }, select: { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } },
      openingBalance: true,
    },
  });
  if (!declarer) return null;
  const paymentsForFold = relevantSince(declarer.payments, declarer.openingBalance);
  const fees = relevantCharges((await getDeclarerCharges([declarer.id])).get(declarer.id) ?? [], declarer.openingBalance).filter((c) => c.date <= payment.date);
  const before = foldDeclarerBalance(fees, paymentsForFold, openingAmountsAsOf(declarer.openingBalance, await businessDayEndNow()));
  const direction: SettlementDirection = payment.usdSettlesCdf && payment.cdfSettlesUsd ? "both" : payment.usdSettlesCdf ? "usd_to_cdf" : payment.cdfSettlesUsd ? "cdf_to_usd" : "none";
  const applied = applyCurrencySettlementDirection(payment.amountCdf, payment.amountUsd, direction, payment.exchangeRate);
  // Add, matching foldDeclarerBalance's corrected `opening − fees + paid` convention (2026-09-14
  // accounting fix) — a payment reduces what the Declarer owes us, so it ADDS to the balance,
  // same direction as Supplier's own foldOpeningBalance ("opening − purchased + paid").
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, afterCdf: before.balanceCdf + applied.cdf, afterUsd: before.balanceUsd + applied.usd };
}

// ---- Branch Goods Dispatch ----

// Each line's financial value is Quantity × Unit Price, computed HERE — server-side, once, the
// sole authoritative calculation — never trusted from a client-supplied total (the client never
// even sends one; see BranchGoodsDispatchLineInput below, which carries only quantity/unitPrice).
// `productName` is free text, typed directly and never validated against the Products table —
// productId is optional and unused by this feature's own UI (no picker, no lookup, no "product
// not found" error).
export type BranchGoodsDispatchLineInput = { productId?: string; productName: string; quantity: number; unitPrice: number };
export type BranchGoodsDispatchInput = {
  // warehouseId is no longer a user-facing choice (2026-09-07 — see getCentralBranch's own
  // comment: Faraj OS has exactly one Central/Head Office Stock pool, never a pickable
  // "Warehouse A/B/C" list) — kept optional only so a caller can still pass it explicitly; every
  // real form omits it and validateBranchDispatchInput below always resolves it to the one
  // canonical Central Branch, ignoring whatever (if anything) was passed in.
  branchId: string; warehouseId?: string; date: string; currency: string; notes: string;
  // Purely informational (2026-09-03) — never affects totalValue/currency or Branch Goods
  // Outstanding, which stay derived from those two exactly as before.
  exchangeRate?: number;
  lines: BranchGoodsDispatchLineInput[];
};

function branchDispatchLineData(l: BranchGoodsDispatchLineInput) {
  return { productId: l.productId || null, productName: l.productName.trim(), quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: calculateLineTotal(l.quantity, l.unitPrice) };
}

function describeBranchDispatchLines(lines: unknown[]): string {
  return `${lines.length} line item${lines.length === 1 ? "" : "s"}`;
}

// Builds this dispatch's warehouse stock-out StockMovement rows — one per line that has a real
// productId (a free-text-only line with no catalogue link has nothing to move in the stock
// ledger, exactly like Purchase/Goods Received lines with no productId never touch stock either).
// Quantity is always negative (stock leaving the warehouse). Created at dispatch-creation time,
// alongside the dispatch+lines themselves, but only counted toward warehouse stock once the
// parent dispatch's own status is "approved" — see getWarehouseStockMaps's dispatchId join filter
// (lib/distribution.ts). Never a second stock formula: this only shapes rows for the SAME
// groupBy/sum getWarehouseStockMaps already performs for every other StockMovement type.
function branchDispatchStockMovementData(
  dispatchId: string, warehouseId: string, warehouseName: string, branchName: string, date: Date,
  lines: { productId?: string | null; productName: string; quantity: number }[],
) {
  return lines
    .filter((l): l is typeof l & { productId: string } => !!l.productId)
    .map((l) => ({
      dispatchId, branchId: warehouseId, productId: l.productId, type: "dispatch",
      quantity: -l.quantity, fromName: warehouseName, toName: branchName, date,
    }));
}

async function validateBranchDispatchInput(input: BranchGoodsDispatchInput) {
  if (!input.branchId) return { error: "Branch is required." };
  if (!input.date) return { error: "Date is required." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  const rateError = validateOptionalExchangeRate(input.exchangeRate);
  if (rateError) return { error: rateError };
  const lines = (input.lines ?? []).filter((l) => l.productName?.trim());
  if (lines.length === 0) return { error: "Add at least one product." };
  for (const l of lines) {
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) return { error: "Quantity must be greater than zero for every product." };
    if (!Number.isFinite(l.unitPrice) || l.unitPrice <= 0) return { error: "Unit price must be greater than zero for every product." };
  }
  // Goods Dispatched Total = SUM(quantity × unitPrice) — the sole authoritative calculation.
  const totalValue = lines.reduce((a, l) => a + calculateLineTotal(l.quantity, l.unitPrice), 0);
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { error: "Branch not found." };
  if (branch.type !== "branch") return { error: "Goods can only be dispatched to a regular branch, not Central Stock." };
  // Source is always the ONE canonical Central Branch (see getCentralBranch's own comment) —
  // never a user choice, regardless of what input.warehouseId (if anything) was passed.
  const warehouse = await getCentralBranch();
  if (!warehouse) return { error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  return { date: parseBusinessDate(input.date), lines, totalValue, branch, warehouse };
}

// Who may record / edit a Goods Dispatched DRAFT — and read the live Outstanding Balance the
// forms display (2026-09-23 "Branch Manager Daily Report — Stock In step correction" + "balance
// parity"): the existing "branches:view" / "branches:create" / "branches:edit" holders exactly as
// before, PLUS a "daily-reports:create" holder — the Branch Manager — because the Daily Report's
// Step 2 ("Stock In") renders this same RecordBranchDispatchForm, Step 3 shows the same balance
// banner, and both save/read through these same actions.
// Same precedent as confirmBranchGoodsDispatchReceipt and the report's linked Branch Payment: the
// permission the manager already holds to submit their own report, never a widened "branches:*"
// grant (ROLE_DEFAULTS is untouched). Everything else stays exactly as it was: the own-branch
// checkBranchAccess still runs right after in both actions, the record is still a DRAFT that only
// branches:approve can approve, a draft never enters the balance fold (getBranchesWithGoodsBalances
// reads status "approved" only) nor warehouse stock until approved, and a daily-reports-only
// recorder may edit ONLY a draft they created themselves (`viaDailyReport`).
// BRANCH MANAGER — edit / delete OWN transactions while they still await approval (2026-11-05). A user holding branches:<action> (the admin tier, accountants …) is unchanged. A Branch Manager,
// who holds only branches:create, may use the same action ONLY on a record they created themselves, in their own branch (checkBranchAccess, unchanged) and only while it is pending
// (never approved / locked). Approval, unapprove and every approved-record workflow keep requiring their own permissions — this never lets anyone approve, bypass Head Office or touch an approved record.
async function requireBranchTxnEditor(action: "edit" | "delete"): Promise<{ user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>; ownOnly: boolean }> {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (await hasPermission(user.id, "branches", action)) return { user, ownOnly: false };
  if (user.roleRef?.key === BRANCH_MANAGER_ROLE_KEY && (await hasPermission(user.id, "branches", "create"))) return { user, ownOnly: true };
  throw new Error("You do not have permission to do this.");
}
function ownPendingError(ownOnly: boolean, userId: string, rec: { createdById: string | null; locked?: boolean; status: string }, pendingStatuses: readonly string[], verb: string): { ok: false; error: string } | null {
  if (!ownOnly) return null;
  if (rec.createdById !== userId) return { ok: false, error: `You can only ${verb} transactions you created yourself.` };
  if (rec.locked || rec.status === "approved" || !pendingStatuses.includes(rec.status)) return { ok: false, error: `You can only ${verb} your own transaction while it is still awaiting approval.` };
  return null;
}

async function requireBranchDispatchRecorder(action: "view" | "create" | "edit"): Promise<{ user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>; viaDailyReport: boolean }> {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (await hasPermission(user.id, "branches", action)) return { user, viaDailyReport: false };
  if (await hasPermission(user.id, "daily-reports", "create")) return { user, viaDailyReport: true };
  throw new Error("You do not have permission to do this.");
}

// BRANCH MANAGER PRICE LOCK (2026-10-17): a Branch Manager records quantities; the unit price of
// every line is Head Office's — the price already stored on this record for that product, else the
// current Central Stock price in the dispatch's currency (lib/branchPriceLock.ts). Whatever price
// the client sent is discarded, so the read-only field in the form is enforced here too. Any other
// role is returned unchanged: Admin-side users edit prices before approval exactly as before.
async function applyHeadOfficePricesForBranchManager(
  user: { roleRef?: { key: string } | null }, input: BranchGoodsDispatchInput, existingLines: { productId: string | null; unitPrice: number }[],
): Promise<{ ok: true; input: BranchGoodsDispatchInput } | { ok: false; error: string }> {
  if (user.roleRef?.key !== BRANCH_MANAGER_ROLE_KEY) return { ok: true, input };
  const currency: "CDF" | "USD" = input.currency === "USD" ? "USD" : "CDF";
  // AUTHORITATIVE RATE (audit fix, 2026-10-17): the record's exchangeRate is an accounting input
  // (foldBranchGoodsBalance converts the dispatch's value to the other currency with it) and the
  // Central price is converted with it — so for this role it is the COMPANY's current rate
  // (getCurrentExchangeRate — the same timeline the forms prefill from), snapshotted onto the record
  // like every other transaction's rate; the client's figure is never used. None configured → the
  // record carries no rate (single-currency effect, never fabricated) and any cross-currency Central
  // price is refused with an explicit error inside resolveHeadOfficeDispatchPrices.
  const companyRate = await companyRateForBranchManager();
  const central = await getCentralStockPrices();
  const r = resolveHeadOfficeDispatchPrices(input.lines ?? [], existingLines, central, currency, companyRate);
  if (!r.ok) return r;
  return { ok: true, input: { ...input, exchangeRate: companyRate ?? undefined, lines: r.lines.map((l) => ({ ...l, productId: l.productId ?? undefined })) } };
}

// The company's current CDF↔USD rate for a Branch Manager's protected conversions (lib/currencySettlement.ts
// — append-only timeline, "current" = latest effectiveAt). undefined when none is configured.
async function companyRateForBranchManager(): Promise<number | undefined> {
  const row = await getCurrentExchangeRate();
  return row && row.rate > 0 ? row.rate : undefined;
}

export async function createBranchGoodsDispatch(input: BranchGoodsDispatchInput) {
  const { user } = await requireBranchDispatchRecorder("create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  // Authorization before data shaping: a caller not assigned to the target branch is refused as such,
  // before the price lock can answer with a pricing error (the full check on the validated branch
  // still runs below, exactly as before).
  if (input.branchId) { const early = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId); if (early) return early; }
  const priced = await applyHeadOfficePricesForBranchManager(user, input, []);
  if (!priced.ok) return priced;
  input = priced.input;
  const v = await validateBranchDispatchInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, v.branch.id);
  if (branchError) return branchError;
  let d;
  try {
    // CENTRAL STOCK GATE (2026-10-07): the dedup lock as before, plus the Central Branch's stock
    // lock, so the availability check and the write happen in one serialized transaction — see
    // checkCentralStockAvailability (lib/distribution.ts). Lock order: CREATE_DEDUP, then
    // WAREHOUSE_STOCK — the same order every other caller that takes both uses.
    // BRANCH MANAGER (2026-10-23 "submit without Central Stock blocking"): a Branch Manager may RECORD and
    // SUBMIT goods the branch is expecting even while Central Stock does not (yet) hold them — nothing is
    // consumed until approval (the stock-out rows only count once status is "approved"), and the
    // availability gate is enforced, decisively and under the stock lock, in approveBranchGoodsDispatch.
    // Every other role keeps the creation-time gate exactly as before.
    d = await withAdvisoryLocks([[LOCK.CREATE_DEDUP, input.branchId], [LOCK.WAREHOUSE_STOCK, v.warehouse.id]], async (tx) => {
      if (!isBranchManagerRole(user.roleRef?.key)) {
        const stock = await checkCentralStockAvailability(v.lines, { client: tx });
        if (!stock.ok) throw new RejectedError(stock.error);
      }
      const dup = await tx.branchGoodsDispatch.findFirst({
        where: { branchId: input.branchId, date: v.date, currency: input.currency, totalValue: v.totalValue, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      const created = await tx.branchGoodsDispatch.create({
        data: {
          branchId: input.branchId, warehouseId: v.warehouse.id, date: v.date, currency: input.currency, totalValue: v.totalValue, notes: input.notes || "",
          exchangeRate: input.exchangeRate ?? null,
          createdById: user.id,
          lines: { create: v.lines.map(branchDispatchLineData) },
        },
      });
      // Created now (draft), only counted toward warehouse stock once approved — see
      // getWarehouseStockMaps's dispatchId join filter (lib/distribution.ts).
      const movements = branchDispatchStockMovementData(created.id, v.warehouse.id, v.warehouse.name, v.branch.name, v.date, v.lines);
      if (movements.length > 0) await tx.stockMovement.createMany({ data: movements });
      return created;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "BranchGoodsDispatch", `${branchDispatchNumber(d.seq)}: ${v.branch.name} · ${money(v.totalValue, input.currency as "CDF" | "USD")} (draft) · ${describeBranchDispatchLines(v.lines)}`);
  revalidateBranchAccounts();
  return { ok: true, id: d.id };
}

function branchGoodsDispatchSnapshot(row: { branchId: string; warehouseId: string | null; date: Date; currency: string; totalValue: number; exchangeRate: number | null; notes: string; lines: { productId: string | null; productName: string; quantity: number; unitPrice: number; lineTotal: number }[] }) {
  return {
    branchId: row.branchId, warehouseId: row.warehouseId, date: fmtDateInput(row.date), currency: row.currency, totalValue: row.totalValue, exchangeRate: row.exchangeRate, notes: row.notes,
    lines: row.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
  };
}

export async function updateBranchGoodsDispatch(input: BranchGoodsDispatchInput & { id: string; version: number }) {
  const { user, viaDailyReport } = await requireBranchDispatchRecorder("edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "branchGoodsDispatch", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id: input.id }, include: { lines: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  // EDITABLE UNTIL APPROVED (2026-10-17 "Goods Received editable before approval"): a draft, a
  // SUBMITTED (pending approval) or a rejected dispatch can be corrected in place — same record,
  // same number, version bumped so a stale form can never overwrite a newer save (STALE_VERSION_ERROR
  // below). Approved is locked: it has already moved Central Stock and the branch's balance, and only
  // unapprove (branches:edit) reopens it. Cancelled is terminal.
  if (!(BRANCH_DISPATCH_EDITABLE_STATUSES as readonly string[]).includes(existing.status)) return { ok: false, error: existing.status === "approved" ? "This dispatch is approved and locked. Unapprove it first to make changes." : "Only draft, submitted or rejected dispatches can be edited." };
  // A daily-reports-only recorder (no branches:edit) keeps the pre-existing rule: ONLY a DRAFT they
  // created themselves — the 2026-10-17 widening to submitted/rejected applies to branches:edit holders.
  if (viaDailyReport && (existing.createdById !== user.id || existing.status !== "draft")) return { ok: false, error: "You can only edit a draft dispatch you recorded yourself." };
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  // A stored price is kept only while the dispatch keeps its currency: re-expressing the dispatch in the
  // other currency means every line is priced afresh from Central at the company rate (a CDF figure must
  // never be saved under a USD dispatch unconverted).
  const priced = await applyHeadOfficePricesForBranchManager(user, input, existing.currency === input.currency ? existing.lines : []);
  if (!priced.ok) return priced;
  input = { ...input, exchangeRate: priced.input.exchangeRate, lines: priced.input.lines };
  const v = await validateBranchDispatchInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  const newBranchError = await checkBranchAccess(user.id, user.roleRef?.key, v.branch.id);
  if (newBranchError) return newBranchError;

  let d;
  try {
    // CENTRAL STOCK GATE (2026-10-07) — the edited lines must fit Central Stock, checked inside
    // the same stock-locked transaction that rewrites them (see checkCentralStockAvailability).
    // Branch Manager: corrections to a draft / pending dispatch are not gated on Central Stock either (see create);
    // approval re-checks the final lines. Other roles keep the gate.
    d = await withAdvisoryLock(LOCK.WAREHOUSE_STOCK, v.warehouse.id, async (tx) => {
      if (!isBranchManagerRole(user.roleRef?.key)) {
        const stock = await checkCentralStockAvailability(v.lines, { client: tx });
        if (!stock.ok) throw new RejectedError(stock.error);
      }
      // ATOMIC GUARD (audit fix, 2026-10-17): the claim matches only the exact status read above AND
      // the version the form was opened with. Every lifecycle action (submit / approve / unapprove /
      // reject / cancel) bumps `version`, so a status change after the form was opened — or after the
      // read above — makes this claim miss and the save is refused as stale: a submission is never
      // undone to draft, a rejection is never cleared, by a form that didn't see it.
      const claim = await tx.branchGoodsDispatch.updateMany({
        where: { id: input.id, version: input.version, status: existing.status },
        data: {
          branchId: input.branchId, warehouseId: v.warehouse.id, date: v.date, currency: input.currency, totalValue: v.totalValue, notes: input.notes || "",
          exchangeRate: input.exchangeRate ?? null,
          // A pending (submitted) dispatch stays pending — the approver sees the corrected content;
          // a rejected one returns to draft as before.
          status: existing.status === "submitted" ? "submitted" : "draft", rejectedById: null, rejectedAt: null, rejectionReason: "",
          version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await tx.branchGoodsDispatchLine.deleteMany({ where: { dispatchId: input.id } });
      await tx.branchGoodsDispatchLine.createMany({ data: v.lines.map((l) => ({ dispatchId: input.id, ...branchDispatchLineData(l) })) });
      // Full replace, mirroring updateGoodsReceipt's exact pattern — delete every StockMovement
      // row this dispatch previously created, then recreate from the new line set, so an edit can
      // never double-count (old quantity still counted alongside the new one).
      await tx.stockMovement.deleteMany({ where: { dispatchId: input.id } });
      const movements = branchDispatchStockMovementData(input.id, v.warehouse.id, v.warehouse.name, v.branch.name, v.date, v.lines);
      if (movements.length > 0) await tx.stockMovement.createMany({ data: movements });
      return tx.branchGoodsDispatch.findUniqueOrThrow({ where: { id: input.id }, include: { lines: true } });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  await auditChange(
    user.id, "update", "BranchGoodsDispatch",
    `${branchDispatchNumber(d.seq)}: ${v.branch.name} · ${money(v.totalValue, input.currency as "CDF" | "USD")} · ${describeBranchDispatchLines(v.lines)}`,
    branchGoodsDispatchSnapshot(existing), branchGoodsDispatchSnapshot(d),
  );
  revalidateBranchAccounts();
  return { ok: true, id: d.id };
}

// WHO MAY SUBMIT (2026-10-23 "Branch Managers submit their own Receive Goods"): creating a draft, SUBMITTING it for
// approval, and APPROVING it are three different operations. Submit used to need branches:edit, which a Branch Manager
// does not hold (default grants: branches view+create), so a manager could record a draft but never send it on. The narrow
// capability added here: a Branch Manager who may RECORD a dispatch (branches:create or daily-reports:create) may submit
// a draft THEY RECORDED THEMSELVES, in a branch they are assigned to (checkBranchAccess below) — nothing else. It is NOT
// branches:edit: editing, unapproving, cancelling, deleting, approving and other people's drafts stay with the existing
// grants. Holders of branches:edit keep exactly their previous behaviour (any draft they can access).
async function requireBranchDispatchSubmitter(): Promise<{ user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>; ownOnly: boolean }> {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (await hasPermission(user.id, "branches", "edit")) return { user, ownOnly: false };
  if (isBranchManagerRole(user.roleRef?.key) && ((await hasPermission(user.id, "branches", "create")) || (await hasPermission(user.id, "daily-reports", "create")))) return { user, ownOnly: true };
  throw new Error("You do not have permission to do this.");
}

export async function submitBranchGoodsDispatch(id: string) {
  const { user, ownOnly } = await requireBranchDispatchSubmitter();
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  if (ownOnly && existing.createdById !== user.id) return { ok: false, error: "You can only submit a dispatch you recorded yourself." };
  if (existing.status !== "draft") return { ok: false, error: "Only draft dispatches can be submitted." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // ATOMIC CLAIM: only a draft can move to submitted, exactly once — a repeated or concurrent request finds the status already
  // changed, is refused, and writes no second audit event (the version bump also invalidates any stale open form).
  const claim = await prisma.branchGoodsDispatch.updateMany({ where: { id, status: "draft" }, data: { status: "submitted", submittedAt: new Date(), version: { increment: 1 } } });
  if (claim.count === 0) return { ok: false, error: "Only draft dispatches can be submitted." };
  await audit(user.id, "submit", "BranchGoodsDispatch", `${branchDispatchNumber(existing.seq)}: ${existing.branch.name} submitted for approval`);
  revalidateBranchAccounts();
  return { ok: true };
}

// The real commitment point — a submitted dispatch has no effect on the branch's outstanding
// balance, and its stock-out rows do not count toward Central Stock, until this runs. No balance
// sufficiency check (a dispatch only ever INCREASES what a branch owes, unlike a payment), but
// since 2026-10-07 a CENTRAL STOCK sufficiency check: see below.
export async function approveBranchGoodsDispatch(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id }, include: { branch: true, lines: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
  try {
    // CENTRAL STOCK GATE (2026-10-07, owner decision — replaces the 2026-09-07 "never blocked"
    // rule): this dispatch's stock-out rows (created at dispatch-creation time, see
    // branchDispatchStockMovementData) start counting toward Central Stock the moment status flips
    // to "approved", so THIS is where Central Stock is actually consumed and where the check must
    // be decisive. Both the branch's financial Outstanding Balance and the Central Branch's stock
    // are guarded in ONE transaction (withAdvisoryLocks, fixed order BRANCH_GOODS_BALANCE then
    // WAREHOUSE_STOCK): two approvals racing for the same units serialize on the stock lock, the
    // second re-reads Central Stock with the first already approved and is refused — Central
    // Stock can never go negative through a dispatch (checkCentralStockAvailability, lib/distribution.ts).
    const central = await getCentralBranch();
    if (!central) return { ok: false, error: "No Central Stock location is configured yet — ask an administrator to set one up." };
    await withAdvisoryLocks([[LOCK.BRANCH_GOODS_BALANCE, existing.branchId], [LOCK.WAREHOUSE_STOCK, central.id]], async (tx) => {
      const current = await tx.branchGoodsDispatch.findUnique({ where: { id }, include: { lines: true } });
      if (!current) throw new RejectedError("Dispatch not found.");
      if (current.status !== "submitted") throw new RejectedError("Only submitted dispatches can be approved.");
      const stock = await checkCentralStockAvailability(current.lines, { client: tx });
      // Authoritative re-check at APPROVAL (the stock may have changed since the dispatch was submitted).
      // Refused → the dispatch stays "submitted", nothing is written (this transaction rolls back).
      if (!stock.ok) throw new RejectedError(`Cannot approve this dispatch — ${stock.error} Verify the product and Central Stock records before trying again.`);
      // INVENTORY CARRYING COST SNAPSHOT (2026-10-07 "Branch Stock valuation"): the Central Stock
      // carrying unit cost of each product at THIS moment — read through the one canonical Central
      // Stock reader (getCentralCarryingUnitCosts), under the same stock lock as the availability
      // check above — is written onto the dispatch's lines, so Branch Stock values these units at
      // exactly what leaves Central (getBranchStockRowsForBranches). Separate from unitPrice/lineTotal
      // (the transfer value the branch owes — Branch Balance below is untouched) and from
      // Product.baseCost. Never derived from anything the client sent. Note: Central's moving average
      // walks in BUSINESS-DATE order while this snapshot is Central's price at the moment of approval —
      // the two agree exactly whenever the dispatch is dated on/after Central's latest costed inflow
      // (the normal case: approve what was dispatched after the goods were bought).
      // LATE APPROVAL AND BACK-DATING (2026-12-07 owner rule): a Set New Price made after this dispatch was recorded, or dated after the dispatch's own date, does not apply to it.
      const carrying = await getCentralCarryingUnitCosts(current.lines.flatMap((l) => (l.productId ? [l.productId] : [])), { date: current.date, recordedAt: current.createdAt });
      for (const l of current.lines) {
        const c = l.productId ? carrying.get(l.productId) : undefined;
        if (!c) throw new RejectedError("Central Stock carrying cost could not be determined for every product — nothing was approved.");
        await tx.branchGoodsDispatchLine.update({ where: { id: l.id }, data: { inventoryUnitCost: c.unitCost, inventoryCostCurrency: c.currency } });
      }
      balanceBefore = await getBranchGoodsBalanceOnly(current.branchId, tx);
      const claim = await tx.branchGoodsDispatch.updateMany({ where: { id, status: "submitted" }, data: { status: "approved", approvedById: user.id, approvedAt: new Date(), version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("This dispatch was already processed by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  const balanceAfter = await getBranchGoodsBalanceOnly(existing.branchId);
  const cur = existing.currency as "CDF" | "USD";
  const beforeInCurrency = cur === "USD" ? balanceBefore.balanceUsd : balanceBefore.balanceCdf;
  const afterInCurrency = cur === "USD" ? balanceAfter.balanceUsd : balanceAfter.balanceCdf;
  await audit(
    user.id, "approve", "BranchGoodsDispatch",
    `${branchDispatchNumber(existing.seq)}: ${existing.branch.name} · ${money(existing.totalValue, cur)} · ${describeBranchDispatchLines(existing.lines)} · Outstanding ${cur}: ${money(beforeInCurrency, cur)} → ${money(afterInCurrency, cur)}`,
  );
  revalidateBranchAccounts();
  return { ok: true };
}

// Reverses approveBranchGoodsDispatch — gated by "branches:edit" (not "approve"), same asymmetry
// as CompanyExpense/BranchPayment: reopening an approved record for correction is a lower bar
// than approving one in the first place. Reverts to "submitted", not directly to "draft" — the
// existing Reject step (branches:approve) is still what makes it editable again, so no new
// lifecycle transition is invented, just the same unapprove→reject→edit path CompanyExpense uses.
export async function unapproveBranchGoodsDispatch(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id }, include: { branch: true, lines: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  if (existing.status !== "approved") return { ok: false, error: "Only approved dispatches can be unapproved." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
  try {
    await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
      const current = await tx.branchGoodsDispatch.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Dispatch not found.");
      if (current.status !== "approved") throw new RejectedError("Only approved dispatches can be unapproved.");
      balanceBefore = await getBranchGoodsBalanceOnly(current.branchId, tx);
      const claim = await tx.branchGoodsDispatch.updateMany({ where: { id, status: "approved" }, data: { status: "submitted", approvedById: null, approvedAt: null, version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("This dispatch was already changed by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  const balanceAfter = await getBranchGoodsBalanceOnly(existing.branchId);
  const cur = existing.currency as "CDF" | "USD";
  const beforeInCurrency = cur === "USD" ? balanceBefore.balanceUsd : balanceBefore.balanceCdf;
  const afterInCurrency = cur === "USD" ? balanceAfter.balanceUsd : balanceAfter.balanceCdf;
  await audit(
    user.id, "unapprove", "BranchGoodsDispatch",
    `${branchDispatchNumber(existing.seq)}: ${existing.branch.name} · ${money(existing.totalValue, cur)} restored to editable (reject then edit to change it) · Outstanding ${cur}: ${money(beforeInCurrency, cur)} → ${money(afterInCurrency, cur)}`,
  );
  revalidateBranchAccounts();
  return { ok: true };
}

export async function rejectBranchGoodsDispatch(id: string, reason?: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  if (existing.status !== "submitted") return { ok: false, error: "Only submitted dispatches can be rejected." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.branchGoodsDispatch.update({ where: { id }, data: { status: "rejected", rejectedById: user.id, rejectedAt: new Date(), rejectionReason: reason || "", version: { increment: 1 } } });
  await audit(user.id, "reject", "BranchGoodsDispatch", `${branchDispatchNumber(existing.seq)}: ${existing.branch.name} rejected${reason ? ` — ${reason}` : ""}`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function cancelBranchGoodsDispatch(id: string, reason?: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("edit");
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["draft", "submitted"], "cancel"); if (own) return own; }
  if (!["draft", "submitted"].includes(existing.status)) return { ok: false, error: "Only draft or submitted dispatches can be cancelled." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.branchGoodsDispatch.update({ where: { id }, data: { status: "cancelled", cancelledById: user.id, cancelledAt: new Date(), cancellationReason: reason || "", version: { increment: 1 } } });
  await audit(user.id, "cancel", "BranchGoodsDispatch", `${branchDispatchNumber(existing.seq)}: ${existing.branch.name} cancelled${reason ? ` — ${reason}` : ""}`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function deleteBranchGoodsDispatch(id: string, password: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.branchGoodsDispatch.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Dispatch not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["draft", "rejected", "cancelled"], "delete"); if (own) return own; }
  if (!["draft", "rejected", "cancelled"].includes(existing.status)) return { ok: false, error: "Only draft, rejected, or cancelled dispatches can be deleted." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // Never approved (guard above), so these rows never counted toward warehouse stock — deleted
  // explicitly anyway (mirrors deleteGoodsReceipt) rather than relying on onDelete: SetNull, which
  // would just leave them as orphaned dead rows instead of a clean removal.
  try {
    // Sequential inside ONE transaction: movements first, then the dispatch itself guarded by the
    // status that was checked above — an approval landing in between makes the guarded delete a
    // no-op and rolls the movement deletion back (2026-09-24 maintenance audit).
    await prisma.$transaction(async (tx) => {
      await tx.stockMovement.deleteMany({ where: { dispatchId: id } });
      const gone = await tx.branchGoodsDispatch.deleteMany({ where: { id, status: existing.status } });
      if (gone.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "delete", "BranchGoodsDispatch", `${branchDispatchNumber(existing.seq)}: ${existing.branch.name} deleted`);
  revalidateBranchAccounts();
  return { ok: true };
}

// ---- Branch Goods Settlement ----
// A branch settling what it owes with physical goods instead of cash (2026-09-14 — mirrors
// SupplierGoodsSettlement's own dual nature exactly): a REAL financial effect on Branch
// Outstanding (amountCdf/amountUsd/exchangeRate — see BranchGoodsSettlement.amountCdf's own
// schema comment for the exact fold, which reuses Branch Payment's corrected "always adds,
// reduces debt, regardless of sign" rule rather than inventing a second formula), with OPTIONAL
// itemized goods (`lines`) that move real inventory (Branch Stock -> Central Stock, the exact
// mirror-image transfer of Branch Goods Dispatch) only when present — same optional-goods
// pattern SupplierGoodsSettlement's own line items already use. Reuses Branch Goods Dispatch's
// identical draft/submitted/approved/rejected/cancelled lifecycle and StockMovement mechanics
// verbatim. Gated on "branches" permissions (not "suppliers"), same module as Branch Goods
// Dispatch.
export type BranchGoodsSettlementLineInput = { productId: string; productName: string; quantity: number; unitCost?: number };
export type BranchGoodsSettlementInput = {
  // `currency` (2026-09-27) is the currency the itemized goods' unit values are entered in (CDF|USD)
  // — honored, no longer a hard-coded label. With goods lines, amountCdf/amountUsd are the
  // ADDITIONAL settlement amounts on top of the goods' own value: the server computes the goods
  // value from the lines itself (lib/goodsSettlementTotals.ts) and stores the sum as the real
  // effect (BranchGoodsSettlement.goodsAccounted). With no lines they are the whole settlement, as
  // before.
  branchId: string; date: string; currency: string; notes: string;
  // The ACTUAL settlement effect applied to Branch Outstanding (2026-09-14) — mirrors
  // SupplierGoodsSettlementInput's own amountCdf/amountUsd/exchangeRate exactly; see
  // BranchGoodsSettlement.amountCdf's own schema comment.
  amountCdf: number; amountUsd: number; exchangeRate?: number;
  // Optional (2026-09-14) — itemizes the physical goods this settlement actually returns to
  // Central Stock; a settlement can be saved with no line items at all (a pure financial
  // settlement, no inventory movement), exactly like a plain Supplier Goods Settlement.
  lines: BranchGoodsSettlementLineInput[];
};

// The real historical cost that must land on BranchGoodsSettlementLine.unitCost — re-derived
// server-side from THIS branch's own live stock options rather than trusted from the client, same
// "server is the final authority for cost-critical fields" rule resolveDeclarerDispatchLineCosts
// already follows. Prefers the product's own most recent, non-voided Supplier Purchase price
// (lastPurchasePrice, 2026-09-20 — same "prefer the real purchase price" convention Branch Goods
// Dispatch's own auto-fill already uses), falling back to the branch's current Product.baseCost
// only for a product that has genuinely never been purchased from a supplier. This field is purely
// descriptive (see BranchGoodsSettlement's own schema comment — lines/unitCost/totalValue never
// determine the settlement's real financial effect, that's always amountCdf/amountUsd), so
// preferring a more accurate real-world figure here has zero effect on the branch's outstanding
// balance or any other calculation.
async function resolveBranchSettlementLineCosts(
  branchId: string, lines: { productId: string; productName: string; quantity: number; unitCost?: number }[],
  goodsCurrency: "CDF" | "USD", rate: number | null,
): Promise<{ ok: true; lines: { productId: string; productName: string; quantity: number; unitCost: number; lineTotal: number }[] } | { ok: false; error: string }> {
  const options = await getBranchStockOptions(branchId);
  const byProduct = new Map(options.map((o) => [o.productId, o]));
  const out: { productId: string; productName: string; quantity: number; unitCost: number; lineTotal: number }[] = [];
  for (const l of lines) {
    const opt = byProduct.get(l.productId);
    if (!opt) return { ok: false, error: `Product not found: ${l.productName.trim() || l.productId}.` };
    // User-editable override (2026-09-21 "make Unit Price editable") — a valid, non-negative client
    // value always wins, in the settlement's goods currency (the form's own unit-value field).
    let unitCost: number;
    if (l.unitCost != null && Number.isFinite(l.unitCost) && l.unitCost >= 0) unitCost = l.unitCost;
    else {
      // No value supplied: the same default the form shows (owner rule, 2026-10-08) — the CURRENT
      // Central Stock price of the product (centralUnitCost, getCentralStockPrices), expressed in
      // the goods currency at the settlement's own rate — or an explicit error when there is no
      // Central price or the conversion is impossible, never a purchase price, a base cost or a
      // silently wrong number.
      const defaultCost = opt.centralUnitCost ?? 0;
      const defaultCurrency = opt.centralCostCurrency === "USD" ? "USD" : "CDF";
      if (!(defaultCost > 0)) return { ok: false, error: `${opt.productName} has no Central Stock price yet — enter its unit value.` };
      const converted = unitCostInCurrency(defaultCost, defaultCurrency, goodsCurrency, rate);
      if (converted == null) return { ok: false, error: `No valid exchange rate to express ${opt.productName}'s value in ${goodsCurrency} — enter the rate or a unit value.` };
      unitCost = converted;
    }
    out.push({ productId: l.productId, productName: opt.productName, quantity: l.quantity, unitCost, lineTotal: calculateLineTotal(l.quantity, unitCost) });
  }
  return { ok: true, lines: out };
}

function describeBranchSettlementLines(lines: { productName: string; quantity: number }[]): string {
  return lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ");
}

// Builds this settlement's branch stock-out StockMovement rows — one per line, same shape
// branchDispatchStockMovementData produces, just the reverse direction: `branchId` here is the
// SOURCE BRANCH (quantity always negative — stock leaving back to Central), `fromName`/`toName`
// swapped accordingly. Created at settlement-creation time, alongside the settlement+lines
// themselves, but only counted toward branch stock once the parent settlement's own status is
// "approved" — see getBranchStockRowsForBranches' settlementsOut bucket (lib/distribution.ts).
function branchSettlementStockMovementData(
  settlementId: string, branchId: string, branchName: string, centralName: string, date: Date,
  lines: { productId: string; quantity: number }[],
) {
  return lines.map((l) => ({
    settlementId, branchId, productId: l.productId, type: "settlement",
    quantity: -l.quantity, fromName: branchName, toName: centralName, date,
  }));
}

async function validateBranchSettlementInput(input: BranchGoodsSettlementInput) {
  if (!input.branchId) return { error: "Branch is required." };
  if (!input.date) return { error: "Date is required." };
  if (input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  const amountCdf = Number.isFinite(input.amountCdf) ? input.amountCdf : 0;
  const amountUsd = Number.isFinite(input.amountUsd) ? input.amountUsd : 0;
  if (amountCdf < 0 || amountUsd < 0) return { error: "Amount settled can't be negative." };
  // The exchange rate must be valid whenever it is supplied; that one IS required (the settlement's
  // cross-currency effect always needs it, even with only one side nonzero) is decided AFTER the
  // goods value is known — see goodsSettlementError, which the form runs too.
  const rateError = validateOptionalExchangeRate(input.exchangeRate);
  if (rateError) return { error: rateError };
  const lines = (input.lines ?? []).filter((l) => l.productId && l.productName?.trim());
  for (const l of lines) {
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) return { error: "Return quantity must be greater than zero for every product." };
    if (l.unitCost !== undefined && (!Number.isFinite(l.unitCost) || l.unitCost < 0)) return { error: "Unit price can't be negative." };
  }
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { error: "Branch not found." };
  if (branch.type !== "branch") return { error: "Goods settlements can only be recorded against a regular branch, not Central Stock." };
  const central = await getCentralBranch();
  if (!central) return { error: "No Central Stock location is configured yet — ask an administrator to set one up." };
  // currency describes the itemized goods (see the type's own comment) — the real line items'
  // own currency when present; otherwise derived from whichever amount is actually being settled,
  // same fallback Supplier Goods Settlement's own validateGoodsSettlementInput uses. totalValue
  // is computed by the caller AFTER resolveBranchSettlementLineCosts (real per-line cost isn't
  // known yet here) — summed from real costed lines when present, else this same amount fallback.
  const currency = lines.length > 0 ? input.currency : (amountCdf > 0 ? "CDF" : "USD");
  return { date: parseBusinessDate(input.date), lines, amountCdf, amountUsd, currency, branch, central };
}

export async function getBranchStockOptionsAction(branchId: string) {
  const user = await requirePermission("branches", "view");
  // Same own-branch rule getBranchGoodsBalanceForForm applies — "branches:view" alone must not
  // let a branch-restricted user read another branch's stock by passing its id.
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), branchId)) return [];
  return getBranchStockOptions(branchId);
}

// Shared by create and update (2026-09-27): resolves the line costs, computes the goods value from
// them SERVER-SIDE and turns it (plus any additional settlement amount) into the stored effect.
// A goods return is a transfer back INTO Central Stock, so — unlike a dispatch or a sale — it is
// deliberately NOT gated by the branch's calculated stock (a branch whose recorded stock is 0 can
// still return what it physically holds); the checks that do apply are the ones below: real
// products, positive quantities, a valid value and rate. Nothing here fabricates branch stock: the
// return still posts its ordinary stock-out movement against the branch (which may read negative,
// exactly as Central Stock already may after a dispatch) and its stock-in against Central Stock.
async function buildBranchSettlementEffect(v: { lines: BranchGoodsSettlementLineInput[]; amountCdf: number; amountUsd: number; currency: string }, branchId: string, exchangeRate: number | undefined) {
  const goodsCurrency: "CDF" | "USD" = v.currency === "USD" ? "USD" : "CDF";
  const rate = exchangeRate && exchangeRate > 0 ? exchangeRate : null;
  const resolved = await resolveBranchSettlementLineCosts(branchId, v.lines, goodsCurrency, rate);
  if (!resolved.ok) return resolved;
  const lines = resolved.lines;
  const goodsValue = goodsReturnedValue(lines);
  const error = goodsSettlementError({ goodsValue, hasLines: lines.length > 0, additionalCdf: v.amountCdf, additionalUsd: v.amountUsd, rate });
  if (error) return { ok: false as const, error };
  const accounted = lines.length > 0;
  const effect = accounted ? settlementEffectAmounts(goodsValue, goodsCurrency, v.amountCdf, v.amountUsd) : { amountCdf: v.amountCdf, amountUsd: v.amountUsd };
  // totalValue: the goods' value when itemized, else the settlement amount (legacy fallback shape).
  const totalValue = accounted ? goodsValue : (effect.amountCdf > 0 ? effect.amountCdf : effect.amountUsd);
  return { ok: true as const, lines, goodsValue, goodsCurrency, accounted, amountCdf: effect.amountCdf, amountUsd: effect.amountUsd, totalValue };
}

// Two submissions are the same submission only when the header AND the returned products match.
function settlementLinesSignature(lines: { productId: string | null; quantity: number }[]): string {
  return lines.map((l) => `${l.productId ?? ""}:${l.quantity}`).sort().join("|");
}

export async function createBranchGoodsSettlement(input: BranchGoodsSettlementInput) {
  const user = await requirePermission("branches", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  // BRANCH MANAGER PRICE LOCK (2026-10-17): the manager's lines carry no unit value of their own —
  // the server default (Central Stock price, resolveBranchSettlementLineCosts) applies, never the client's —
  // and the settlement's rate is the COMPANY's current rate (audit fix: the client's rate is never an input
  // to a protected value or to the settlement's cross-currency effect for this role).
  if (user.roleRef?.key === BRANCH_MANAGER_ROLE_KEY) input = { ...input, exchangeRate: await companyRateForBranchManager(), lines: lockSettlementUnitValues(input.lines ?? [], []) };
  const v = await validateBranchSettlementInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, v.branch.id);
  if (branchError) return branchError;
  const e = await buildBranchSettlementEffect(v, input.branchId, input.exchangeRate);
  if (!e.ok) return { ok: false, error: e.error };
  const lines = e.lines;

  let s;
  try {
    // Two locks, same branch, fixed order (CREATE_DEDUP then BRANCH_STOCK — every caller of
    // withAdvisoryLocks must agree on one order, see that helper's own comment): a true concurrent
    // double-submit serializes here, so the duplicate check below cannot be raced past — one
    // settlement, one set of stock movements, one balance effect.
    s = await withAdvisoryLocks([[LOCK.CREATE_DEDUP, input.branchId], [LOCK.BRANCH_STOCK, input.branchId]], async (tx) => {
      const candidates = await tx.branchGoodsSettlement.findMany({
        where: { branchId: input.branchId, date: v.date, amountCdf: e.amountCdf, amountUsd: e.amountUsd, createdAt: { gte: recentSubmitWindow() } },
        select: { lines: { select: { productId: true, quantity: true } } },
      });
      const incoming = settlementLinesSignature(lines);
      if (candidates.some((c) => settlementLinesSignature(c.lines) === incoming)) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      const created = await tx.branchGoodsSettlement.create({
        data: {
          branchId: input.branchId, centralBranchId: v.central.id, date: v.date, currency: v.currency, totalValue: e.totalValue, notes: input.notes || "",
          amountCdf: e.amountCdf, amountUsd: e.amountUsd, exchangeRate: input.exchangeRate ?? null, goodsAccounted: e.accounted,
          createdById: user.id,
          lines: { create: lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })) },
        },
      });
      // Created now (draft), only counted toward branch/Central stock once approved — see
      // getBranchStockRowsForBranches/getWarehouseStockMaps' own gates (lib/distribution.ts). The
      // whole create is one transaction: a failure anywhere leaves no settlement and no movement.
      const movements = branchSettlementStockMovementData(created.id, v.branch.id, v.branch.name, v.central.name, v.date, lines);
      if (movements.length > 0) await tx.stockMovement.createMany({ data: movements });
      return created;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error("createBranchGoodsSettlement failed", err);
    return { ok: false, error: "The settlement could not be saved. Nothing was recorded — please try again." };
  }
  await audit(user.id, "create", "BranchGoodsSettlement", `${branchGoodsSettlementNumber(s.seq)}: ${v.branch.name} · ${describeBranchPaymentAmounts(e.amountCdf, e.amountUsd)} (draft)${lines.length ? ` · goods returned ${money(e.goodsValue, e.goodsCurrency)}: ${describeBranchSettlementLines(lines)}` : ""}`, undefined, v.branch.name);
  revalidateBranchAccounts();
  revalidatePath("/products");
  revalidatePath("/inventory");
  return { ok: true, id: s.id };
}

function branchGoodsSettlementSnapshot(row: { branchId: string; date: Date; currency: string; totalValue: number; notes: string; amountCdf: number; amountUsd: number; exchangeRate: number | null; lines: { productId: string | null; productName: string; quantity: number; unitCost: number; lineTotal: number }[] }) {
  return {
    branchId: row.branchId, date: fmtDateInput(row.date), currency: row.currency, totalValue: row.totalValue, notes: row.notes,
    amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate,
    lines: row.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })),
  };
}

export async function updateBranchGoodsSettlement(input: BranchGoodsSettlementInput & { id: string; version: number }) {
  const { user, ownOnly } = await requireBranchTxnEditor("edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "branchGoodsSettlement", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id: input.id }, include: { lines: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["draft", "rejected"], "edit"); if (own) return own; }
  if (!["draft", "rejected"].includes(existing.status)) return { ok: false, error: "Only draft or rejected settlements can be edited." };
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  // BRANCH MANAGER PRICE LOCK (2026-10-17): stored unit values stay, new lines take the server default.
  if (user.roleRef?.key === BRANCH_MANAGER_ROLE_KEY) input = { ...input, exchangeRate: await companyRateForBranchManager(), lines: lockSettlementUnitValues(input.lines ?? [], existing.currency === input.currency ? existing.lines : []) };
  const v = await validateBranchSettlementInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  const newBranchError = await checkBranchAccess(user.id, user.roleRef?.key, v.branch.id);
  if (newBranchError) return newBranchError;
  const e = await buildBranchSettlementEffect(v, input.branchId, input.exchangeRate);
  if (!e.ok) return { ok: false, error: e.error };
  const lines = e.lines;

  let s;
  try {
    // Same one-transaction shape as create: the settlement, its lines and its stock movements are
    // replaced together, so an edit can never leave a half-applied state or double-count stock.
    s = await withAdvisoryLock(LOCK.BRANCH_STOCK, input.branchId, async (tx) => {
      const claim = await tx.branchGoodsSettlement.updateMany({
        where: { id: input.id, version: input.version, status: { in: ["draft", "rejected"] } },
        data: {
          branchId: input.branchId, centralBranchId: v.central.id, date: v.date, currency: v.currency, totalValue: e.totalValue, notes: input.notes || "",
          amountCdf: e.amountCdf, amountUsd: e.amountUsd, exchangeRate: input.exchangeRate ?? null, goodsAccounted: e.accounted,
          status: "draft", rejectedById: null, rejectedAt: null, rejectionReason: "",
          version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await tx.branchGoodsSettlementLine.deleteMany({ where: { settlementId: input.id } });
      await tx.branchGoodsSettlementLine.createMany({ data: lines.map((l) => ({ settlementId: input.id, productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })) });
      // Full replace, mirroring updateBranchGoodsDispatch's exact pattern — delete every
      // StockMovement row this settlement previously created, then recreate from the new line
      // set, so an edit can never double-count.
      await tx.stockMovement.deleteMany({ where: { settlementId: input.id } });
      const movements = branchSettlementStockMovementData(input.id, v.branch.id, v.branch.name, v.central.name, v.date, lines);
      if (movements.length > 0) await tx.stockMovement.createMany({ data: movements });
      return tx.branchGoodsSettlement.findUniqueOrThrow({ where: { id: input.id }, include: { lines: true } });
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error("updateBranchGoodsSettlement failed", err);
    return { ok: false, error: "The settlement could not be saved. Nothing was changed — please try again." };
  }
  await auditChange(
    user.id, "update", "BranchGoodsSettlement",
    `${branchGoodsSettlementNumber(s.seq)}: ${v.branch.name} · ${describeBranchPaymentAmounts(e.amountCdf, e.amountUsd)}${lines.length ? ` · goods returned ${money(e.goodsValue, e.goodsCurrency)}: ${describeBranchSettlementLines(lines)}` : ""}`,
    branchGoodsSettlementSnapshot(existing), branchGoodsSettlementSnapshot(s),
  );
  revalidateBranchAccounts();
  revalidatePath("/products");
  return { ok: true, id: s.id };
}

export async function submitBranchGoodsSettlement(id: string) {
  const user = await requirePermission("branches", "edit");
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (existing.status !== "draft") return { ok: false, error: "Only draft settlements can be submitted." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.branchGoodsSettlement.update({ where: { id }, data: { status: "submitted", submittedAt: new Date() } });
  await audit(user.id, "submit", "BranchGoodsSettlement", `${branchGoodsSettlementNumber(existing.seq)}: ${existing.branch.name} submitted for approval`);
  revalidateBranchAccounts();
  return { ok: true };
}

// The real inventory commitment point — a submitted settlement has zero stock effect until this
// runs (§10/§11 of the 2026-09-13 spec). Unlike approveBranchGoodsDispatch (which deliberately
// never checks Central Stock availability — a regular dispatch is allowed to send more than
// Central Stock holds), a Goods Settlement is a RETURN and must never exceed what the branch
// actually has: re-validates against THIS transaction's own live read of Branch Stock, inside the
// SAME advisory-locked transaction as the status flip, so a draft that was valid when created but
// went stale (another settlement/adjustment consumed the stock in the meantime) is caught here —
// and so two settlements for the same branch approved at nearly the same instant can't both
// succeed (see LOCK.BRANCH_STOCK's own comment; exact mirror of approveDeclarerDispatch's
// identical reasoning).
export async function approveBranchGoodsSettlement(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id }, include: { branch: true, lines: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
  try {
    await withAdvisoryLock(LOCK.BRANCH_STOCK, existing.branchId, async (tx) => {
      const current = await tx.branchGoodsSettlement.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Settlement not found.");
      if (current.status !== "submitted") throw new RejectedError("Only submitted settlements can be approved.");
      // No stock check (2026-09-27): a goods return is a transfer back into Central Stock and is not
      // limited by the branch's calculated stock. The lock is kept so the before-balance read and the
      // approval claim below stay serialized against every other approval for this branch.
      balanceBefore = await getBranchGoodsBalanceOnly(existing.branchId, tx);
      const claim = await tx.branchGoodsSettlement.updateMany({ where: { id, status: "submitted" }, data: { status: "approved", approvedById: user.id, approvedAt: new Date() } });
      if (claim.count === 0) throw new RejectedError("This settlement was already processed by someone else.");
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  const balanceAfter = await getBranchGoodsBalanceOnly(existing.branchId);
  await audit(
    user.id, "approve", "BranchGoodsSettlement",
    `${branchGoodsSettlementNumber(existing.seq)}: ${existing.branch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)}${existing.lines.length ? ` · → Central Stock: ${describeBranchSettlementLines(existing.lines)}` : ""} · Outstanding CDF: ${money(balanceBefore.balanceCdf, "CDF")} → ${money(balanceAfter.balanceCdf, "CDF")}`,
  );
  revalidateBranchAccounts();
  revalidatePath("/products");
  return { ok: true };
}

// Reverses approveBranchGoodsSettlement — exactly restores the pre-approval state, since Branch/
// Central Stock are both computed live from this settlement's own (still-intact) StockMovement
// rows/lines, gated purely by `status` in getBranchStockRowsForBranches/getWarehouseStockMaps. No
// stock check needed here (unapproving always INCREASES branch-available stock back, never
// decreases it, so it can never itself create a deficit). Gated by "branches:edit" (not
// "branches:approve"), same asymmetry as unapproveBranchGoodsDispatch/unapproveDeclarerDispatch.
export async function unapproveBranchGoodsSettlement(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (existing.status !== "approved") return { ok: false, error: "Only approved settlements can be unapproved." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.branchGoodsSettlement.update({ where: { id }, data: { status: "submitted", approvedById: null, approvedAt: null } });
  await audit(user.id, "unapprove", "BranchGoodsSettlement", `${branchGoodsSettlementNumber(existing.seq)}: ${existing.branch.name} unapproved — reject then edit to change it`);
  revalidateBranchAccounts();
  revalidatePath("/products");
  return { ok: true };
}

export async function rejectBranchGoodsSettlement(id: string, reason?: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  if (existing.status !== "submitted") return { ok: false, error: "Only submitted settlements can be rejected." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.branchGoodsSettlement.update({ where: { id }, data: { status: "rejected", rejectedById: user.id, rejectedAt: new Date(), rejectionReason: reason || "" } });
  await audit(user.id, "reject", "BranchGoodsSettlement", `${branchGoodsSettlementNumber(existing.seq)}: ${existing.branch.name} rejected${reason ? ` — ${reason}` : ""}`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function cancelBranchGoodsSettlement(id: string, reason?: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("edit");
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["draft", "submitted"], "cancel"); if (own) return own; }
  if (!["draft", "submitted"].includes(existing.status)) return { ok: false, error: "Only draft or submitted settlements can be cancelled." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  await prisma.branchGoodsSettlement.update({ where: { id }, data: { status: "cancelled", cancelledById: user.id, cancelledAt: new Date(), cancellationReason: reason || "" } });
  await audit(user.id, "cancel", "BranchGoodsSettlement", `${branchGoodsSettlementNumber(existing.seq)}: ${existing.branch.name} cancelled${reason ? ` — ${reason}` : ""}`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function deleteBranchGoodsSettlement(id: string, password: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.branchGoodsSettlement.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Settlement not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["draft", "rejected", "cancelled"], "delete"); if (own) return own; }
  if (!["draft", "rejected", "cancelled"].includes(existing.status)) return { ok: false, error: "Only draft, rejected, or cancelled settlements can be deleted." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  // Never approved (guard above), so these rows never counted toward branch/Central stock —
  // deleted explicitly anyway (mirrors deleteBranchGoodsDispatch) rather than relying on
  // onDelete: SetNull, which would just leave them as orphaned dead rows instead of a clean removal.
  try {
    await prisma.$transaction(async (tx) => {
      await tx.stockMovement.deleteMany({ where: { settlementId: id } });
      const gone = await tx.branchGoodsSettlement.deleteMany({ where: { id, status: existing.status } });
      if (gone.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "delete", "BranchGoodsSettlement", `${branchGoodsSettlementNumber(existing.seq)}: ${existing.branch.name} deleted`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function getBranchGoodsSettlementsPage(offset: number, filters: BranchGoodsSettlementExportFilters = {}) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const settlements = await prisma.branchGoodsSettlement.findMany({
    where: branchGoodsSettlementsWhere(filters, access),
    orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, centralBranch: true, lines: true },
    skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1,
  });
  const hasMore = settlements.length > SUPPLIER_LIST_PAGE_SIZE;
  const items = settlements.slice(0, SUPPLIER_LIST_PAGE_SIZE).map((s) => ({
    id: s.id, version: s.version, seq: s.seq, branchId: s.branchId, branchName: s.branch.name,
    centralBranchId: s.centralBranchId, centralBranchName: s.centralBranch ? warehouseDisplayName(s.centralBranch.name, s.centralBranch.type) : null,
    date: fmtDateInput(s.date), currency: s.currency, totalValue: s.totalValue, notes: s.notes, status: s.status,
    amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, lineTotal: l.lineTotal })),
  }));
  return { items, hasMore };
}


// The full-filtered-dataset counterpart to getBranchGoodsSettlementsPage above — used by
// BranchGoodsSettlementsTable for BOTH its totals row and its Export toolbar, never for the
// on-screen paginated list itself. Filter semantics mirror the table's own client-side filter
// exactly, same convention as getBranchGoodsDispatchesExportData.
export async function getBranchGoodsSettlementsExportData(filters: BranchGoodsSettlementExportFilters = {}): Promise<{
  totalQuantity: number; totalCdf: number; totalUsd: number;
  rows: { seq: number; date: Date; branchName: string; totalValue: number; currency: string; amountCdf: number; amountUsd: number; exchangeRate: number | null; lineCount: number; goodsSummary: string; status: string; notes: string }[];
}> {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const where = branchGoodsSettlementsWhere(filters, access);
  const settlements = await prisma.branchGoodsSettlement.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], include: { branch: true, lines: true }, take: SUPPLIER_LIST_EXPORT_CAP });
  let totalQuantity = 0, totalCdf = 0, totalUsd = 0;
  const rows = settlements.map((s) => {
    const qty = s.lines.reduce((a, l) => a + l.quantity, 0);
    totalQuantity += qty;
    totalCdf += s.amountCdf;
    totalUsd += s.amountUsd;
    const goodsSummary = s.lines.length > 0 ? s.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ") : "—";
    return { seq: s.seq, date: s.date, branchName: s.branch.name, totalValue: s.totalValue, currency: s.currency, amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate, lineCount: s.lines.length, goodsSummary, status: s.status, notes: s.notes };
  });
  return { totalQuantity, totalCdf, totalUsd, rows };
}

// Powers the Branch Goods Settlement form's live "Current Outstanding Balance" display — the
// exact same canonical balance function every other Branch Accounts screen reads
// (getBranchGoodsBalanceOnly), never a separate calculation. Reused verbatim from Branch Payment's
// own equivalent action (getBranchGoodsBalanceForForm) rather than a second copy.
export async function getBranchGoodsBalanceForSettlementForm(branchId: string) {
  return getBranchGoodsBalanceForForm(branchId);
}

// Powers Branch Goods Settlement Detail's "Outstanding Before" / "New Outstanding Balance" (same
// day-only "before = every other approved transaction on-or-before this date" definition
// getBranchPaymentBalanceContext already uses) — folded via the exact same foldBranchGoodsBalance,
// then applies THIS settlement's own amountCdf/amountUsd the exact same way
// foldBranchGoodsBalance's own settledCdf/settledUsd term does (always adds, reduces debt — see
// that function's own comment), never a second formula.
export async function getBranchGoodsSettlementBalanceContext(settlementId: string): Promise<{ beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number } | null> {
  const user = await requirePermission("branches", "view");
  const settlement = await prisma.branchGoodsSettlement.findUnique({ where: { id: settlementId } });
  if (!settlement) return null;
  if (!canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), settlement.branchId)) return null;
  const branch = await prisma.branch.findUnique({
    where: { id: settlement.branchId },
    include: {
      goodsDispatches: { where: { status: "approved", date: { lte: settlement.date } }, select: { totalValue: true, currency: true, date: true, exchangeRate: true } },
      payments: { where: { status: "approved", date: { lte: settlement.date } }, select: { amountCdf: true, amountUsd: true, date: true, settlementDirection: true, flowDirection: true, exchangeRate: true } },
      branchGoodsSettlements: { where: { status: "approved", date: { lte: settlement.date }, id: { not: settlementId } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true, totalValue: true, currency: true } },
      cashGiven: { where: { status: "approved", date: { lte: settlement.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      transfersOut: { where: { status: "approved", date: { lte: settlement.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      transfersIn: { where: { status: "approved", date: { lte: settlement.date } }, select: { amountCdf: true, amountUsd: true, date: true, exchangeRate: true } },
      companyExpenses: { where: { ...BRANCH_EXPENSE_FOLD_WHERE, date: { lte: settlement.date } }, select: { amount: true, currency: true, date: true, exchangeRate: true } },
      goodsOpeningBalance: true,
    },
  });
  if (!branch) return null;
  const attributed = await loadBranchAttributedPayments([settlement.branchId], prisma, settlement.date);
  const before = foldBranchGoodsBalance(branch.goodsDispatches, [...branch.payments, ...attributed], openingAmountsAsOf(branch.goodsOpeningBalance, await businessDayEndNow()), branch.branchGoodsSettlements, branch.cashGiven, branch.transfersOut, branch.transfersIn, branch.companyExpenses);
  const effect = computeBranchGoodsSettlementEffect(before.balanceCdf, before.balanceUsd, settlement.amountCdf, settlement.amountUsd, settlement.exchangeRate);
  return { beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, afterCdf: effect.afterCdf, afterUsd: effect.afterUsd };
}

// ---- Branch Payment ----

export type BranchPaymentInput = {
  branchId: string; date: string; amountCdf: number; amountUsd: number; method: string; referenceNumber: string; notes: string;
  // Every payment now uses the "both" settlement direction (2026-09-06 — see
  // applyCurrencySettlementDirection's own comment): amountCdf/amountUsd are both real portions
  // of the SAME payment, each also converting into the other currency via exchangeRate (always
  // required, never optional). The form no longer offers any per-direction choice; createBranchPayment/
  // updateBranchPayment always write settlementDirection: "both". The legacy "none"/"usd_to_cdf"/
  // "cdf_to_usd" values remain only on historical rows, never written by new code.
  exchangeRate?: number | null;
  // Optional bank / transaction charges paid ON TOP of the payment (2026-10-30), in one of the payment's currencies.
  charges?: number; chargesCurrency?: string;
};

function describeBranchPaymentAmounts(amountCdf: number, amountUsd: number): string {
  const parts: string[] = [];
  if (amountCdf > 0) parts.push(`${fmt(amountCdf)} CDF`);
  if (amountUsd > 0) parts.push(`$${fmt(amountUsd)}`);
  return parts.join(" + ") || "0";
}

export async function createBranchPayment(input: BranchPaymentInput) {
  const user = await requirePermission("branches", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  // Every new payment uses the "both" settlement direction (2026-09-06) — see
  // applyCurrencySettlementDirection's own comment for the shared math this feeds.
  const settlementDirection = "both";
  if (!input.branchId) return { ok: false, error: "Branch is required." };
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
  if (branchError) return branchError;
  let p, linkNote: string | null;
  try {
    ({ p, linkNote } = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId, async (tx) => {
      const dup = await tx.branchPayment.findFirst({
        where: { branchId: input.branchId, date: parseBusinessDate(input.date), amountCdf, amountUsd, createdAt: { gte: recentSubmitWindow() } },
      });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      // A branch payment is an independent transaction — the current outstanding balance
      // (positive = the branch owes Faraj, the ordinary state; negative = the branch overpaid/is in
      // credit — lib/accountSigns.ts) is informational only and never limits how much can be paid,
      // so a payment can freely push it from positive through zero into negative. No overpay guard here or in
      // updateBranchPayment/approveBranchPayment — see foldBranchGoodsBalance, which has no
      // floor either.
      const date = parseBusinessDate(input.date);
      // flowDirection is a constant (2026-09-21 — a payment always reduces what the branch owes,
      // regardless of the balance's sign; see deriveBranchPaymentFlowDirection's own
      // comment) — never client-supplied (the earlier "Branch paying us" / "We're paying branch
      // back" radio, removed 2026-09-14). Still computed via the shared function rather than the
      // literal string, so this and updateBranchPayment can never drift from
      // lib/currencySettlementMath.ts's own rule.
      const flowDirection = deriveBranchPaymentFlowDirection();
      // Same advisory lock (LOCK.CREATE_DEDUP, this branch) already serializes every concurrent
      // createBranchPayment for this branch, so the find-or-create below can never race against
      // itself the way a bare check-then-act normally would — see resolveBranchPaymentLink's own
      // comment for the full unify-with-Daily-Reports design.
      const link = await resolveBranchPaymentLink(tx, input.branchId, date);
      let dailyReportId = link.dailyReportId;
      const rollingIntoExisting = dailyReportId !== null;
      if (dailyReportId === null && link.note === null) {
        const report = await tx.dailyReport.create({
          data: { branchId: input.branchId, date, cashCdf: amountCdf, cashUsd: amountUsd, status: "pending", source: BRANCH_PAYMENT_SOURCE, createdById: user.id, ...(amountCdf > 0 ? { exchangeRate: await captureRevenueRate(tx, input.exchangeRate) } : {}) },
        });
        dailyReportId = report.id;
      }
      const payment = await tx.branchPayment.create({
        data: {
          branchId: input.branchId, date, amountCdf, amountUsd,
          settlementDirection, flowDirection, exchangeRate,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", createdById: user.id,
          dailyReportId, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency,
        },
      });
      // Only needed when rolling into an ALREADY-existing payment-sourced report (a second/third
      // same-day payment) — a brand-new report was already created above with this payment's own
      // amount as its starting total, nothing to recompute yet.
      if (rollingIntoExisting && dailyReportId) await recomputeLinkedDailyReportTotals(tx, dailyReportId);
      return { p: payment, linkNote: link.note };
    }));
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }
  // flowDirection is now a constant for every new payment ("us_to_branch" — see
  // deriveBranchPaymentFlowDirection's own comment) so it no longer carries per-payment
  // information worth annotating in the audit message.
  await audit(user.id, "create", "BranchPayment", `${branchPaymentNumber(p.seq)}: ${branch.name} · ${describeBranchPaymentAmounts(amountCdf, amountUsd)}`);
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  return { ok: true, id: p.id, note: linkNote };
}

// ---- Give Cash (2026-09-21) — Faraj handing cash TO a branch ----
//
// The exact opposite of createBranchPayment: the branch's outstanding INCREASES and Available Cash
// DECREASES (see BranchCashGiven's own schema comment for why it is its own record, never a
// BranchPayment row). Same input shape, the same amount/rate validation, the same branch-access
// check, the same advisory-lock duplicate guard and the same "branches" permission tier as a Branch
// Payment — but it never touches Daily Reports, and its audit entry never says "Branch Payment".
// APPROVAL LIFECYCLE (2026-11-02): a new Give Cash record is saved PENDING (no branch-balance, Available Cash or Cash Flow effect; editable and deletable) and
// counts only once APPROVED + locked by approveBranchCashGiven — the same lifecycle as a Branch Payment. Every record saved before this lifecycle was already
// effective and migrated as approved + locked, so no existing balance or cash figure moves. Its charges expense is booked at approval and reversed with it.
function branchCashGivenSnapshot(row: { branchId: string; date: Date; amountCdf: number; amountUsd: number; exchangeRate: number | null; method: string; referenceNumber: string; notes: string; charges: number; chargesCurrency: string }) {
  return {
    branchId: row.branchId, date: fmtDateInput(row.date), amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate,
    method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, charges: row.charges, chargesCurrency: row.chargesCurrency,
  };
}

export async function createBranchCashGiven(input: BranchPaymentInput) {
  const user = await requirePermission("branches", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.branchId) return { ok: false, error: "Branch is required." };
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
  if (branchError) return branchError;
  const date = parseBusinessDate(input.date);
  let g;
  try {
    g = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId, async (tx) => {
      const dup = await tx.branchCashGiven.findFirst({ where: { branchId: input.branchId, date, amountCdf, amountUsd, createdAt: { gte: recentSubmitWindow() } } });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.branchCashGiven.create({
        data: {
          branchId: input.branchId, date, amountCdf, amountUsd, exchangeRate,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", createdById: user.id,
          charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency,
          status: "pending", locked: false, // the column defaults are the HISTORICAL state (approved); a new record always starts pending
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "BranchCashGiven", `Give Cash ${branchCashGivenNumber(g.seq)}: ${branch.name} · ${describeBranchPaymentAmounts(amountCdf, amountUsd)} · ${fmtDate(g.date)}${g.referenceNumber ? ` · ref ${g.referenceNumber}` : ""} · pending approval`);
  revalidateBranchAccounts();
  return { ok: true, id: g.id };
}

export type BranchCashGivenUpdateInput = BranchPaymentInput & { id: string; version: number };

// Edit a Give Cash record WHILE IT IS STILL PENDING. branches:edit, access to the current and the new branch, the same validation as a new record, and a
// compare-and-set on version + pending + unlocked inside the create/dedup lock — an approval that landed first makes this fail with the stale-version message.
export async function updateBranchCashGiven(input: BranchCashGivenUpdateInput) {
  const { user, ownOnly } = await requireBranchTxnEditor("edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "branchCashGiven", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.branchId) return { ok: false, error: "Branch is required." };
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const existing = await prisma.branchCashGiven.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Give Cash record not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["pending"], "edit"); if (own) return own; }
  if (existing.locked || existing.status !== "pending") return { ok: false, error: "This Give Cash record is approved and locked. Unapprove it first to make changes." };
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  for (const id of new Set([existing.branchId, input.branchId])) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, id);
    if (branchError) return branchError;
  }
  const date = parseBusinessDate(input.date);
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId, async (tx) => {
      const claim = await tx.branchCashGiven.updateMany({
        where: { id: input.id, version: input.version, status: "pending", locked: false },
        data: {
          branchId: input.branchId, date, amountCdf, amountUsd, exchangeRate, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "",
          charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  const g = await prisma.branchCashGiven.findUniqueOrThrow({ where: { id: input.id } });
  await auditChange(user.id, "update", "BranchCashGiven", `Give Cash ${branchCashGivenNumber(g.seq)}: ${branch.name} · ${describeBranchPaymentAmounts(amountCdf, amountUsd)} · ${fmtDate(g.date)}`, branchCashGivenSnapshot(existing), branchCashGivenSnapshot(g));
  revalidateBranchAccounts();
  return { ok: true, id: g.id };
}

// Approval is the ONLY moment a Give Cash record moves the branch balance, Available Cash and Cash Flow — once: the pending → approved claim is a
// compare-and-set inside the branch's goods-balance lock. The linked charges expense (if any) is booked in the same transaction.
export async function approveBranchCashGiven(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchCashGiven.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Give Cash record not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let before = { balanceCdf: 0, balanceUsd: 0 };
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
      const current = await tx.branchCashGiven.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Give Cash record not found.");
      if (current.status === "approved") throw new RejectedError("This Give Cash record was already approved.");
      before = await getBranchGoodsBalanceOnly(current.branchId, tx);
      // version in the claim: an edit that committed between the read above and this claim (different lock) makes the approval fail instead of approving figures the approver never saw.
      const claim = await tx.branchCashGiven.updateMany({ where: { id, status: "pending", version: current.version }, data: { status: "approved", locked: true, approvedById: user.id, approvedAt: new Date(), version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("This Give Cash record was changed or approved by someone else — refresh and try again.");
      chargeSync = await syncPaymentChargeExpense(tx, {
        sourceType: "branchCashGiven", sourceId: id, charges: current.charges, currency: current.chargesCurrency as ChargeCurrency,
        date: current.date, ...chargeFundingFor("branchCashGiven", current), method: current.method, reference: current.referenceNumber || branchCashGivenNumber(current.seq),
        label: `Give Cash ${branchCashGivenNumber(current.seq)} · ${existing.branch.name}`, userId: user.id,
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  const after = await getBranchGoodsBalanceOnly(existing.branchId);
  await auditChargeSync(user.id, chargeSync, `${existing.branch.name} · ${branchCashGivenNumber(existing.seq)} · ${money(existing.charges, existing.chargesCurrency as "CDF" | "USD")}`);
  await audit(user.id, "approve", "BranchCashGiven", `Give Cash ${branchCashGivenNumber(existing.seq)}: ${existing.branch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)} · balance ${money(before.balanceCdf, "CDF")} / ${money(before.balanceUsd, "USD")} → ${money(after.balanceCdf, "CDF")} / ${money(after.balanceUsd, "USD")}`);
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/finance");
  return { ok: true };
}

// Back to pending + editable; the effect (balance, cash, charges expense) is reversed in the same transaction. branches:edit, like unapproving a Branch Payment.
export async function unapproveBranchCashGiven(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchCashGiven.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Give Cash record not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
      const claim = await tx.branchCashGiven.updateMany({ where: { id, status: "approved" }, data: { status: "pending", locked: false, approvedById: null, approvedAt: null, version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("Only an approved Give Cash record can be unapproved.");
      chargeSync = await cancelPaymentChargeExpense(tx, "branchCashGiven", id, user.id); // the charges stop counting with the record
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await auditChargeSync(user.id, chargeSync, `${existing.branch.name} · ${branchCashGivenNumber(existing.seq)}`);
  await audit(user.id, "unapprove", "BranchCashGiven", `Give Cash ${branchCashGivenNumber(existing.seq)}: ${existing.branch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)}`);
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/finance");
  return { ok: true };
}

// Pending only — an approved record must be unapproved first (same asymmetry as Branch Payment). Password-protected like every delete of a financial record.
export async function deleteBranchCashGiven(id: string, password: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const g = await prisma.branchCashGiven.findUnique({ where: { id }, include: { branch: true } });
  if (!g) return { ok: false, error: "Give Cash record not found." };
  { const own = ownPendingError(ownOnly, user.id, g, ["pending"], "delete"); if (own) return own; }
  if (g.locked || g.status === "approved") return { ok: false, error: "This Give Cash record is approved and locked. Unapprove it first to delete." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, g.branchId);
  if (branchError) return branchError;
  // Deleting the record also cancels any charges expense linked to it (none exist while pending; kept for safety) in the same transaction.
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    chargeSync = await prisma.$transaction(async (tx) => {
      const gone = await tx.branchCashGiven.deleteMany({ where: { id, locked: false, status: { not: "approved" } } });
      if (gone.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      const sync = await cancelPaymentChargeExpense(tx, "branchCashGiven", id, user.id);
      await removeCancelledChargeExpense(tx, "branchCashGiven", id);
      return sync;
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await auditChargeSync(user.id, chargeSync, `${g.branch.name} · ${branchCashGivenNumber(g.seq)}`);
  await audit(user.id, "delete", "BranchCashGiven", `Give Cash ${branchCashGivenNumber(g.seq)}: ${g.branch.name} · ${describeBranchPaymentAmounts(g.amountCdf, g.amountUsd)} · ${fmtDate(g.date)}`);
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/finance");
  return { ok: true };
}

export type BranchPaymentUpdateInput = BranchPaymentInput & { id: string; version: number };

function branchPaymentSnapshot(row: { branchId: string; date: Date; amountCdf: number; amountUsd: number; settlementDirection: string; flowDirection: string; exchangeRate: number | null; method: string; referenceNumber: string; notes: string }) {
  return {
    branchId: row.branchId, date: fmtDateInput(row.date), amountCdf: row.amountCdf, amountUsd: row.amountUsd,
    settlementDirection: row.settlementDirection, flowDirection: row.flowDirection, exchangeRate: row.exchangeRate,
    method: row.method, referenceNumber: row.referenceNumber, notes: row.notes,
  };
}

export async function updateBranchPayment(input: BranchPaymentUpdateInput) {
  const { user, ownOnly } = await requireBranchTxnEditor("edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "branchPayment", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  // An edit keeps the row's own settlement and flow direction (2026-11-30): how a saved collection moves the branch balance is a stored fact, never re-derived.
  if (!input.branchId) return { ok: false, error: "Branch is required." };
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId } });
  if (!branch) return { ok: false, error: "Branch not found." };
  const existing = await prisma.branchPayment.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Payment not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["pending"], "edit"); if (own) return own; }
  if (existing.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to make changes." };
  const existingBranchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (existingBranchError) return existingBranchError;
  const newBranchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
  if (newBranchError) return newBranchError;

  const newDate = parseBusinessDate(input.date);
  // A payment can only be edited while pending/unlocked (guarded above) — and syncApprovalToLinkedPayments
  // always approves every linked payment in lockstep with its report, so an unlocked payment's
  // linked report (if any) is guaranteed unlocked too; recomputing/relinking below never touches
  // an approved, finalized record.
  const branchOrDateChanged = existing.branchId !== input.branchId || existing.date.getTime() !== newDate.getTime();

  let linkNote: string | null = null;
  try {
    linkNote = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId, async (tx) => {
      let dailyReportId = existing.dailyReportId;
      let note: string | null = null;
      if (branchOrDateChanged) {
        const oldReportId = existing.dailyReportId;
        // Resolve the link for the NEW branch/date the same way createBranchPayment does, BEFORE
        // touching the old link — so this payment is never left unlinked from both reports if
        // something below throws.
        const link = await resolveBranchPaymentLink(tx, input.branchId, newDate);
        dailyReportId = link.dailyReportId;
        note = link.note;
        if (dailyReportId === null && link.note === null) {
          const report = await tx.dailyReport.create({
            data: { branchId: input.branchId, date: newDate, cashCdf: amountCdf, cashUsd: amountUsd, status: "pending", source: BRANCH_PAYMENT_SOURCE, createdById: user.id, ...(amountCdf > 0 ? { exchangeRate: await captureRevenueRate(tx, input.exchangeRate) } : {}) },
          });
          dailyReportId = report.id;
        }
        const claim = await tx.branchPayment.updateMany({
          where: { id: input.id, version: input.version, locked: false },
          data: { branchId: input.branchId, date: newDate, amountCdf, amountUsd, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, exchangeRate, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", version: { increment: 1 }, dailyReportId },
        });
        if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
        if (oldReportId && oldReportId !== dailyReportId) await recomputeLinkedDailyReportTotals(tx, oldReportId);
        if (dailyReportId && link.dailyReportId) await recomputeLinkedDailyReportTotals(tx, dailyReportId); // rolled into an already-existing report
      } else {
        const claim = await tx.branchPayment.updateMany({
          where: { id: input.id, version: input.version, locked: false },
          data: { amountCdf, amountUsd, charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, exchangeRate, method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", version: { increment: 1 } },
        });
        if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
        if (dailyReportId) await recomputeLinkedDailyReportTotals(tx, dailyReportId);
      }
      return note;
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    throw err;
  }

  const p = await prisma.branchPayment.findUniqueOrThrow({ where: { id: input.id }, include: { branch: true } });
  await auditChange(
    user.id, "update", "BranchPayment", `${branchPaymentNumber(p.seq)}: ${p.branch.name} · ${describeBranchPaymentAmounts(p.amountCdf, p.amountUsd)}`,
    branchPaymentSnapshot(existing), branchPaymentSnapshot(p),
  );
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  return { ok: true, id: p.id, note: linkNote };
}

export async function deleteBranchPayment(id: string, password: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const p = await prisma.branchPayment.findUnique({ where: { id }, include: { branch: true } });
  if (!p) return { ok: false, error: "Payment not found." };
  { const own = ownPendingError(ownOnly, user.id, p, ["pending"], "delete"); if (own) return own; }
  if (p.locked) return { ok: false, error: "This payment is approved and locked. Unapprove it first to delete." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, p.branchId);
  if (branchError) return branchError;
  // Never deletes the linked Daily Report's OTHER contributions — recomputeLinkedDailyReportTotals
  // re-sums whatever payments remain linked after this one is gone, and only removes the report
  // itself if it was entirely payment-sourced and now has none left (see its own comment).
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, p.branchId, async (tx) => {
      const gone = await tx.branchPayment.deleteMany({ where: { id, locked: false } });
      if (gone.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
      await removeCancelledChargeExpense(tx, "branchPayment", id);
      if (p.dailyReportId) await recomputeLinkedDailyReportTotals(tx, p.dailyReportId);
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "delete", "BranchPayment", `${p.branch.name} · ${describeBranchPaymentAmounts(p.amountCdf, p.amountUsd)}`);
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  return { ok: true };
}

// Approving a payment is what actually reduces the branch's Outstanding Balance — recording one
// only puts it in the pending queue. Mirrors approveSupplierPayment's status+locked+approvedAt
// pattern exactly.
export async function approveBranchPayment(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchPayment.findUnique({ where: { id }, include: { branch: true } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;

  let balanceBefore = { balanceCdf: 0, balanceUsd: 0 };
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
      const current = await tx.branchPayment.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Payment not found.");
      if (current.status === "approved") throw new RejectedError("This payment was already approved.");

      balanceBefore = await getBranchGoodsBalanceOnly(current.branchId, tx);

      const claim = await tx.branchPayment.updateMany({ where: { id, status: "pending" }, data: { status: "approved", locked: true, approvedById: user.id, approvedAt: new Date() } });
      if (claim.count === 0) throw new RejectedError("This payment was already approved by someone else.");
      // Single approval status, not two independent ones — only promotes the linked report once
      // EVERY payment linked to it is approved (see this function's own comment for why a
      // multi-payment report isn't finalized on the first payment approved alone).
      if (current.dailyReportId) await syncApprovalToLinkedReport(tx, current.dailyReportId, true, user.id);
      // Payment CHARGES (2026-10-30): ONE linked expense in this same transaction (the cash outflow), exactly once — lib/paymentCharges.ts. The principal
      // payment and the branch's balance are exactly as before.
      chargeSync = await syncCashCollectionCharge(tx, current, existing.branch.name, user.id); // the sending branch pays it
    });
  } catch (err) {
    if (err instanceof RejectedError || err instanceof LineTransportError) return { ok: false, error: err.message };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  const balanceAfter = await getBranchGoodsBalanceOnly(existing.branchId);
  await auditChargeSync(user.id, chargeSync, `${existing.branch.name} · ${branchPaymentNumber(existing.seq)} · ${money(existing.charges, existing.chargesCurrency as "CDF" | "USD")}`);
  await audit(
    user.id, "approve", "BranchPayment",
    `${branchPaymentNumber(existing.seq)}: ${existing.branch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)} · Outstanding CDF: ${money(balanceBefore.balanceCdf, "CDF")} → ${money(balanceAfter.balanceCdf, "CDF")}`,
  );
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  revalidatePath("/monthly-branch-profit");
  // /branches (getBranchMetrics/getBranchComparison) folds an orphaned approved Branch Payment
  // directly into its own "Today's Collections"/comparison figures — approving one changes what
  // that page shows just as much as approving a Daily Report does (which already revalidates
  // this path via approveReport), so this needs the same coverage.
  revalidatePath("/branches");
  return { ok: true };
}

// SENSITIVE-ACTION SEPARATION (2026-11-05): ordinary editing keeps the *:edit permission, but REVERSING an approval (unapprove*), changing a branch's opening goods balance
// (setBranchGoodsOpeningBalance) and voiding a Declarer Dispatch (deleteDeclarerDispatch → inventory:delete) now need the matching *:approve / *:delete permission — enforced here on the
// server (the UI hides the same controls). Admin-tier roles hold every permission and are unchanged.
export async function unapproveBranchPayment(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchPayment.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Payment not found." };
  const branchError = await checkBranchAccess(user.id, user.roleRef?.key, existing.branchId);
  if (branchError) return branchError;
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  const p = await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.branchId, async (tx) => {
    const updated = await tx.branchPayment.update({ where: { id }, data: { status: "pending", locked: false, approvedById: null, approvedAt: null }, include: { branch: true } });
    chargeSync = await cancelPaymentChargeExpense(tx, "branchPayment", id, user.id); // the charges stop counting with the payment
    // "All linked payments approved" is no longer true the moment ANY one of them is
    // unapproved — the linked report (if it was approved) always reverts to pending too.
    if (updated.dailyReportId) await syncApprovalToLinkedReport(tx, updated.dailyReportId, false, user.id);
    return updated;
  });
  await auditChargeSync(user.id, chargeSync, `${p.branch.name} · ${branchPaymentNumber(p.seq)}`);
  await audit(user.id, "unapprove", "BranchPayment", `${branchPaymentNumber(p.seq)}: ${p.branch.name} · ${describeBranchPaymentAmounts(p.amountCdf, p.amountUsd)}`);
  revalidateBranchAccounts();
  revalidatePath("/dashboard");
  revalidatePath("/reports-daily");
  revalidatePath("/finance");
  revalidatePath("/monthly-branch-profit");
  revalidatePath("/branches");
  return { ok: true };
}

// Same reasoning as getBranchGoodsBalanceForForm above — a Server Action call isn't limited to
// the branch IDs the UI happens to offer, so re-check access here rather than trusting the
// caller, mirroring getBranchDetail's own "look like not-found" response for a denied branch.
export async function getBranchGoodsDetailAction(branchId: string) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  if (!canAccessBranch(access, branchId)) return null;
  return getBranchGoodsDetail(branchId);
}

// ---- Exchange Rate (see lib/currencySettlement.ts) ----
// Still used by: RecordBranchPaymentForm's rate prefill (Branch Payment's own built-in
// settlement) and the Finance page's Exchange Rate panel. The standalone Branch Currency
// Settlement tab that used to be the primary consumer here was removed (2026-08-28) — its
// approve/reject/create actions and CurrencySettlementRow/CurrencySettlementInput types went
// with it. Historical CurrencySettlement rows are untouched in the database.

// Rate prefill for Stock Adjustment/Purchase's own informational exchange-rate field
// (2026-09-03) — Branch Goods Dispatch/Branch Payment already get this via
// getBranchGoodsBalanceForForm's own currentRate; this is the same lookup for the forms that have
// no branch-balance call of their own to piggyback on. Any authenticated user may read the
// current rate (same exposure as the Finance Exchange Rate panel) — it's a prefill convenience,
// never forced, and each caller's own create/update action independently re-checks its own real
// permission before writing anything.
export async function getCurrentExchangeRateForForm(): Promise<{ currentRate: number | null }> {
  await requireUser();
  const rate = await getCurrentExchangeRate();
  return { currentRate: rate?.rate ?? null };
}

// Appends a new current rate — deliberately never edits/deletes an existing row (see
// ExchangeRate's own schema comment: an approved settlement snapshots the rate it used, and that
// snapshot must never be able to change out from under it).
export async function setExchangeRate(rate: number, notes: string) {
  const user = await requirePermission("finance", "create");
  const rateNum = Number(rate);
  if (!Number.isFinite(rateNum) || rateNum <= 0) return { ok: false, error: "Enter a valid exchange rate (FC per $1) — it must be greater than zero." };
  // Append-only history: the previous active row is read for the audit trail and left untouched; every transaction keeps the rate it was saved with.
  const previous = await getActiveFinanceRate();
  const row = await prisma.exchangeRate.create({ data: { rate: rateNum, notes: notes || "", createdById: user.id } });
  await audit(user.id, "create", "ExchangeRate", `1 USD = ${fmt(rateNum)} CDF (previous: ${previous ? `${fmt(previous)} CDF` : "none"}) · effective ${row.effectiveAt.toISOString()}`);
  revalidatePath("/finance");
  revalidatePath("/expenses");
  revalidatePath("/reports");
  return { ok: true, id: row.id };
}

// The ONE active Finance → Exchange Rate (FC per $1), for forms that prefill their own rate field (General Expense, Expense Settlement, Declarer Dispatch).
// Read-only; any signed-in user — it is only a default the form shows, the server re-resolves on save.
export async function getActiveExchangeRateAction(): Promise<{ rate: number | null }> {
  await requireUser();
  return { rate: await getActiveFinanceRate() };
}

// The Finance rate in force on one business date — what the expense form offers for the date being entered. Read-only.
export async function getExpenseRateForDateAction(date: string): Promise<{ rate: number | null; day: string | null }> {
  await requireUser();
  const hit = isValidBusinessDate(date) ? await getFinanceRateForDate(date) : null;
  return { rate: hit?.rate ?? null, day: hit?.day ?? null };
}

// ---- Audit Log ----
export type AuditLogFilters = { search?: string; userId?: string; action?: string; entity?: string; from?: string; to?: string };
export type AuditLogRow = {
  id: string; actorName: string; role: string; targetUserName: string | null; action: string; entity: string;
  detail: string; branchName: string | null; ipAddress: string; userAgent: string; createdAt: Date;
};

const AUDIT_LOG_PAGE_SIZE = 300;
// Safety ceiling for a full-export query only — not a user-facing page size. Exporting is a
// single deliberate click, not a background job, so this stays generous but bounded rather than
// truly unlimited; 50,000 rows is far beyond what this app's own audit-log volume has ever
// approached (342 rows total as of this fix).
const AUDIT_LOG_EXPORT_CAP = 50_000;

// `createdAt` is a real instant, so From/To are the picked calendar days AS LIVED in the business
// timezone (startOfDayInZone / endOfDayInZone) — never parseBusinessDate's UTC midnights, which
// would run each day 02:00 → 02:00 CAT and file an event at 00:30 CAT under the previous day
// while the table shows it under the current one.
function buildAuditLogWhere(filters: AuditLogFilters, tz: string) {
  return {
    ...(filters.userId ? { userId: filters.userId } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.entity ? { entity: filters.entity } : {}),
    ...(filters.from || filters.to ? { createdAt: { ...(filters.from && isValidBusinessDate(filters.from) ? { gte: startOfDayInZone(filters.from, tz) } : {}), ...(filters.to && isValidBusinessDate(filters.to) ? { lte: endOfDayInZone(filters.to, tz) } : {}) } } : {}),
    ...(filters.search ? { OR: [{ detail: { contains: filters.search, mode: "insensitive" as const } }, { entity: { contains: filters.search, mode: "insensitive" as const } }] } : {}),
  };
}

// Server-side sorting for the Audit Log (it is filtered and paged in the database, so sorting only
// the rows already in the browser would be wrong). The UI sends a column KEY, never a field name:
// this allowlist is the only thing that turns a key into a Prisma orderBy, and an unknown key or
// direction falls back to the default (newest first). `id` is always the final key so pages never
// skip or repeat rows that tie.
export type AuditLogSort = { key: string; dir: "asc" | "desc" };
const AUDIT_LOG_SORT_FIELDS: Record<string, (dir: "asc" | "desc") => Prisma.AuditLogOrderByWithRelationInput> = {
  when: (dir) => ({ createdAt: dir }),
  actor: (dir) => ({ user: { name: dir } }),
  role: (dir) => ({ role: dir }),
  action: (dir) => ({ action: dir }),
  entity: (dir) => ({ entity: dir }),
  detail: (dir) => ({ detail: dir }),
  branch: (dir) => ({ branchName: dir }),
  ip: (dir) => ({ ipAddress: dir }),
};
function auditLogOrderBy(sort: AuditLogSort | null): Prisma.AuditLogOrderByWithRelationInput[] {
  const dir = sort?.dir === "asc" ? "asc" : "desc";
  const field = sort && Object.prototype.hasOwnProperty.call(AUDIT_LOG_SORT_FIELDS, sort.key) ? AUDIT_LOG_SORT_FIELDS[sort.key] : null;
  return field ? [field(dir), { id: "desc" }] : [{ createdAt: "desc" }, { id: "desc" }];
}

function auditLogRowsToItems(rows: Prisma.AuditLogGetPayload<{ include: { user: true; targetUser: true } }>[]): AuditLogRow[] {
  return rows.map((r) => ({
    id: r.id, actorName: r.user?.name ?? "System", role: r.role, targetUserName: r.targetUser?.name ?? null,
    action: r.action, entity: r.entity, detail: r.detail, branchName: r.branchName, ipAddress: r.ipAddress,
    userAgent: r.userAgent, createdAt: r.createdAt,
  }));
}

// Read-only, permission-gated view over the AuditLog table every write in this app already
// populates (audit()/auditChange() in this file) — no new business logic, just exposing data
// that has always been captured. "audit-log:view" is not granted to any role by default except
// the admin tier and the pre-existing "auditor" role (see lib/permissionTypes.ts's dynamic
// ALL_MODULES computation for those roles) — everyone else needs an explicit per-user grant via
// the Permission Matrix, same as any other restricted module.
export async function getAuditLogPage(offset: number, filters: AuditLogFilters = {}, sort: AuditLogSort | null = null) {
  await requirePermission("audit-log", "view");
  const where = buildAuditLogWhere(filters, await getConfiguredTimezone());
  const rows = await prisma.auditLog.findMany({
    where, orderBy: auditLogOrderBy(sort), skip: offset, take: AUDIT_LOG_PAGE_SIZE + 1,
    include: { user: true, targetUser: true },
  });
  const hasMore = rows.length > AUDIT_LOG_PAGE_SIZE;
  const items: AuditLogRow[] = auditLogRowsToItems(rows.slice(0, AUDIT_LOG_PAGE_SIZE));
  return { items, hasMore };
}

// The full-dataset counterpart to getAuditLogPage — used ONLY by the Export toolbar (see
// ExportToolbar's `fetchRows`), never by the on-screen paginated list. Applies the exact same
// filters/ordering as the page view, but with no `skip`/small `take`, so a CSV/Excel/PDF export
// always reflects every matching record, not just whatever the browser has paginated in so far.
export async function getAuditLogExportRows(filters: AuditLogFilters = {}): Promise<AuditLogRow[]> {
  await requirePermission("audit-log", "view");
  const where = buildAuditLogWhere(filters, await getConfiguredTimezone());
  const rows = await prisma.auditLog.findMany({
    where, orderBy: { createdAt: "desc" }, take: AUDIT_LOG_EXPORT_CAP,
    include: { user: true, targetUser: true },
  });
  return auditLogRowsToItems(rows);
}

// Distinct action/entity values already on record — populates the Audit Log page's filter
// dropdowns with only values that actually occur, instead of a hardcoded guess-list that could
// drift from what audit()/auditChange() actually write.
export async function getAuditLogFilterOptions() {
  await requirePermission("audit-log", "view");
  const [actions, entities] = await Promise.all([
    prisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
    prisma.auditLog.findMany({ distinct: ["entity"], select: { entity: true }, orderBy: { entity: "asc" } }),
  ]);
  return { actions: actions.map((a) => a.action), entities: entities.map((e) => e.entity).filter(Boolean) };
}

// ---- Inventory downloads (Declarer Stock "View All" + Central Stock) ----
// Server-side so authorization and the figures never depend on the browser: each action re-checks "inventory: view" (the same grant that opens the Inventory page), validates the
// location (an unknown declarer is refused; one declarer's call can only ever return that declarer's own rows — it reads that ONE group), reads the SAME canonical loaders the on-screen
// tables render (getDeclarerStockByDeclarer / getWarehouseStockRowsForWarehouses) and hands them to the pure builders in lib/inventoryExport.ts. Read-only — nothing is written here;
// the file itself is produced (and its export audited) by the shared /api/export route.
export type InventoryExportResult = { ok: true; sheet: import("@/lib/inventoryExport").InventoryExportSheet } | { ok: false; error: string };

async function inventoryGeneratedAt(): Promise<string> {
  const tz = await getConfiguredTimezone();
  const now = new Date();
  return `${formatLocalDate(now, tz)} ${formatLocalTime(now, tz, { withZone: true })}`;
}

export async function getDeclarerStockExport(input: { declarerId: string; currency: string; search?: string; productId?: string }): Promise<InventoryExportResult> {
  await requirePermission("inventory", "view");
  if (!isCurrencyCode(input?.currency)) return { ok: false, error: "Choose CDF or USD." };
  const declarerId = typeof input.declarerId === "string" ? input.declarerId : "";
  const declarer = declarerId ? await prisma.declarer.findUnique({ where: { id: declarerId }, select: { id: true, name: true } }) : null;
  if (!declarer) return { ok: false, error: "That declarer was not found." };
  const groups = await getDeclarerStockByDeclarer();
  // A declarer with nothing on hand has no group (it is omitted by the loader) — exported as an honest empty report, never another declarer's rows.
  const group = groups.find((g) => g.declarerId === declarer.id) ?? {
    declarerId: declarer.id, declarerName: declarer.name, rows: [], totalQuantity: 0, totalValueByCurrency: new Map<string, number>(),
    valueIn: { CDF: declarerValuationIn([], "CDF"), USD: declarerValuationIn([], "USD") },
  };
  // ONE product (a row's own Download button): it must be a real product AND currently in THIS declarer's stock — never another declarer's, never Central's.
  const productId = typeof input.productId === "string" && input.productId ? input.productId : undefined;
  if (productId && !group.rows.some((r) => r.productId === productId)) {
    const exists = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
    return { ok: false, error: exists ? `That product is not in ${declarer.name}'s stock.` : "That product was not found." };
  }
  const generatedAt = await inventoryGeneratedAt();
  return { ok: true, sheet: buildDeclarerStockExport({ group, currency: input.currency, generatedAt, search: input.search, productId }) };
}

export async function getCentralStockExport(input: { currency: string; search?: string; productId?: string }): Promise<InventoryExportResult> {
  await requirePermission("inventory", "view");
  if (!isCurrencyCode(input?.currency)) return { ok: false, error: "Choose CDF or USD." };
  const central = await getCentralBranch();
  if (!central) return { ok: false, error: "No Central Stock location is configured." };
  const [stockMap, products] = await Promise.all([
    getWarehouseStockRowsForWarehouses([central.id]),
    prisma.product.findMany({ select: { id: true, status: true, category: { select: { name: true } } } }),
  ]);
  const meta = new Map(products.map((p) => [p.id, p]));
  const rows = (stockMap.get(central.id) ?? []).map((r) => ({ ...r, category: meta.get(r.productId)?.category?.name ?? null, status: meta.get(r.productId)?.status ?? "Active" }));
  const productId = typeof input.productId === "string" && input.productId ? input.productId : undefined;
  if (productId && !rows.some((r) => r.productId === productId)) return { ok: false, error: "That product was not found in Central Stock." };
  const generatedAt = await inventoryGeneratedAt();
  return { ok: true, sheet: buildCentralStockExport({ rows, currency: input.currency, generatedAt, search: typeof input.search === "string" ? input.search : undefined, productId }) };
}

// ---- Statement of Account (Supplier Statement / Branch Statement) ----
// Suppliers are not a branch-scoped entity anywhere else in this app (Purchases, Payments,
// Goods Settlement all use "suppliers:view" only, never checkBranchAccess) — this follows that
// exact same, already-established convention rather than inventing a new one.
//
// supplierId is OPTIONAL: no supplier selected = a complete statement for every supplier (one
// batched query via getAllSuppliersStatement, never N calls to getSupplierStatement in a loop).
// Always returns the same {from, to, generatedAt, suppliers: [...]} shape either way — one
// supplier picked just means that array has exactly one entry — so the client never needs two
// different rendering paths for "one" vs "all".
// The label shown as "Statement Period" on screen/PDF/Excel and stored verbatim on the saved
// snapshot's list row — `to` is an EXCLUSIVE end-of-range boundary (see resolveDateRange), so a
// custom range echoes the user's own picked end date while a preset subtracts one day for an
// inclusive-looking last day. Mirrors StatementWorkspace.tsx's own client-side periodLabel
// formula exactly, since this now needs to be computed server-side too (for the saved snapshot).
function statementPeriodLabel(preset: StatementDateRangePreset, customFrom: string | undefined, customTo: string | undefined, from: Date, to: Date): string {
  if (preset === "custom" && customFrom && customTo) {
    return `${fmtDate(parseBusinessDate(customFrom))} – ${fmtDate(parseBusinessDate(customTo))}`;
  }
  return `${fmtDate(from)} – ${fmtDate(addDays(to, -1))}`;
}

export async function getSupplierStatementAction(input: { supplierId?: string; preset: StatementDateRangePreset; customFrom?: string; customTo?: string; currency?: "CDF" | "USD" }) {
  const user = await requirePermission("suppliers", "view");
  const { from, to } = resolveStatementDateRange(input.preset, await getConfiguredTimezone(), input.customFrom, input.customTo);
  const result = input.supplierId
    ? await (async () => {
        const data = await getSupplierStatement({ supplierId: input.supplierId!, from, to, currency: input.currency });
        if (!data) return { error: "Supplier not found." } as const;
        return { from, to, generatedAt: data.generatedAt, suppliers: [data] };
      })()
    : await getAllSuppliersStatement({ from, to, currency: input.currency });
  if ("error" in result) return result;

  const entityName = input.supplierId ? (result.suppliers[0]?.supplier.name ?? "—") : "All Suppliers";
  const filters: StatementFilters = { entityId: input.supplierId, preset: input.preset, customFrom: input.customFrom, customTo: input.customTo, currency: input.currency };
  await saveStatementSnapshot({
    kind: "supplier", entityName,
    periodLabel: statementPeriodLabel(input.preset, input.customFrom, input.customTo, from, to),
    currencyLabel: input.currency ?? "Both", filters, snapshot: result, userId: user.id,
  });
  return result;
}

// Declarer Statement (§16-19 of the 2026-09-12 spec) — same live generate/view path as
// getSupplierStatementAction, reusing the exact same getDeclarerStatement/getAllDeclarersStatement
// balance math (lib/statementReport.ts → lib/declarers.ts's foldDeclarerBalance). Deliberately
// does NOT call saveStatementSnapshot — Saved Statements/history (lib/statementHistory.ts) is
// still Supplier/Branch-only (documented scope gap, not an oversight); PDF/Excel/CSV export
// (app/api/statement/export/route.ts, 2026-09-14) IS available, reusing this exact same live
// query path server-side rather than the history snapshot.
export async function getDeclarerStatementAction(input: { declarerId?: string; preset: StatementDateRangePreset; customFrom?: string; customTo?: string; currency?: "CDF" | "USD" }) {
  await requirePermission("suppliers", "view");
  const { from, to } = resolveStatementDateRange(input.preset, await getConfiguredTimezone(), input.customFrom, input.customTo);
  const result = input.declarerId
    ? await (async () => {
        const data = await getDeclarerStatement({ declarerId: input.declarerId!, from, to, currency: input.currency });
        if (!data) return { error: "Declarer not found." } as const;
        return { from, to, generatedAt: data.generatedAt, declarers: [data] };
      })()
    : await getAllDeclarersStatement({ from, to, currency: input.currency });
  return result;
}

// Customer Statement (2026-09-12) — same live generate/view path as getDeclarerStatementAction,
// reusing the exact same getCustomerStatement/getAllCustomersStatement balance math
// (lib/statementReport.ts → lib/customers.ts's foldCustomerBalance). Deliberately does NOT call
// saveStatementSnapshot, for the same reason as Declarer — Saved Statements/history is still
// Supplier/Branch-only (documented scope gap, not an oversight); PDF/Excel/CSV export IS
// available (app/api/statement/export/route.ts, 2026-09-14), showing the same canonical signed
// balance as the on-screen statement.
export async function getCustomerStatementAction(input: { customerId?: string; preset: StatementDateRangePreset; customFrom?: string; customTo?: string; currency?: "CDF" | "USD" }) {
  await requirePermission("customers", "view");
  const { from, to } = resolveStatementDateRange(input.preset, await getConfiguredTimezone(), input.customFrom, input.customTo);
  const result = input.customerId
    ? await (async () => {
        const data = await getCustomerStatement({ customerId: input.customerId!, from, to, currency: input.currency });
        if (!data) return { error: "Customer not found." } as const;
        return { from, to, generatedAt: data.generatedAt, customers: [data] };
      })()
    : await getAllCustomersStatement({ from, to, currency: input.currency });
  return result;
}

// Branch-restricted per the existing branch-access system (see canAccessBranch) — mirrors
// getBranchGoodsDetailAction's own access check exactly, no new access-control system invented.
//
// branchId is OPTIONAL, same pattern as getSupplierStatementAction: no branch selected = a
// complete statement for every branch the caller can see (restrictToIds threads the user's own
// branchIds straight into the query for a branch-restricted user — never an after-the-fact
// filter), always returned as the same {from, to, generatedAt, branches: [...]} shape.
export async function getBranchStatementAction(input: { branchId?: string; preset: StatementDateRangePreset; customFrom?: string; customTo?: string; currency?: "CDF" | "USD" }) {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const { from, to } = resolveStatementDateRange(input.preset, await getConfiguredTimezone(), input.customFrom, input.customTo);

  let result: AllBranchesStatement | { error: string };
  let entityName: string;
  if (!input.branchId) {
    result = await getAllBranchesStatement({ from, to, currency: input.currency, restrictToIds: access.allBranches ? undefined : access.branchIds });
    entityName = "All Branches";
  } else {
    if (!canAccessBranch(access, input.branchId)) return { error: "You do not have access to this branch." } as const;
    const data = await getBranchStatement({ branchId: input.branchId, from, to, currency: input.currency });
    if (!data) return { error: "Branch not found." } as const;
    result = { from, to, generatedAt: data.generatedAt, branches: [data] };
    entityName = data.branch.name;
  }
  if ("error" in result) return result;

  // Restricted access must be re-checkable later against whoever reopens this saved statement,
  // never trusted from who generated it — see lib/statementHistory.ts's getSavedStatement.
  const filters: StatementFilters = {
    entityId: input.branchId, preset: input.preset, customFrom: input.customFrom, customTo: input.customTo, currency: input.currency,
    branchIds: !input.branchId && !access.allBranches ? access.branchIds : undefined,
  };
  await saveStatementSnapshot({
    kind: "branch", entityName,
    periodLabel: statementPeriodLabel(input.preset, input.customFrom, input.customTo, from, to),
    currencyLabel: input.currency ?? "Both", filters, snapshot: result, userId: user.id,
  });
  return result;
}

// ---- System Health Check ----
// Admin-only diagnostic sweep (lib/healthCheck.ts) — hard-gated to admin-tier the same way
// canManageOpeningBalance/canManageMonthlyProfit are, rather than a new entry in the granular
// per-user permission matrix: this reads across every supplier/branch/transaction table at once,
// so it's not a per-branch or per-module capability any role should be grantable piecemeal.
export async function getSystemHealthCheck() {
  const user = await requireUser();
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) {
    return { ok: false as const, error: "Only Administrators can run the System Health Check." };
  }
  const results = await runSystemHealthCheck();
  await audit(user.id, "run", "SystemHealthCheck", `${results.filter((r) => r.status !== "pass").length} of ${results.length} checks flagged`);
  return { ok: true as const, results };
}

// ---- Date/Time Production Diagnostic (TEMPORARY — 2026-09-16 "Live Render Date/Time
// Diagnostic") ----
// Admin-tier only, same gate as getSystemHealthCheck above. READ-ONLY: no write, no fake/seeded
// record ever created — it reads the single most recent REAL business-date record that already
// exists (falls through Purchase -> Dispatch -> Expense so a fresh install with no purchases yet
// still returns something) plus the most recent real AuditLog row, and reports how each is
// formatted through both code paths side by side, so the exact point of divergence between
// Audit Log (reported correct) and an affected business-date display (reported incorrect) can be
// read directly off this page rather than guessed at. Only an explicit allow-list of
// non-secret environment facts is ever returned — DATABASE_URL/SESSION_SECRET/every other env
// var is never read here at all, let alone returned. Intended to be removed (or folded into
// getSystemHealthCheck permanently) once the root cause is confirmed and fixed — see this
// ticket's own §19.
export type DateTimeDiagnostic = {
  nodeEnv: string;
  isRender: boolean;
  renderGitCommit: string | null;
  nodeVersion: string;
  serverIsoNow: string;
  serverAmbientTimezone: string;
  serverTzEnv: string | null;
  companyTimezone: string;
  postgresNow: string | null;
  postgresTimezone: string | null;
  sample: {
    source: string;
    rawIso: string;
    viaFmtDate: string;
    viaFmtDateInput: string;
    viaAuditLogStyleFormatLocalDate: string;
  } | null;
  auditLogSample: {
    source: string;
    rawIso: string;
    viaFormatLocalDateTime: string;
  } | null;
};

export async function getDateTimeDiagnostic(): Promise<{ ok: true; data: DateTimeDiagnostic } | { ok: false; error: string }> {
  const user = await requireUser();
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) {
    return { ok: false, error: "Only Administrators can run this diagnostic." };
  }

  const companyTimezone = await getConfiguredTimezone();

  const [purchase, dispatch, expense, latestAudit] = await Promise.all([
    prisma.supplierPurchase.findFirst({ orderBy: { createdAt: "desc" }, select: { id: true, invoiceNumber: true, date: true } }),
    prisma.branchGoodsDispatch.findFirst({ orderBy: { createdAt: "desc" }, select: { id: true, seq: true, date: true } }),
    prisma.companyExpense.findFirst({ orderBy: { createdAt: "desc" }, select: { id: true, seq: true, date: true } }),
    prisma.auditLog.findFirst({ orderBy: { createdAt: "desc" }, select: { id: true, entity: true, action: true, createdAt: true } }),
  ]);
  const businessRecord = purchase
    ? { label: `SupplierPurchase ${purchase.invoiceNumber || purchase.id}`, date: purchase.date }
    : dispatch
    ? { label: `BranchGoodsDispatch ${branchDispatchNumber(dispatch.seq)}`, date: dispatch.date }
    : expense
    ? { label: `CompanyExpense ${companyExpenseNumber(expense.seq)}`, date: expense.date }
    : null;

  let postgresNow: string | null = null;
  let postgresTimezone: string | null = null;
  try {
    const [nowRow] = await prisma.$queryRaw<{ now: Date }[]>`SELECT now()`;
    const [tzRow] = await prisma.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') as tz`;
    postgresNow = nowRow?.now ? new Date(nowRow.now).toISOString() : null;
    postgresTimezone = tzRow?.tz ?? null;
  } catch {
    // Read-only diagnostic — report everything else even if this specific pair of queries fails.
  }

  const data: DateTimeDiagnostic = {
    nodeEnv: process.env.NODE_ENV ?? "unknown",
    isRender: !!process.env.RENDER,
    renderGitCommit: process.env.RENDER_GIT_COMMIT ?? null,
    nodeVersion: process.version,
    serverIsoNow: new Date().toISOString(),
    serverAmbientTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    serverTzEnv: process.env.TZ ?? null,
    companyTimezone,
    postgresNow,
    postgresTimezone,
    sample: businessRecord ? {
      source: businessRecord.label,
      rawIso: businessRecord.date.toISOString(),
      viaFmtDate: fmtDate(businessRecord.date),
      viaFmtDateInput: fmtDateInput(businessRecord.date),
      viaAuditLogStyleFormatLocalDate: formatLocalDate(businessRecord.date, companyTimezone),
    } : null,
    auditLogSample: latestAudit ? {
      source: `${latestAudit.entity} · ${latestAudit.action}`,
      rawIso: latestAudit.createdAt.toISOString(),
      viaFormatLocalDateTime: formatLocalDateTime(latestAudit.createdAt, companyTimezone, { withZone: true }),
    } : null,
  };

  return { ok: true, data };
}

// ---- Performance Diagnostic (TEMPORARY — 2026-09-16 "Performance Root-Cause Investigation —
// Login + Button Clicks") ----
// Admin-tier only, same gate as getSystemHealthCheck/getDateTimeDiagnostic above. Read-only view
// over lib/perfMonitor.ts's in-memory ring buffers — never writes/modifies anything itself, and
// the buffers it reads were populated by real login()/layout.tsx stage timings already captured
// during actual requests (see recordPerf call sites). Intended to be removed (or folded into the
// System Health Check page permanently) once the bottleneck is confirmed and addressed.
// `operations` (2026-09-16 "Full-System Performance Investigation") extends this same
// admin-gated, in-memory-only diagnostic with the broader action/navigation coverage
// withPerf() call sites feed via lib/perfMonitor.ts's getOperationStats() — same ring-buffer
// philosophy as login/layout above (rolling samples, resets on restart, no schema change).
export async function getPerfDiagnostics(): Promise<{ ok: true; login: PerfEntry[]; layout: PerfEntry[]; operations: OperationStat[] } | { ok: false; error: string }> {
  const user = await requireUser();
  if (!ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) {
    return { ok: false, error: "Only Administrators can view performance diagnostics." };
  }
  return { ok: true, login: getPerfEntries("login"), layout: getPerfEntries("layout"), operations: getOperationStats() };
}

// ============================================================================
// TASKS & GOALS — management-planning tools, deliberately never a financial record: nothing
// below writes to a supplier/branch/inventory balance or creates a transaction. Goals'
// "sync from live data" (syncGoalFromLiveData) only READS a canonical figure into currentValue;
// it never feeds back the other way. See the schema-header comment on the Task/Goal models for
// the fuller rationale (Reminders folded into Task, generic linkedRecord instead of 5 more FKs).

export type TaskInput = {
  title: string; description: string; category: string; priority: string;
  assignedToId?: string;
  dueDate?: string; dueTime?: string; reminderDate?: string; reminderTime?: string;
  reminderRepeat?: string; reminderRepeatDays?: number;
  branchId?: string; supplierId?: string;
  linkedRecordType?: string; linkedRecordId?: string; linkedRecordLabel?: string;
  amount?: number; currency?: string;
  goalId?: string;
  status?: string;
  // Ephemeral, never persisted to the Task row: read once by createTask/updateTask to decide
  // whether to call notifyUsers this one time (default true when omitted — matches the always-on
  // behavior every existing caller already relies on).
  notifyAssignee?: boolean;
  // Ephemeral "Attach Notes" — if non-empty, logged as the task's first TaskActivityLog comment
  // entry at creation, never written to any Task column (kept distinct from `description`).
  initialNote?: string;
};

function validateTaskInput(input: TaskInput): { error: string } | { ok: true } {
  if (!input.title.trim()) return { error: "Title is required." };
  if (!Object.keys(TASK_CATEGORY_LABELS).includes(input.category)) return { error: "Invalid category." };
  if (!["high", "medium", "low"].includes(input.priority)) return { error: "Invalid priority." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  if (input.amount != null && (!Number.isFinite(input.amount) || input.amount < 0)) return { error: "Amount must be a positive number." };
  if (input.reminderRepeat && !["never", "daily", "weekly", "monthly", "custom"].includes(input.reminderRepeat)) return { error: "Invalid reminder repeat." };
  if (input.reminderRepeat === "custom" && (!input.reminderRepeatDays || input.reminderRepeatDays <= 0)) return { error: "Custom repeat needs a number of days greater than zero." };
  if (input.status && !["todo", "in_progress", "completed", "cancelled"].includes(input.status)) return { error: "Invalid status." };
  return { ok: true };
}

// "tasks:edit"/"tasks:approve" is a MODULE-level grant every non-admin role has by default —
// it doesn't imply the caller may touch every task in the system. A regular user may only act
// on a task they're the assignee or creator of (the same union getTaskList's "mine"/
// "assigned-by-me" views already expose them to); admin-tier is unrestricted. Call this right
// after fetching `existing` in every mutating Task action, mirroring checkBranchAccess's
// { ok: false, error } | null shape.
function checkTaskOwnerAccess(user: { id: string; roleRef?: { key: string } | null }, task: { assignedToId: string | null; createdById: string | null }): { ok: false; error: string } | null {
  if (ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) return null;
  if (task.assignedToId === user.id || task.createdById === user.id) return null;
  return { ok: false, error: "You don't have access to this task." };
}

export async function createTask(input: TaskInput) {
  const user = await requirePermission("tasks", "create");
  const v = validateTaskInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  if (input.branchId) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
    if (branchError) return branchError;
  }
  // reminderDate is a genuine DATE+TIME instant (Category C — see docs/DATE_TIME_ARCHITECTURE.md's
  // "Known remaining gap" note), parsed as wall-clock time in the CONFIGURED COMPANY TIMEZONE via
  // parseZonedDateTime (lib/timezone.ts) — never the server's ambient process timezone (the same
  // bug class parseBusinessDate exists to prevent for pure calendar dates).
  const tz = await getConfiguredTimezone();
  const t = await prisma.task.create({
    data: {
      title: input.title.trim(), description: input.description || "", category: input.category, priority: input.priority,
      status: input.status || "todo",
      createdById: user.id, assignedToId: input.assignedToId || null,
      dueDate: input.dueDate ? parseBusinessDate(input.dueDate) : null, dueTime: input.dueTime || "",
      reminderDate: input.reminderDate ? parseZonedDateTime(input.reminderDate, input.reminderTime || "09:00", tz) : null, reminderTime: input.reminderTime || "",
      reminderRepeat: input.reminderRepeat || "never", reminderRepeatDays: input.reminderRepeat === "custom" ? (input.reminderRepeatDays ?? null) : null,
      branchId: input.branchId || null, supplierId: input.supplierId || null,
      linkedRecordType: input.linkedRecordType || null, linkedRecordId: input.linkedRecordId || null, linkedRecordLabel: input.linkedRecordLabel || "",
      amount: input.amount ?? null, currency: input.currency || null,
      goalId: input.goalId || null,
    },
    include: { assignedTo: true },
  });
  await audit(user.id, "create", "Task", `${t.title}${t.assignedTo ? ` — assigned to ${t.assignedTo.name}` : ""}`);
  await logTaskActivity({ taskId: t.id, userId: user.id, kind: "created", note: t.assignedTo ? `Assigned to ${t.assignedTo.name}.` : "" });
  if (input.initialNote?.trim()) {
    await logTaskActivity({ taskId: t.id, userId: user.id, kind: "comment", note: input.initialNote.trim() });
  }
  if (input.assignedToId && input.assignedToId !== user.id && input.notifyAssignee !== false) {
    await notifyUsers([input.assignedToId], {
      type: "task-assigned", title: "Task Assigned", body: `You have been assigned: ${t.title}`, href: "/tasks-goals/tasks",
    });
  }
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true, id: t.id };
}

export type TaskUpdateInput = TaskInput & { id: string; version: number };
export async function updateTask(input: TaskUpdateInput) {
  const user = await requirePermission("tasks", "edit");
  const v = validateTaskInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  const existing = await prisma.task.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  if (input.branchId) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
    if (branchError) return branchError;
  }
  // reminderDate — see createTask's own comment above for why this is parseZonedDateTime
  // (company timezone), never a bare new Date(dateStr + "T" + timeStr).
  const tz = await getConfiguredTimezone();
  const claim = await prisma.task.updateMany({
    where: { id: input.id, version: input.version },
    data: {
      title: input.title.trim(), description: input.description || "", category: input.category, priority: input.priority,
      dueDate: input.dueDate ? parseBusinessDate(input.dueDate) : null, dueTime: input.dueTime || "",
      reminderDate: input.reminderDate ? parseZonedDateTime(input.reminderDate, input.reminderTime || "09:00", tz) : null, reminderTime: input.reminderTime || "",
      reminderRepeat: input.reminderRepeat || "never", reminderRepeatDays: input.reminderRepeat === "custom" ? (input.reminderRepeatDays ?? null) : null,
      branchId: input.branchId || null, supplierId: input.supplierId || null,
      linkedRecordType: input.linkedRecordType || null, linkedRecordId: input.linkedRecordId || null, linkedRecordLabel: input.linkedRecordLabel || "",
      amount: input.amount ?? null, currency: input.currency || null,
      // Confirmed-fixed bug: this update previously never touched goalId at all — a task's
      // "Related Business Goal" link could be set at creation but never changed or cleared later.
      goalId: input.goalId || null,
      assignedToId: input.assignedToId || null,
      version: { increment: 1 },
    },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await auditChange(user.id, "update", "Task", input.title.trim(), { title: existing.title, priority: existing.priority, category: existing.category }, { title: input.title.trim(), priority: input.priority, category: input.category });
  await logTaskActivity({ taskId: input.id, userId: user.id, kind: "updated", note: "Task details updated." });
  const newAssignedToId = input.assignedToId || null;
  if (newAssignedToId && newAssignedToId !== existing.assignedToId && newAssignedToId !== user.id && input.notifyAssignee !== false) {
    await notifyUsers([newAssignedToId], { type: "task-assigned", title: "Task Assigned", body: `You have been assigned: ${input.title.trim()}`, href: "/tasks-goals/tasks" });
  }
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function reassignTask(id: string, assignedToId: string | null, version: number) {
  const user = await requirePermission("tasks", "edit");
  const existing = await prisma.task.findUnique({ where: { id }, include: { assignedTo: true } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  const newAssignee = assignedToId ? await prisma.user.findUnique({ where: { id: assignedToId } }) : null;
  if (assignedToId && !newAssignee) return { ok: false, error: "User not found." };
  const claim = await prisma.task.updateMany({ where: { id, version }, data: { assignedToId: assignedToId || null, version: { increment: 1 } } });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, existing.assignedToId ? "reassign" : "assign", "Task", `${existing.title}: ${existing.assignedTo?.name ?? "unassigned"} → ${newAssignee?.name ?? "unassigned"}`);
  await logTaskActivity({ taskId: id, userId: user.id, kind: "assigned", note: `${existing.assignedTo?.name ?? "Unassigned"} → ${newAssignee?.name ?? "Unassigned"}` });
  if (assignedToId && assignedToId !== user.id) {
    await notifyUsers([assignedToId], { type: "task-assigned", title: "Task Assigned", body: `You have been assigned: ${existing.title}`, href: "/tasks-goals/tasks" });
  }
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function completeTask(id: string, version: number, note?: string) {
  const user = await requirePermission("tasks", "approve");
  const existing = await prisma.task.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  if (existing.status === "completed") return { ok: false, error: "This task is already completed." };
  if (existing.status === "cancelled") return { ok: false, error: "A cancelled task can't be completed — reopen it first." };
  const claim = await prisma.task.updateMany({
    where: { id, version },
    data: { status: "completed", completedAt: new Date(), completedById: user.id, version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "complete", "Task", existing.title);
  await logTaskActivity({ taskId: id, userId: user.id, kind: "completed", note: note?.trim() || "" });
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function reopenTask(id: string, version: number) {
  const user = await requirePermission("tasks", "edit");
  const existing = await prisma.task.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  const claim = await prisma.task.updateMany({
    where: { id, version },
    data: { status: "todo", completedAt: null, completedById: null, cancelledAt: null, cancelledById: null, cancellationReason: "", version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "reopen", "Task", existing.title);
  await logTaskActivity({ taskId: id, userId: user.id, kind: "reopened" });
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function cancelTask(id: string, version: number, reason: string) {
  const user = await requirePermission("tasks", "edit");
  const existing = await prisma.task.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  if (existing.status === "completed") return { ok: false, error: "A completed task can't be cancelled." };
  const claim = await prisma.task.updateMany({
    where: { id, version },
    data: { status: "cancelled", cancelledAt: new Date(), cancelledById: user.id, cancellationReason: reason || "", version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "cancel", "Task", `${existing.title}${reason ? ` — ${reason}` : ""}`);
  await logTaskActivity({ taskId: id, userId: user.id, kind: "cancelled", note: reason || "" });
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

// Pushes a reminder's date/time forward by a fixed amount, right now — a one-off, user-initiated
// "not now, later" action, distinct from computeNextReminderDate (which advances a REPEATING
// reminder to its next scheduled occurrence after it already fired). Bases the push off whichever
// is later, the reminder's current time or right now, so snoozing an already-overdue reminder
// still lands `hours` from now rather than just barely past its original (already-passed) time.
// Resets reminderNotifiedAt so the notification sweep treats the new time as unnotified, the same
// convention findDueTaskNotifications' own caller already relies on.
export async function snoozeReminder(id: string, version: number, hours: number) {
  const user = await requirePermission("tasks", "edit");
  const existing = await prisma.task.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Reminder not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  if (!existing.reminderDate) return { ok: false, error: "This task has no reminder to snooze." };
  const base = existing.reminderDate.getTime() > Date.now() ? existing.reminderDate : new Date();
  const next = new Date(base.getTime() + hours * 60 * 60 * 1000);
  const claim = await prisma.task.updateMany({
    where: { id, version },
    // The HH:MM label is the new instant's wall-clock time in the business timezone — never the
    // server's own clock (UTC on Render, which labelled a 15:00 CAT reminder "13:00").
    data: { reminderDate: next, reminderTime: civilTimeInZone(next, await getConfiguredTimezone()), reminderNotifiedAt: null, version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "update", "Task", `${existing.title} — reminder snoozed ${hours}h`);
  await logTaskActivity({ taskId: id, userId: user.id, kind: "updated", note: `Reminder snoozed ${hours} hour${hours === 1 ? "" : "s"}.` });
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

// Allows an authorized user to add a progress-update note to a task — the same double-gate
// (module permission + per-record ownership) every other Task mutation uses, since a comment is
// still a form of "acting on this task."
export async function addTaskComment(taskId: string, note: string) {
  const user = await requirePermission("tasks", "edit");
  const trimmed = note.trim();
  if (!trimmed) return { ok: false, error: "Comment can't be empty." };
  const existing = await prisma.task.findUnique({ where: { id: taskId } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  await logTaskActivity({ taskId, userId: user.id, kind: "comment", note: trimmed });
  revalidatePath(`/tasks-goals/tasks/${taskId}`);
  return { ok: true };
}

// Same re-check as getTaskDetailAction (module permission alone isn't enough) — the activity log
// is a task-scoped detail, not a company-wide list.
export async function getTaskActivityLogAction(id: string) {
  const user = await requirePermission("tasks", "view");
  const task = await prisma.task.findUnique({ where: { id }, select: { assignedToId: true, createdById: true } });
  if (!task) return [];
  const ownerError = checkTaskOwnerAccess(user, task);
  if (ownerError) return [];
  return getTaskActivityLog(id);
}

export async function deleteTask(id: string, password: string) {
  const user = await requirePermission("tasks", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.task.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Task not found." };
  const ownerError = checkTaskOwnerAccess(user, existing);
  if (ownerError) return ownerError;
  await prisma.task.delete({ where: { id } });
  await audit(user.id, "delete", "Task", existing.title);
  revalidatePath("/tasks-goals");
  revalidatePath("/dashboard");
  return { ok: true };
}

// Runs the reminder/due-today notification sweep — see findDueTaskNotifications's own comment
// for why this is called opportunistically from the layout instead of a cron job. Marks each
// task's own …NotifiedAt the instant its notification is sent, in the SAME pass, so a second
// concurrent page load can't double-fire it.
//
// Throttled to once per THROTTLE_MS (2026-09-16 "Live Interaction & Performance Optimization")
// — every single page navigation in the app calls this (see app/(app)/layout.tsx), and before
// this guard it ran its two full Task table scans, unconditionally, on every one of them, for
// every user, even though the underlying reminderNotifiedAt/dueTodayNotifiedAt guards mean
// nothing is lost by checking less often. `lastRunAt` is plain module-scope state — safe here
// because this app runs as a single long-lived Node process (Render `next start`, not a
// per-request serverless function), so it persists across requests exactly like any other
// in-memory module singleton this codebase already relies on (e.g. the Prisma client itself,
// lib/db.ts). A reminder can now fire up to THROTTLE_MS late, never early, and never skipped —
// the next sweep after the throttle window still finds it via the same reminderDate<=now query.
const THROTTLE_MS = 60_000;
let lastRunAt = 0;
export async function checkTaskNotifications() {
  // Every export of a "use server" file is a publicly reachable endpoint — only the authenticated
  // app layout calls this, so require a signed-in user like every other action here.
  await requireUser();
  const now = Date.now();
  if (now - lastRunAt < THROTTLE_MS) return;
  lastRunAt = now;
  const due = await findDueTaskNotifications();
  for (const t of due) {
    if (!t.assignedToId) continue;
    if (t.kind === "reminder") {
      await prisma.task.update({ where: { id: t.id }, data: { reminderNotifiedAt: new Date() } });
      await notifyUsers([t.assignedToId], { type: "task-reminder", title: "Reminder", body: t.title, href: "/tasks-goals/tasks" });
      await logTaskActivity({ taskId: t.id, userId: null, kind: "reminder_sent" });
      // Repeat the REMINDER only — never spawns a new Task row (see computeNextReminderDate's
      // own comment). Re-fetches the fields needed to compute the next occurrence since
      // findDueTaskNotifications' own projection doesn't carry them.
      const full = await prisma.task.findUnique({ where: { id: t.id }, select: { reminderDate: true, reminderRepeat: true, reminderRepeatDays: true } });
      if (full?.reminderDate && full.reminderRepeat !== "never") {
        const next = computeNextReminderDate(full.reminderDate, full.reminderRepeat, full.reminderRepeatDays, await getConfiguredTimezone());
        if (next) await prisma.task.update({ where: { id: t.id }, data: { reminderDate: next, reminderNotifiedAt: null } });
      }
    } else {
      await prisma.task.update({ where: { id: t.id }, data: { dueTodayNotifiedAt: new Date() } });
      await notifyUsers([t.assignedToId], { type: "task-due-today", title: "Task Due Today", body: t.title, href: "/tasks-goals/tasks" });
    }
  }
}

// ---- Business Goals ----

export type GoalInput = {
  name: string; description: string; category: string; scope: string;
  branchId?: string; responsibleId?: string;
  startDate: string; targetDate: string; targetValue: number; currency?: string;
  notes?: string;
};

function validateGoalInput(input: GoalInput): { error: string } | { ok: true } {
  if (!input.name.trim()) return { error: "Goal name is required." };
  // Accepts the 10 current categories AND the legacy ones an existing goal might still carry (an
  // edit that doesn't touch category must not be rejected) — GOAL_CATEGORY_LABELS is the single
  // source of truth for every recognized value, new or legacy (lib/goalTypes.ts).
  if (!Object.keys(GOAL_CATEGORY_LABELS).includes(input.category)) return { error: "Invalid category." };
  if (!["company", "branch"].includes(input.scope)) return { error: "Invalid scope." };
  if (input.scope === "branch" && !input.branchId) return { error: "A branch goal needs a branch selected." };
  if (!input.startDate || !input.targetDate) return { error: "Start and target dates are required." };
  if (new Date(input.targetDate) < new Date(input.startDate)) return { error: "Target date can't be before the start date." };
  if (!Number.isFinite(input.targetValue) || input.targetValue <= 0) return { error: "Target value must be greater than zero." };
  if (input.currency && input.currency !== "CDF" && input.currency !== "USD") return { error: "Currency must be CDF or USD." };
  return { ok: true };
}

// Mirrors checkTaskOwnerAccess for Goals: "goals:edit"/"goals:approve" is a module-level grant,
// not access to every goal. A company-scoped goal (branchId: null) stays open to anyone with the
// permission — same as getGoalList's own rule — but a branch-scoped goal requires the caller to
// actually have access to that branch, admin-tier excepted.
async function checkGoalBranchAccess(user: { id: string; roleRef?: { key: string } | null }, goal: { branchId: string | null }): Promise<{ ok: false; error: string } | null> {
  if (!goal.branchId) return null;
  if (ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey)) return null;
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  if (canAccessBranch(access, goal.branchId)) return null;
  return { ok: false, error: "You don't have access to this goal." };
}

export async function createGoal(input: GoalInput) {
  const user = await requirePermission("goals", "create");
  const v = validateGoalInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  if (input.scope === "branch" && input.branchId) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, input.branchId);
    if (branchError) return branchError;
  }
  const g = await prisma.goal.create({
    data: {
      name: input.name.trim(), description: input.description || "", category: input.category, scope: input.scope,
      branchId: input.scope === "branch" ? (input.branchId || null) : null,
      responsibleId: input.responsibleId || null,
      startDate: parseBusinessDate(input.startDate), targetDate: parseBusinessDate(input.targetDate),
      targetValue: input.targetValue, currency: input.currency || null,
      notes: input.notes || "", createdById: user.id,
    },
  });
  await audit(user.id, "create", "Goal", `${g.name} — target ${g.targetValue}${g.currency ? ` ${g.currency}` : ""}`);
  await logGoalActivity({ goalId: g.id, userId: user.id, kind: "created", newValue: g.targetValue, note: `Target: ${g.targetValue}${g.currency ? ` ${g.currency}` : ""}` });
  // Debt Reduction / Branch Expansion capture their starting point immediately, once, so later
  // "Sync from live data" calls have something real to measure progress against — a no-op for
  // every other category (see captureGoalBaselineIfApplicable's own comment).
  await captureGoalBaselineIfApplicable(g.id, user.id, g.category, g.currency);
  revalidatePath("/tasks-goals/goals");
  return { ok: true, id: g.id };
}

export type GoalUpdateInput = GoalInput & { id: string; version: number };
export async function updateGoal(input: GoalUpdateInput) {
  const user = await requirePermission("goals", "edit");
  const v = validateGoalInput(input);
  if ("error" in v) return { ok: false, error: v.error };
  const existing = await prisma.goal.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;
  const claim = await prisma.goal.updateMany({
    where: { id: input.id, version: input.version },
    data: {
      name: input.name.trim(), description: input.description || "", category: input.category, scope: input.scope,
      branchId: input.scope === "branch" ? (input.branchId || null) : null,
      responsibleId: input.responsibleId || null,
      startDate: parseBusinessDate(input.startDate), targetDate: parseBusinessDate(input.targetDate),
      targetValue: input.targetValue, currency: input.currency || null,
      notes: input.notes || "", version: { increment: 1 },
    },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await auditChange(user.id, "update", "Goal", input.name.trim(), { targetValue: existing.targetValue, status: existing.status }, { targetValue: input.targetValue, status: existing.status });
  if (existing.targetValue !== input.targetValue) {
    await logGoalActivity({ goalId: input.id, userId: user.id, kind: "progress_updated", previousValue: existing.targetValue, newValue: input.targetValue, note: "Target value edited." });
  }
  revalidatePath("/tasks-goals/goals");
  revalidatePath(`/tasks-goals/goals/${input.id}`);
  return { ok: true };
}

export async function updateGoalProgress(id: string, currentValue: number, version: number) {
  const user = await requirePermission("goals", "edit");
  if (!Number.isFinite(currentValue) || currentValue < 0) return { ok: false, error: "Progress value must be a positive number." };
  const existing = await prisma.goal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;
  // Manually updating progress on an auto-tracked goal is still allowed (an authorized user may
  // know the live figure is temporarily wrong) but intentionally turns auto-tracking off, so a
  // later "Sync from live data" doesn't silently clobber their manual correction.
  const claim = await prisma.goal.updateMany({
    where: { id, version },
    data: { currentValue, autoTracked: false, version: { increment: 1 } },
  });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await auditChange(user.id, "progress", "Goal", existing.name, { currentValue: existing.currentValue }, { currentValue });
  await logGoalActivity({ goalId: id, userId: user.id, kind: "progress_updated", previousValue: existing.currentValue, newValue: currentValue, note: "Progress updated manually." });
  revalidatePath("/tasks-goals/goals");
  revalidatePath(`/tasks-goals/goals/${id}`);
  return { ok: true };
}

// Live-data integration — offered for Cash Collection (existing), Branch Expansion, and Debt
// Reduction (both new: see getBranchExpansionProgress/getDebtReductionProgress in lib/goals.ts).
// Every other category stays manual-only, matching GOAL_CATEGORY_META's autoTrackable flag in
// components/tasksGoals/goalCategoryMeta.ts (kept in sync manually — the UI only ever renders
// this action's button when that flag is true, so reaching this branch for an unsupported
// category means either a stale UI or a deliberate API call, both worth a clear error either way).
export async function syncGoalFromLiveData(id: string, version: number) {
  const user = await requirePermission("goals", "edit");
  const existing = await prisma.goal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;

  let currentValue: number;
  if (existing.category === "cash-collection") {
    const live = await getLiveCashCollected(existing);
    currentValue = existing.currency === "USD" ? live.cashUsd : live.cashCdf;
  } else if (existing.category === "branch-expansion") {
    const progress = await getBranchExpansionProgress(existing.id);
    currentValue = progress.opened;
  } else if (existing.category === "debt-reduction") {
    const progress = await getDebtReductionProgress(existing.id, existing.currency === "USD" ? "USD" : "CDF");
    currentValue = progress.reducedBy;
  } else {
    return { ok: false, error: "Live-data sync isn't available for this goal's category — use manual progress updates instead." };
  }

  const claim = await prisma.goal.updateMany({ where: { id, version }, data: { currentValue, autoTracked: true, version: { increment: 1 } } });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await auditChange(user.id, "progress", "Goal", `${existing.name} (synced from live data)`, { currentValue: existing.currentValue }, { currentValue });
  await logGoalActivity({ goalId: id, userId: user.id, kind: "synced_from_live_data", previousValue: existing.currentValue, newValue: currentValue, note: `Synced from live ${GOAL_CATEGORY_LABELS[existing.category as keyof typeof GOAL_CATEGORY_LABELS] ?? existing.category} data.` });
  revalidatePath("/tasks-goals/goals");
  revalidatePath(`/tasks-goals/goals/${id}`);
  return { ok: true, currentValue };
}

export async function achieveGoal(id: string, version: number) {
  const user = await requirePermission("goals", "approve");
  const existing = await prisma.goal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;
  const claim = await prisma.goal.updateMany({ where: { id, version }, data: { status: "achieved", achievedAt: new Date(), version: { increment: 1 } } });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "achieve", "Goal", existing.name);
  await logGoalActivity({ goalId: id, userId: user.id, kind: "achieved", note: "Goal marked achieved." });
  revalidatePath("/tasks-goals/goals");
  revalidatePath(`/tasks-goals/goals/${id}`);
  return { ok: true };
}

export async function updateGoalStatus(id: string, status: string, version: number) {
  const user = await requirePermission("goals", "edit");
  if (!["not_started", "in_progress", "on_track", "at_risk"].includes(status)) return { ok: false, error: "Invalid status." };
  const existing = await prisma.goal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;
  const claim = await prisma.goal.updateMany({ where: { id, version }, data: { status, version: { increment: 1 } } });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "update", "Goal", `${existing.name}: ${existing.status} → ${status}`);
  await logGoalActivity({ goalId: id, userId: user.id, kind: "status_changed", note: `${GOAL_STATUS_LABELS[existing.status as keyof typeof GOAL_STATUS_LABELS] ?? existing.status} → ${GOAL_STATUS_LABELS[status as keyof typeof GOAL_STATUS_LABELS] ?? status}` });
  revalidatePath("/tasks-goals/goals");
  revalidatePath(`/tasks-goals/goals/${id}`);
  return { ok: true };
}

export async function closeGoal(id: string, version: number) {
  const user = await requirePermission("goals", "approve");
  const existing = await prisma.goal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;
  const claim = await prisma.goal.updateMany({ where: { id, version }, data: { status: "closed", closedAt: new Date(), version: { increment: 1 } } });
  if (claim.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "close", "Goal", existing.name);
  await logGoalActivity({ goalId: id, userId: user.id, kind: "closed", note: "Goal closed." });
  revalidatePath("/tasks-goals/goals");
  revalidatePath(`/tasks-goals/goals/${id}`);
  return { ok: true };
}

export async function deleteGoal(id: string, password: string) {
  const user = await requirePermission("goals", "delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.goal.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Goal not found." };
  const branchErr = await checkGoalBranchAccess(user, existing);
  if (branchErr) return branchErr;
  await prisma.goal.delete({ where: { id } });
  await audit(user.id, "delete", "Goal", existing.name);
  revalidatePath("/tasks-goals/goals");
  return { ok: true };
}

// ---- Smart management/attention suggestions (read-only — never creates/modifies a record on
// its own) ---- `area`/`kind`/`priority`/`deadline`/`viewHref` let the "Attention Required" panel
// (and Faraj AI) render richer items than a bare title/detail/prefill; `kind:"view"` items link to
// an existing record/filtered list rather than proposing a new task. Every item is aggregate-level
// (e.g. "3 tasks are overdue" as ONE item, never one per task/goal) to keep this panel bounded —
// matching the 4 pre-existing suggestions' own style, not a per-record feed.
export type AttentionItem = {
  id: string; area: "supplier" | "branch" | "reports" | "inventory" | "goal" | "task";
  kind: "create_task" | "view";
  title: string; detail: string; priority: "critical" | "high" | "medium";
  deadline?: string; viewHref?: string; prefill?: Partial<TaskInput>;
};
// Retained as an alias — every existing call site (and the type's own long-standing name) still
// reads naturally as "a suggestion," even though the shape now also covers pure "go look at this"
// items with no task to create.
export type ManagementSuggestion = AttentionItem;

const DISMISS_WINDOW_MS = 24 * 60 * 60 * 1000;

async function getDismissedItemKeys(userId: string): Promise<Set<string>> {
  const rows = await prisma.dismissedAttentionItem.findMany({
    where: { userId, dismissedAt: { gt: new Date(Date.now() - DISMISS_WINDOW_MS) } },
    select: { itemKey: true },
  });
  return new Set(rows.map((r) => r.itemKey));
}

export async function dismissAttentionItem(itemKey: string) {
  const user = await requirePermission("tasks", "view");
  await prisma.dismissedAttentionItem.upsert({
    where: { userId_itemKey: { userId: user.id, itemKey } },
    create: { userId: user.id, itemKey },
    update: { dismissedAt: new Date() },
  });
  return { ok: true };
}

// Branch-scoping now happens ONCE, here, for both the "Attention Required" UI panel and Faraj AI
// (lib/aiContext.ts calls this directly instead of maintaining its own separate post-hoc filter).
// Previously only the branch-low-collection suggestion was ever branch-scoped at all — reports-
// missing and inventory-low-stock silently counted every branch company-wide regardless of who
// was asking. All four (plus the 3 new items below) are now consistently scoped: supplier-balance
// stays company-wide (supplier balances aren't branch-scoped in this schema at all — the same
// reasoning already established for Goals' Debt Reduction category); everything else is filtered
// to the caller's accessible branches unless they have allBranches.
export async function getManagementSuggestions(access: BranchAccess): Promise<AttentionItem[]> {
  const user = await requirePermission("tasks", "view");
  const items: AttentionItem[] = [];

  // Supplier — large outstanding balance (reuses the exact canonical balance function every
  // other supplier screen uses; never re-derives it). Company-wide by nature.
  // Audit 2026-10-29: supplier balances are Suppliers-module finance data — only a caller who may view Suppliers is shown (or even has computed) this
  // item. It used to reach every Tasks viewer, including a branch-restricted Branch Manager who cannot open Suppliers at all.
  const canSeeSuppliers = await hasPermission(user.id, "suppliers", "view");
  const [suppliers, rankingRate] = await Promise.all([canSeeSuppliers ? getSuppliersWithBalances() : Promise.resolve([]), canSeeSuppliers ? getCurrentExchangeRate() : Promise.resolve(null)]);
  // Debt (what we owe) is the NEGATIVE side of the balance — see foldOpeningBalance's own
  // sign-convention comment. Sorted ascending to surface the most-negative (most owed) first.
  // Ranking only (no amount shown comes from this): USD is weighed via the current company rate
  // through the canonical convertOneWay — never a hardcoded rate; with no rate configured the USD
  // side simply doesn't take part in the ordering.
  const combinedCdf = (s: { balanceCdf: number; balanceUsd: number }) => s.balanceCdf + (convertOneWay(s.balanceUsd, "USD", rankingRate?.rate ?? null) ?? 0);
  const worstSupplier = suppliers
    .filter((s) => s.balanceCdf < -5_000_000 || s.balanceUsd < -2_000)
    .sort((a, b) => combinedCdf(a) - combinedCdf(b))[0];
  if (worstSupplier) {
    items.push({
      id: "supplier-balance", area: "supplier", kind: "create_task", priority: "high",
      title: `Supplier ${worstSupplier.name} has a large outstanding balance`,
      detail: `Outstanding: ${worstSupplier.balanceCdf ? `${fmt(worstSupplier.balanceCdf)} CDF` : ""}${worstSupplier.balanceCdf && worstSupplier.balanceUsd ? " · " : ""}${worstSupplier.balanceUsd ? `$${fmt(worstSupplier.balanceUsd)}` : ""}`,
      prefill: { title: `Review payment plan — ${worstSupplier.name}`, category: "suppliers", priority: "high", supplierId: worstSupplier.id },
    });
  }

  // Branches this caller can actually see — the floor every branch-scoped item below filters
  // against.
  const today = startOfToday(await getConfiguredTimezone());
  const accessibleBranches = await prisma.branch.findMany({
    where: { type: "branch", active: true, ...branchIdWhere(access) },
    select: { id: true, name: true },
  });
  const accessibleBranchIds = new Set(accessibleBranches.map((b) => b.id));
  const todaysReports = await prisma.dailyReport.findMany({
    where: { date: today, status: "approved", deletedAt: null, branchId: { in: [...accessibleBranchIds] } },
    select: { branchId: true, cashCdf: true },
  });

  // Branch — lowest cash collection today among the caller's accessible branches that reported.
  if (todaysReports.length >= 2) {
    const lowest = [...todaysReports].sort((a, b) => a.cashCdf - b.cashCdf)[0];
    const branchName = accessibleBranches.find((b) => b.id === lowest.branchId)?.name;
    if (branchName) {
      items.push({
        id: "branch-low-collection", area: "branch", kind: "create_task", priority: "medium",
        title: `${branchName} cash collection is below other branches today`,
        detail: `Collected ${fmt(lowest.cashCdf)} CDF today, the lowest of ${todaysReports.length} branches reporting.`,
        prefill: { title: `Focus on ${branchName} — cash collection`, category: "branches", priority: "medium", branchId: lowest.branchId },
      });
    }
  }

  // Reports — missing daily reports today, now counted over only the caller's accessible
  // branches (previously a silent company-wide count regardless of who was asking).
  const missing = accessibleBranches.length - todaysReports.length;
  if (missing > 0) {
    items.push({
      id: "reports-missing", area: "reports", kind: "create_task", priority: "high",
      title: `${missing} Daily Report${missing === 1 ? " is" : "s are"} missing today`,
      detail: "Several branches have not submitted their daily report.",
      prefill: { title: "Follow up on missing Daily Reports", category: "reports", priority: "medium" },
    });
  }

  // Inventory — products below their low-stock threshold, filtered to the caller's accessible
  // branches (reuses the exact same function the Dashboard's own "Low Stock Alerts" widget is
  // built from; each row already carries its own branchId).
  const lowStock = (await getLowStockProducts()).filter((l) => access.allBranches || accessibleBranchIds.has(l.branchId));
  if (lowStock.length > 0) {
    items.push({
      id: "inventory-low-stock", area: "inventory", kind: "create_task", priority: "medium",
      title: `${lowStock.length} product${lowStock.length === 1 ? " is" : "s are"} below the low-stock level`,
      detail: "Review warehouse inventory.",
      prefill: { title: "Review low-stock inventory", category: "inventory", priority: "medium" },
    });
  }

  // Task — the caller's own already-scoped overdue tasks (admin-tier: company-wide branch-
  // scoped; everyone else: only their own, per getTaskList's existing visibility rule).
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey);
  const myTasks = await getTaskList(user.id, isAdminTier, access, {});
  const overdueTasks = myTasks.filter((t) => t.overdue);
  if (overdueTasks.length > 0) {
    items.push({
      id: "task-overdue", area: "task", kind: "view", priority: "critical",
      title: `${overdueTasks.length} task${overdueTasks.length === 1 ? " is" : "s are"} overdue`,
      detail: "Past their due date and still not completed or cancelled.",
      viewHref: "/tasks-goals/tasks?view=overdue",
    });
  }

  // Goal — at-risk or overdue goals (gated on goals:view, since a caller without it shouldn't
  // even know goal names/counts exist).
  if (await hasPermission(user.id, "goals", "view")) {
    const [goals, tzForGoals] = await Promise.all([getGoalList(access.allBranches ? null : access.branchIds, {}), getConfiguredTimezone()]);
    const needsAttention = goals.filter((g) => g.status === "at_risk" || isGoalOverdue(g, tzForGoals));
    if (needsAttention.length > 0) {
      items.push({
        id: "goal-at-risk", area: "goal", kind: "view", priority: "high",
        title: `${needsAttention.length} goal${needsAttention.length === 1 ? " needs" : "s need"} attention`,
        detail: "At risk or past their target date.",
        viewHref: "/tasks-goals/goals",
        prefill: { title: "Review goal performance", category: "business-goals", priority: "medium" },
      });
    }
  }

  // Unassigned high-priority task — admin-tier only (a non-admin already only ever sees their
  // own tasks, so "unassigned" is meaningless to them), branch-scoped the same way getTaskList's
  // admin-tier branch filter already works.
  if (isAdminTier) {
    const unassigned = await prisma.task.count({
      where: { assignedToId: null, priority: "high", status: { in: ["todo", "in_progress"] }, ...branchWhere(access) },
    });
    if (unassigned > 0) {
      items.push({
        id: "task-unassigned-high-priority", area: "task", kind: "view", priority: "high",
        title: `${unassigned} high-priority task${unassigned === 1 ? " has" : "s have"} no one assigned`,
        detail: "Assign an owner so these don't fall through the cracks.",
        viewHref: "/tasks-goals/tasks?view=all",
      });
    }
  }

  const dismissed = await getDismissedItemKeys(user.id);
  return items.filter((i) => !dismissed.has(i.id));
}

// Both detail actions re-check the SAME visibility rule their list views (getTaskList/
// getGoalList) already apply — module permission alone isn't enough here, since every role
// has "tasks:view"/"goals:view" by default. Without this, a non-admin could fetch another
// user's task (or a goal scoped to a branch they can't access) by guessing/enumerating an id,
// even though the list UI would never show it to them. See spec's own "URL manipulation cannot
// bypass access" requirement.
export async function getTaskDetailAction(id: string) {
  const user = await requirePermission("tasks", "view");
  const task = await getTaskDetail(id);
  if (!task) return null;
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey);
  if (!isAdminTier && task.assignedToId !== user.id && task.createdById !== user.id) return null;
  if (task.branchId) {
    const access = await getBranchAccess(user.id, user.roleRef?.key);
    if (!canAccessBranch(access, task.branchId)) return null;
  }
  return task;
}

export async function getGoalDetailAction(id: string) {
  const user = await requirePermission("goals", "view");
  const goal = await getGoalDetail(id);
  if (!goal) return null;
  if (goal.branchId) {
    const access = await getBranchAccess(user.id, user.roleRef?.key);
    if (!canAccessBranch(access, goal.branchId)) return null;
  }
  return goal;
}

// Same re-check as getGoalDetailAction (branch access isn't implied by "goals:view" alone) —
// the activity log is a goal-scoped detail, not a company-wide list, so it gets the identical
// per-record access check rather than trusting the caller already passed it once elsewhere.
export async function getGoalActivityLogAction(id: string) {
  const user = await requirePermission("goals", "view");
  const goal = await getGoalDetail(id);
  if (!goal) return [];
  if (goal.branchId) {
    const access = await getBranchAccess(user.id, user.roleRef?.key);
    if (!canAccessBranch(access, goal.branchId)) return [];
  }
  return getGoalActivityLog(id);
}

// Active users for the "Assigned To" / "Responsible" pickers — name + role label, matching the
// same minimal shape used elsewhere in the app for a user picker.
export async function getAssignableUsers() {
  await requirePermission("tasks", "view");
  const users = await prisma.user.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, roleRef: { select: { name: true } } },
  });
  return users.map((u) => ({ id: u.id, name: u.name, roleName: u.roleRef.name }));
}

// Feeds CreateTaskWizard's "Related Product" picker — a plain link (Task.linkedRecordType/Id/
// Label), never a quantity/stock-receipt concern, so this deliberately does NOT reuse
// ProductQuickEntry (oriented around creating stock receipts) or getProductOptionsForDailyReport
// (gated on daily-reports:view, the wrong permission for a Tasks user).
export async function getProductOptionsForTasks() {
  await requirePermission("tasks", "view");
  return prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
}

// Feeds FarajAIPanel's suggested-task card — bundles the 3 option lists CreateTaskWizard needs
// into one call, fetched lazily only once a chat answer actually includes a suggestedTask (see
// FarajAIPanel's own effect), mirroring ReportWizard's getProductOptionsForDailyReport
// lazy-fetch-while-modal-is-open precedent rather than threading these lists through every page.
export async function getTaskWizardOptions() {
  const [users, branches, suppliers] = await Promise.all([
    getAssignableUsers(),
    (async () => {
      const user = await requirePermission("tasks", "view");
      const access = await getBranchAccess(user.id, user.roleRef?.key);
      return prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
    })(),
    prisma.supplier.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return { users, branches, suppliers };
}

// Feeds the Dashboard's Tasks & Reminders right-side drawer — lazy-fetched only once the drawer
// is actually opened (same precedent as getTaskWizardOptions above), bundling everything the
// drawer needs in one round trip: the caller's full authorized task list (exactly what
// /tasks-goals/tasks itself fetches via getTaskList — no separate/duplicated query), the
// create/edit wizard's option lists (via getTaskWizardOptions, reused as-is), and the same flat
// permission checks that page's own server component already computes.
export async function getTasksDrawerData() {
  const user = await requirePermission("tasks", "view");
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(user.roleRef?.key as RoleKey);
  const [access, canCreate, canEdit, canDelete, canComplete] = await Promise.all([
    getBranchAccess(user.id, user.roleRef?.key),
    hasPermission(user.id, "tasks", "create"),
    hasPermission(user.id, "tasks", "edit"),
    hasPermission(user.id, "tasks", "delete"),
    hasPermission(user.id, "tasks", "approve"),
  ]);
  // Reused verbatim from the full Tasks & Reminders page (getManagementSuggestions +
  // ManagementSuggestions component) — the exact "detected issue -> recommended action ->
  // Create Task" pipeline the drawer's own suggestion section below builds on, not a second copy
  // of it. See ManagementSuggestions.tsx's own comment: read-only, never auto-creates anything.
  const [tasks, options, allManagementSuggestions] = await Promise.all([
    getTaskList(user.id, isAdminTier, access, {}),
    getTaskWizardOptions(),
    getManagementSuggestions(access),
  ]);
  // Dashboard-only filter — three item types are dropped HERE, not from getManagementSuggestions
  // itself (that function is untouched and still returns all of them for its other caller, the
  // full Tasks & Goals page, which has no Smart Alerts equivalent of its own):
  //   - "reports-missing" duplicates the Dashboard's own Smart Alerts "Daily Reports" alert
  //     (lib/smartAlerts.ts), which is now the Dashboard's single source for that fact.
  //   - "supplier-balance" duplicates Smart Alerts' "Supplier Payments" alert — same underlying
  //     getSuppliersWithBalances() data, just a different framing (worst supplier vs. a count +
  //     total), so showing both here would present the same real issue as two disagreeing facts.
  //   - "task-overdue" duplicates the Manual Tasks section immediately below this same panel
  //     (TasksRemindersPanel's own Overdue group already lists the exact same tasks by name).
  // Every other suggestion type (branch-low-collection, inventory-low-stock, goal-at-risk,
  // task-unassigned-high-priority) covers something Smart Alerts and Manual Tasks don't, so it
  // stays exactly as getManagementSuggestions produced it.
  const DASHBOARD_DUPLICATE_SUGGESTION_IDS = new Set(["reports-missing", "supplier-balance", "task-overdue"]);
  const managementSuggestions = allManagementSuggestions.filter((s) => !DASHBOARD_DUPLICATE_SUGGESTION_IDS.has(s.id));
  return { tasks, ...options, managementSuggestions, currentUserId: user.id, isAdminTier, canCreate, canEdit, canDelete, canComplete };
}

// Feeds CreateTaskWizard's "Related Business Goal" picker — gated on BOTH tasks:view (the
// caller must be able to create/edit tasks at all) AND goals:view (linking a task to a goal
// shouldn't expose goal names to someone unauthorized to see goals at all), and branch-scoped
// the same way every other goal list already is.
export async function getGoalOptionsForTasks() {
  const user = await requirePermission("tasks", "view");
  if (!(await hasPermission(user.id, "goals", "view"))) return [];
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const goals = await getGoalList(access.allBranches ? null : access.branchIds, {});
  return goals.map((g) => ({ id: g.id, name: g.name }));
}

// ---- Branch-to-Branch Payment (2026-09-23) ----
// ONE canonical BranchToBranchPayment per transfer (see its own schema comment) — never a
// BranchPayment for each side, never a Give Cash. Same permission tier, branch-access check,
// amount/rate validation, advisory-lock duplicate guard and pending -> approved lifecycle as a
// Branch Payment; the accounting effect (both balances, via foldBranchGoodsBalance's transfer
// terms) applies exactly once, on approval. No Cash Ledger / Available Cash effect at all — value
// moved between two branch accounts, none of it through Head Office cash.

export type BranchToBranchInput = {
  fromBranchId: string; toBranchId: string; date: string; amountCdf: number; amountUsd: number; exchangeRate: number;
  method: string; referenceNumber: string; notes: string;
  // Optional bank / transaction charges (2026-10-30) — a company cost, booked as an expense when the transfer is approved.
  charges?: number; chargesCurrency?: string;
};

export async function createBranchToBranchPayment(input: BranchToBranchInput) {
  const user = await requirePermission("branches", "create");
  const futureDateError = await futureTransactionDateError(input.date); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.fromBranchId || !input.toBranchId) return { ok: false, error: "Select both branches." };
  if (input.fromBranchId === input.toBranchId) return { ok: false, error: "The two branches must be different." };
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const [from, to] = await Promise.all([prisma.branch.findUnique({ where: { id: input.fromBranchId } }), prisma.branch.findUnique({ where: { id: input.toBranchId } })]);
  if (!from || !to) return { ok: false, error: "Branch not found." };
  for (const id of [input.fromBranchId, input.toBranchId]) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, id);
    if (branchError) return branchError;
  }
  const date = parseBusinessDate(input.date);
  let t;
  try {
    t = await withAdvisoryLock(LOCK.CREATE_DEDUP, input.fromBranchId, async (tx) => {
      const dup = await tx.branchToBranchPayment.findFirst({ where: { fromBranchId: input.fromBranchId, toBranchId: input.toBranchId, date, amountCdf, amountUsd, createdAt: { gte: recentSubmitWindow() } } });
      if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
      return tx.branchToBranchPayment.create({
        data: {
          fromBranchId: input.fromBranchId, toBranchId: input.toBranchId, date, amountCdf, amountUsd, exchangeRate,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "", createdById: user.id,
          charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency,
        },
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  await audit(user.id, "create", "BranchToBranchPayment", `${branchToBranchNumber(t.seq)}: ${from.name} → ${to.name} · ${describeBranchPaymentAmounts(amountCdf, amountUsd)} @ ${exchangeRate} · ${fmtDate(t.date)}${t.referenceNumber ? ` · ref ${t.referenceNumber}` : ""} (pending)`);
  revalidateBranchAccounts();
  return { ok: true, id: t.id };
}

function branchTransferSnapshot(row: { fromBranchId: string; toBranchId: string; date: Date; amountCdf: number; amountUsd: number; exchangeRate: number; method: string; referenceNumber: string; notes: string; charges: number; chargesCurrency: string }) {
  return {
    fromBranchId: row.fromBranchId, toBranchId: row.toBranchId, date: fmtDateInput(row.date), amountCdf: row.amountCdf, amountUsd: row.amountUsd, exchangeRate: row.exchangeRate,
    method: row.method, referenceNumber: row.referenceNumber, notes: row.notes, charges: row.charges, chargesCurrency: row.chargesCurrency,
  };
}

export type BranchToBranchUpdateInput = BranchToBranchInput & { id: string; version: number };

// Edit a Branch-to-Branch transfer WHILE IT IS STILL PENDING (2026-11-02). Same rules as updateBranchPayment: branches:edit permission, access to BOTH the
// current and the new branches, the same field validation as a new transfer, and a compare-and-set on `version` + pending + unlocked inside the same advisory
// lock the create/approve paths use — so an approval (or another edit) that landed first makes this save fail with the stale-version message instead of
// overwriting it. An approved/locked transfer is refused (unapprove it first). Nothing moves until approval, so no balance or cash is touched here; approval
// re-applies the (edited) transfer exactly once. Audited with before/after snapshots.
export async function updateBranchToBranchPayment(input: BranchToBranchUpdateInput) {
  const { user, ownOnly } = await requireBranchTxnEditor("edit");
  const futureDateError = await futureTransactionDateError(input.date, { model: "branchToBranchPayment", id: input.id }); // FUTURE TRANSACTION DATE POLICY — lib/futureDatePolicy.ts
  if (futureDateError) return { ok: false, error: futureDateError };
  const amountCdf = Number(input.amountCdf) || 0;
  const amountUsd = Number(input.amountUsd) || 0;
  const exchangeRate = Number(input.exchangeRate) || 0;
  if (!input.fromBranchId || !input.toBranchId) return { ok: false, error: "Select both branches." };
  if (input.fromBranchId === input.toBranchId) return { ok: false, error: "The two branches must be different." };
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { ok: false, error: amountError };
  const chargesCheck = normalizePaymentCharges(input, paymentCurrencies(amountCdf, amountUsd), defaultChargeCurrency(amountCdf, amountUsd));
  if (!chargesCheck.ok) return { ok: false, error: chargesCheck.error };
  const existing = await prisma.branchToBranchPayment.findUnique({ where: { id: input.id } });
  if (!existing) return { ok: false, error: "Transfer not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["pending"], "edit"); if (own) return own; }
  if (existing.locked || existing.status !== "pending") return { ok: false, error: "This transfer is approved and locked. Unapprove it first to make changes." };
  const [from, to] = await Promise.all([prisma.branch.findUnique({ where: { id: input.fromBranchId } }), prisma.branch.findUnique({ where: { id: input.toBranchId } })]);
  if (!from || !to) return { ok: false, error: "Branch not found." };
  for (const id of new Set([existing.fromBranchId, existing.toBranchId, input.fromBranchId, input.toBranchId])) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, id);
    if (branchError) return branchError;
  }
  const date = parseBusinessDate(input.date);
  try {
    await withAdvisoryLock(LOCK.CREATE_DEDUP, input.fromBranchId, async (tx) => {
      const claim = await tx.branchToBranchPayment.updateMany({
        where: { id: input.id, version: input.version, status: "pending", locked: false },
        data: {
          fromBranchId: input.fromBranchId, toBranchId: input.toBranchId, date, amountCdf, amountUsd, exchangeRate,
          method: input.method || "Cash", referenceNumber: input.referenceNumber || "", notes: input.notes || "",
          charges: chargesCheck.charges, chargesCurrency: chargesCheck.chargesCurrency, version: { increment: 1 },
        },
      });
      if (claim.count === 0) throw new RejectedError(STALE_VERSION_ERROR);
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  const t = await prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id: input.id } });
  await auditChange(user.id, "update", "BranchToBranchPayment", `${branchToBranchNumber(t.seq)}: ${from.name} → ${to.name} · ${describeBranchPaymentAmounts(amountCdf, amountUsd)} @ ${exchangeRate} · ${fmtDate(t.date)}`, branchTransferSnapshot(existing), branchTransferSnapshot(t));
  revalidateBranchAccounts();
  return { ok: true, id: t.id };
}

export async function approveBranchToBranchPayment(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchToBranchPayment.findUnique({ where: { id }, include: { fromBranch: true, toBranch: true } });
  if (!existing) return { ok: false, error: "Transfer not found." };
  for (const bid of [existing.fromBranchId, existing.toBranchId]) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, bid);
    if (branchError) return branchError;
  }
  let before = { from: { balanceCdf: 0, balanceUsd: 0 }, to: { balanceCdf: 0, balanceUsd: 0 } };
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  try {
    // Locked on the FROM branch's goods-balance key (the same LOCK.BRANCH_GOODS_BALANCE a Branch
    // Payment approval takes) — one transaction, applied exactly once.
    await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.fromBranchId, async (tx) => {
      const current = await tx.branchToBranchPayment.findUnique({ where: { id } });
      if (!current) throw new RejectedError("Transfer not found.");
      if (current.status === "approved") throw new RejectedError("This transfer was already approved.");
      before = { from: await getBranchGoodsBalanceOnly(current.fromBranchId, tx), to: await getBranchGoodsBalanceOnly(current.toBranchId, tx) };
      // version in the claim: an edit (updateBranchToBranchPayment, 2026-11-02) that committed between the read above and this claim makes the approval fail instead of approving figures the approver never saw.
      const claim = await tx.branchToBranchPayment.updateMany({ where: { id, status: "pending", version: current.version }, data: { status: "approved", locked: true, approvedById: user.id, approvedAt: new Date(), version: { increment: 1 } } });
      if (claim.count === 0) throw new RejectedError("This transfer was changed or approved by someone else — refresh and try again.");
      // Payment CHARGES (2026-10-30): ONE linked expense, this same transaction — the transfer itself still has no cash effect; only the fee does.
      chargeSync = await syncPaymentChargeExpense(tx, {
        sourceType: "branchToBranchPayment", sourceId: id, charges: current.charges, currency: current.chargesCurrency as ChargeCurrency,
        // The SENDING branch pays the transfer's charge (2026-12-07); the receiving branch gets the amount, nothing else.
        date: current.date, ...chargeFundingFor("branchToBranchPayment", current), method: current.method, reference: current.referenceNumber || branchToBranchNumber(current.seq),
        label: `Branch transfer ${branchToBranchNumber(current.seq)} · ${existing.fromBranch.name} → ${existing.toBranch.name}`, userId: user.id,
      });
    });
  } catch (err) {
    if (err instanceof RejectedError) return { ok: false, error: err.message };
    throw err;
  }
  const [afterFrom, afterTo] = await Promise.all([getBranchGoodsBalanceOnly(existing.fromBranchId), getBranchGoodsBalanceOnly(existing.toBranchId)]);
  await auditChargeSync(user.id, chargeSync, `${existing.fromBranch.name} → ${existing.toBranch.name} · ${branchToBranchNumber(existing.seq)} · ${money(existing.charges, existing.chargesCurrency as "CDF" | "USD")}`);
  await audit(user.id, "approve", "BranchToBranchPayment",
    `${branchToBranchNumber(existing.seq)}: ${existing.fromBranch.name} → ${existing.toBranch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)} · ${existing.fromBranch.name} ${money(before.from.balanceCdf, "CDF")} → ${money(afterFrom.balanceCdf, "CDF")} · ${existing.toBranch.name} ${money(before.to.balanceCdf, "CDF")} → ${money(afterTo.balanceCdf, "CDF")}`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function unapproveBranchToBranchPayment(id: string) {
  const user = await requirePermission("branches", "approve");
  const existing = await prisma.branchToBranchPayment.findUnique({ where: { id }, include: { fromBranch: true, toBranch: true } });
  if (!existing) return { ok: false, error: "Transfer not found." };
  for (const bid of [existing.fromBranchId, existing.toBranchId]) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, bid);
    if (branchError) return branchError;
  }
  let chargeSync: ChargeSync = { action: "none", expenseId: null, seq: null };
  await withAdvisoryLock(LOCK.BRANCH_GOODS_BALANCE, existing.fromBranchId, async (tx) => {
    await tx.branchToBranchPayment.update({ where: { id }, data: { status: "pending", locked: false, approvedById: null, approvedAt: null, version: { increment: 1 } } });
    chargeSync = await cancelPaymentChargeExpense(tx, "branchToBranchPayment", id, user.id); // the charges stop counting with the transfer
  });
  await auditChargeSync(user.id, chargeSync, `${existing.fromBranch.name} → ${existing.toBranch.name} · ${branchToBranchNumber(existing.seq)}`);
  await audit(user.id, "unapprove", "BranchToBranchPayment", `${branchToBranchNumber(existing.seq)}: ${existing.fromBranch.name} → ${existing.toBranch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)}`);
  revalidateBranchAccounts();
  return { ok: true };
}

// Pending only — an approved transfer must be unapproved first (same asymmetry as Branch Payment).
export async function deleteBranchToBranchPayment(id: string, password: string) {
  const { user, ownOnly } = await requireBranchTxnEditor("delete");
  if (!(await verifyOwnPassword(user, password))) return { ok: false, error: WRONG_PASSWORD_ERROR };
  const existing = await prisma.branchToBranchPayment.findUnique({ where: { id }, include: { fromBranch: true, toBranch: true } });
  if (!existing) return { ok: false, error: "Transfer not found." };
  { const own = ownPendingError(ownOnly, user.id, existing, ["pending"], "delete"); if (own) return own; }
  if (existing.status === "approved") return { ok: false, error: "Unapprove this transfer before deleting it." };
  for (const bid of [existing.fromBranchId, existing.toBranchId]) {
    const branchError = await checkBranchAccess(user.id, user.roleRef?.key, bid);
    if (branchError) return branchError;
  }
  const gone = await prisma.$transaction(async (tx) => {
    const r = await tx.branchToBranchPayment.deleteMany({ where: { id, status: { not: "approved" } } });
    if (r.count > 0) await removeCancelledChargeExpense(tx, "branchToBranchPayment", id);
    return r;
  });
  if (gone.count === 0) return { ok: false, error: STALE_VERSION_ERROR };
  await audit(user.id, "delete", "BranchToBranchPayment", `${branchToBranchNumber(existing.seq)}: ${existing.fromBranch.name} → ${existing.toBranch.name} · ${describeBranchPaymentAmounts(existing.amountCdf, existing.amountUsd)} · ${fmtDate(existing.date)}`);
  revalidateBranchAccounts();
  return { ok: true };
}

export async function getBranchToBranchPage(offset: number, filters: BranchToBranchExportFilters = {}): Promise<{ items: BranchTransferRow[]; hasMore: boolean }> {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const rows = await fetchBranchTransfers(filters, access, { skip: offset, take: SUPPLIER_LIST_PAGE_SIZE + 1 });
  return { items: rows.slice(0, SUPPLIER_LIST_PAGE_SIZE), hasMore: rows.length > SUPPLIER_LIST_PAGE_SIZE };
}

export async function getBranchToBranchExportData(filters: BranchToBranchExportFilters = {}): Promise<{ totalCdf: number; totalUsd: number; rows: BranchTransferRow[] }> {
  const user = await requirePermission("branches", "view");
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const rows = await fetchBranchTransfers(filters, access, { take: SUPPLIER_LIST_EXPORT_CAP });
  let totalCdf = 0, totalUsd = 0;
  for (const r of rows) { totalCdf += r.amountCdf; totalUsd += r.amountUsd; }
  return { totalCdf, totalUsd, rows };
}
