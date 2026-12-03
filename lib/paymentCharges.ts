// PAYMENT CHARGES — the server half (2026-10-30). The ONE implementation every payment workflow (Supplier, Declarer, Transport, "Other" driver
// payment) shares; nothing else in the app creates or reverses a charge.
//
// ACCOUNTING. The principal payment moves its own balance exactly as before. The charges are a SEPARATE cost: at APPROVAL they become one linked
// CompanyExpense — General Expense (no branch-balance effect), category "Operating Expenses" (2026-11-17; was "Bank & Transaction Charges"), status approved — and that expense row IS the
// cash outflow (getCashLedger / getAvailableCash already fold every approved general expense). So cash falls by payment + charges, the charge is a
// separate ledger line, it shows in Manage Expenses, the Expenses Report, the General Report and the Cash Flow, and it is counted once because the
// payment itself never also deducts it. Draft/pending payments create nothing. UNAPPROVE cancels the expense (the cancelled row counts nowhere and
// keeps the history); approving again REUSES the same row. CompanyExpense (sourceType, sourceId) is UNIQUE, so no retry can create a second one.
import type { Prisma } from "@prisma/client";
import type { ChargeCurrency } from "./paymentChargesMath";

export const PAYMENT_CHARGES_CATEGORY = "Operating Expenses";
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
  paidByBranchId?: string | null;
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
    paymentMethod: p.method || "Cash", notes: p.reference ? `Ref ${p.reference}` : "", exchangeRate: null, affectsBranchBalance: false, paidByBranchId: p.paidByBranchId ?? null, balanceEffect: "increase",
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
