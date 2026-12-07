import type { Prisma } from "@prisma/client";
import { declarerValuationIn, type RateGapSource, type CurrencyValuation, type DisplayCurrency, type DeclarerUnitCostSource, type ValuedRow } from "./declarerStockCost";
import { eligibleSinceOpening, openingAmountsAsOf } from "./openingEligibility";
import { replayFifo, fifoSlices, sliceValueInOther, unknownCostQuantity, layerRemainingValue, type FifoInflow, type FifoOutflow, type FifoReprice, type FifoResult, type FifoDrawable } from "./declarerFifo";
import { prisma } from "./db";
import { applyCurrencySettlementDirection, convertOneWay, sumUnconverted, paymentSettlementDirection, type SettlementDirection } from "./currencySettlementMath";
import { transportInCurrency } from "./lineTransport";
import { lastPurchasePrice } from "./lastPurchasePrice";
import { getCurrentExchangeRate } from "./currencySettlement";
import { businessDayEndNow } from "./timezone";
import { fmtDateInput, fmt, declarerDispatchNumber } from "./format";
import type { PrismaOrTx } from "./distribution";
import { resolveChargeAllocations, allocateForApproval, amendAllocation, chargesFromAllocations, parseChargeAllocation, chargeFingerprint, type ChargeLayer, type ChargeDispatch, type ChargeReduction, type ChargeAllocation, type DeclarerCharge } from "./declarerCharges";

// Declarer — a customs/import declaration agent. A SEPARATE financial party from Supplier (see
// SupplierPurchase.declarerId/SupplierPurchaseLine.declarationFee's own schema comments for the
// full purchase-time split). This file is the one authoritative place both Declarer debt AND
// Declarer Stock are computed, mirroring lib/metrics.ts's Supplier balance functions and
// lib/distribution.ts's getWarehouseStockMaps respectively — never a second formula for either.

type PrismaOrTxClient = typeof prisma | Prisma.TransactionClient;

// ---- Declarer debt: the declaration value of the goods DISPATCHED (approved Declarer Dispatches), minus every approved DeclarerPayment ----
// CHARGE ON DISPATCH (2026-11-28, owner decision; replaces "charge on purchase"): buying goods through a declarer only records goods held — nothing is owed yet.
// When goods are dispatched, quantity × the declaration value of the purchase layer(s) the dispatch consumes (the same FIFO replay that values the stock) is owed.
// Applies to all history; no saved record is edited. Opening Goods and stock-adjustment units carry no declaration value, so they never charge; units removed by a
// negative adjustment are not dispatched, so they never charge either.

function settleDeclarerFees(rows: { amount: number; currency: string; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const r of rows) {
    const applied = applyCurrencySettlementDirection(r.currency === "CDF" ? r.amount : 0, r.currency === "USD" ? r.amount : 0, "both", r.exchangeRate);
    cdf += applied.cdf; usd += applied.usd;
  }
  return { cdf, usd };
}

function settleDeclarerPayments(rows: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null }[]): { cdf: number; usd: number } {
  let cdf = 0, usd = 0;
  for (const p of rows) {
    const direction: SettlementDirection = p.usdSettlesCdf && p.cdfSettlesUsd ? "both" : p.usdSettlesCdf ? "usd_to_cdf" : p.cdfSettlesUsd ? "cdf_to_usd" : "none";
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, direction, p.exchangeRate);
    cdf += applied.cdf; usd += applied.usd;
  }
  return { cdf, usd };
}

// THE canonical Declarer balance formula — every function below calls this instead of
// re-deriving it, so they can never disagree. Fees accrue in whatever currency their own
// purchase was recorded in (SupplierPurchase.currency) — same "both" cross-currency fold every
// other balance in this app uses (see foldOpeningBalance in lib/metrics.ts for the fullest
// version of this reasoning). `opening` (2026-09-12) mirrors Supplier's own DeclarerOpeningBalance
// exactly: a balance carried forward as of a date, never a fake fee/payment of its own — callers
// filter fees/payments to dates on/after opening.effectiveDate before calling this, same
// convention as foldOpeningBalance itself.
//
// SIGN CONVENTION (2026-09-14 accounting fix): NEGATIVE = the Declarer owes Faraj OS money,
// POSITIVE = Faraj OS owes the Declarer, ZERO = settled — a declaration charge is money the
// Declarer owes us, so it SUBTRACTS (deepens the negative); a payment reduces what they owe, so
// it ADDS (moves toward/through zero) — `opening − fees + paid`, the exact same shape as
// Supplier's own foldOpeningBalance ("opening − purchased + paid"), not the inverted
// "opening + fees − paid" this function used before the fix (that version made a real charge
// shrink the debt and a real payment grow it — backwards). See the worked examples in the
// 2026-09-14 ticket: opening -572,500, a 150 charge, and 0 paid must total -572,650, not -572,350.
export function foldDeclarerBalance(
  fees: { amount: number; currency: string; exchangeRate: number | null }[],
  payments: { amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean; exchangeRate: number | null }[],
  opening?: { amountCdf: number; amountUsd: number } | null,
): { balanceCdf: number; balanceUsd: number; feesCdf: number; feesUsd: number; paidCdf: number; paidUsd: number; openingCdf: number; openingUsd: number; unconvertedCdf: number; unconvertedUsd: number } {
  const feeTotal = settleDeclarerFees(fees);
  const paid = settleDeclarerPayments(payments);
  const openingCdf = opening?.amountCdf ?? 0;
  const openingUsd = opening?.amountUsd ?? 0;
  // unconvertedCdf/Usd (2026-10-01): the signed part of the balance with no counterpart in the
  // other currency — the opening (no rate) plus every fee/payment with no stored rate, through the
  // SAME direction rules and signs the two sums above used. Reported, never estimated.
  const unconverted = sumUnconverted([
    ...fees.map((r) => ({ amountCdf: r.currency === "CDF" ? r.amount : 0, amountUsd: r.currency === "USD" ? r.amount : 0, direction: "both" as const, rate: r.exchangeRate, sign: -1 as const })),
    ...payments.map((p) => ({ amountCdf: p.amountCdf, amountUsd: p.amountUsd, direction: paymentSettlementDirection(p), rate: p.exchangeRate, sign: 1 as const })),
  ]);
  return {
    balanceCdf: openingCdf - feeTotal.cdf + paid.cdf, balanceUsd: openingUsd - feeTotal.usd + paid.usd,
    feesCdf: feeTotal.cdf, feesUsd: feeTotal.usd, paidCdf: paid.cdf, paidUsd: paid.usd,
    openingCdf, openingUsd,
    unconvertedCdf: openingCdf + unconverted.cdf, unconvertedUsd: openingUsd + unconverted.usd,
  };
}

export type { DeclarerCharge };

// The facts declaration charges are established from (lib/declarerCharges.ts): every purchase line routed through the declarers (voided ones too — a dispatch approved
// before a void keeps its charge), Opening Goods, approved dispatches with their stored allocation, and quantity decreases.
async function loadChargeFacts(declarerIds: string[], client: PrismaOrTxClient) {
  const [lines, opening, dispatches, decreases, flagged] = await Promise.all([
    // Purchases flagged declarationOnPurchase are charged by the purchase itself (purchaseCharges below): they are NOT dispatch layers, so a dispatch can never charge them.
    client.supplierPurchaseLine.findMany({ where: { productId: { not: null }, purchase: { declarerId: { in: declarerIds }, declarationOnPurchase: false } }, select: { id: true, productId: true, quantity: true, declarationFee: true, purchase: { select: { id: true, declarerId: true, date: true, createdAt: true, voidedAt: true, currency: true, exchangeRate: true } } } }),
    client.declarerOpeningStock.findMany({ where: { declarerId: { in: declarerIds } }, select: { id: true, declarerId: true, productId: true, quantity: true, currency: true, exchangeRate: true, date: true, createdAt: true } }),
    client.declarerDispatch.findMany({ where: { status: "approved", declarerId: { in: declarerIds } }, select: { id: true, declarerId: true, date: true, approvedAt: true, createdAt: true, declarationAllocation: true, lines: { orderBy: { id: "asc" }, select: { id: true, productId: true, quantity: true } } } }),
    client.declarerStockAdjustment.findMany({ where: { declarerId: { in: declarerIds }, quantity: { lt: 0 } }, select: { id: true, declarerId: true, productId: true, quantity: true, createdAt: true } }),
    client.supplierPurchaseLine.findMany({ where: { declarationFee: { gt: 0 }, quantity: { gt: 0 }, purchase: { declarerId: { in: declarerIds }, voidedAt: null } }, orderBy: { id: "asc" }, select: { id: true, productId: true, productName: true, quantity: true, declarationFee: true, purchase: { select: { id: true, declarerId: true, date: true, currency: true, exchangeRate: true } } } }),
  ]);
  // THE PURCHASE CREATES THE CHARGE: each line's saved Declarer Total (quantity × declaration value) in the purchase's currency at its own saved rate. Derived, never stored twice.
  const purchaseCharges: DeclarerCharge[] = flagged.map((l) => ({
    purchaseId: l.purchase.id, productName: l.productName, declarerId: l.purchase.declarerId as string, productId: l.productId ?? "", dispatchId: "", lineId: l.id, date: l.purchase.date, layerDate: l.purchase.date,
    quantity: l.quantity, declarationFee: l.declarationFee, amount: l.quantity * l.declarationFee, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate,
  }));
  const layers: ChargeLayer[] = [
    ...lines.map((l) => ({ declarerId: l.purchase.declarerId as string, productId: l.productId as string, source: "purchase" as const, sourceId: l.purchase.id, id: l.id, date: l.purchase.date, createdAt: l.purchase.createdAt, voidedAt: l.purchase.voidedAt, quantity: l.quantity, declarationFee: l.declarationFee, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate })),
    ...opening.map((o) => ({ declarerId: o.declarerId, productId: o.productId, source: "opening" as const, sourceId: o.id, id: o.id, date: o.date, createdAt: o.createdAt, voidedAt: null, quantity: o.quantity, declarationFee: 0, currency: o.currency, exchangeRate: o.exchangeRate })),
  ];
  const established: ChargeDispatch[] = dispatches.map((d) => ({ id: d.id, declarerId: d.declarerId, date: d.date, establishedAt: d.approvedAt ?? d.createdAt, createdAt: d.createdAt, lines: d.lines, stored: parseChargeAllocation(d.declarationAllocation) }));
  const reductions: ChargeReduction[] = decreases.map((x) => ({ id: x.id, declarerId: x.declarerId, productId: x.productId, quantity: -x.quantity, createdAt: x.createdAt }));
  return { layers, dispatches: established, reductions, purchaseCharges };
}

export async function getDeclarerCharges(declarerIds: string[], client: PrismaOrTxClient = prisma): Promise<Map<string, DeclarerCharge[]>> {
  if (declarerIds.length === 0) return new Map();
  const f = await loadChargeFacts(declarerIds, client);
  // THE DECLARER LEDGER IS PURCHASES + PAYMENTS ONLY (2026-12-04, owner decision "everywhere, computed live"): every non-voided purchase is charged once, whatever its declarationOnPurchase flag, and a dispatch
  // contributes nothing — stored dispatch snapshots stay in the database as inventory history but are never read as a charge. Nothing is rewritten, so this works on every existing record.
  const out = new Map<string, DeclarerCharge[]>();
  for (const c of f.purchaseCharges) out.set(c.declarerId, [...(out.get(c.declarerId) ?? []), c]);
  for (const list of out.values()) list.sort((a, b) => a.date.getTime() - b.date.getTime() || (a.dispatchId < b.dispatchId ? -1 : a.dispatchId > b.dispatchId ? 1 : 0) || (a.lineId < b.lineId ? -1 : 1));
  return out;
}

// The purchase layers each APPROVED dispatch's established charge draws on (stored snapshot, or derived for pre-snapshot dispatches). Read-only — used by the reconciliation guard
// (kept for the dispatch-allocation helpers; the Declarer ledger itself no longer reads dispatch charges — see getDeclarerCharges).
export async function getDispatchChargeSources(declarerIds: string[], client: PrismaOrTxClient = prisma): Promise<{ dispatchId: string; sourceId: string; quantity: number; amount: number }[]> {
  if (declarerIds.length === 0) return [];
  const f = await loadChargeFacts(declarerIds, client);
  const { allocations } = resolveChargeAllocations(f.layers, f.dispatches, f.reductions);
  return [...allocations].flatMap(([dispatchId, list]) => list.filter((a) => a.source === "purchase" && a.declarationFee > 0).map((a) => ({ dispatchId, sourceId: a.sourceId, quantity: a.quantity, amount: a.quantity * a.declarationFee })));
}

// The obligation a dispatch's approval establishes. Read-only: approveDeclarerDispatch stores the result inside its transaction and declarer-stock lock, AFTER the status flip.
export async function declarationAllocationFor(client: PrismaOrTxClient, declarerId: string, dispatchId: string): Promise<ChargeAllocation[]> {
  const f = await loadChargeFacts([declarerId], client);
  const dispatch = f.dispatches.find((d) => d.id === dispatchId);
  if (!dispatch) throw new Error("declarationAllocationFor: the dispatch is not approved");
  return allocateForApproval(f.layers, f.dispatches, f.reductions, dispatch);
}

// For the protected edit of an APPROVED dispatch: call BEFORE its lines are replaced; call `next` AFTER, in the same transaction, and store what it returns. Read-only.
export async function prepareDeclarationAmendment(client: PrismaOrTxClient, declarerId: string, dispatchId: string): Promise<{ previous: ChargeAllocation[]; next: () => Promise<ChargeAllocation[]> }> {
  const was = await loadChargeFacts([declarerId], client);
  const old = was.dispatches.find((d) => d.id === dispatchId);
  if (!old) throw new Error("prepareDeclarationAmendment: the dispatch is not approved");
  const previous = resolveChargeAllocations(was.layers, was.dispatches, was.reductions).allocations.get(dispatchId) ?? [];
  return {
    previous,
    next: async () => {
      const now = await loadChargeFacts([declarerId], client);
      const dispatch = now.dispatches.find((d) => d.id === dispatchId)!;
      return amendAllocation(previous, dispatch);
    },
  };
}

// THE guard for every change that could rewrite an established charge (a purchase edit / void / delete, an Opening Goods edit, unapproving an earlier dispatch).
// Take it BEFORE the change and call the returned check AFTER it, in the same transaction; a non-null result is the refusal and the transaction must roll back.
//  · a charge derived for a dispatch with no stored allocation must come out exactly as before;
//  · units an approved dispatch was CHARGED for must still exist on their purchase, under the same declarer.
// The correction path is the existing one: unapprove the dispatch named, make the change, approve it again.
export async function guardEstablishedCharges(client: PrismaOrTxClient, declarerIds: string[], opts: { removing?: string } = {}): Promise<() => Promise<string | null>> {
  if (declarerIds.length === 0) return async () => null;
  const read = async () => {
    const f = await loadChargeFacts(declarerIds, client);
    const derived = f.dispatches.filter((d) => !d.stored && d.id !== opts.removing);
    const { allocations } = resolveChargeAllocations(f.layers, f.dispatches, f.reductions);
    const charges = [...chargesFromAllocations(f.dispatches, allocations).values()].flat();
    const all = chargeFingerprint(charges);
    const fingerprints = new Map(derived.map((d) => [d.id, all.get(d.id) ?? ""]));
    // Units established dispatches (stored or derived allocation) took from a purchase that the purchase no longer provides.
    const provided = new Map<string, number>();
    for (const l of f.layers) if (l.source === "purchase" && l.voidedAt === null) { const k = `${l.declarerId}|${l.sourceId}|${l.productId}`; provided.set(k, (provided.get(k) ?? 0) + l.quantity); }
    const used = new Map<string, { quantity: number; dispatchIds: Set<string> }>();
    for (const d of f.dispatches) for (const a of allocations.get(d.id) ?? []) {
      if (a.source !== "purchase" || !(a.declarationFee > 0) || d.id === opts.removing) continue; // units without a declaration value carry no charge: only the ordinary stock guard applies
      const k = `${d.declarerId}|${a.sourceId}|${a.productId}`; const u = used.get(k) ?? { quantity: 0, dispatchIds: new Set<string>() };
      u.quantity += a.quantity; u.dispatchIds.add(d.id); used.set(k, u);
    }
    const short = new Map([...used].map(([k, u]) => [k, { missing: u.quantity - (provided.get(k) ?? 0), dispatchIds: u.dispatchIds }]));
    return { fingerprints, short };
  };
  const before = await read();
  return async () => {
    const after = await read();
    const affected = new Set<string>();
    for (const [id, was] of before.fingerprints) if (after.fingerprints.has(id) && after.fingerprints.get(id) !== was) affected.add(id);
    for (const [k, now] of after.short) if (now.missing > 1e-9 && now.missing > (before.short.get(k)?.missing ?? 0) + 1e-9) for (const id of now.dispatchIds) affected.add(id);
    if (affected.size === 0) return null;
    const rows = await client.declarerDispatch.findMany({ where: { id: { in: [...affected] } }, orderBy: { seq: "asc" }, select: { seq: true } });
    return `This change would rewrite the declaration charge already established on ${rows.map((r) => declarerDispatchNumber(r.seq)).join(", ")}. Unapprove ${rows.length === 1 ? "that dispatch" : "those dispatches"} first (newest first), make the change, then approve again.`;
  };
}

// The charges that count against an account: dispatched on/after the opening balance's effective date AND from goods bought on/after it
// (the opening balance already carries what was owed for earlier purchases, so those are never charged a second time).
export function relevantCharges(charges: DeclarerCharge[], opening: { effectiveDate: Date } | null): DeclarerCharge[] {
  return relevantSince(relevantSince(charges, opening).map((c) => ({ date: c.layerDate, charge: c })), opening).map((x) => x.charge);
}

// One purchase's own declaration-fee total (quantity × declarationFee, summed across its lines)
// — the unit this app's "compute, don't store" convention feeds into foldDeclarerBalance above,
// same shape as a SupplierPurchase's totalAmount already is for Supplier debt.
export function purchaseDeclarationFeeTotal(lines: { quantity: number; declarationFee: number }[]): number {
  return lines.reduce((a, l) => a + l.quantity * l.declarationFee, 0);
}

export type DeclarerBalance = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  balanceCdf: number; balanceUsd: number; feesCdf: number; feesUsd: number; paidCdf: number; paidUsd: number;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  purchaseCount: number; stockQuantity: number;
  // The signed part of balanceCdf with no counterpart in balanceUsd (and vice versa) — see foldDeclarerBalance.
  unconvertedCdf: number; unconvertedUsd: number;
};

// Same "opening filters out anything dated before its own effectiveDate" rule as
// foldOpeningBalance (lib/metrics.ts) — purchases/payments before that date are assumed already
// folded into the opening figure, never double-counted on top of it.
export function relevantSince<T extends { date: Date }>(rows: T[], opening: { effectiveDate: Date } | null): T[] {
  return eligibleSinceOpening(rows, opening);
}

const DECLARER_PAYMENT_FOLD_SELECT = { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } as const;

export async function getDeclarersWithBalances(): Promise<DeclarerBalance[]> {
  const declarers = await prisma.declarer.findMany({
    orderBy: { name: "asc" },
    include: {
      purchases: { where: { voidedAt: null }, select: { id: true } },
      payments: { where: { status: "approved" }, select: DECLARER_PAYMENT_FOLD_SELECT },
      openingBalance: true,
    },
  });
  const chargesBy = await getDeclarerCharges(declarers.map((d) => d.id));
  const stockMaps = await getDeclarerStockMap(declarers.map((d) => d.id));
  // LIVE = closing on today's business day: the opening counts only once in force by the end of
  // today (openingAmountsAsOf with businessDayEndNow) — the one rule every balance view shares.
  const liveEnd = await businessDayEndNow();
  return declarers.map((d) => {
    const payments = relevantSince(d.payments, d.openingBalance);
    const fees = relevantCharges(chargesBy.get(d.id) ?? [], d.openingBalance);
    const { balanceCdf, balanceUsd, feesCdf, feesUsd, paidCdf, paidUsd, openingCdf, openingUsd, unconvertedCdf, unconvertedUsd } = foldDeclarerBalance(fees, payments, openingAmountsAsOf(d.openingBalance, liveEnd));
    const stockQuantity = [...(stockMaps.get(d.id)?.values() ?? [])].reduce((a, q) => a + q, 0);
    return {
      id: d.id, name: d.name, company: d.company, contactPerson: d.contactPerson, phone: d.phone, status: d.status, notes: d.notes,
      balanceCdf, balanceUsd, feesCdf, feesUsd, paidCdf, paidUsd, openingCdf, openingUsd, unconvertedCdf, unconvertedUsd,
      openingEffectiveDate: d.openingBalance ? fmtDateInput(d.openingBalance.effectiveDate) : null,
      openingNote: d.openingBalance?.notes ?? "",
      purchaseCount: d.purchases.length, stockQuantity,
    };
  });
}

// Range-scoped declarer payment total — approved DeclarerPayments only, dated within [from,to).
// Mirrors getPaymentsMadeInRange's exact shape/pattern (lib/metrics.ts, the Supplier equivalent)
// and getCustomerPaymentsMadeInRange's (lib/customers.ts) applied to DeclarerPayment instead —
// used by Faraj AI's business context (lib/aiContext.ts) for "payments made this period"; never
// duplicates getDeclarersWithBalances' all-time totals, this is a distinct, narrower window.
export async function getDeclarerPaymentsMadeInRange(from: Date, to: Date): Promise<{ cdf: number; usd: number; count: number }> {
  const [agg, count] = await Promise.all([
    prisma.declarerPayment.aggregate({ where: { status: "approved", date: { gte: from, lt: to } }, _sum: { amountCdf: true, amountUsd: true } }),
    prisma.declarerPayment.count({ where: { status: "approved", date: { gte: from, lt: to } } }),
  ]);
  return { cdf: agg._sum.amountCdf ?? 0, usd: agg._sum.amountUsd ?? 0, count };
}

// Range-scoped declarer dispatch count — approved DeclarerDispatches only, dated within [from,to).
// A plain count, never a second stock-movement calculation (the actual stock EFFECT of a dispatch
// stays exclusively computed by getDeclarerStockMap/getDeclarerStockRows above) — this exists only
// so Faraj AI can answer "how much dispatch activity this period" without re-deriving anything.
export async function getDeclarerDispatchesMadeInRange(from: Date, to: Date): Promise<{ count: number }> {
  const count = await prisma.declarerDispatch.count({ where: { status: "approved", date: { gte: from, lt: to } } });
  return { count };
}

// Historical point-in-time declarer balance — "what was Declarer X's balance on August 15?"
// (Faraj AI). Reuses the exact same canonical foldDeclarerBalance formula as
// getDeclarersWithBalances above (never a second formula); the only difference is that
// dispatch charges/payments dated on-or-after `asOf` are excluded before folding, so the result is the
// balance as it stood at the end of `asOf`, not today's live balance. Mirrors
// getSupplierBalancesAsOf's own shape exactly (lib/metrics.ts) — "fetch once, filter by date,
// fold locally," just declarer-side.
export async function getDeclarerBalancesAsOf(asOf: Date, declarerIds?: string[]): Promise<{ id: string; name: string; balanceCdf: number; balanceUsd: number; unconvertedCdf: number; unconvertedUsd: number }[]> {
  const declarers = await prisma.declarer.findMany({
    where: declarerIds ? { id: { in: declarerIds } } : undefined,
    orderBy: { name: "asc" },
    include: {
      payments: { where: { status: "approved", date: { lt: asOf } }, select: DECLARER_PAYMENT_FOLD_SELECT },
      openingBalance: true,
    },
  });
  const chargesBy = await getDeclarerCharges(declarers.map((d) => d.id));
  return declarers.map((d) => {
    const payments = relevantSince(d.payments, d.openingBalance);
    const fees = relevantCharges(chargesBy.get(d.id) ?? [], d.openingBalance).filter((c) => c.date < asOf);
    // The opening counts only once in force by `asOf` (openingAmountsAsOf); rows before its
    // effective date stay excluded either way (relevantSince above).
    const { balanceCdf, balanceUsd, unconvertedCdf, unconvertedUsd } = foldDeclarerBalance(fees, payments, openingAmountsAsOf(d.openingBalance, asOf));
    return { id: d.id, name: d.name, balanceCdf, balanceUsd, unconvertedCdf, unconvertedUsd };
  });
}

// Lean, single-declarer balance — used by the Declarer Payment form's live "current balance"
// display and by approveDeclarerPayment's advisory-lock re-check (re-read via the `client` param,
// same pattern as getSupplierBalanceOnly).
export async function getDeclarerBalanceOnly(declarerId: string, client: PrismaOrTxClient = prisma): Promise<{ balanceCdf: number; balanceUsd: number } | null> {
  const d = await client.declarer.findUnique({
    where: { id: declarerId },
    select: {
      payments: { where: { status: "approved" }, select: DECLARER_PAYMENT_FOLD_SELECT },
      openingBalance: true,
    },
  });
  if (!d) return null;
  const payments = relevantSince(d.payments, d.openingBalance);
  const fees = relevantCharges((await getDeclarerCharges([declarerId], client)).get(declarerId) ?? [], d.openingBalance);
  const { balanceCdf, balanceUsd } = foldDeclarerBalance(fees, payments, openingAmountsAsOf(d.openingBalance, await businessDayEndNow()));
  return { balanceCdf, balanceUsd };
}

// ---- Declarer Stock (the physical goods stage between Purchase and Central Stock) ----
//
// Available Declarer Stock, per declarer, per product = Opening Goods + every non-voided SupplierPurchaseLine
// under a purchase attached to this declarer (registered productId only — a free-text-only line
// has no real Product to attribute stock to) MINUS every APPROVED DeclarerDispatchLine quantity
// for that same declarer/product, plus every manual Declarer Stock Adjustment (signed, 2026-11-02) (a pending dispatch has zero stock effect — see
// getWarehouseStockMaps in lib/distribution.ts for the exact mirror-image rule on the Central
// Stock side of this same transfer). Batched form — one set of queries covering every requested
// declarer, instead of one set per declarer (same reasoning as getWarehouseStockMaps).
//
// `excludeDispatchId` (2026-09-13, over-dispatch fix) — leaves one specific dispatch's own lines
// out of the "approved dispatch" subtraction. In practice this is a no-op for every real caller
// today: a dispatch can only be edited/re-approved while pending (see updateDeclarerDispatch's own
// `locked` check), and a pending dispatch was never counted in the first place (the query above
// already filters to `status: "approved"`). It exists so checkDeclarerDispatchStock below can be
// called uniformly from create/edit/approve without each caller having to reason about whether
// exclusion is currently a no-op — if this app's approve/edit rules ever change to allow editing
// an already-approved dispatch, this keeps the stock check correct instead of silently double-
// counting that dispatch's own quantity against itself.
export async function getDeclarerStockMap(declarerIds: string[], client: PrismaOrTx = prisma, excludeDispatchId?: string): Promise<Map<string, Map<string, number>>> {
  const maps = new Map<string, Map<string, number>>();
  for (const id of declarerIds) maps.set(id, new Map());
  if (declarerIds.length === 0) return maps;

  // Declarer Stock Quantity = Opening Goods + eligible Purchases − Approved Dispatches (2026-09-14
  // "Declarer Opening Goods Balance" — see DeclarerOpeningStock's own schema comment). Opening
  // Goods is an unconditional starting quantity, never date-filtered against anything (unlike
  // DeclarerOpeningBalance, which only matters for fees/payments dated on/after its own
  // effectiveDate) — it simply IS part of the running total, the same way a purchase is.
  const [openingIn, purchaseIn, dispatchOut, adjustments] = await Promise.all([
    client.declarerOpeningStock.findMany({
      where: { declarerId: { in: declarerIds } },
      select: { declarerId: true, productId: true, quantity: true },
    }),
    client.supplierPurchaseLine.findMany({
      where: { productId: { not: null }, purchase: { voidedAt: null, declarerId: { in: declarerIds } } },
      select: { productId: true, quantity: true, purchase: { select: { declarerId: true } } },
    }),
    client.declarerDispatchLine.findMany({
      where: { dispatch: { status: "approved", declarerId: { in: declarerIds }, ...(excludeDispatchId ? { id: { not: excludeDispatchId } } : {}) } },
      select: { productId: true, quantity: true, dispatch: { select: { declarerId: true } } },
    }),
    // Manual Declarer Stock Adjustments (2026-11-02): signed quantity corrections, immutable once written — quantity only, never a cost or a financial record.
    client.declarerStockAdjustment.findMany({ where: { declarerId: { in: declarerIds } }, select: { declarerId: true, productId: true, quantity: true } }),
  ]);

  const add = (declarerId: string | null, productId: string | null, qty: number) => {
    if (!declarerId || !productId) return;
    const map = maps.get(declarerId);
    if (!map) return;
    map.set(productId, (map.get(productId) ?? 0) + qty);
  };
  for (const o of openingIn) add(o.declarerId, o.productId, o.quantity);
  for (const l of purchaseIn) add(l.purchase.declarerId, l.productId, l.quantity);
  for (const l of dispatchOut) add(l.dispatch.declarerId, l.productId, -l.quantity);
  for (const a of adjustments) add(a.declarerId, a.productId, a.quantity);
  return maps;
}

// The ONE gate a Declarer Dispatch's requested lines must pass before they're allowed to become
// real (create, edit, or approve — see this function's three callers in app/actions.ts) — reuses
// getDeclarerStockMap, the exact same figure the Declarer Stock UI/Central Stock/Inventory reports
// already read, never a second availability formula (2026-09-13 fix). Every line for the SAME
// product is summed before comparing against one shared available figure (a dispatch could in
// theory list the same product on two lines). Callers MUST pass the same `client` they're about to
// write with (a `tx` from withAdvisoryLock's DECLARER_STOCK lock) — this check-then-act is only
// safe from a concurrent double-approval race because the advisory lock serializes it; called
// outside a lock it would be exactly the "two dispatches both read 50 available" race this fix
// exists to close (see approveDeclarerDispatch's own comment).
export async function checkDeclarerDispatchStock(
  declarerId: string,
  lines: { productId: string; quantity: number }[],
  opts: { excludeDispatchId?: string; client?: PrismaOrTx } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const requestedByProduct = new Map<string, number>();
  for (const l of lines) {
    if (!l.productId || l.quantity <= 0) continue;
    requestedByProduct.set(l.productId, (requestedByProduct.get(l.productId) ?? 0) + l.quantity);
  }
  if (requestedByProduct.size === 0) return { ok: true };

  const client = opts.client ?? prisma;
  const stockMaps = await getDeclarerStockMap([declarerId], client, opts.excludeDispatchId);
  const stockMap = stockMaps.get(declarerId) ?? new Map<string, number>();
  const products = await client.product.findMany({ where: { id: { in: [...requestedByProduct.keys()] } }, select: { id: true, name: true, unit: true } });
  const productById = new Map(products.map((p) => [p.id, p]));

  for (const [productId, requested] of requestedByProduct) {
    const available = stockMap.get(productId) ?? 0;
    if (requested > available) {
      const product = productById.get(productId);
      return { ok: false, error: `Insufficient Declarer Stock${product ? ` for ${product.name}` : ""}. Available: ${fmt(available)} ${product?.unit ?? "units"}.` };
    }
  }
  return { ok: true };
}

// A cost layer still holding stock (2026-11-16 FIFO) — what a screen shows when a product's remaining units do NOT all share one cost.
export type DeclarerLayerView = {
  key: string; kind: "purchase" | "opening" | "adjustment"; date: string; supplierName: string; invoiceNumber: string; purchaseId: string | null; purchaseLineId: string | null;
  originalQuantity: number; remaining: number; consumed: number;
  unitCost: number; declarationFee: number; transportCost: number; landedUnitCost: number; currency: string; exchangeRate: number | null; costKnown: boolean; valueRemaining: number;
  // Set New Price (2026-12-07): whether the units are now valued at a set price, and the rate saved with it (converts landedUnitCost / valueRemaining only).
  repriced?: boolean; landedRate?: number | null;
  // The active Finance → Exchange Rate when the row was loaded (2026-11-17 owner rule): used by the View All / detail / download unit prices ONLY for a layer with no saved rate (flagged there), never written back.
  fallbackRate?: number | null;
};
export type DeclarerStockRow = {
  productId: string; productName: string; unit: string;
  // Remaining units = Σ remaining layer units − any deficit = purchased + opening + adjustments − approved dispatched (the figure getDeclarerStockMap has always produced).
  quantity: number;
  // Presentation totals (2026-11-18, simplified Declarer Stock view): Stock In = every unit ever received (purchases + opening goods + positive adjustments, i.e. Σ FIFO layer quantities); Stock Out = everything removed
  // (approved dispatches + negative adjustments, incl. any flagged deficit) = Stock In − Balance. Derived from the SAME replay, never a second calculation: Balance = Stock In − Stock Out always.
  stockIn: number; stockOut: number;
  // FIFO (2026-11-16): the cost of the units that are actually LEFT, taken from their remaining purchase layers (lib/declarerFifo.ts). When every remaining unit is in ONE currency, unitCost is the quantity-weighted
  // equivalent of those layers in that currency (a single-layer row shows that layer's own cost). When the remaining layers are in MORE THAN ONE currency (`mixedCurrency`), `currency` is the currency holding
  // most units, stockValue is the WHOLE stock expressed in it (layers converted only at their own saved rates; a layer with none at the company rate, flagged in rateGap) and unitCost is that value ÷ the costed
  // units — a labelled equivalent, never an average of unlike amounts; `slices` and `layers` carry the exact per-currency, per-layer truth. Screens must use them, not unitCost, to explain a mixed row.
  unitCost: number; currency: string; unitCostSource: DeclarerUnitCostSource;
  stockValue: number;
  // The components of the (weighted-equivalent) landed cost, in `landedCurrency` (=== `currency`): supplier price + declaration fee + transport.
  supplierPrice: number; declarationFee: number; transportCost: number; landedCost: number; landedCurrency: string;
  // The SAME stock in both currencies at the CURRENT company rate (the pre-existing display convention for reports): each currency's own layers exact, the other converted at today's rate, 0 when no rate exists.
  stockValueCdf: number; stockValueUsd: number;
  // The stock's value in EACH currency at the SAVED rates of its remaining layers: a layer already in that currency is exact; another currency's layers through their OWN recorded rate; null when any layer has none.
  valueAtPurchaseRates: Record<DisplayCurrency, number | null>;
  // Which kinds of record lack a saved rate when a value above is unavailable (empty otherwise).
  rateGap: RateGapSource[];
  // The value in each currency with the company rate as the marked-estimate fallback for a layer with no saved rate (owner decision 2026-10-20) — null only when no company rate exists either.
  valueAtCompanyRate: Record<DisplayCurrency, number | null>;
  // 2026-11-16: the remaining stock split by layer currency (one entry = one currency; two = mixed) — each exact in its own currency. declarerValuationIn / declarerRowValueIn sum these, so no currency is ever dropped.
  slices: ValuedRow[]; mixedCurrency: boolean; nativeByCurrency: Record<DisplayCurrency, number>;
  // The remaining layers (oldest first) and what is NOT costed: units added by a positive adjustment (no cost source exists — counted, never valued) and units dispatched before any stock existed (a flagged deficit).
  layers: DeclarerLayerView[]; unknownCostQuantity: number; deficitQuantity: number;
  // Set New Price (2026-10-07): the latest StockPriceChange for this declarer+product — DISPLAY ONLY since 2026-11-16: it no longer restarts the cost pool or alters any layer's historical cost.
  // exchangeRate = the company rate saved WITH the price record (null when none was set that day); fallbackRate = the active Finance rate now (display conversion only, flagged "*").
  // applied = false: saved before 2026-12-03, a reference figure the stock is NOT valued at (saving it again applies it).
  priceSet: { unitCost: number; currency: string; date: string; quantity: number; exchangeRate?: number | null; fallbackRate?: number | null; applied?: boolean } | null;
};

// The raw, immutable facts a declarer's FIFO replay is made of — loaded once, in one batch of queries, for any number of declarers. Keyed "declarerId|productId".
export type DeclarerFifoInputs = { inflows: FifoInflow[]; outflows: FifoOutflow[]; reprices: FifoReprice[] };
export async function loadDeclarerFifoInputs(declarerIds: string[], client: PrismaOrTxClient = prisma): Promise<Map<string, DeclarerFifoInputs>> {
  const map = new Map<string, DeclarerFifoInputs>();
  if (declarerIds.length === 0) return map;
  const slot = (d: string, p: string) => { const k = `${d}|${p}`; let v = map.get(k); if (!v) { v = { inflows: [], outflows: [], reprices: [] }; map.set(k, v); } return v; };
  const [lines, opening, dispatchLines, adjustments, repriceRows] = await Promise.all([
    // Every non-voided purchase line routed through these declarers (SupplierPurchase has no approval status; `voidedAt` is the only exclusion).
    client.supplierPurchaseLine.findMany({
      where: { productId: { not: null }, purchase: { voidedAt: null, declarerId: { in: declarerIds } } },
      select: {
        id: true, productId: true, quantity: true, unitCost: true, declarationFee: true, transportCost: true,
        purchase: { select: { id: true, declarerId: true, date: true, createdAt: true, invoiceNumber: true, currency: true, exchangeRate: true, supplier: { select: { name: true } }, transports: { where: { lineAllocated: true }, select: { currency: true } } } },
      },
    }),
    client.declarerOpeningStock.findMany({ where: { declarerId: { in: declarerIds } }, select: { id: true, declarerId: true, productId: true, quantity: true, unitCost: true, currency: true, exchangeRate: true, date: true, createdAt: true } }),
    client.declarerDispatchLine.findMany({ where: { dispatch: { status: "approved", declarerId: { in: declarerIds } } }, select: { id: true, productId: true, quantity: true, dispatch: { select: { id: true, declarerId: true, date: true, createdAt: true } } } }),
    client.declarerStockAdjustment.findMany({ where: { declarerId: { in: declarerIds } }, select: { id: true, declarerId: true, productId: true, quantity: true, date: true, createdAt: true } }),
    // Set New Price that REPRICES the stock on hand (2026-12-03). A price saved before that rule has appliesToStock = false and stays the reference-only figure it always was — never retroactively applied.
    client.stockPriceChange.findMany({ where: { declarerId: { in: declarerIds }, appliesToStock: true }, select: { id: true, declarerId: true, productId: true, unitCost: true, currency: true, exchangeRate: true, date: true, createdAt: true } }),
  ]);
  for (const l of lines) {
    if (!l.productId || !l.purchase.declarerId) continue;
    // The line's transport is recorded in the purchase's ONE lineAllocated Transport row's own currency, expressed into the purchase's currency at the purchase's own stored rate (never today's) — as always.
    const transportCurrency = l.purchase.transports[0]?.currency ?? l.purchase.currency;
    const transportCost = transportInCurrency(l.transportCost, transportCurrency as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0;
    slot(l.purchase.declarerId, l.productId).inflows.push({
      key: `purchase:${l.id}`, kind: "purchase", id: l.id, date: l.purchase.date, createdAt: l.purchase.createdAt, quantity: l.quantity, costKnown: true,
      unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate,
      refs: { purchaseId: l.purchase.id, purchaseLineId: l.id, supplierName: l.purchase.supplier.name, invoiceNumber: l.purchase.invoiceNumber },
    });
  }
  // Opening Goods = the oldest layer, with its recorded cost and rate (its unitCost is already a full landed cost). A line saved with NO cost (0) has no reliable cost: it is counted, flagged, never valued.
  for (const o of opening) slot(o.declarerId, o.productId).inflows.push({ key: `opening:${o.id}`, kind: "opening", id: o.id, date: o.date, createdAt: o.createdAt, quantity: o.quantity, costKnown: o.unitCost > 0, unitCost: o.unitCost, declarationFee: 0, transportCost: 0, currency: o.currency, exchangeRate: o.exchangeRate, refs: {} });
  for (const d of dispatchLines) slot(d.dispatch.declarerId, d.productId).outflows.push({ key: `dispatch:${d.id}`, kind: "dispatch", id: d.id, date: d.dispatch.date, createdAt: d.dispatch.createdAt, quantity: d.quantity, refs: { dispatchId: d.dispatch.id } });
  // Adjustments: a negative one removes stock by FIFO like a dispatch. A positive one (2026-11-28, owner decision) is costed at the product's most recent purchase on or before
  // its date — this declarer's own, else the company's — taking that line's per-unit price, declaration fee and transport (the landed cost every purchase layer uses). It is a
  // valuation only: adjusted units never create or remove a declaration CHARGE (lib/declarerCharges.ts keeps charges apart from this valuation). No such purchase → counted, flagged, never valued.
  const positive = adjustments.filter((a) => a.quantity > 0);
  const priceProducts = [...new Set(positive.map((a) => a.productId))];
  const priceLines = priceProducts.length === 0 ? [] : await client.supplierPurchaseLine.findMany({
    where: { productId: { in: priceProducts }, unitCost: { gt: 0 }, purchase: { voidedAt: null } },
    select: { productId: true, quantity: true, unitCost: true, declarationFee: true, transportCost: true, purchase: { select: { declarerId: true, date: true, createdAt: true, currency: true, exchangeRate: true, transports: { where: { lineAllocated: true }, select: { currency: true } } } } },
  });
  const pricePoints = priceLines.map((l) => ({
    productId: l.productId as string, declarerId: l.purchase.declarerId, date: l.purchase.date, createdAt: l.purchase.createdAt, unitCost: l.unitCost, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate,
    declarationFee: l.declarationFee,
    transportPerUnit: l.quantity > 0 ? (transportInCurrency(l.transportCost, (l.purchase.transports[0]?.currency ?? l.purchase.currency) as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0) / l.quantity : 0,
  }));
  for (const a of adjustments) {
    const s = slot(a.declarerId, a.productId);
    if (a.quantity < 0) s.outflows.push({ key: `adjustment:${a.id}`, kind: "adjustment", id: a.id, date: a.date, createdAt: a.createdAt, quantity: -a.quantity, refs: { adjustmentId: a.id } });
    else if (a.quantity > 0) {
      const last = lastPurchasePrice(pricePoints, a.productId, a.date, a.declarerId);
      s.inflows.push({ key: `adjustment:${a.id}`, kind: "adjustment", id: a.id, date: a.date, createdAt: a.createdAt, quantity: a.quantity, costKnown: !!last, unitCost: last?.unitCost ?? 0, declarationFee: last?.declarationFee ?? 0, transportCost: (last?.transportPerUnit ?? 0) * a.quantity, currency: last?.currency ?? "", exchangeRate: last?.exchangeRate ?? null, refs: { adjustmentId: a.id } });
    }
  }
  for (const r of repriceRows) { const s = r.declarerId ? map.get(`${r.declarerId}|${r.productId}`) : undefined; if (s) s.reprices.push({ id: r.id, date: r.date, createdAt: r.createdAt, unitCost: r.unitCost, currency: r.currency, exchangeRate: r.exchangeRate }); }
  return map;
}

const toDisplay = (c: string): DisplayCurrency => (c === "USD" ? "USD" : "CDF");
export function declarerLayerViews(result: FifoResult, onlyRemaining = true, fallbackRate: number | null = null): DeclarerLayerView[] {
  return result.layers.filter((l) => (onlyRemaining ? l.remaining > 0 : true)).map((l) => ({
    key: l.key, kind: l.kind, date: fmtDateInput(l.date), supplierName: l.refs.supplierName ?? "", invoiceNumber: l.refs.invoiceNumber ?? "", purchaseId: l.refs.purchaseId ?? null, purchaseLineId: l.refs.purchaseLineId ?? null,
    originalQuantity: l.quantity, remaining: l.remaining, consumed: l.consumed, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost: l.quantity > 0 ? l.transportCost / l.quantity : 0,
    landedUnitCost: l.landedUnitCost, currency: l.currency, exchangeRate: l.exchangeRate, costKnown: l.costKnown, valueRemaining: layerRemainingValue(l), fallbackRate, repriced: !!l.repricedAt, landedRate: l.landedRate ?? null,
  }));
}

// ONE declarer+product's stock row from its FIFO replay (pure given the replay, the company rate and the display-only price record).
export function declarerStockRowFromFifo(productId: string, product: { name: string; unit: string; currency: string } | undefined, result: FifoResult, rate: number | null, priceSet: DeclarerStockRow["priceSet"]): DeclarerStockRow | null {
  const quantity = result.remaining;
  if (Math.abs(quantity) < 1e-9) return null; // exactly zero net stock: nothing on hand (history stays in the database) — a deficit stays visible
  const slices = fifoSlices(result);
  const dominant = [...slices].sort((a, b) => b.quantity - a.quantity)[0] ?? null;
  const nativeByCurrency = { CDF: 0, USD: 0 } as Record<DisplayCurrency, number>;
  const sliceRows: ValuedRow[] = slices.map((sl) => {
    const cur = toDisplay(sl.currency); const other: DisplayCurrency = cur === "USD" ? "CDF" : "USD"; const o = sliceValueInOther(sl, other);
    nativeByCurrency[cur] += sl.stockValue;
    const vp = { CDF: null, USD: null } as Record<DisplayCurrency, number | null>; vp[cur] = sl.stockValue; vp[other] = o.value;
    const vc = { CDF: null, USD: null } as Record<DisplayCurrency, number | null>; vc[cur] = sl.stockValue; vc[other] = convertOneWay(sl.stockValue, cur, rate);
    return { stockValue: sl.stockValue, currency: sl.currency, valueAtPurchaseRates: vp, valueAtCompanyRate: vc, rateGap: o.value == null ? o.missing : [] };
  });
  const total = (pick: (s: ValuedRow) => number | null): number | null => { let t = 0; for (const s of sliceRows) { const v = pick(s); if (v == null) return null; t += v; } return t + 0; };
  const valueAtPurchaseRates = { CDF: slices.length ? total((s) => s.valueAtPurchaseRates.CDF) : 0, USD: slices.length ? total((s) => s.valueAtPurchaseRates.USD) : 0 } as Record<DisplayCurrency, number | null>;
  const valueAtCompanyRate = { CDF: slices.length ? total((s) => s.valueAtCompanyRate?.CDF ?? null) : 0, USD: slices.length ? total((s) => s.valueAtCompanyRate?.USD ?? null) : 0 } as Record<DisplayCurrency, number | null>;
  const rateGap = [...new Set(sliceRows.flatMap((s) => s.rateGap ?? []))];
  const mixed = slices.length > 1;
  const currency = dominant?.currency ?? product?.currency ?? "CDF"; const dc = toDisplay(currency);
  const knownQty = slices.reduce((a, s) => a + s.quantity, 0);
  // Legacy single figures: one slice = exactly that slice; two = the whole stock in the dominant currency (never a dropped pool).
  const stockValue = !dominant ? 0 : !mixed ? dominant.stockValue : (valueAtPurchaseRates[dc] ?? valueAtCompanyRate[dc] ?? dominant.stockValue);
  const unitCost = !dominant ? 0 : !mixed ? dominant.landedCost : stockValue / knownQty;
  return {
    productId, productName: product?.name ?? "—", unit: product?.unit ?? "Unit",
    quantity, stockIn: result.layers.reduce((a, l) => a + l.quantity, 0) + 0, stockOut: result.layers.reduce((a, l) => a + l.quantity, 0) - quantity + 0, unitCost, currency, unitCostSource: dominant ? "fifo-remaining-layers" : "no-purchase-history",
    stockValue: stockValue + 0,
    supplierPrice: dominant?.supplierPrice ?? 0, declarationFee: dominant?.declarationFee ?? 0, transportCost: dominant?.transportCost ?? 0, landedCost: unitCost, landedCurrency: currency,
    stockValueCdf: nativeByCurrency.CDF + (convertOneWay(nativeByCurrency.USD, "USD", rate) ?? 0) + 0, stockValueUsd: nativeByCurrency.USD + (convertOneWay(nativeByCurrency.CDF, "CDF", rate) ?? 0) + 0,
    valueAtPurchaseRates, rateGap, valueAtCompanyRate, slices: sliceRows, mixedCurrency: mixed, nativeByCurrency,
    layers: declarerLayerViews(result, true, rate), unknownCostQuantity: unknownCostQuantity(result), deficitQuantity: result.deficit, priceSet,
  };
}

// Per-product Declarer Stock — THE one seam every Declarer Unit Cost consumer reads: the Declarer
// Stock page/tab and its pop-ups, the Declarer detail, the Declarer Stock report and its exports,
// the dashboard / General Report declarer-stock value, the dispatch form's snapshot and the
// read-only audit scripts. UNIT COST = the Average Landed Purchase Cost of this declarer's stock of
// this product (lib/declarerStockCost.ts, getDeclarerAverageLandedPurchaseCost — the rule,
// currency handling and fee treatment are documented there, once) and STOCK VALUE = quantity ×
// that. 2026-09-22: replaces the same-day "= Product Base Cost" rule; Product Base Cost is never
// read here at all any more.
// NOT the Central Stock Price (lib/centralStockPrice.ts) and deliberately not routed through it:
// this is DECLARER Stock — goods still held by a declarer, a separate pool. It only becomes an
// INPUT to the Central Stock Price when a Declarer Dispatch brings the goods into Central Stock,
// where the landed unitCost snapshotted on its lines is the new stock's price.
export async function getDeclarerStockRows(declarerId: string): Promise<DeclarerStockRow[]> {
  const [inputs, currentRate, priceChanges] = await Promise.all([
    loadDeclarerFifoInputs([declarerId]),
    getCurrentExchangeRate(),
    // Set New Price (2026-10-07) — kept for DISPLAY only since 2026-11-16: the latest price record per product is shown, but it no longer restarts the cost pool or changes any layer's cost.
    prisma.stockPriceChange.findMany({ where: { declarerId }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], select: { productId: true, unitCost: true, currency: true, quantity: true, date: true, exchangeRate: true, appliesToStock: true } }),
  ]);
  const rate = currentRate?.rate ?? null;
  const productIds = [...inputs.keys()].map((k) => k.split("|")[1]);
  const productById = new Map((await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, unit: true, currency: true } })).map((p) => [p.id, p]));
  const latestChange = new Map<string, (typeof priceChanges)[number]>();
  for (const c of priceChanges) if (!latestChange.has(c.productId)) latestChange.set(c.productId, c);
  const rows: DeclarerStockRow[] = [];
  for (const [key, v] of inputs) {
    const productId = key.split("|")[1];
    const c = latestChange.get(productId);
    const replay = replayFifo(v.inflows, v.outflows, v.reprices);
    // A price saved before 2026-12-03 is a reference only. A newer one (appliesToStock) has repriced the layers, so it is still "the price set" only while EVERY unit on hand carries it — a later purchase has its
    // own cost, and then the row's own landed cost is the one honest figure.
    const stillSet = !!c && (!c.appliesToStock || replay.layers.filter((l) => l.remaining > 0).every((l) => l.repricedAt));
    const row = declarerStockRowFromFifo(productId, productById.get(productId), replay, rate, c && stillSet ? { unitCost: c.unitCost, currency: c.currency, date: fmtDateInput(c.date), quantity: c.quantity, exchangeRate: c.exchangeRate ?? null, fallbackRate: rate, applied: c.appliesToStock } : null);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => a.productName.localeCompare(b.productName));
}

// One declarer+product's replay (the layers, what each dispatch consumed, the deficit) — the audit trail and the dispatch form's cost preview read it.
export async function getDeclarerFifoResult(declarerId: string, productId: string, client: PrismaOrTxClient = prisma): Promise<FifoResult> {
  const inputs = await loadDeclarerFifoInputs([declarerId], client);
  const v = inputs.get(`${declarerId}|${productId}`);
  return replayFifo(v?.inflows ?? [], v?.outflows ?? [], v?.reprices ?? []);
}

// `landedCost`/`currency` = the cost of the NEXT unit to leave (the oldest layer still holding stock — FIFO); `layers` = every layer still holding stock, oldest first, so the dispatch form can price the QUANTITY
// it is about to send exactly as the server will (previewFifoDraws) instead of one average for all of it.
export type DeclarerStockOption = { productId: string; productName: string; unit: string; available: number; landedCost: number; currency: string; layers: FifoDrawable[] };

// The Declarer Dispatch form's own "Available Declarer Stock" picker — every product this
// declarer currently holds any positive stock of, with its current landed cost (see
// DeclarerStockRow's own comment on why this is the most-recent-purchase figure, not a weighted
// average) so the form can snapshot it onto the new dispatch's DeclarerDispatchLine.unitCost.
// `includeProductIds` (2026-09-13 over-dispatch fix) — for the Declarer Dispatch EDIT form: a
// dispatch being edited is always still pending (see updateDeclarerDispatch's own `locked` check
// — nothing else reaches this form), so its own lines were NEVER subtracted from the figures
// below in the first place (only APPROVED dispatch lines are — see getDeclarerStockMap). The form
// used to "add back" its own existing quantity on top of this function's normal output, on the
// mistaken assumption that editing could happen on an already-approved (and thus already-
// subtracted) dispatch; it never can, so that add-back only ever inflated the shown "available"
// figure by the dispatch's own requested amount — harmless while this was purely informational
// text, but exactly backwards once it started gating Submit (see DeclarerDispatchForm.tsx's own
// comment). Passing this dispatch's own product ids here instead guarantees each one appears with
// its TRUE current figure — including zero/negative, if this declarer's stock of it is otherwise
// exhausted or already in deficit — rather than silently disappearing from the picker (this
// function's normal `quantity > 0` filter) or being estimated from nothing.
export async function getDeclarerStockOptions(declarerId: string, includeProductIds: string[] = []): Promise<DeclarerStockOption[]> {
  const rows = await getDeclarerStockRows(declarerId);
  const drawable = (r: DeclarerStockRow): FifoDrawable[] => r.layers.filter((l) => l.remaining > 0).map((l) => ({ key: l.key, remaining: l.remaining, landedUnitCost: l.landedUnitCost, currency: l.currency, exchangeRate: l.landedRate ?? l.exchangeRate, costKnown: l.costKnown, purchaseUnitCost: l.unitCost }));
  const asOption = (r: DeclarerStockRow): DeclarerStockOption => { const layers = drawable(r); const next = layers.find((l) => l.costKnown) ?? layers[0]; return { productId: r.productId, productName: r.productName, unit: r.unit, available: r.quantity, landedCost: next?.landedUnitCost ?? r.landedCost, currency: next?.currency || r.landedCurrency, layers }; };
  const options = rows.filter((r) => r.quantity > 0).map(asOption);
  const missing = includeProductIds.filter((id) => !options.some((o) => o.productId === id));
  if (missing.length > 0) {
    const byId = new Map(rows.map((r) => [r.productId, r]));
    const products = await prisma.product.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, unit: true, currency: true } });
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const id of missing) {
      const r = byId.get(id);
      if (r) { options.push(asOption(r)); continue; }
      // Not in getDeclarerStockRows at all = exactly zero net stock (that function's own zero skip) — true available is 0, not a fabricated positive number.
      const p = productById.get(id);
      if (p) options.push({ productId: p.id, productName: p.name, unit: p.unit, available: 0, landedCost: 0, currency: p.currency, layers: [] });
    }
  }
  return options;
}

export type DeclarerTotals = { totalQuantity: number; totalValue: number };

// Every declarer's stock, combined by product — the Inventory page's own "Declarer Stock" card
// (company-wide, not scoped to one declarer). Standardized 2026-09-13 to the SAME column shape as
// Central/Branch Stock (WarehouseStockTable: Product/Category/Quantity/Unit Cost/Stock
// Value/Status — see this app's own "one Inventory design" convention) rather than a bare
// Product/Quantity pair — reuses getDeclarerStockRows per declarer (never a second cost-lookup
// formula) and blends multiple declarers holding the same product via the EXACT SAME
// weighted-average-of-a-converted-pool technique getWarehouseStockRowsForWarehouses already uses
// for Central Stock's own declarer-sourced blend (lib/distribution.ts) — cross-currency portions
// converted via the CURRENT company rate for display only (never fabricated when none is set).
export type DeclarerStockTotalRow = {
  productId: string; productName: string; category: string | null; unit: string; quantity: number;
  unitCost: number; currency: string; stockValue: number; status: string;
  // True when this product's net Declarer Stock across every declarer is negative — historically
  // possible from a Declarer Dispatch recorded before the 2026-09-13 over-dispatch validation
  // existed. Never hidden (this row's own presence in `rows` already guarantees that — see this
  // function's own filter below), just flagged so the UI can call it out instead of showing a
  // bare negative number that reads like a formatting glitch.
  deficit: boolean;
};

export async function getAllDeclarerStockRows(): Promise<{ rows: DeclarerStockTotalRow[]; totalQuantity: number; totalValueByCurrency: Map<string, number>; totalValueCdf: number; totalValueUsd: number }> {
  const declarers = await prisma.declarer.findMany({ select: { id: true } });
  const [perDeclarerRows, currentRate] = await Promise.all([
    Promise.all(declarers.map((d) => getDeclarerStockRows(d.id))),
    getCurrentExchangeRate(),
  ]);

  const products = await prisma.product.findMany({ select: { id: true, name: true, unit: true, currency: true, status: true, category: { select: { name: true } } } });
  const productById = new Map(products.map((p) => [p.id, p]));

  const totals = new Map<string, { quantity: number; value: number }>();
  for (const declarerRows of perDeclarerRows) {
    for (const r of declarerRows) {
      const p = productById.get(r.productId);
      const targetCurrency = p?.currency ?? r.currency;
      // FIFO (2026-11-16): each currency's remaining layers are valued natively and only the OTHER currency's part is converted (at the company rate — this company-wide, current-valuation total's existing convention);
      // a row holding layers in both currencies therefore keeps BOTH — nothing is dropped.
      const value = (["CDF", "USD"] as const).reduce((a, c) => { const n = r.nativeByCurrency[c]; return !n ? a : a + (c === targetCurrency ? n : (convertOneWay(n, c, currentRate?.rate ?? null) ?? 0)); }, 0);
      const t = totals.get(r.productId) ?? { quantity: 0, value: 0 };
      t.quantity += r.quantity;
      t.value += value;
      totals.set(r.productId, t);
    }
  }

  // Never filtered to quantity > 0 (2026-09-13 fix) — a product genuinely at zero across every
  // declarer has nothing to show, but a NEGATIVE net (more ever dispatched than ever purchased —
  // only possible from a dispatch recorded before this date's over-dispatch validation existed)
  // must stay visible as a flagged deficit, never silently dropped from the table it would
  // otherwise still appear "clean" in. See DeclarerStockTotalRow.deficit's own comment.
  const rows: DeclarerStockTotalRow[] = [...totals.entries()]
    .filter(([, t]) => t.quantity !== 0)
    .map(([productId, t]) => {
      const p = productById.get(productId);
      return {
        productId, productName: p?.name ?? "—", category: p?.category?.name ?? null, unit: p?.unit ?? "Unit",
        // Each declarer's own Average Landed Purchase Cost can differ for the same product, so this
        // company-wide row's unit cost is the quantity-weighted blend: total value ÷ total quantity,
        // in the product's own currency (each declarer's value converted into it above). Rows with
        // quantity 0 are filtered out just above, so this never divides by zero.
        quantity: t.quantity, unitCost: t.value / t.quantity, currency: p?.currency ?? "CDF",
        stockValue: t.value, status: p?.status ?? "Active", deficit: t.quantity < 0,
      };
    })
    .sort((a, b) => a.productName.localeCompare(b.productName));
  // Never a single blended total across currencies (§21 of the 2026-09-13 standardization spec:
  // "Never do USD + CDF as one total") — grouped by currency, same as
  // WarehouseStockTable's own totalValueByCurrency.
  const totalValueByCurrency = new Map<string, number>();
  for (const r of rows) totalValueByCurrency.set(r.currency, (totalValueByCurrency.get(r.currency) ?? 0) + r.stockValue);
  // totalValueCdf/totalValueUsd (2026-09-18 ticket) — the company-wide Declarer Stock total,
  // expressed in BOTH currencies, summed directly from every per-declarer row's own
  // stockValueCdf/stockValueUsd (each already historically-correct per DeclarerStockRow's own
  // comment) — never re-derived from totalValueByCurrency above, which is native-currency-only
  // and would silently drop cross-currency value.
  let totalValueCdf = 0, totalValueUsd = 0;
  for (const declarerRows of perDeclarerRows) {
    for (const r of declarerRows) { totalValueCdf += r.stockValueCdf; totalValueUsd += r.stockValueUsd; }
  }
  return { rows, totalQuantity: rows.reduce((a, r) => a + r.quantity, 0), totalValueByCurrency, totalValueCdf, totalValueUsd };
}

export type DeclarerStockGroup = {
  declarerId: string; declarerName: string;
  rows: (DeclarerStockRow & { category: string | null; status: string; deficit: boolean })[];
  totalQuantity: number; totalValueByCurrency: Map<string, number>;
  // This declarer's stock expressed in EACH display currency (2026-10-19 currency selector —
  // declarerValuationIn, lib/declarerStockCost.ts): exact for rows in that currency, the other
  // currency's rows through their RECORDED PURCHASE RATES (row.valueAtPurchaseRates, counted
  // separately), incomplete when a nonzero other-currency row has no such value. No company rate.
  valueIn: Record<DisplayCurrency, CurrencyValuation>;
};

// THE canonical per-Declarer stock breakdown (2026-09-14 "Declarer Stock — complete fix") — for
// the Inventory page's own Declarer Stock section, which must show each declarer's stock
// SEPARATELY (never merged into one shared per-product pool the way getAllDeclarerStockRows'
// own company-wide total intentionally does — that function still exists, unchanged, purely for
// the single "Declarer Stock" VALUE figure the Inventory KPI card and General Report show; it was
// never wrong, it's a deliberately different, allowed "consolidated" aggregate, not a per-product
// quantity table). Reuses getDeclarerStockRows (this file, above) for every declarer — the SAME
// weighted-average-per-declarer+product calculation the Declarer Dispatch form and the Declarer
// Stock Report (lib/reports.ts) already call — never a second, hand-rolled stock formula. A
// declarer with zero current rows (nothing purchased-through-them-and-not-yet-dispatched) is
// simply omitted — nothing to show, not an error.
export async function getDeclarerStockByDeclarer(): Promise<DeclarerStockGroup[]> {
  const declarers = await prisma.declarer.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
  const [perDeclarerRows, products] = await Promise.all([
    Promise.all(declarers.map((d) => getDeclarerStockRows(d.id))),
    prisma.product.findMany({ select: { id: true, status: true, category: { select: { name: true } } } }),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));

  const groups: DeclarerStockGroup[] = [];
  declarers.forEach((d, i) => {
    // getDeclarerStockRows already excludes exactly-zero quantity (see its own `if (!quantity)
    // continue`) — a negative (deficit) row stays visible, same convention as
    // getAllDeclarerStockRows' own DeclarerStockTotalRow.deficit.
    const rows = perDeclarerRows[i].map((r) => {
      const p = productById.get(r.productId);
      return { ...r, category: p?.category?.name ?? null, status: p?.status ?? "Active", deficit: r.quantity < 0 };
    });
    if (rows.length === 0) return;
    // Never a single blended total across currencies (§21 of the 2026-09-13 standardization
    // spec: "Never do USD + CDF as one total") — same convention as every other stock total.
    const totalValueByCurrency = new Map<string, number>();
    // One entry per layer currency (2026-11-16 FIFO): a product with CDF and USD layers adds to BOTH totals, exactly, in their own currencies — never blended.
    for (const r of rows) for (const c of ["CDF", "USD"] as const) if (r.nativeByCurrency[c]) totalValueByCurrency.set(c, (totalValueByCurrency.get(c) ?? 0) + r.nativeByCurrency[c]);
    groups.push({
      declarerId: d.id, declarerName: d.name, rows,
      totalQuantity: rows.reduce((a, r) => a + r.quantity, 0), totalValueByCurrency,
      valueIn: { CDF: declarerValuationIn(rows, "CDF"), USD: declarerValuationIn(rows, "USD") },
    });
  });
  return groups;
}

export type DeclarerProductStockDetail = {
  declarerId: string; declarerName: string;
  productId: string; productName: string; unit: string; category: string | null; status: string;
  openingQuantity: number; openingUnitCost: number; openingCurrency: string; openingExchangeRate: number | null;
  // exchangeRate = THAT purchase's own stored rate (null when none was recorded) — display only.
  // transportCost is this line's own share of the purchase's transport, PER UNIT (the stored
  // SupplierPurchaseLine.transportCost is a line amount — this divides by quantity, same convention
  // as unitCost/declarationFee), already expressed in the purchase's own `currency` (2026-09-28 —
  // same conversion getDeclarerStockRows itself uses, so this audit trail's own
  // unitCost + declarationFee + transportCost always reconciles to the summary landedCost below).
  purchases: { id: string; date: Date; supplierName: string; invoiceNumber: string; quantity: number; unitCost: number; declarationFee: number; transportCost: number; currency: string; exchangeRate: number | null }[];
  // lineId (2026-11-19, additive) = the dispatch LINE this row is, so the unified Cost & Movement History can attach that line's FIFO layer consumption.
  dispatches: { id: string; lineId: string; date: Date; reference: string; status: string; driverName?: string; quantity: number; unitCost: number; currency: string }[];
  // Manual Declarer Stock Adjustments for this declarer + product (2026-11-02), newest first — signed quantity, with the on-hand quantity before / after.
  adjustments: { id: string; seq: number; date: Date; quantity: number; quantityBefore: number; quantityAfter: number; reason: string; notes: string }[];
  purchasedQuantity: number; approvedDispatchedQuantity: number; adjustedQuantity: number;
  // Stock In / Stock Out totals (see DeclarerStockRow) — Stock In − Stock Out = quantity.
  stockIn: number; stockOut: number;
  // unitCost/stockValue/currency = the Declarer Unit Cost (the Average Landed Purchase Cost);
  // landedCost/landedCurrency are that same figure's components' sum, kept for the audit trail.
  quantity: number; unitCost: number; unitCostSource: DeclarerUnitCostSource; landedCost: number; landedCurrency: string; stockValue: number; currency: string;
  // Set New Price (2026-10-07): the latest price record (display only since the 2026-11-16 FIFO rule — it no longer restarts any cost).
  priceSet: DeclarerStockRow["priceSet"];
  // FIFO (2026-11-16) audit trail: EVERY cost layer (including fully consumed ones, oldest first) with what is left of it, and which layer each approved dispatch line consumed (quantity × that layer's landed cost, in its own currency).
  layers: DeclarerLayerView[];
  layerConsumptions: { dispatchLineId: string; dispatchId: string; layerKey: string; quantity: number; landedUnitCost: number; currency: string }[];
  // The same FIFO replay's consumption by NEGATIVE stock adjustments (2026-11-19, additive; read straight from the replay — nothing recomputed).
  adjustmentConsumptions: { adjustmentId: string; layerKey: string; quantity: number; landedUnitCost: number; currency: string }[];
  mixedCurrency: boolean; unknownCostQuantity: number; deficitQuantity: number;
};

// The full audit trail behind ONE Declarer's ONE product's current stock figure (2026-09-14
// "Declarer Stock — complete fix", §10: "show the complete calculation... so we can audit where
// the current quantity came from") — every line item this declarer+product's quantity/landedCost
// is actually built from: Opening Stock, every non-voided Purchase line routed through this
// declarer, and every Declarer Dispatch line (pending AND approved — approval status shown per
// row, since only approved lines actually subtract, but a pending one is still real, visible
// history, never hidden). The summary figures (quantity/landedCost/stockValue/currency) are read
// straight from getDeclarerStockRows — the SAME canonical calculation every other consumer uses —
// never recomputed a second way here; this function only adds the line-item detail behind it.
export async function getDeclarerProductStockDetail(declarerId: string, productId: string): Promise<DeclarerProductStockDetail | null> {
  const [declarer, product, opening, purchaseLines, dispatchLines, stockRows, adjustmentRows] = await Promise.all([
    prisma.declarer.findUnique({ where: { id: declarerId }, select: { id: true, name: true } }),
    prisma.product.findUnique({ where: { id: productId }, select: { id: true, name: true, unit: true, status: true, currency: true, category: { select: { name: true } } } }),
    prisma.declarerOpeningStock.findUnique({ where: { declarerId_productId: { declarerId, productId } } }),
    prisma.supplierPurchaseLine.findMany({
      where: { productId, purchase: { declarerId, voidedAt: null } },
      select: {
        id: true, quantity: true, unitCost: true, declarationFee: true, transportCost: true,
        purchase: { select: { date: true, invoiceNumber: true, currency: true, exchangeRate: true, supplier: { select: { name: true } }, transports: { where: { lineAllocated: true }, select: { currency: true } } } },
      },
      orderBy: { purchase: { date: "asc" } },
    }),
    prisma.declarerDispatchLine.findMany({
      where: { productId, dispatch: { declarerId } },
      select: { id: true, quantity: true, unitCost: true, currency: true, dispatchId: true, dispatch: { select: { date: true, reference: true, status: true, driverName: true, driver: { select: { name: true } } } } },
      orderBy: { dispatch: { date: "asc" } },
    }),
    getDeclarerStockRows(declarerId),
    prisma.declarerStockAdjustment.findMany({ where: { declarerId, productId }, orderBy: [{ date: "desc" }, { seq: "desc" }], select: { id: true, seq: true, date: true, quantity: true, quantityBefore: true, quantityAfter: true, reason: true, notes: true } }),
  ]);
  if (!declarer || !product) return null;
  const row = stockRows.find((r) => r.productId === productId);
  const fifo = await getDeclarerFifoResult(declarerId, productId);
  const lineByKey = new Map(dispatchLines.map((l) => [`dispatch:${l.id}`, l]));
  const layerConsumptions = fifo.consumptions.filter((c) => c.outflowKind === "dispatch").map((c) => { const l = lineByKey.get(c.outflowKey); return { dispatchLineId: l?.id ?? "", dispatchId: l?.dispatchId ?? "", layerKey: c.layerKey, quantity: c.quantity, landedUnitCost: c.landedUnitCost, currency: c.currency }; });
  const adjustmentConsumptions = fifo.consumptions.filter((c) => c.outflowKind === "adjustment").map((c) => ({ adjustmentId: c.outflowKey.replace(/^adjustment:/, ""), layerKey: c.layerKey, quantity: c.quantity, landedUnitCost: c.landedUnitCost, currency: c.currency }));
  const approvedDispatchedQuantity = dispatchLines.filter((l) => l.dispatch.status === "approved").reduce((a, l) => a + l.quantity, 0);
  return {
    declarerId, declarerName: declarer.name,
    productId, productName: product.name, unit: product.unit, category: product.category?.name ?? null, status: product.status,
    openingQuantity: opening?.quantity ?? 0, openingUnitCost: opening?.unitCost ?? 0, openingCurrency: opening?.currency ?? product.currency, openingExchangeRate: opening?.exchangeRate ?? null,
    purchases: purchaseLines.map((l) => {
      const transportCurrency = l.purchase.transports[0]?.currency ?? l.purchase.currency;
      // Converted into the purchase's own currency, THEN divided by this line's own quantity — a
      // PER-UNIT figure, matching unitCost/declarationFee's own per-unit meaning, so this row's own
      // three numbers always reconcile by simple addition to the summary landedCost above (unlike
      // the raw stored SupplierPurchaseLine.transportCost, which is a LINE amount).
      const transportTotal = transportInCurrency(l.transportCost, transportCurrency as "CDF" | "USD", l.purchase.currency as "CDF" | "USD", l.purchase.exchangeRate) ?? 0;
      const transportCost = l.quantity > 0 ? transportTotal / l.quantity : 0;
      return {
        id: l.id, date: l.purchase.date, supplierName: l.purchase.supplier.name, invoiceNumber: l.purchase.invoiceNumber,
        quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, transportCost, currency: l.purchase.currency, exchangeRate: l.purchase.exchangeRate,
      };
    }),
    dispatches: dispatchLines.map((l) => ({
      id: l.dispatchId, lineId: l.id, date: l.dispatch.date, reference: l.dispatch.reference, status: l.dispatch.status,
      driverName: l.dispatch.driverName.trim() || l.dispatch.driver?.name.trim() || "", // the dispatch's own recorded driver (else the linked record's name)
      quantity: l.quantity, unitCost: l.unitCost, currency: l.currency,
    })),
    adjustments: adjustmentRows,
    purchasedQuantity: purchaseLines.reduce((a, l) => a + l.quantity, 0), approvedDispatchedQuantity, adjustedQuantity: adjustmentRows.reduce((a, x) => a + x.quantity, 0),
    stockIn: fifo.layers.reduce((a, l) => a + l.quantity, 0) + 0, stockOut: fifo.layers.reduce((a, l) => a + l.quantity, 0) - (row?.quantity ?? 0) + 0,
    quantity: row?.quantity ?? 0, unitCost: row?.unitCost ?? 0, unitCostSource: row?.unitCostSource ?? "no-purchase-history", landedCost: row?.landedCost ?? 0, landedCurrency: row?.landedCurrency ?? product.currency,
    priceSet: row?.priceSet ?? null,
    stockValue: row?.stockValue ?? 0, currency: row?.currency ?? product.currency,
    layers: declarerLayerViews(fifo, false), layerConsumptions, adjustmentConsumptions, mixedCurrency: row?.mixedCurrency ?? false, unknownCostQuantity: row?.unknownCostQuantity ?? 0, deficitQuantity: row?.deficitQuantity ?? 0,
  };
}

// ---- Declarer Payment ↔ Purchase/Declaration linking (2026-09-12) ----

export type DeclarationLine = { productId: string | null; productName: string; quantity: number; declarationFee: number; declarationAmount: number };
export type DeclarerPurchaseOption = {
  id: string; invoiceNumber: string; date: string; supplierId: string; supplierName: string;
  currency: string; exchangeRate: number | null; declarationTotal: number; lines: DeclarationLine[];
};

// The Declarer Payment form's own "Related Purchase / Declaration" picker (§6 of the 2026-09-12
// spec) — every non-voided purchase routed through THIS declarer, each with its own real
// Product/Qty/Declaration Fee breakdown (never re-derived client-side — this is the one place a
// payment's "what am I paying for" detail is read from). Ordered newest-first, same convention as
// every other "pick a related record" list in this app.
export async function getDeclarerPurchaseOptions(declarerId: string): Promise<DeclarerPurchaseOption[]> {
  const purchases = await prisma.supplierPurchase.findMany({
    where: { declarerId, voidedAt: null },
    orderBy: { date: "desc" },
    include: { supplier: { select: { id: true, name: true } }, lines: { include: { product: { select: { id: true } } } } },
  });
  return purchases.map((p) => {
    const lines: DeclarationLine[] = p.lines.map((l) => ({
      productId: l.productId, productName: l.productName, quantity: l.quantity, declarationFee: l.declarationFee,
      declarationAmount: l.quantity * l.declarationFee,
    }));
    return {
      id: p.id, invoiceNumber: p.invoiceNumber, date: fmtDateInput(p.date), supplierId: p.supplier.id, supplierName: p.supplier.name,
      currency: p.currency, exchangeRate: p.exchangeRate, declarationTotal: lines.reduce((a, l) => a + l.declarationAmount, 0), lines,
    };
  });
}

// Lean lookup for a single purchase's own declaration breakdown (payment detail view, statement
// rows) — same shape as one entry of getDeclarerPurchaseOptions, without fetching every other
// purchase under the declarer.
export async function getDeclarationLinesForPurchase(purchaseId: string): Promise<{ supplierName: string; invoiceNumber: string; currency: string; lines: DeclarationLine[] } | null> {
  const p = await prisma.supplierPurchase.findUnique({
    where: { id: purchaseId },
    include: { supplier: { select: { name: true } }, lines: true },
  });
  if (!p) return null;
  return {
    supplierName: p.supplier.name, invoiceNumber: p.invoiceNumber || `PR-${p.id.slice(-8).toUpperCase()}`, currency: p.currency,
    lines: p.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, declarationFee: l.declarationFee, declarationAmount: l.quantity * l.declarationFee })),
  };
}

// ---- Declarer Opening Goods Balance (2026-09-14) ----
// A completely separate concept from DeclarerOpeningBalance (financial) — see
// DeclarerOpeningStock's own schema comment for the full reasoning. This is the one place these
// rows are read back for display (Declarer profile) and for the edit form's own prefill; saving
// them (create/update/full-replace) is in app/actions.ts, same "reads here, auth-gated writes
// there" split every other Declarer function in this file follows.
export type DeclarerOpeningStockRow = {
  id: string; productId: string; productName: string; unit: string;
  quantity: number; unitCost: number; currency: string; goodsValue: number; date: string; notes: string;
  // The CDF-per-USD rate recorded with the line, null when none (2026-10-19).
  exchangeRate: number | null;
};

export async function getDeclarerOpeningStockRows(declarerId: string): Promise<DeclarerOpeningStockRow[]> {
  const rows = await prisma.declarerOpeningStock.findMany({
    where: { declarerId },
    include: { product: { select: { name: true, unit: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    id: r.id, productId: r.productId, productName: r.product.name, unit: r.product.unit,
    quantity: r.quantity, unitCost: r.unitCost, currency: r.currency, goodsValue: r.goodsValue, exchangeRate: r.exchangeRate,
    date: fmtDateInput(r.date), notes: r.notes,
  }));
}

// ---- Declarer profile (Overview/Declarations/Payments/Stock/Dispatch — §14/§15) ----
// Mirrors getSupplierDetail (lib/metrics.ts) exactly: one batched read powering a single detail
// modal, same "purchases/payments/stock/dispatches, all real rows, nothing re-derived" shape.
export type DeclarerDetail = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  openingCdf: number; openingUsd: number; openingEffectiveDate: string | null; openingNote: string;
  feesCdf: number; feesUsd: number; paidCdf: number; paidUsd: number; balanceCdf: number; balanceUsd: number;
  purchases: {
    id: string; date: string; invoiceNumber: string; supplierName: string; currency: string; exchangeRate: number | null;
    totalAmount: number; declarationTotal: number; voided: boolean; lines: DeclarationLine[];
  }[];
  payments: {
    id: string; seq: number; date: string; amountCdf: number; amountUsd: number; usdSettlesCdf: boolean; cdfSettlesUsd: boolean;
    exchangeRate: number | null; method: string; referenceNumber: string; status: string; purchaseId: string | null;
  }[];
  stock: DeclarerStockRow[];
  stockTotals: DeclarerTotals;
  openingStock: DeclarerOpeningStockRow[];
  dispatches: { id: string; seq: number; date: string; reference: string; status: string; lines: { productName: string; quantity: number }[] }[];
};

export async function getDeclarerDetail(declarerId: string): Promise<DeclarerDetail | null> {
  const d = await prisma.declarer.findUnique({
    where: { id: declarerId },
    include: {
      purchases: {
        where: { voidedAt: null },
        orderBy: { date: "desc" },
        include: { supplier: { select: { name: true } }, lines: true },
      },
      payments: { orderBy: { date: "desc" } },
      openingBalance: true,
      dispatches: { orderBy: { date: "desc" }, include: { lines: { include: { product: { select: { name: true } } } } } },
    },
  });
  if (!d) return null;

  const paymentsForFold = relevantSince(d.payments.filter((p) => p.status === "approved"), d.openingBalance);
  const fees = relevantCharges((await getDeclarerCharges([declarerId])).get(declarerId) ?? [], d.openingBalance);
  const { balanceCdf, balanceUsd, feesCdf, feesUsd, paidCdf, paidUsd, openingCdf, openingUsd } = foldDeclarerBalance(fees, paymentsForFold, openingAmountsAsOf(d.openingBalance, await businessDayEndNow()));

  const [stock, openingStock] = await Promise.all([getDeclarerStockRows(declarerId), getDeclarerOpeningStockRows(declarerId)]);

  return {
    id: d.id, name: d.name, company: d.company, contactPerson: d.contactPerson, phone: d.phone, status: d.status, notes: d.notes,
    openingCdf, openingUsd, openingEffectiveDate: d.openingBalance ? fmtDateInput(d.openingBalance.effectiveDate) : null, openingNote: d.openingBalance?.notes ?? "",
    feesCdf, feesUsd, paidCdf, paidUsd, balanceCdf, balanceUsd, openingStock,
    purchases: d.purchases.map((p) => ({
      id: p.id, date: fmtDateInput(p.date), invoiceNumber: p.invoiceNumber, supplierName: p.supplier.name, currency: p.currency, exchangeRate: p.exchangeRate,
      totalAmount: p.totalAmount, declarationTotal: purchaseDeclarationFeeTotal(p.lines), voided: !!p.voidedAt,
      lines: p.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, declarationFee: l.declarationFee, declarationAmount: l.quantity * l.declarationFee })),
    })),
    payments: d.payments.map((p) => ({
      id: p.id, seq: p.seq, date: fmtDateInput(p.date), amountCdf: p.amountCdf, amountUsd: p.amountUsd, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd,
      exchangeRate: p.exchangeRate, method: p.method, referenceNumber: p.referenceNumber, status: p.status, purchaseId: p.purchaseId,
    })),
    stock, stockTotals: { totalQuantity: stock.reduce((a, r) => a + r.quantity, 0), totalValue: stock.reduce((a, r) => a + r.stockValue, 0) },
    dispatches: d.dispatches.map((disp) => ({
      id: disp.id, seq: disp.seq, date: fmtDateInput(disp.date), reference: disp.reference, status: disp.status,
      lines: disp.lines.map((l) => ({ productName: l.product.name, quantity: l.quantity })),
    })),
  };
}

// ---- Declarer Dispatch detail (2026-09-14 "add driver to declarer dispatch") — the single-record
// view behind the dispatch's own "View"/Print (see DeclarerDispatchDetailModal and
// app/print/declarer-dispatch/[id]). Each line's unitCost/currency is already the real historical
// landed cost snapshotted at dispatch time (resolveDeclarerDispatchLineCosts in app/actions.ts) —
// Value is computed here as quantity × that stored cost, never a second valuation formula.
export type DeclarerDispatchDetail = {
  id: string; seq: number; date: string; arrivalDate: string | null; reference: string; notes: string; status: string; locked: boolean;
  declarerName: string; driverName: string; driverNo: string; advanceAmount: number; advanceCurrency: string;
  // transportCost = the stored LINE amount (lib/lineTransport.ts); transportCurrency = the currency of
  // the dispatch's own line-allocated Transport record (null when none was recorded).
  lines: { productName: string; quantity: number; unitCost: number; currency: string; value: number; transportCost: number }[];
  transportCurrency: string | null;
  // The company rate captured at approval (null before approval / for legacy dispatches) — what Central
  // Stock converts this dispatch's transport at; the print document shows its Total at the same rate.
  exchangeRate: number | null;
};

export async function getDeclarerDispatchDetail(id: string): Promise<DeclarerDispatchDetail | null> {
  const d = await prisma.declarerDispatch.findUnique({
    where: { id },
    include: { declarer: { select: { name: true } }, lines: { include: { product: { select: { name: true } } } }, transports: { select: { currency: true, lineAllocated: true } } },
  });
  if (!d) return null;
  return {
    id: d.id, seq: d.seq, date: fmtDateInput(d.date), arrivalDate: d.arrivalDate ? fmtDateInput(d.arrivalDate) : null,
    reference: d.reference, notes: d.notes, status: d.status, locked: d.locked,
    declarerName: d.declarer.name, driverName: d.driverName, driverNo: d.driverNo,
    advanceAmount: d.advanceAmount, advanceCurrency: d.advanceCurrency,
    lines: d.lines.map((l) => ({ productName: l.product.name, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency, value: l.quantity * l.unitCost, transportCost: l.transportCost })),
    transportCurrency: d.transports.find((t) => t.lineAllocated)?.currency ?? d.transports[0]?.currency ?? null,
    exchangeRate: d.exchangeRate,
  };
}
