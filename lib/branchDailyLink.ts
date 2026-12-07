import { syncCashCollectionCharge, cancelPaymentChargeExpense } from "./paymentCharges";
import { validRate, getActiveFinanceRate } from "./rateResolution";
import type { Prisma } from "@prisma/client";
import { parseBusinessDate } from "./format";
import { validateBothCurrencyPaymentAmounts, deriveBranchPaymentFlowDirection } from "./currencySettlementMath";
import { recentSubmitWindow, DUPLICATE_SUBMIT_ERROR } from "./dedup";

// Unifies Branch Payment and Daily Report into ONE branch/day reporting & approval pipeline,
// without touching either model's own pre-existing meaning:
//   - DailyReport.cashCdf/cashUsd stays "the branch's daily cash collection reporting figure,"
//     exactly as every existing dashboard/branch/reports/AI query already reads it — nothing
//     downstream needed to change (see the comment on DailyReport.branchPayments).
//   - BranchPayment.status/locked/amountCdf/amountUsd keeps meaning exactly what it always has
//     for the goods-ledger (foldBranchGoodsBalance's Outstanding-balance math) — this file never
//     touches that formula or its inputs.
// The link is BranchPayment.dailyReportId (nullable FK, onDelete: SetNull) — a payment either
// contributes to one report's total (and is unlinked, never deleted, if that link ever breaks)
// or stands alone. Every function here runs INSIDE an already-open transaction (always called
// from inside a withAdvisoryLock(LOCK.CREATE_DEDUP / LOCK.BRANCH_GOODS_BALANCE, branchId, ...)
// block in app/actions.ts), so no locking of its own is needed.

export const BRANCH_PAYMENT_SOURCE = "Branch Payment";

type Tx = Prisma.TransactionClient;

export type LinkOutcome = { dailyReportId: string | null; note: string | null };

// A plain re-export of THE canonical business-date parser (lib/format.ts) under this module's
// own established name — every create/update action in this codebase (createDailyReport,
// createBranchPayment, etc.) constructs its own `date` field via parseBusinessDate directly now,
// so this function currently has no callers, but is kept (rather than duplicating the parsing
// logic here) for any future caller that needs a Date matching DailyReport.date's own convention.
export function businessDate(dateInput: string): Date {
  return parseBusinessDate(dateInput);
}

// Called when a NEW Branch Payment is being created for branchId/date, amountCdf/amountUsd
// already validated by the caller. Decides whether this payment should:
//   1. Create a brand-new, payment-sourced Daily Report (no report exists yet for this
//      branch/date) — the common case for a branch whose only "reporting" this day is a payment.
//   2. Roll into an EXISTING payment-sourced report that's still pending (a second/third payment
//      the same day — see BranchPayment.dailyReportId's own comment: never blocked, always
//      folded in) — the report's total is recomputed by the caller via
//      recomputeLinkedDailyReportTotals after the payment row is actually created.
//   3. Stay standalone (unlinked) — a report already exists for this branch/date that is either
//      (a) locked/approved (a finalized, human-reviewed record — never silently mutated) or
//      (b) still pending but NOT payment-sourced (a genuine manually-typed report already in
//      flight — never silently blended with a system-computed number). Either way the payment
//      itself is still created normally and still fully participates in the goods ledger; it
//      just doesn't ALSO become part of that day's reporting total. `note` explains why.
export async function resolveBranchPaymentLink(tx: Tx, branchId: string, date: Date): Promise<LinkOutcome> {
  const existing = await tx.dailyReport.findUnique({ where: { branchId_date: { branchId, date } }, select: { id: true, source: true, locked: true, deletedAt: true } });

  if (!existing) return { dailyReportId: null, note: null }; // caller creates a fresh report
  // A trashed report still occupies the DB's @@unique([branchId, date]) slot (soft-delete, not a
  // real delete) — treating it like "no report" here would make the caller try to create a new
  // one and crash with a P2002 on that same constraint (this used to happen — see git history).
  if (existing.deletedAt) {
    // A trashed report that is ITSELF payment-sourced holds no independent human-authored
    // content — it's purely a rollup shell of whichever payments used to link to it (see this
    // file's own header comment). Trashing it never deletes those payments (onDelete: SetNull),
    // so by the time we get here it's just an empty husk blocking the unique slot for no reason —
    // safe to hard-delete and let the caller create a fresh linked report in its place, exactly
    // as if it had never existed. A genuinely manually-typed report in the trash is different —
    // that's real human-entered content the user may want to restore, so it keeps the
    // conservative note-only behavior below (matching createDailyReport's own block).
    if (existing.source === BRANCH_PAYMENT_SOURCE) {
      await tx.stockReceipt.deleteMany({ where: { reportId: existing.id } });
      await tx.dailyReport.delete({ where: { id: existing.id } });
      return { dailyReportId: null, note: null }; // caller creates a fresh report, payment links normally
    }
    return { dailyReportId: null, note: "Note: a Daily Report for this branch and date is in the Trash — this payment was recorded, but was not added to daily reporting (restore or permanently delete the trashed report first)." };
  }
  if (existing.locked) {
    return { dailyReportId: null, note: "Note: a Daily Report for this branch and date is already approved and locked — this payment was recorded, but was not added to daily reporting (already finalized)." };
  }
  if (existing.source !== BRANCH_PAYMENT_SOURCE) {
    return { dailyReportId: null, note: "Note: a Daily Report for this branch and date has already been submitted — this payment was recorded, but was not added to daily reporting (a manual report already exists for this date)." };
  }
  return { dailyReportId: existing.id, note: null };
}

// Recomputes a payment-sourced Daily Report's cashCdf/cashUsd as the exact sum of its currently-
// linked Branch Payments (any status — approval only ever gates whether the TOTAL counts toward
// the dashboard, exactly like a manually-typed report's own cashCdf; see syncApprovalToLinkedPayments/
// syncApprovalToLinkedReport for that gate). Called after any create/update/delete that changes
// which payments are linked to `dailyReportId`. If zero payments remain linked and the report is
// still payment-sourced and unlocked, the now-empty auto-created report is removed rather than
// left behind as a mysterious "0 CDF, pending" row — never touches a locked/approved report (an
// approved payment can't be deleted/unlinked without first being unapproved, so this path is only
// ever reached pre-approval) and never touches a report whose source isn't "Branch Payment" (a
// genuine manual report is never deleted by this file, only ever left alone).
// HISTORICAL RATE SNAPSHOT for a Daily Report's CDF revenue (2026-11-04). validRate is the shared one (lib/rateResolution.ts).
export { validRate };
// The applicable CDF-per-USD rate at the moment revenue is recorded: the rate entered on its Branch Payment when valid, else the company rate in force right now
// (newest ExchangeRate row), else null (no rate exists → the report's CDF stays unconverted). Called ONLY when the report has no snapshot yet and carries CDF —
// callers never pass it for a report that already has one, so a stored snapshot is immutable.
export async function captureRevenueRate(tx: Tx, preferred: unknown): Promise<number | null> {
  const own = validRate(preferred);
  if (own) return own;
  return getActiveFinanceRate(tx);
}

export async function recomputeLinkedDailyReportTotals(tx: Tx, dailyReportId: string): Promise<void> {
  const report = await tx.dailyReport.findUnique({ where: { id: dailyReportId }, select: { source: true, locked: true, exchangeRate: true, cashCdf: true } });
  if (!report || report.locked) return;

  const linked = await tx.branchPayment.findMany({ where: { dailyReportId }, select: { amountCdf: true, amountUsd: true, exchangeRate: true }, orderBy: { createdAt: "asc" } });
  if (linked.length === 0) {
    if (report.source === BRANCH_PAYMENT_SOURCE) {
      await tx.stockReceipt.deleteMany({ where: { reportId: dailyReportId } }); // mirrors createDailyReport's own resubmit cleanup; a payment-sourced report never has real receipts, but stays consistent with every other DailyReport delete path in this codebase.
      await tx.dailyReport.delete({ where: { id: dailyReportId } });
    }
    return;
  }
  const cashCdf = linked.reduce((a, p) => a + p.amountCdf, 0);
  const cashUsd = linked.reduce((a, p) => a + p.amountUsd, 0);
  // Snapshot the rate ONCE, the moment this report FIRST carries CDF (it had none before). Never overwritten afterwards, and never assigned to a report that already held CDF before this column existed.
  const snapshot = report.exchangeRate == null && report.cashCdf === 0 && cashCdf > 0 ? await captureRevenueRate(tx, linked.find((p) => p.amountCdf > 0)?.exchangeRate) : null;
  await tx.dailyReport.update({ where: { id: dailyReportId }, data: { cashCdf, cashUsd, version: { increment: 1 }, ...(snapshot ? { exchangeRate: snapshot } : {}) } });
}

// After approving a Daily Report (approveReport), every currently-linked, still-pending Branch
// Payment is approved in the same batch — "single approval status," not two independent ones.
// After unlocking one (unlockReport), the same set is reverted back to pending. Deliberately
// does NOT re-check branches:approve here — the caller already required daily-reports:approve to
// reach this point, and propagating that one already-authorized action's consequence to a linked
// record is not a second user-facing approval surface (see this file's own header comment and
// the "do not introduce a second approval permission system" requirement this satisfies).
export async function syncApprovalToLinkedPayments(tx: Tx, dailyReportId: string, approved: boolean, userId: string): Promise<void> {
  // A payment approved or reversed through its report books or cancels its charge exactly as its own approval does (2026-12-07).
  const rows = await tx.branchPayment.findMany({ where: { dailyReportId, status: approved ? "pending" : "approved" }, include: { branch: { select: { name: true } } } });
  for (const row of rows) {
    await tx.branchPayment.update({
      where: { id: row.id },
      data: approved ? { status: "approved", locked: true, approvedById: userId, approvedAt: new Date() } : { status: "pending", locked: false, approvedById: null, approvedAt: null },
    });
    if (approved) await syncCashCollectionCharge(tx, row, row.branch.name, userId);
    else await cancelPaymentChargeExpense(tx, "branchPayment", row.id, userId);
  }
}

// The reverse direction — approving/unapproving an INDIVIDUAL Branch Payment from ITS OWN
// existing approval action (Branch Accounts' pre-existing approve button, gated by
// branches:approve, untouched otherwise). A linked report is only auto-approved once ALL of its
// linked payments are approved (never on the first of several — its total includes amounts from
// payments nobody has reviewed yet); un-approving any ONE linked payment always reverts the
// report back to pending, since "all linked payments approved" is no longer true. A report with
// exactly one linked payment (the common case) behaves simply: that payment's own approve/
// unapprove immediately drives the report's status too.
export async function syncApprovalToLinkedReport(tx: Tx, dailyReportId: string, approved: boolean, userId: string): Promise<void> {
  const report = await tx.dailyReport.findUnique({ where: { id: dailyReportId }, select: { status: true, locked: true } });
  if (!report) return;

  if (!approved) {
    if (report.status === "approved") {
      await tx.dailyReport.update({ where: { id: dailyReportId }, data: { status: "pending", locked: false, approvedAt: null, approvedById: null, version: { increment: 1 } } });
    }
    return;
  }
  if (report.status === "approved") return;
  const stillPending = await tx.branchPayment.count({ where: { dailyReportId, status: "pending" } });
  if (stillPending > 0) return; // other linked payments still awaiting individual review
  await tx.dailyReport.update({ where: { id: dailyReportId }, data: { status: "approved", locked: true, approvedAt: new Date(), approvedById: userId, version: { increment: 1 } } });
}

// Daily Report's own Branch Payment step (2026-09-19 "Daily Report Stock Receipt + Branch Payment
// Flow") — called from createDailyReport (app/actions.ts) for a report it is ALREADY creating in
// the same transaction, so unlike createBranchPayment this never needs resolveBranchPaymentLink's
// own find-or-create search: the caller already knows dailyReportId. Reuses the exact same
// validation/currency math createBranchPayment (the standalone Branch Payment form's action) uses
// — never a second, parallel calculation — so a payment made through either surface behaves
// identically and shows up identically under Branch Payments/foldBranchGoodsBalance. Deliberately
// does NOT reuse createBranchPayment's own "branches:create" permission gate: a Branch Manager
// legitimately submits their OWN branch's Daily Report via "daily-reports:create" but has no
// "branches" grant at all (see ROLE_DEFAULTS.branch_manager in lib/permissionTypes.ts) —
// requiring "branches:create" here would lock branch managers out of their own report, so the
// caller (createDailyReport) applies its own, already-correct permission check instead.
// Daily Report admin edit — the "don't overwrite a linked payment's own numbers" guard
// (2026-09-19 "Final Consistency Fix — Daily Report Linked Branch Payment"). A report with one or
// more linked Branch Payments has its cashCdf/cashUsd kept in sync with those payments' own
// amounts by recomputeLinkedDailyReportTotals above — the ONE canonical source. A plain pure
// function (no DB access) so updateDailyReport's actual decision is directly unit-testable, not
// just re-implemented in a test. Returns an empty object (omit cashCdf/cashUsd from the update
// entirely) when linked — never writes a stale/attempted value, and never touches the
// BranchPayment row itself; this is purely "what does the DailyReport.update `data` object
// contain," nothing about the payment.
export function dailyReportCashUpdateData(hasLinkedPayment: boolean, cashCdf: number, cashUsd: number): { cashCdf?: number; cashUsd?: number } {
  return hasLinkedPayment ? {} : { cashCdf, cashUsd };
}

export async function createLinkedBranchPaymentForReport(
  tx: Tx, userId: string, branchId: string, date: Date,
  payment: { amountCdf: number; amountUsd: number; exchangeRate: number; method: string; referenceNumber: string; notes: string },
  dailyReportId: string,
): Promise<{ error: string } | { amountCdf: number; amountUsd: number }> {
  const amountCdf = Number(payment.amountCdf) || 0;
  const amountUsd = Number(payment.amountUsd) || 0;
  const exchangeRate = Number(payment.exchangeRate) || 0;
  const amountError = validateBothCurrencyPaymentAmounts(amountCdf, amountUsd, exchangeRate);
  if (amountError) return { error: amountError };
  const dup = await tx.branchPayment.findFirst({ where: { branchId, date, amountCdf, amountUsd, createdAt: { gte: recentSubmitWindow() } } });
  if (dup) return { error: DUPLICATE_SUBMIT_ERROR };
  // Same constant rule the standalone Branch Payment form uses (see
  // deriveBranchPaymentFlowDirection's own comment, lib/currencySettlementMath.ts) — the Daily
  // Report wizard's Branch Payment step must never compute this differently.
  const flowDirection = deriveBranchPaymentFlowDirection();
  await tx.branchPayment.create({
    data: {
      branchId, date, amountCdf, amountUsd, settlementDirection: "both", flowDirection, exchangeRate,
      method: payment.method || "Cash", referenceNumber: payment.referenceNumber || "", notes: payment.notes || "",
      createdById: userId, dailyReportId,
    },
  });
  return { amountCdf, amountUsd };
}
