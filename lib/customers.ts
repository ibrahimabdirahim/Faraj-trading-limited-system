import { branchWhere, canAccessBranch, type BranchAccess } from "./branchAccess";
import type { Prisma } from "@prisma/client";
import { eligibleSinceOpening, openingAmountsAsOf } from "./openingEligibility";
import { customerSaleAccountSign, customerPaymentAccountSign, openingBalanceSign } from "./accountSigns";
import { prisma } from "./db";
import { applyCurrencySettlementDirection, sumUnconverted, paymentSettlementDirection, type SettlementDirection } from "./currencySettlementMath";
import { fmtDateInput } from "./format";
import { businessDayEndNow } from "./timezone";

// Customer — a buyer of Faraj's products/services (2026-09-12). A COMPLETELY SEPARATE financial
// party from Supplier/Declarer/Branch — see Customer's own schema comment. This file is the one
// authoritative place Customer receivable balance is computed, mirroring lib/metrics.ts's
// Supplier balance functions (getSuppliersWithBalances/getSupplierBalanceOnly/getSupplierDetail)
// shape-for-shape, never a second formula. A Sale increases what the customer owes (the mirror of
// how a SupplierPurchase increases what Faraj owes); a Payment reduces it — confirmed against the
// Customer feature spec's own worked example: Outstanding -$2,500 + Payment effect $850 = -$1,650
// (payment ADDS, same direction as Supplier's own foldOpeningBalance, NOT Declarer's
// opening+fees-paid convention — the two existing conventions in this codebase disagree with each
// other, and Customer's own spec confirms it follows Supplier's, not Declarer's).

type PrismaOrTxClient = typeof prisma | Prisma.TransactionClient;

// A sale now carries a genuine dual-currency amount (amountCdf/amountUsd — 2026-09-13 redesign),
// same shape as a CustomerPayment, never a single totalAmount+currency pair — mirrors
// settleCustomerPayments exactly (never a shared formula across business domains — see
// lib/declarers.ts's own header comment for why).
function settleSales(rows: { amountCdf: number; amountUsd: number; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const s of rows) {
    const applied = applyCurrencySettlementDirection(s.amountCdf, s.amountUsd, "both", s.exchangeRate);
    cdf += applied.cdf; usd += applied.usd;
  }
  return { cdf, usd };
}

// Mirrors settleSupplierPayments/settleDeclarerPayments exactly (never a shared formula across
// business domains — see lib/declarers.ts's own header comment for why).
function settleCustomerPayments(rows: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const p of rows) {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    cdf += applied.cdf; usd += applied.usd;
  }
  return { cdf, usd };
}

// THE canonical Customer balance formula — every function below calls this instead of re-deriving
// it, so they can never disagree. 2026-09-21 (AUTHORITATIVE): POSITIVE = the customer OWES Faraj,
// ZERO = settled, NEGATIVE = Faraj owes the customer (credit/overpayment): Sale +, Payment −, e.g.
// 0 + 120 − 50 = +70 owed. Signs come from lib/accountSigns.ts. (Until 2026-09-21 this was
// "opening − sold + paid", negative = owes; every balance is now exactly −1 × what it was.)
// `opening` is the STORED CustomerOpeningBalance row — it keeps its original "negative = owes"
// format and is translated once, here, through storedOpeningBalanceSign(); no row is rewritten.
// The returned openingCdf/openingUsd are in the account convention. Callers filter sales/payments
// to dates on/after opening.effectiveDate before calling this (see relevantSinceCustomer below).
export function foldCustomerBalance(
  sales: { amountCdf: number; amountUsd: number; exchangeRate?: number | null; date: Date }[],
  payments: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null; date: Date }[],
  opening?: { amountCdf: number; amountUsd: number; convention?: string | null } | null,
): { balanceCdf: number; balanceUsd: number; soldCdf: number; soldUsd: number; paidCdf: number; paidUsd: number; openingCdf: number; openingUsd: number; unconvertedCdf: number; unconvertedUsd: number } {
  const sold = settleSales(sales.map((s) => ({ amountCdf: s.amountCdf, amountUsd: s.amountUsd, exchangeRate: s.exchangeRate ?? null })));
  const paid = settleCustomerPayments(payments);
  // `|| 0` keeps a zero opening a plain 0, never −0.
  // Each stored row is read by ITS OWN `convention` marker (business = as-is, legacy = translated).
  const openingSign = openingBalanceSign(opening?.convention);
  const openingCdf = openingSign * (opening?.amountCdf ?? 0) || 0;
  const openingUsd = openingSign * (opening?.amountUsd ?? 0) || 0;
  const saleSign = customerSaleAccountSign(), paymentSign = customerPaymentAccountSign();
  // unconvertedCdf/Usd (2026-10-01): the signed part of the balance with no counterpart in the
  // other currency — the opening (no rate) plus every sale/payment with no stored rate, through
  // the SAME direction rules settleSales/settleCustomerPayments used. Reported, never estimated.
  const unconverted = sumUnconverted([
    ...sales.map((x) => ({ amountCdf: x.amountCdf, amountUsd: x.amountUsd, direction: "both" as const, rate: x.exchangeRate ?? null, sign: saleSign })),
    ...payments.map((x) => ({ amountCdf: x.amountCdf, amountUsd: x.amountUsd, direction: paymentSettlementDirection(x), rate: x.exchangeRate, sign: paymentSign })),
  ]);
  return {
    balanceCdf: openingCdf + saleSign * sold.cdf + paymentSign * paid.cdf, balanceUsd: openingUsd + saleSign * sold.usd + paymentSign * paid.usd,
    soldCdf: sold.cdf, soldUsd: sold.usd, paidCdf: paid.cdf, paidUsd: paid.usd,
    openingCdf, openingUsd,
    unconvertedCdf: openingCdf + unconverted.cdf, unconvertedUsd: openingUsd + unconverted.usd,
  };
}

// Same "opening filters out anything dated before its own effectiveDate" rule as
// foldOpeningBalance/relevantSince (lib/declarers.ts) — sales/payments before that date are
// assumed already folded into the opening figure, never double-counted on top of it.
export function relevantSinceCustomer<T extends { date: Date }>(rows: T[], opening: { effectiveDate: Date } | null): T[] {
  return eligibleSinceOpening(rows, opening);
}

export type CustomerBalance = {
  id: string; name: string; company: string; phone: string; email: string; address: string;
  customerType: string; status: string; notes: string;
  balanceCdf: number; balanceUsd: number; soldCdf: number; soldUsd: number; paidCdf: number; paidUsd: number;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  lastSaleAt: string | null; saleCount: number;
  // The signed part of balanceCdf with no counterpart in balanceUsd (and vice versa) — see foldCustomerBalance.
  unconvertedCdf: number; unconvertedUsd: number;
};

const SALE_FOLD_SELECT = { amountCdf: true, amountUsd: true, exchangeRate: true, date: true } as const;
const PAYMENT_FOLD_SELECT = { amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true, date: true } as const;

export async function getCustomersWithBalances(): Promise<CustomerBalance[]> {
  const customers = await prisma.customer.findMany({
    orderBy: { name: "asc" },
    include: {
      // A voided sale (see voidCustomerSale) is excluded — its financial effect is reversed, not
      // just its record hidden; the row itself stays in the database untouched.
      sales: { where: { voidedAt: null }, select: SALE_FOLD_SELECT },
      payments: { where: { status: "approved" }, select: PAYMENT_FOLD_SELECT },
      openingBalance: true,
    },
  });
  // LIVE = closing on today's business day: the opening counts only once in force by the end of
  // today (openingAmountsAsOf with businessDayEndNow), the same rule every as-of balance and
  // statement applies (2026-10-01 "Final accounting consistency").
  const liveEnd = await businessDayEndNow();
  return customers.map((c) => {
    const sales = relevantSinceCustomer(c.sales, c.openingBalance);
    const payments = relevantSinceCustomer(c.payments, c.openingBalance);
    const { balanceCdf, balanceUsd, soldCdf, soldUsd, paidCdf, paidUsd, openingCdf, openingUsd, unconvertedCdf, unconvertedUsd } = foldCustomerBalance(sales, payments, openingAmountsAsOf(c.openingBalance, liveEnd));
    const lastSale = c.sales.reduce<Date | null>((latest, s) => (!latest || s.date > latest ? s.date : latest), null);
    return {
      id: c.id, name: c.name, company: c.company, phone: c.phone, email: c.email, address: c.address,
      customerType: c.customerType, status: c.status, notes: c.notes,
      balanceCdf, balanceUsd, soldCdf, soldUsd, paidCdf, paidUsd, openingCdf, openingUsd, unconvertedCdf, unconvertedUsd,
      openingEffectiveDate: c.openingBalance ? fmtDateInput(c.openingBalance.effectiveDate) : null,
      openingNote: c.openingBalance?.notes ?? "",
      lastSaleAt: lastSale ? fmtDateInput(lastSale) : null, saleCount: c.sales.length,
    };
  });
}

// Range-scoped customer payment total — approved CustomerPayments only, dated within [from,to).
// Mirrors getPaymentsMadeInRange's exact shape/pattern (lib/metrics.ts, the Supplier equivalent)
// applied to CustomerPayment instead — used by Faraj AI's business context (lib/aiContext.ts) for
// "payments received this period"; never duplicates getCustomersWithBalances' all-time totals,
// this is a distinct, narrower window over the same approved-payments-only rule.
export async function getCustomerPaymentsMadeInRange(from: Date, to: Date): Promise<{ cdf: number; usd: number; count: number }> {
  const [agg, count] = await Promise.all([
    prisma.customerPayment.aggregate({ where: { status: "approved", date: { gte: from, lt: to } }, _sum: { amountCdf: true, amountUsd: true } }),
    prisma.customerPayment.count({ where: { status: "approved", date: { gte: from, lt: to } } }),
  ]);
  return { cdf: agg._sum.amountCdf ?? 0, usd: agg._sum.amountUsd ?? 0, count };
}

// Historical point-in-time customer balance — "what was Ahmed's balance on August 15?" (Faraj
// AI). Reuses the exact same canonical foldCustomerBalance formula as getCustomersWithBalances
// above (never a second formula); the only difference is that sales/payments dated on-or-after
// `asOf` are excluded before folding, so the result is the balance as it stood at the end of
// `asOf`, not today's live balance. Mirrors getSupplierBalancesAsOf's own shape exactly
// (lib/metrics.ts) — "fetch once, filter by date, fold locally," just customer-side.
export async function getCustomerBalancesAsOf(asOf: Date, customerIds?: string[]): Promise<{ id: string; name: string; balanceCdf: number; balanceUsd: number; unconvertedCdf: number; unconvertedUsd: number }[]> {
  const customers = await prisma.customer.findMany({
    where: customerIds ? { id: { in: customerIds } } : undefined,
    orderBy: { name: "asc" },
    include: {
      sales: { where: { voidedAt: null, date: { lt: asOf } }, select: SALE_FOLD_SELECT },
      payments: { where: { status: "approved", date: { lt: asOf } }, select: PAYMENT_FOLD_SELECT },
      openingBalance: true,
    },
  });
  return customers.map((c) => {
    const sales = relevantSinceCustomer(c.sales, c.openingBalance);
    const payments = relevantSinceCustomer(c.payments, c.openingBalance);
    // The opening counts only once in force by `asOf` (openingAmountsAsOf); rows before its
    // effective date stay excluded either way (relevantSinceCustomer above).
    const { balanceCdf, balanceUsd, unconvertedCdf, unconvertedUsd } = foldCustomerBalance(sales, payments, openingAmountsAsOf(c.openingBalance, asOf));
    return { id: c.id, name: c.name, balanceCdf, balanceUsd, unconvertedCdf, unconvertedUsd };
  });
}

// Lean, single-customer balance — used by the Receive Payment/New Sale forms' live "outstanding
// balance" display and by approveCustomerPayment's advisory-lock re-check (re-read via the
// `client` param, same pattern as getSupplierBalanceOnly/getDeclarerBalanceOnly).
export async function getCustomerBalanceOnly(customerId: string, client: PrismaOrTxClient = prisma): Promise<{ balanceCdf: number; balanceUsd: number } | null> {
  const c = await client.customer.findUnique({
    where: { id: customerId },
    select: {
      sales: { where: { voidedAt: null }, select: SALE_FOLD_SELECT },
      payments: { where: { status: "approved" }, select: PAYMENT_FOLD_SELECT },
      openingBalance: true,
    },
  });
  if (!c) return null;
  const sales = relevantSinceCustomer(c.sales, c.openingBalance);
  const payments = relevantSinceCustomer(c.payments, c.openingBalance);
  const { balanceCdf, balanceUsd } = foldCustomerBalance(sales, payments, openingAmountsAsOf(c.openingBalance, await businessDayEndNow()));
  return { balanceCdf, balanceUsd };
}

// ---- Customer Payment ↔ Sale linking ----

export type SaleLine = { productId: string | null; productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number };
export type CustomerSaleOption = {
  id: string; referenceNumber: string; date: string; currency: string; exchangeRate: number | null;
  amountCdf: number; amountUsd: number; lines: SaleLine[];
};

// The Receive Payment form's own "Related Sale" picker — every non-voided sale for THIS customer,
// each with its own real Product/Qty/Price breakdown (never re-derived client-side). Mirrors
// getDeclarerPurchaseOptions exactly. Ordered newest-first.
export async function getCustomerSaleOptions(customerId: string, access?: BranchAccess): Promise<CustomerSaleOption[]> {
  const sales = await prisma.customerSale.findMany({
    where: { customerId, voidedAt: null, ...(access ? branchWhere(access) : {}) }, // a branch-restricted user is offered only their branches' sales
    orderBy: { date: "desc" },
    include: { lines: true },
  });
  return sales.map((s) => ({
    id: s.id, referenceNumber: s.referenceNumber, date: fmtDateInput(s.date), currency: s.currency, exchangeRate: s.exchangeRate,
    amountCdf: s.amountCdf, amountUsd: s.amountUsd,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
  }));
}

// Lean lookup for a single sale's own product breakdown (payment detail view, statement rows) —
// same shape as one entry of getCustomerSaleOptions, without fetching every other sale.
export async function getSaleLinesForSale(saleId: string, access?: BranchAccess): Promise<{ referenceNumber: string; currency: string; exchangeRate: number | null; amountCdf: number; amountUsd: number; lines: SaleLine[] } | null> {
  const s = await prisma.customerSale.findUnique({ where: { id: saleId }, include: { lines: true } });
  if (!s) return null;
  if (access && !canAccessBranch(access, s.branchId)) return null; // outside the caller's branches (or company-wide while the caller is branch-restricted): not shown
  return {
    // exchangeRate — the SALE's own stored rate, for display of its unit prices in the other currency.
    referenceNumber: s.referenceNumber, currency: s.currency, exchangeRate: s.exchangeRate, amountCdf: s.amountCdf, amountUsd: s.amountUsd,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
  };
}

// ---- Customer profile (Overview/Sales/Payments/Statement) ----
// Mirrors getSupplierDetail (lib/metrics.ts)/getDeclarerDetail (lib/declarers.ts) exactly: one
// batched read powering a single detail modal, same "sales/payments, all real rows, nothing
// re-derived" shape.
export type CustomerDetail = {
  id: string; name: string; company: string; phone: string; email: string; address: string;
  customerType: string; status: string; notes: string;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  soldCdf: number; soldUsd: number; paidCdf: number; paidUsd: number; balanceCdf: number; balanceUsd: number;
  sales: {
    id: string; seq: number; date: string; referenceNumber: string; currency: string; exchangeRate: number | null;
    amountCdf: number; amountUsd: number; voided: boolean; voidReason: string; lines: SaleLine[];
  }[];
  payments: {
    id: string; seq: number; date: string; amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean;
    exchangeRate: number | null; method: string; referenceNumber: string; status: string; saleId: string | null;
  }[];
};

export async function getCustomerDetail(customerId: string, access?: BranchAccess): Promise<CustomerDetail | null> {
  const c = await prisma.customer.findUnique({
    where: { id: customerId },
    include: {
      sales: { orderBy: { date: "desc" }, include: { lines: true } },
      payments: { orderBy: { date: "desc" } },
      openingBalance: true,
    },
  });
  if (!c) return null;

  const salesForFold = relevantSinceCustomer(c.sales.filter((s) => !s.voidedAt), c.openingBalance);
  const paymentsForFold = relevantSinceCustomer(c.payments.filter((p) => p.status === "approved"), c.openingBalance);
  const { balanceCdf, balanceUsd, soldCdf, soldUsd, paidCdf, paidUsd, openingCdf, openingUsd } = foldCustomerBalance(salesForFold, paymentsForFold, openingAmountsAsOf(c.openingBalance, await businessDayEndNow()));

  return {
    id: c.id, name: c.name, company: c.company, phone: c.phone, email: c.email, address: c.address,
    customerType: c.customerType, status: c.status, notes: c.notes,
    openingCdf, openingUsd, openingEffectiveDate: c.openingBalance ? fmtDateInput(c.openingBalance.effectiveDate) : null, openingNote: c.openingBalance?.notes ?? "",
    soldCdf, soldUsd, paidCdf, paidUsd, balanceCdf, balanceUsd,
    // The Sales tab lists only the sales this caller may see (a branch-restricted user: their branches' sales). The BALANCE above is the customer's full, unscoped canonical fold — never filtered.
    sales: c.sales.filter((s) => !access || canAccessBranch(access, s.branchId)).map((s) => ({
      id: s.id, seq: s.seq, date: fmtDateInput(s.date), referenceNumber: s.referenceNumber, currency: s.currency, exchangeRate: s.exchangeRate,
      amountCdf: s.amountCdf, amountUsd: s.amountUsd, voided: !!s.voidedAt, voidReason: s.voidReason,
      lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    })),
    payments: c.payments.map((p) => ({
      id: p.id, seq: p.seq, date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd,
      exchangeRate: p.exchangeRate, method: p.method, referenceNumber: p.referenceNumber, status: p.status, saleId: p.saleId,
    })),
  };
}
