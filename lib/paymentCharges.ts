// PAYMENT CHARGES — the server half (2026-10-30). The ONE implementation every payment workflow (Supplier, Declarer, Transport, "Other" driver
// payment) shares; nothing else in the app creates or reverses a charge.
//
// ACCOUNTING. The principal payment moves its own balance exactly as before. The charges are a SEPARATE cost: at APPROVAL they become one linked
// CompanyExpense — General Expense (no branch-balance effect), category "Operating Expenses" (2026-11-17; was "Bank & Transaction Charges"), status approved — and that expense row IS the
// cash outflow (getCashLedger / getAvailableCash already fold every approved general expense). So cash falls by payment + charges, the charge is a
// separate ledger line, it shows in Manage Expenses, the Expenses Report, the General Report and the Cash Flow, and it is counted once because the
// payment itself never also deducts it. (A BRANCH-PAID payment is the exception to "cash": see chargeFunding below.) Draft/pending payments create nothing. UNAPPROVE cancels the expense (the cancelled row counts nowhere and
// keeps the history); approving again REUSES the same row. CompanyExpense (sourceType, sourceId) is UNIQUE, so no retry can create a second one.
import type { Prisma } from "@prisma/client";
import type { ChargeCurrency } from "./paymentChargesMath";
import { branchPaymentNumber } from "./format";

export const PAYMENT_CHARGES_CATEGORY = "Operating Expenses";
// FUNDING (2026-12-07). A charge is part of its payment's transaction, so it is paid from the same money: a payment made with a branch's own money puts the charge on THAT branch
// (CompanyExpense.paidByBranchId, the General Expense rule), converted to the other currency at the payment's own rate exactly like the principal, and company cash does not move.
// No branch (or a stored company-cash treatment) = company cash, the branch kept only as the reference it already was.
export function chargeFunding(payment: { branchId: string | null; affectsBranchBalance: boolean; exchangeRate: number | null }) {
  return payment.affectsBranchBalance && payment.branchId
    ? { branchId: null, paidByBranchId: payment.branchId, exchangeRate: payment.exchangeRate || null }
    : { branchId: payment.branchId, paidByBranchId: null, exchangeRate: null };
}

// THE funding-source rule, per payment type (owner's final rules, 2026-12-07). Every approval route asks here; no handler decides for itself.
//   Supplier, Declarer, Transport, Driver: a selected branch's money pays amount and charge; no branch = company cash.
//   Cash Collection and Branch to Branch: the SENDING branch pays the charge. Give Cash: the company sends, so the company pays amount and charge.
// A Transport / driver charge carries its payment's saved rate (2026-12-08); a payment saved before that has none, so its charge reduces the branch in its own currency only. A legacy "company pays the branch" collection is company cash.
export type ChargeFundingRow = { branchId?: string | null; fromBranchId?: string | null; affectsBranchBalance?: boolean; flowDirection?: string; exchangeRate?: number | null };
export function chargeFundingFor(sourceType: PaymentSourceType, row: ChargeFundingRow) {
  const branchId = row.branchId ?? null, exchangeRate = row.exchangeRate ?? null;
  switch (sourceType) {
    case "supplierPayment":
    case "declarerPayment":
      return chargeFunding({ branchId, affectsBranchBalance: !!row.affectsBranchBalance, exchangeRate });
    case "transportPayment":
    case "driverPayment":
      return { branchId: null, paidByBranchId: row.affectsBranchBalance ? branchId : null, exchangeRate };
    case "branchPayment":
      return chargeFunding({ branchId, affectsBranchBalance: row.flowDirection !== "us_to_branch", exchangeRate });
    case "branchCashGiven":
      return { branchId, paidByBranchId: null, exchangeRate: null };
    case "branchToBranchPayment":
      return chargeFunding({ branchId: row.fromBranchId ?? null, affectsBranchBalance: true, exchangeRate });
  }
}

// A Cash Collection's charge, booked the same way by its own approval and by a Daily Report approval that approves it along with the report.
export function syncCashCollectionCharge(tx: Prisma.TransactionClient, p: { id: string; seq: number; branchId: string; flowDirection: string; exchangeRate: number | null; charges: number; chargesCurrency: string; date: Date; method: string; referenceNumber: string }, branchName: string, userId: string) {
  return syncPaymentChargeExpense(tx, {
    sourceType: "branchPayment", sourceId: p.id, charges: p.charges, currency: p.chargesCurrency as ChargeCurrency,
    date: p.date, ...chargeFundingFor("branchPayment", p), method: p.method, reference: p.referenceNumber || branchPaymentNumber(p.seq),
    label: `Cash Collection ${branchPaymentNumber(p.seq)} · ${branchName}`, userId,
  });
}

// Deleting a payment takes its already-cancelled charge row with it, so nothing is left pointing at a record that no longer exists. Call INSIDE the delete transaction.
export async function removeCancelledChargeExpense(tx: Prisma.TransactionClient, sourceType: PaymentSourceType, sourceId: string): Promise<void> {
  await tx.companyExpense.deleteMany({ where: { sourceType, sourceId, status: "cancelled" } });
}

// The financial reset wipes a whole kind of payment: its charge rows go in the same transaction, so none outlives its payment.
export async function removeAllChargeExpenses(tx: Prisma.TransactionClient, sourceType: PaymentSourceType): Promise<void> {
  await tx.companyExpense.deleteMany({ where: { sourceType } });
}

// The pre-2026-11-17 name — kept only so scripts/reclassifyPaymentCharges.ts and audits can find historical rows; never assigned to new charges.
export const LEGACY_PAYMENT_CHARGES_CATEGORY = "Bank & Transaction Charges";
export type PaymentSourceType = "supplierPayment" | "declarerPayment" | "transportPayment" | "driverPayment" | "branchPayment" | "branchCashGiven" | "branchToBranchPayment";
export type ChargeSync = { action: "created" | "updated" | "cancelled" | "none"; expenseId: string | null; seq: number | null };

async function chargesCategoryId(tx: Prisma.TransactionClient, userId: string): Promise<string> {
  const existing = await tx.expenseCategory.findUnique({ where: { name: PAYMENT_CHARGES_CATEGORY }, select: { id: true, status: true } });
  if (existing) {
    // An archived category must not block the books: reactivate it (the name is the system's own).
    if (existing.status !== "Active") await tx.expenseCategory.update({ where: { id: existing.id }, data: { status: "Active" } });
    return existing.id;
  }
  const created = await tx.expenseCategory.upsert({
    where: { name: PAYMENT_CHARGES_CATEGORY }, update: {},
    create: { name: PAYMENT_CHARGES_CATEGORY, description: "Operating expenses, including bank and transaction charges paid with payments (created automatically from approved payments)", createdById: userId },
  });
  return created.id;
}

export type PaymentChargeSource = {
  sourceType: PaymentSourceType; sourceId: string;
  charges: number; currency: ChargeCurrency;
  date: Date; branchId: string | null; method: string; reference: string; label: string; userId: string;
  // The branch whose OWN money paid the principal (2026-12-03): the charge is part of the same transaction, so it is paid from the same source — a branch-paid payment's charge reduces THAT branch
  // (CompanyExpense.paidByBranchId, the General Expense rule) and leaves company cash alone; null = company cash, exactly as before.
  paidByBranchId: string | null;
  // The payment's own rate — stored only on a branch-paid charge (see chargeFunding).
  exchangeRate?: number | null;
};

// Call INSIDE the approval transaction, right after the payment's own pending→approved claim succeeded.
export async function syncPaymentChargeExpense(tx: Prisma.TransactionClient, p: PaymentChargeSource): Promise<ChargeSync> {
  const where = { sourceType_sourceId: { sourceType: p.sourceType, sourceId: p.sourceId } };
  const existing = await tx.companyExpense.findUnique({ where, select: { id: true, seq: true, status: true } });
  if (!(p.charges > 0)) {
    // A payment edited to 0 charges (while pending) — nothing to record, and nothing stale left counting.
    if (existing && existing.status === "approved") {
      await tx.companyExpense.update({ where: { id: existing.id }, data: { status: "cancelled", approvedById: null, approvedAt: null, cancelledById: p.userId, cancelledAt: new Date(), cancellationReason: "Payment has no charges" } });
      return { action: "cancelled", expenseId: existing.id, seq: existing.seq };
    }
    return { action: "none", expenseId: existing?.id ?? null, seq: existing?.seq ?? null };
  }
  const categoryId = await chargesCategoryId(tx, p.userId);
  const now = new Date();
  const data = {
    date: p.date, categoryId, description: `Transaction charges — ${p.label}`, vendorName: "", branchId: p.branchId, currency: p.currency, amount: p.charges,
    paymentMethod: p.method || "Cash", notes: p.reference ? `Ref ${p.reference}` : "", exchangeRate: p.paidByBranchId ? p.exchangeRate ?? null : null, affectsBranchBalance: false, paidByBranchId: p.paidByBranchId, balanceEffect: "increase",
    status: "approved", submittedAt: now, approvedById: p.userId, approvedAt: now,
    rejectedById: null, rejectedAt: null, rejectionReason: "", cancelledById: null, cancelledAt: null, cancellationReason: "",
  };
  if (existing) {
    await tx.companyExpense.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } } });
    return { action: "updated", expenseId: existing.id, seq: existing.seq };
  }
  const row = await tx.companyExpense.create({ data: { ...data, sourceType: p.sourceType, sourceId: p.sourceId, createdById: p.userId } });
  return { action: "created", expenseId: row.id, seq: row.seq };
}

// Call INSIDE the unapprove transaction: the charges stop counting. Status-gated, so a repeat reverses nothing twice.
export async function cancelPaymentChargeExpense(tx: Prisma.TransactionClient, sourceType: PaymentSourceType, sourceId: string, userId: string): Promise<ChargeSync> {
  const existing = await tx.companyExpense.findUnique({ where: { sourceType_sourceId: { sourceType, sourceId } }, select: { id: true, seq: true } });
  if (!existing) return { action: "none", expenseId: null, seq: null };
  const claim = await tx.companyExpense.updateMany({
    where: { id: existing.id, status: "approved" },
    data: { status: "cancelled", approvedById: null, approvedAt: null, cancelledById: userId, cancelledAt: new Date(), cancellationReason: "Payment unapproved" },
  });
  return { action: claim.count > 0 ? "cancelled" : "none", expenseId: existing.id, seq: existing.seq };
}
