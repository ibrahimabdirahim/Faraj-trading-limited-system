import "server-only";
// Faraj AI — bounded transaction/reference-number lookup (2026-09-16 "Transaction / Reference
// Number Lookup"). Deliberately NARROW: this file NEVER runs arbitrary SQL/Prisma queries built
// from user text, never does a full-table scan, and never returns a field the caller isn't
// authorized to see. It only ever resolves ONE already-detected TransactionReferenceCandidate
// (lib/aiIntent.ts's detectTransactionReference) into a small, fixed set of targeted `findFirst`
// lookups against the exact tables/fields this app's own UI already treats as "the transaction
// number" — see lib/format.ts's paymentNumber/companyExpenseNumber/goodsSettlementNumber/
// branchDispatchNumber/branchPaymentNumber/branchGoodsSettlementNumber/declarerDispatchNumber and
// SaleDetailModal.tsx's inline `#${1000 + seq}` for CustomerSale (no dedicated formatter exists
// for that one, but it's the identical formula, not a new one).
//
// A model's own `seq` autoincrement column is NOT globally unique — SupplierPayment,
// CustomerPayment, DeclarerPayment, and CustomerSale each keep their own independent counter and
// all four render as the same bare "#1025" style, so a bare/hashed number candidate is genuinely
// ambiguous across those four types until this file actually queries and finds out how many real
// rows match. A letter-prefixed candidate (EXP-/GS-/BD-/BP-/BGS-/DD-) is NEVER ambiguous — each
// prefix maps to exactly one model, so only that one table is ever queried.
import { prisma } from "./db";
import { hasPermission } from "./permissions";
import { getBranchAccess, canAccessBranch, type BranchAccess } from "./branchAccess";
import { getConfiguredTimezone, formatLocalDateTime } from "./timezone";
import { formatBusinessDateInput } from "./businessDate";
import type { TransactionReferenceCandidate, TransactionPrefix } from "./aiIntent";

export type TransactionType =
  | "SupplierPayment" | "CustomerPayment" | "DeclarerPayment" | "CustomerSale"
  | "BranchPayment" | "BranchGoodsDispatch" | "DeclarerDispatch"
  | "CompanyExpense" | "SupplierGoodsSettlement" | "BranchGoodsSettlement";

// Every field here is already something the transaction's own detail view/audit log shows a user
// authorized to see it — never a new disclosure. `id` is deliberately NOT exposed to the model
// (see answerTransactionQuestion in lib/ai.ts) — it's carried only for this session's own
// follow-up re-resolution (lastTransactionRef in app/aiActions.ts), never rendered as "the ID".
export type ResolvedTransaction = {
  id: string; type: TransactionType; displayNumber: string; status: string;
  date: string; // business date (formatBusinessDateInput) — never timezone-converted
  amountCdf: number | null; amountUsd: number | null;
  entityLabel: string; entityName: string; // e.g. "Supplier" / "Congo Trading"
  createdByName: string | null; createdAt: string | null; // system timestamp, company timezone
  approvedByName: string | null; approvedAt: string | null; // system timestamp, company timezone; name null when this type has no recorded approver (see the payment types' own comment below)
  rejectedByName: string | null; rejectedAt: string | null; rejectionReason: string | null;
  cancelledByName: string | null; cancelledAt: string | null; cancellationReason: string | null;
  voidedAt: string | null; voidReason: string | null; voidedByName: string | null; // CustomerSale only
  referenceNumber: string | null; // the free-text invoice/reference the user themselves entered, if any
};

export type TransactionLookupResult =
  | { kind: "found"; transaction: ResolvedTransaction }
  | { kind: "ambiguous"; reference: string; matches: { type: TransactionType; displayNumber: string }[] }
  | { kind: "not_found"; reference: string };

// ---- Pure combination logic (no Prisma) — independently unit-testable with fixtures ----

// The ONE place that decides found/ambiguous/not_found, given whatever real rows the per-type
// queries below actually returned (already permission-filtered before this is ever called — see
// authorizedTransactionTypes). Never guesses when more than one real row matches.
export function combineTransactionMatches(matches: ResolvedTransaction[], reference: string): TransactionLookupResult {
  if (matches.length === 0) return { kind: "not_found", reference };
  if (matches.length > 1) return { kind: "ambiguous", reference, matches: matches.map((m) => ({ type: m.type, displayNumber: m.displayNumber })) };
  return { kind: "found", transaction: matches[0] };
}

export type TransactionPermissions = {
  suppliers: boolean; customers: boolean; branches: boolean; inventory: boolean; expenseManagement: boolean;
};

// Which transaction types this specific caller is authorized to even attempt a lookup against —
// mirrors the EXACT permission module each type's own real detail action already requires (see
// this file's own per-type finder comments below). A type absent from this list is never queried
// at all, so an unauthorized caller's search space structurally excludes it — this is what makes
// the eventual "not found" answer for a genuinely-existing-but-unauthorized reference honest
// without ever revealing that it exists (see this ticket's own explicit security requirement).
export function authorizedTransactionTypes(perms: TransactionPermissions): TransactionType[] {
  const types: TransactionType[] = [];
  if (perms.suppliers) types.push("SupplierPayment", "DeclarerPayment", "SupplierGoodsSettlement");
  if (perms.customers) types.push("CustomerPayment", "CustomerSale");
  if (perms.branches) types.push("BranchPayment", "BranchGoodsDispatch", "BranchGoodsSettlement");
  if (perms.inventory) types.push("DeclarerDispatch");
  if (perms.expenseManagement) types.push("CompanyExpense");
  return types;
}

// Which types a given TransactionReferenceCandidate could even possibly match — a prefixed
// candidate narrows to exactly one type (no ambiguity possible by construction); a bare/hashed
// candidate spans every type that shares the plain "#1025" numbering convention.
const PREFIX_TO_TYPE: Record<TransactionPrefix, TransactionType> = {
  EXP: "CompanyExpense", GS: "SupplierGoodsSettlement", BD: "BranchGoodsDispatch",
  BP: "BranchPayment", BGS: "BranchGoodsSettlement", DD: "DeclarerDispatch",
};
const BARE_SEQ_TYPES: TransactionType[] = ["SupplierPayment", "CustomerPayment", "DeclarerPayment", "CustomerSale"];

function candidateTypes(candidate: TransactionReferenceCandidate): TransactionType[] {
  return candidate.prefix ? [PREFIX_TO_TYPE[candidate.prefix]] : BARE_SEQ_TYPES;
}

const dt = (tz: string, d: Date | null | undefined): string | null => (d ? formatLocalDateTime(d, tz) : null);

// ---- Per-type targeted lookups (Prisma) — each is a single findFirst by `seq`, never a scan ----
// Gated on "suppliers:view" — the same module createDeclarerPayment/approveDeclarerPayment/
// createSupplier already require (see app/actions.ts) for the Supplier-side two of these three.

async function findSupplierPayment(seq: number, tz: string): Promise<ResolvedTransaction | null> {
  const r = await prisma.supplierPayment.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, amountCdf: true, amountUsd: true, referenceNumber: true,
      supplier: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true, approvedAt: true,
    },
  });
  if (!r) return null;
  return {
    id: r.id, type: "SupplierPayment", displayNumber: `#${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date), amountCdf: r.amountCdf, amountUsd: r.amountUsd,
    entityLabel: "Supplier", entityName: r.supplier.name, referenceNumber: r.referenceNumber || null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    // No approvedById column exists on SupplierPayment (see this file's own header comment) — the
    // approver's name is genuinely unrecorded, never guessed at.
    approvedByName: null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findCustomerPayment(seq: number, tz: string): Promise<ResolvedTransaction | null> {
  const r = await prisma.customerPayment.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, amountCdf: true, amountUsd: true, referenceNumber: true,
      customer: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true, approvedAt: true,
    },
  });
  if (!r) return null;
  return {
    id: r.id, type: "CustomerPayment", displayNumber: `#${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date), amountCdf: r.amountCdf, amountUsd: r.amountUsd,
    entityLabel: "Customer", entityName: r.customer.name, referenceNumber: r.referenceNumber || null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findDeclarerPayment(seq: number, tz: string): Promise<ResolvedTransaction | null> {
  const r = await prisma.declarerPayment.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, amountCdf: true, amountUsd: true, referenceNumber: true,
      declarer: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true, approvedAt: true,
    },
  });
  if (!r) return null;
  return {
    id: r.id, type: "DeclarerPayment", displayNumber: `#${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date), amountCdf: r.amountCdf, amountUsd: r.amountUsd,
    entityLabel: "Declarer", entityName: r.declarer.name, referenceNumber: r.referenceNumber || null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findCustomerSale(seq: number, tz: string): Promise<ResolvedTransaction | null> {
  const r = await prisma.customerSale.findFirst({
    where: { seq }, select: {
      id: true, date: true, amountCdf: true, amountUsd: true, referenceNumber: true,
      customer: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      voidedAt: true, voidReason: true, voidedBy: { select: { name: true } },
    },
  });
  if (!r) return null;
  return {
    id: r.id, type: "CustomerSale", displayNumber: `#${1000 + seq}`, status: r.voidedAt ? "voided" : "active",
    date: formatBusinessDateInput(r.date), amountCdf: r.amountCdf, amountUsd: r.amountUsd,
    entityLabel: "Customer", entityName: r.customer.name, referenceNumber: r.referenceNumber || null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: null, approvedAt: null,
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: dt(tz, r.voidedAt), voidReason: r.voidReason || null, voidedByName: r.voidedBy?.name ?? null,
  };
}

// BranchPayment/BranchGoodsDispatch/BranchGoodsSettlement additionally require the caller to have
// real access to the SPECIFIC branch this record belongs to (branch-restricted roles only see
// their own branches) — checked AFTER the targeted fetch (there is no way to know the branchId
// before reading the row), never skipped. A branch-unauthorized match is treated exactly like "no
// row at all" — never a distinct "exists but restricted" outcome (see this file's own security
// note in authorizedTransactionTypes).
async function findBranchPayment(seq: number, tz: string, access: BranchAccess): Promise<ResolvedTransaction | null> {
  const r = await prisma.branchPayment.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, amountCdf: true, amountUsd: true, referenceNumber: true, branchId: true,
      branch: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      approvedBy: { select: { name: true } }, approvedAt: true,
    },
  });
  if (!r || !canAccessBranch(access, r.branchId)) return null;
  return {
    id: r.id, type: "BranchPayment", displayNumber: `BP-${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date), amountCdf: r.amountCdf, amountUsd: r.amountUsd,
    entityLabel: "Branch", entityName: r.branch.name, referenceNumber: r.referenceNumber || null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: r.approvedBy?.name ?? null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findBranchGoodsDispatch(seq: number, tz: string, access: BranchAccess): Promise<ResolvedTransaction | null> {
  const r = await prisma.branchGoodsDispatch.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, totalValue: true, currency: true, branchId: true,
      branch: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      approvedBy: { select: { name: true } }, approvedAt: true,
      rejectedBy: { select: { name: true } }, rejectedAt: true, rejectionReason: true,
      cancelledBy: { select: { name: true } }, cancelledAt: true, cancellationReason: true,
    },
  });
  if (!r || !canAccessBranch(access, r.branchId)) return null;
  return {
    id: r.id, type: "BranchGoodsDispatch", displayNumber: `BD-${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date),
    amountCdf: r.currency === "CDF" ? r.totalValue : null, amountUsd: r.currency === "USD" ? r.totalValue : null,
    entityLabel: "Branch", entityName: r.branch.name, referenceNumber: null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: r.approvedBy?.name ?? null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: r.rejectedBy?.name ?? null, rejectedAt: dt(tz, r.rejectedAt), rejectionReason: r.rejectionReason || null,
    cancelledByName: r.cancelledBy?.name ?? null, cancelledAt: dt(tz, r.cancelledAt), cancellationReason: r.cancellationReason || null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findBranchGoodsSettlement(seq: number, tz: string, access: BranchAccess): Promise<ResolvedTransaction | null> {
  const r = await prisma.branchGoodsSettlement.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, totalValue: true, currency: true, branchId: true,
      branch: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      approvedBy: { select: { name: true } }, approvedAt: true,
      rejectedBy: { select: { name: true } }, rejectedAt: true, rejectionReason: true,
      cancelledBy: { select: { name: true } }, cancelledAt: true, cancellationReason: true,
    },
  });
  if (!r || !canAccessBranch(access, r.branchId)) return null;
  return {
    id: r.id, type: "BranchGoodsSettlement", displayNumber: `BGS-${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date),
    amountCdf: r.currency === "CDF" ? r.totalValue : null, amountUsd: r.currency === "USD" ? r.totalValue : null,
    entityLabel: "Branch", entityName: r.branch.name, referenceNumber: null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: r.approvedBy?.name ?? null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: r.rejectedBy?.name ?? null, rejectedAt: dt(tz, r.rejectedAt), rejectionReason: r.rejectionReason || null,
    cancelledByName: r.cancelledBy?.name ?? null, cancelledAt: dt(tz, r.cancelledAt), cancellationReason: r.cancellationReason || null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findSupplierGoodsSettlement(seq: number, tz: string): Promise<ResolvedTransaction | null> {
  const r = await prisma.supplierGoodsSettlement.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, amountCdf: true, amountUsd: true, totalValue: true, currency: true,
      supplier: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      approvedBy: { select: { name: true } }, approvedAt: true,
      rejectedBy: { select: { name: true } }, rejectedAt: true, rejectionReason: true,
      cancelledBy: { select: { name: true } }, cancelledAt: true, cancellationReason: true,
    },
  });
  if (!r) return null;
  // Pre-2026-09-08 rows never populated amountCdf/amountUsd (both stay at their column default,
  // 0) — same fallback-to-totalValue/currency convention getGoodsSettlementsSummary (lib/metrics.ts)
  // already uses, never a new reading of this data.
  const hasNewAmounts = r.amountCdf !== 0 || r.amountUsd !== 0;
  return {
    id: r.id, type: "SupplierGoodsSettlement", displayNumber: `GS-${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date),
    amountCdf: hasNewAmounts ? r.amountCdf : (r.currency === "CDF" ? r.totalValue : null),
    amountUsd: hasNewAmounts ? r.amountUsd : (r.currency === "USD" ? r.totalValue : null),
    entityLabel: "Supplier", entityName: r.supplier.name, referenceNumber: null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: r.approvedBy?.name ?? null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: r.rejectedBy?.name ?? null, rejectedAt: dt(tz, r.rejectedAt), rejectionReason: r.rejectionReason || null,
    cancelledByName: r.cancelledBy?.name ?? null, cancelledAt: dt(tz, r.cancelledAt), cancellationReason: r.cancellationReason || null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findDeclarerDispatch(seq: number, tz: string): Promise<ResolvedTransaction | null> {
  const r = await prisma.declarerDispatch.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, advanceAmount: true, advanceCurrency: true, reference: true,
      declarer: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      approvedBy: { select: { name: true } }, approvedAt: true,
    },
  });
  if (!r) return null;
  return {
    id: r.id, type: "DeclarerDispatch", displayNumber: `DD-${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date),
    amountCdf: r.advanceCurrency === "CDF" ? r.advanceAmount : null, amountUsd: r.advanceCurrency === "USD" ? r.advanceAmount : null,
    entityLabel: "Declarer", entityName: r.declarer.name, referenceNumber: r.reference || null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: r.approvedBy?.name ?? null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

async function findCompanyExpense(seq: number, tz: string, access: BranchAccess): Promise<ResolvedTransaction | null> {
  const r = await prisma.companyExpense.findFirst({
    where: { seq }, select: {
      id: true, status: true, date: true, amount: true, currency: true, branchId: true,
      category: { select: { name: true } }, createdBy: { select: { name: true } }, createdAt: true,
      approvedBy: { select: { name: true } }, approvedAt: true,
      rejectedBy: { select: { name: true } }, rejectedAt: true, rejectionReason: true,
      cancelledBy: { select: { name: true } }, cancelledAt: true, cancellationReason: true,
    },
  });
  // branchId is nullable (a company-wide expense) — branch scoping only applies when it's set,
  // same convention every other branch-optional record in this app already uses.
  if (!r || (r.branchId && !canAccessBranch(access, r.branchId))) return null;
  return {
    id: r.id, type: "CompanyExpense", displayNumber: `EXP-${1000 + seq}`, status: r.status,
    date: formatBusinessDateInput(r.date),
    amountCdf: r.currency === "CDF" ? r.amount : null, amountUsd: r.currency === "USD" ? r.amount : null,
    entityLabel: "Category", entityName: r.category.name, referenceNumber: null,
    createdByName: r.createdBy?.name ?? null, createdAt: dt(tz, r.createdAt),
    approvedByName: r.approvedBy?.name ?? null, approvedAt: dt(tz, r.approvedAt),
    rejectedByName: r.rejectedBy?.name ?? null, rejectedAt: dt(tz, r.rejectedAt), rejectionReason: r.rejectionReason || null,
    cancelledByName: r.cancelledBy?.name ?? null, cancelledAt: dt(tz, r.cancelledAt), cancellationReason: r.cancellationReason || null,
    voidedAt: null, voidReason: null, voidedByName: null,
  };
}

const FINDERS: Record<TransactionType, (seq: number, tz: string, access: BranchAccess) => Promise<ResolvedTransaction | null>> = {
  SupplierPayment: (seq, tz) => findSupplierPayment(seq, tz),
  CustomerPayment: (seq, tz) => findCustomerPayment(seq, tz),
  DeclarerPayment: (seq, tz) => findDeclarerPayment(seq, tz),
  CustomerSale: (seq, tz) => findCustomerSale(seq, tz),
  BranchPayment: findBranchPayment,
  BranchGoodsDispatch: findBranchGoodsDispatch,
  BranchGoodsSettlement: findBranchGoodsSettlement,
  SupplierGoodsSettlement: (seq, tz) => findSupplierGoodsSettlement(seq, tz),
  DeclarerDispatch: (seq, tz) => findDeclarerDispatch(seq, tz),
  CompanyExpense: findCompanyExpense,
};

// The one entry point app/aiActions.ts calls. Resolves the ALREADY-DETECTED candidate (see
// lib/aiIntent.ts's detectTransactionReference — this function never re-parses the user's raw
// text itself) into a permission-gated, targeted set of lookups, then combines whatever real rows
// came back via the pure combiner above. Every permission check happens BEFORE any query runs —
// an unauthorized type's table is never touched at all, not just filtered after the fact. `tz`/
// `access` are resolved fresh on every call (never cached across users) via the same
// getBranchAccess/getConfiguredTimezone the rest of the app already uses.
export async function resolveTransactionReference(candidate: TransactionReferenceCandidate, userId: string, roleKey: string | null | undefined): Promise<TransactionLookupResult> {
  const possibleTypes = candidateTypes(candidate);
  const [canSuppliers, canCustomers, canBranches, canInventory, canExpense, access, tz] = await Promise.all([
    hasPermission(userId, "suppliers", "view"),
    hasPermission(userId, "customers", "view"),
    hasPermission(userId, "branches", "view"),
    hasPermission(userId, "inventory", "view"),
    hasPermission(userId, "expense-management", "view"),
    getBranchAccess(userId, roleKey),
    getConfiguredTimezone(),
  ]);
  const authorized = new Set(authorizedTransactionTypes({ suppliers: canSuppliers, customers: canCustomers, branches: canBranches, inventory: canInventory, expenseManagement: canExpense }));
  const typesToQuery = possibleTypes.filter((t) => authorized.has(t));

  const results = await Promise.all(typesToQuery.map((t) => FINDERS[t](candidate.seq, tz, access)));
  const matches = results.filter((r): r is ResolvedTransaction => r !== null);
  return combineTransactionMatches(matches, candidate.raw);
}
