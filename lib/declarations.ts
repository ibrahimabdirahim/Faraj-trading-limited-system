import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { applyCurrencySettlementDirection, type SettlementDirection } from "./currencySettlementMath";
import { fmtDateInput } from "./format";

// Declaration — a supplier import/customs/shipment declaration. A SEPARATE financial obligation
// from Supplier Outstanding (SupplierPurchase/SupplierPayment/SupplierGoodsSettlement) — see the
// Declaration model's own schema comment for the full reasoning. This file is the one
// authoritative place Declaration Outstanding is computed, mirroring lib/metrics.ts's
// foldOpeningBalance/getSuppliersWithBalances pattern for Suppliers.

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

// THE canonical Declaration balance formula — every function below calls this instead of
// re-deriving it, so they can never disagree. Unlike foldOpeningBalance (which tracks TWO
// currencies at once for a Supplier), a Declaration has exactly ONE target currency
// (Declaration.currency) — a payment's amountCdf/amountUsd only reduce Outstanding once folded
// through applyCurrencySettlementDirection (the same shared math BranchPayment/SupplierPayment
// use) into that one currency. A payment whose settled leg doesn't match Declaration.currency at
// all (settlementDirection "none" and paid in the wrong currency) is stored but doesn't reduce
// Outstanding — same "no invented behavior" rule every other payment model in this app follows.
export function foldDeclarationBalance(
  totalAmount: number,
  currency: "CDF" | "USD",
  payments: { amountCdf: number; amountUsd: number; settlementDirection: string; exchangeRate: number | null }[],
): { outstanding: number; paid: number; total: number } {
  let paid = 0;
  for (const p of payments) {
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as SettlementDirection, p.exchangeRate);
    paid += currency === "CDF" ? applied.cdf : applied.usd;
  }
  return { outstanding: totalAmount - paid, paid, total: totalAmount };
}

export type DeclarationRow = {
  id: string; version: number; seq: number; declarationNumber: string; supplierId: string; supplierName: string;
  date: string; reference: string; currency: string; totalAmount: number; exchangeRate: number | null; paid: number; outstanding: number;
  status: string; goodsReceiptCount: number; notes: string;
  // Aggregated across every StockReceipt line actually linked to this declaration (the per-line
  // source of truth — see StockReceipt.declarationId's own schema comment), one entry per
  // distinct product, summed across however many separate Goods Received transactions used it.
  products: { productName: string; quantity: number }[];
  // Payment History summary — approved DeclarationPayments only, same boundary foldDeclarationBalance
  // itself uses for `paid`/`outstanding`. Full per-payment detail (method/reference/notes/who) stays
  // on getDeclarationDetail's own `payments` array; this is just enough for a list/report row.
  paymentCount: number;
  lastPaymentDate: Date | null;
};

// List with computed balances — the Declarations list page (and the Declaration Report, see
// lib/reports.ts's declarationTable, which reuses this instead of re-deriving the same balance
// math). `supplierId`, when given, narrows to one supplier's declarations (e.g. the Goods
// Received form's own picker uses the more specific getOpenDeclarationsForSupplier below
// instead, which also filters to status="open").
export async function getDeclarationsWithBalances(supplierId?: string): Promise<DeclarationRow[]> {
  const declarations = await prisma.declaration.findMany({
    where: { deletedAt: null, ...(supplierId ? { supplierId } : {}) },
    orderBy: { date: "desc" },
    include: {
      supplier: true,
      payments: { select: { amountCdf: true, amountUsd: true, settlementDirection: true, exchangeRate: true, status: true, date: true } },
      goodsReceipts: { select: { id: true } },
      stockReceipts: { select: { quantity: true, product: { select: { name: true } } } },
    },
  });
  return declarations.map((d) => {
    const approvedPayments = d.payments.filter((p) => p.status === "approved");
    const { paid, outstanding } = foldDeclarationBalance(d.totalAmount, d.currency as "CDF" | "USD", approvedPayments);
    const byProduct = new Map<string, number>();
    for (const sr of d.stockReceipts) byProduct.set(sr.product.name, (byProduct.get(sr.product.name) ?? 0) + sr.quantity);
    const lastPaymentDate = approvedPayments.length
      ? approvedPayments.reduce((latest, p) => (p.date > latest ? p.date : latest), approvedPayments[0].date)
      : null;
    return {
      id: d.id, version: d.version, seq: d.seq, declarationNumber: d.declarationNumber, supplierId: d.supplierId, supplierName: d.supplier.name,
      date: fmtDateInput(d.date), reference: d.reference, currency: d.currency, totalAmount: d.totalAmount, exchangeRate: d.exchangeRate, paid, outstanding,
      status: d.status, goodsReceiptCount: d.goodsReceipts.length, notes: d.notes,
      products: [...byProduct.entries()].map(([productName, quantity]) => ({ productName, quantity })),
      paymentCount: approvedPayments.length, lastPaymentDate,
    };
  });
}

// Lean, single-declaration balance — used by the Declaration Payment form's live "current
// balance" display and by approveDeclarationPayment's advisory-lock re-check (re-read via the
// `client` param, same pattern as getSupplierBalanceOnly/getBranchGoodsBalanceOnly).
export async function getDeclarationBalanceOnly(declarationId: string, client: PrismaOrTx = prisma): Promise<{ outstanding: number; paid: number; currency: string } | null> {
  const d = await client.declaration.findUnique({
    where: { id: declarationId },
    include: { payments: { where: { status: "approved" }, select: { amountCdf: true, amountUsd: true, settlementDirection: true, exchangeRate: true } } },
  });
  if (!d) return null;
  const { paid, outstanding } = foldDeclarationBalance(d.totalAmount, d.currency as "CDF" | "USD", d.payments);
  return { outstanding, paid, currency: d.currency };
}

export type DeclarationDetail = {
  id: string; version: number; seq: number; declarationNumber: string; supplierId: string; supplierName: string;
  date: string; reference: string; currency: string; totalAmount: number; exchangeRate: number | null; paid: number; outstanding: number;
  status: string; notes: string; createdByName: string;
  // One row per distinct product, summed across every Goods Received line linked to this
  // declaration — Part 2's "one Declaration, multiple products" view.
  products: { productName: string; quantity: number }[];
  // One row per Goods Received transaction that has at least one line linked to this
  // declaration — `lines` only lists THIS declaration's own lines from that receipt, never a
  // receipt's other, differently- (or non-) declared products. Rendered directly on this
  // page's own server component (never passed into a "use client" table), so this can safely
  // stay a real Date — see this file's own header comment on server-only date handling.
  goodsReceipts: { id: string; date: Date; branchName: string; note: string; status: string; lines: { productName: string; quantity: number }[] }[];
  // Passed into DeclarationPaymentsTable ("use client") — a "YYYY-MM-DD" string, never a Date,
  // so the browser's own timezone can never shift which calendar day this displays (see
  // lib/format.ts's fmtDate comment for the class of bug this avoids).
  payments: {
    id: string; version: number; seq: number; date: string; amountCdf: number; amountUsd: number;
    settlementDirection: string; exchangeRate: number | null;
    method: string; referenceNumber: string; notes: string; status: string; locked: boolean; createdByName: string;
  }[];
};

// Full detail — the Declaration detail page (Summary + linked Products + Goods Received +
// Payments). "Linked Products"/"Linked Goods Received" are both derived from stockReceipts (the
// per-line source of truth), not from the goodsReceipts relation — a receipt can have some
// lines under this declaration and other lines under a different one (or none), so reading from
// the whole-receipt relation would have shown every product on that receipt, not just this
// declaration's own.
export async function getDeclarationDetail(id: string): Promise<DeclarationDetail | null> {
  const d = await prisma.declaration.findFirst({
    where: { id, deletedAt: null },
    include: {
      supplier: true,
      createdBy: true,
      stockReceipts: {
        orderBy: { date: "desc" },
        include: { product: true, goodsReceipt: { include: { branch: true } } },
      },
      payments: { orderBy: { date: "desc" }, include: { createdBy: true } },
    },
  });
  if (!d) return null;
  const approvedPayments = d.payments.filter((p) => p.status === "approved");
  const { paid, outstanding } = foldDeclarationBalance(d.totalAmount, d.currency as "CDF" | "USD", approvedPayments);

  const byProduct = new Map<string, number>();
  for (const sr of d.stockReceipts) byProduct.set(sr.product.name, (byProduct.get(sr.product.name) ?? 0) + sr.quantity);

  // Group this declaration's own lines by their parent Goods Received transaction — a
  // goodsReceiptId can be null (a stock-in with no Goods Received at all, e.g. a Daily Report
  // stock-in that happened to reference this declaration is not a real scenario today, but the
  // relation is nullable at the schema level, so this guards against it defensively).
  const byReceipt = new Map<string, { id: string; date: Date; branchName: string; note: string; status: string; lines: { productName: string; quantity: number }[] }>();
  for (const sr of d.stockReceipts) {
    if (!sr.goodsReceipt) continue;
    const g = sr.goodsReceipt;
    const existing = byReceipt.get(g.id);
    if (existing) existing.lines.push({ productName: sr.product.name, quantity: sr.quantity });
    else byReceipt.set(g.id, { id: g.id, date: g.date, branchName: g.branch.name, note: g.note, status: g.status, lines: [{ productName: sr.product.name, quantity: sr.quantity }] });
  }

  return {
    id: d.id, version: d.version, seq: d.seq, declarationNumber: d.declarationNumber, supplierId: d.supplierId, supplierName: d.supplier.name,
    date: fmtDateInput(d.date), reference: d.reference, currency: d.currency, totalAmount: d.totalAmount, exchangeRate: d.exchangeRate, paid, outstanding,
    status: d.status, notes: d.notes, createdByName: d.createdBy?.name ?? "—",
    products: [...byProduct.entries()].map(([productName, quantity]) => ({ productName, quantity })),
    goodsReceipts: [...byReceipt.values()].sort((a, b) => b.date.getTime() - a.date.getTime()),
    payments: d.payments.map((p) => ({
      id: p.id, version: p.version, seq: p.seq, date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd,
      settlementDirection: p.settlementDirection, exchangeRate: p.exchangeRate,
      method: p.method, referenceNumber: p.referenceNumber, notes: p.notes,
      status: p.status, locked: p.locked, createdByName: p.createdBy?.name ?? "—",
    })),
  };
}

export type OpenDeclarationOption = {
  id: string; declarationNumber: string; date: string; reference: string;
  currency: string; totalAmount: number; paid: number; outstanding: number;
};

// The Goods Received form's own picker — "Does this supplier have an available Declaration?"
// Scoped to status="open" (the user's own manual tracking field, see Declaration's schema
// comment) and not soft-deleted. Deliberately does NOT filter on Outstanding > 0 — a fully-paid
// but still "open" declaration (e.g. more shipments still expected under it) should stay
// selectable; the user controls "open" vs "closed" themselves. Returns the full Total/Paid/
// Outstanding/date/currency breakdown (not just id+outstanding) so the form can show it inline
// once a declaration is picked, without a second round trip.
export async function getOpenDeclarationsForSupplier(supplierId: string): Promise<OpenDeclarationOption[]> {
  const declarations = await prisma.declaration.findMany({
    where: { supplierId, deletedAt: null, status: "open" },
    orderBy: { date: "desc" },
    include: { payments: { where: { status: "approved" }, select: { amountCdf: true, amountUsd: true, settlementDirection: true, exchangeRate: true } } },
  });
  return declarations.map((d) => {
    const { paid, outstanding } = foldDeclarationBalance(d.totalAmount, d.currency as "CDF" | "USD", d.payments);
    return { id: d.id, declarationNumber: d.declarationNumber, date: fmtDateInput(d.date), reference: d.reference, currency: d.currency, totalAmount: d.totalAmount, paid, outstanding };
  });
}
