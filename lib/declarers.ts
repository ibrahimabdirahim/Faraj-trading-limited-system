import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { applyCurrencySettlementDirection, convertOneWay, type SettlementDirection } from "./currencySettlementMath";
import { getCurrentExchangeRate } from "./currencySettlement";
import { fmtDateInput, fmt } from "./format";
import type { PrismaOrTx } from "./distribution";

// Declarer — a customs/import declaration agent. A SEPARATE financial party from Supplier (see
// SupplierPurchase.declarerId/SupplierPurchaseLine.declarationFee's own schema comments for the
// full purchase-time split). This file is the one authoritative place both Declarer debt AND
// Declarer Stock are computed, mirroring lib/metrics.ts's Supplier balance functions and
// lib/distribution.ts's getWarehouseStockMaps respectively — never a second formula for either.

type PrismaOrTxClient = typeof prisma | Prisma.TransactionClient;

// ---- Declarer debt (quantity × declarationFee across every purchase under this declarer, minus
// every approved DeclarerPayment) ----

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
): { balanceCdf: number; balanceUsd: number; feesCdf: number; feesUsd: number; paidCdf: number; paidUsd: number; openingCdf: number; openingUsd: number } {
  const feeTotal = settleDeclarerFees(fees);
  const paid = settleDeclarerPayments(payments);
  const openingCdf = opening?.amountCdf ?? 0;
  const openingUsd = opening?.amountUsd ?? 0;
  return {
    balanceCdf: openingCdf - feeTotal.cdf + paid.cdf, balanceUsd: openingUsd - feeTotal.usd + paid.usd,
    feesCdf: feeTotal.cdf, feesUsd: feeTotal.usd, paidCdf: paid.cdf, paidUsd: paid.usd,
    openingCdf, openingUsd,
  };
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
};

// Same "opening filters out anything dated before its own effectiveDate" rule as
// foldOpeningBalance (lib/metrics.ts) — purchases/payments before that date are assumed already
// folded into the opening figure, never double-counted on top of it.
export function relevantSince<T extends { date: Date }>(rows: T[], opening: { effectiveDate: Date } | null): T[] {
  return opening ? rows.filter((r) => r.date >= opening.effectiveDate) : rows;
}

export async function getDeclarersWithBalances(): Promise<DeclarerBalance[]> {
  const declarers = await prisma.declarer.findMany({
    orderBy: { name: "asc" },
    include: {
      purchases: { where: { voidedAt: null }, select: { date: true, currency: true, exchangeRate: true, lines: { select: { quantity: true, declarationFee: true } } } },
      payments: { where: { status: "approved" }, select: { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } },
      openingBalance: true,
    },
  });
  const stockMaps = await getDeclarerStockMap(declarers.map((d) => d.id));
  return declarers.map((d) => {
    const purchases = relevantSince(d.purchases, d.openingBalance);
    const payments = relevantSince(d.payments, d.openingBalance);
    const fees = purchases.map((p) => ({ amount: purchaseDeclarationFeeTotal(p.lines), currency: p.currency, exchangeRate: p.exchangeRate }));
    const { balanceCdf, balanceUsd, feesCdf, feesUsd, paidCdf, paidUsd, openingCdf, openingUsd } = foldDeclarerBalance(fees, payments, d.openingBalance);
    const stockQuantity = [...(stockMaps.get(d.id)?.values() ?? [])].reduce((a, q) => a + q, 0);
    return {
      id: d.id, name: d.name, company: d.company, contactPerson: d.contactPerson, phone: d.phone, status: d.status, notes: d.notes,
      balanceCdf, balanceUsd, feesCdf, feesUsd, paidCdf, paidUsd, openingCdf, openingUsd,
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
// purchases/payments dated on-or-after `asOf` are excluded before folding, so the result is the
// balance as it stood at the end of `asOf`, not today's live balance. Mirrors
// getSupplierBalancesAsOf's own shape exactly (lib/metrics.ts) — "fetch once, filter by date,
// fold locally," just declarer-side.
export async function getDeclarerBalancesAsOf(asOf: Date, declarerIds?: string[]): Promise<{ id: string; name: string; balanceCdf: number; balanceUsd: number }[]> {
  const declarers = await prisma.declarer.findMany({
    where: declarerIds ? { id: { in: declarerIds } } : undefined,
    orderBy: { name: "asc" },
    include: {
      purchases: { where: { voidedAt: null, date: { lt: asOf } }, select: { date: true, currency: true, exchangeRate: true, lines: { select: { quantity: true, declarationFee: true } } } },
      payments: { where: { status: "approved", date: { lt: asOf } }, select: { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } },
      openingBalance: true,
    },
  });
  return declarers.map((d) => {
    const purchases = relevantSince(d.purchases, d.openingBalance);
    const payments = relevantSince(d.payments, d.openingBalance);
    const fees = purchases.map((p) => ({ amount: purchaseDeclarationFeeTotal(p.lines), currency: p.currency, exchangeRate: p.exchangeRate }));
    const { balanceCdf, balanceUsd } = foldDeclarerBalance(fees, payments, d.openingBalance);
    return { id: d.id, name: d.name, balanceCdf, balanceUsd };
  });
}

// Lean, single-declarer balance — used by the Declarer Payment form's live "current balance"
// display and by approveDeclarerPayment's advisory-lock re-check (re-read via the `client` param,
// same pattern as getSupplierBalanceOnly).
export async function getDeclarerBalanceOnly(declarerId: string, client: PrismaOrTxClient = prisma): Promise<{ balanceCdf: number; balanceUsd: number } | null> {
  const d = await client.declarer.findUnique({
    where: { id: declarerId },
    select: {
      purchases: { where: { voidedAt: null }, select: { date: true, currency: true, exchangeRate: true, lines: { select: { quantity: true, declarationFee: true } } } },
      payments: { where: { status: "approved" }, select: { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } },
      openingBalance: true,
    },
  });
  if (!d) return null;
  const purchases = relevantSince(d.purchases, d.openingBalance);
  const payments = relevantSince(d.payments, d.openingBalance);
  const fees = purchases.map((p) => ({ amount: purchaseDeclarationFeeTotal(p.lines), currency: p.currency, exchangeRate: p.exchangeRate }));
  const { balanceCdf, balanceUsd } = foldDeclarerBalance(fees, payments, d.openingBalance);
  return { balanceCdf, balanceUsd };
}

// ---- Declarer Stock (the physical goods stage between Purchase and Central Stock) ----
//
// Available Declarer Stock, per declarer, per product = every non-voided SupplierPurchaseLine
// under a purchase attached to this declarer (registered productId only — a free-text-only line
// has no real Product to attribute stock to) MINUS every APPROVED DeclarerDispatchLine quantity
// for that same declarer/product (a pending dispatch has zero stock effect — see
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
  const [openingIn, purchaseIn, dispatchOut] = await Promise.all([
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

export type DeclarerDispatchedValue = { quantity: number; valueByCurrency: Map<string, number> };

// Every approved DeclarerDispatchLine, grouped by product — the REAL landed-cost value (§1/§2 of
// the 2026-09-11 audit) that crossed from Declarer Stock into Central Stock, broken down by the
// CURRENCY each line's own unitCost was snapshotted in (see DeclarerDispatchLine.currency's own
// schema comment) rather than assumed to match Product.currency. getWarehouseStockRowsForWarehouses
// (lib/distribution.ts) reads this to value the declarer-sourced portion of Central Stock at its
// real historical cost instead of silently falling back to Product.baseCost — the ONE place this
// blend happens; never a second valuation engine, and never used for quantity (getWarehouseStockMaps
// already counts these lines for quantity — this is value only, read alongside it).
export async function getDeclarerDispatchedValueByProduct(client: PrismaOrTx = prisma): Promise<Map<string, DeclarerDispatchedValue>> {
  const lines = await client.declarerDispatchLine.findMany({
    where: { dispatch: { status: "approved" } },
    select: { productId: true, quantity: true, unitCost: true, currency: true },
  });
  const result = new Map<string, DeclarerDispatchedValue>();
  for (const l of lines) {
    const entry = result.get(l.productId) ?? { quantity: 0, valueByCurrency: new Map<string, number>() };
    entry.quantity += l.quantity;
    entry.valueByCurrency.set(l.currency, (entry.valueByCurrency.get(l.currency) ?? 0) + l.quantity * l.unitCost);
    result.set(l.productId, entry);
  }
  return result;
}

export type DeclarerStockRow = {
  productId: string; productName: string; unit: string;
  quantity: number; supplierPrice: number; declarationFee: number; landedCost: number; currency: string;
  stockValue: number;
  // 2026-09-18 "Final Stock Currency Report Structure + Historical FX Valuation" — the SAME
  // quantity's value expressed in BOTH currencies, additive to stockValue/currency above (never
  // replacing them — the "chosen dominant currency, minority discarded" native figure is
  // untouched). Unlike the native figure, these sum EVERY currency pool (nothing discarded),
  // since there's no "which currency wins" question once both are being reported: each pool's own
  // native landed cost contributes directly to its own currency's total, and converts into the
  // OTHER currency using EACH PURCHASE LINE'S OWN historical exchangeRate (SupplierPurchase.
  // exchangeRate, snapshotted at purchase entry, never today's rate) — the exact "reuse the stored
  // historical rate" requirement this ticket calls for, mirroring getPurchaseCostByProductBothCurrencies
  // (lib/distribution.ts)'s identical per-line treatment for Central Stock. DeclarerOpeningStock
  // lines have no purchase/exchangeRate of their own (a one-time manual balance, not a purchase
  // transaction) — those convert at the CURRENT company rate, the same documented convention
  // Central Stock's baseCost-fallback bucket already uses for figures with no historical rate
  // concept. A line whose currency needs converting but no rate exists (neither historical nor
  // current) contributes 0 to the other currency's total — never fabricated, matching this
  // codebase's established convertOneWay-returns-null-becomes-0 convention.
  stockValueCdf: number; stockValueUsd: number;
};

// Per-product Declarer Stock, for the Declarer Stock page/tab. supplierPrice/declarationFee are a
// QUANTITY-WEIGHTED AVERAGE across every non-voided purchase line ever recorded for this
// declarer+product (2026-09-14 fix — previously this used only the MOST RECENT purchase line,
// which silently discarded the real cost of every earlier batch the instant a second purchase at
// a different price came in). This app has no per-batch depletion tracking for Declarer Stock
// (the quantity itself is already "total purchased − total dispatched", not FIFO/batch-tracked —
// see getDeclarerStockMap above), so a perpetual weighted average over the FULL purchased pool is
// the correct match for that same quantity model: landedCost always prices the current quantity
// at what it actually, historically cost to bring in, never a stale single-batch figure.
// Multi-currency edge case: if the same declarer+product was purchased under more than one
// currency, the currency with the larger total quantity is used for the row (this app has no
// concept of a single Declarer Stock row split across two currencies) — the minority currency's
// lines are excluded from the average rather than silently converted at a fabricated rate: a
// genuinely mixed-currency single-product declarer stock is rare enough that this is flagged via
// the function's own reasoning rather than invented cross-currency math.
export async function getDeclarerStockRows(declarerId: string): Promise<DeclarerStockRow[]> {
  const [stockMaps, lines, opening, currentRate] = await Promise.all([
    getDeclarerStockMap([declarerId]),
    prisma.supplierPurchaseLine.findMany({
      where: { productId: { not: null }, purchase: { voidedAt: null, declarerId } },
      select: { productId: true, quantity: true, unitCost: true, declarationFee: true, purchase: { select: { currency: true, exchangeRate: true } }, product: { select: { name: true, unit: true } } },
    }),
    prisma.declarerOpeningStock.findMany({
      where: { declarerId },
      select: { productId: true, quantity: true, unitCost: true, currency: true, product: { select: { name: true, unit: true } } },
    }),
    getCurrentExchangeRate(),
  ]);
  const stockMap = stockMaps.get(declarerId) ?? new Map<string, number>();
  const rate = currentRate?.rate ?? null;

  // landedValueCdf/landedValueUsd (2026-09-18 ticket, see DeclarerStockRow's own comment) —
  // accumulated alongside the pre-existing costValue/feeValue, never replacing them. Each line's
  // own unitCost+declarationFee (declarationFee shares unitCost's currency — see
  // SupplierPurchaseLine.declarationFee's schema comment, "purely informational, never blended
  // into unitCost... stays the supplier's own price" — combined here only for the purpose of this
  // dual-currency total, landedCost itself still computed the pre-existing way below) contributes
  // directly to its own currency's total, and converts into the other currency via THIS LINE'S
  // OWN purchase.exchangeRate.
  type CurrencyPool = { qty: number; costValue: number; feeValue: number; landedValueCdf: number; landedValueUsd: number };
  const poolsByProduct = new Map<string, Map<string, CurrencyPool>>();
  const metaByProduct = new Map<string, { productName: string; unit: string }>();
  for (const l of lines) {
    if (!l.productId || l.quantity <= 0) continue;
    if (!metaByProduct.has(l.productId)) metaByProduct.set(l.productId, { productName: l.product!.name, unit: l.product!.unit });
    const byCurrency = poolsByProduct.get(l.productId) ?? new Map<string, CurrencyPool>();
    const pool = byCurrency.get(l.purchase.currency) ?? { qty: 0, costValue: 0, feeValue: 0, landedValueCdf: 0, landedValueUsd: 0 };
    pool.qty += l.quantity;
    pool.costValue += l.quantity * l.unitCost;
    pool.feeValue += l.quantity * l.declarationFee;
    const lineLandedNative = l.quantity * (l.unitCost + l.declarationFee);
    if (l.purchase.currency === "CDF") {
      pool.landedValueCdf += lineLandedNative;
      pool.landedValueUsd += convertOneWay(lineLandedNative, "CDF", l.purchase.exchangeRate ?? null) ?? 0;
    } else {
      pool.landedValueUsd += lineLandedNative;
      pool.landedValueCdf += convertOneWay(lineLandedNative, "USD", l.purchase.exchangeRate ?? null) ?? 0;
    }
    byCurrency.set(l.purchase.currency, pool);
    poolsByProduct.set(l.productId, byCurrency);
  }
  // Opening Goods joins the SAME weighted-average pool a purchase line would — its unitCost is
  // already a full landed cost (no separate declaration fee of its own, since it never passed
  // through a real customs declaration), so it contributes to the "supplier price" side only,
  // feeValue 0 — landedCost (supplierPrice+declarationFee, below) still comes out correct once
  // blended with any real purchases of the same product. It has no purchase/exchangeRate of its
  // own (a one-time manual balance, not a purchase transaction), so its cross-currency
  // contribution to landedValueCdf/landedValueUsd uses the CURRENT company rate — the same
  // documented convention Central Stock's baseCost-fallback bucket uses for figures with no
  // historical rate concept (never a second, invented "historical" rate for opening stock).
  for (const o of opening) {
    if (o.quantity <= 0) continue;
    if (!metaByProduct.has(o.productId)) metaByProduct.set(o.productId, { productName: o.product.name, unit: o.product.unit });
    const byCurrency = poolsByProduct.get(o.productId) ?? new Map<string, CurrencyPool>();
    const pool = byCurrency.get(o.currency) ?? { qty: 0, costValue: 0, feeValue: 0, landedValueCdf: 0, landedValueUsd: 0 };
    pool.qty += o.quantity;
    pool.costValue += o.quantity * o.unitCost;
    const lineLandedNative = o.quantity * o.unitCost;
    if (o.currency === "CDF") {
      pool.landedValueCdf += lineLandedNative;
      pool.landedValueUsd += convertOneWay(lineLandedNative, "CDF", rate) ?? 0;
    } else {
      pool.landedValueUsd += lineLandedNative;
      pool.landedValueCdf += convertOneWay(lineLandedNative, "USD", rate) ?? 0;
    }
    byCurrency.set(o.currency, pool);
    poolsByProduct.set(o.productId, byCurrency);
  }

  const rows: DeclarerStockRow[] = [];
  for (const [productId, quantity] of stockMap) {
    if (!quantity) continue;
    const meta = metaByProduct.get(productId);
    const byCurrency = poolsByProduct.get(productId);
    // The currency whose purchase lines carried the most quantity wins the row — see this
    // function's own header comment on the multi-currency edge case.
    let chosen: (CurrencyPool & { currency: string }) | null = null;
    let totalPoolQty = 0, totalLandedValueCdf = 0, totalLandedValueUsd = 0;
    if (byCurrency) {
      for (const [currency, pool] of byCurrency) {
        if (!chosen || pool.qty > chosen.qty) chosen = { ...pool, currency };
        totalPoolQty += pool.qty;
        totalLandedValueCdf += pool.landedValueCdf;
        totalLandedValueUsd += pool.landedValueUsd;
      }
    }
    const supplierPrice = chosen && chosen.qty > 0 ? chosen.costValue / chosen.qty : 0;
    const declarationFee = chosen && chosen.qty > 0 ? chosen.feeValue / chosen.qty : 0;
    const landedCost = supplierPrice + declarationFee;
    // Dual-currency total (2026-09-18 ticket) — unlike supplierPrice/declarationFee/landedCost
    // above, this sums EVERY currency pool (nothing discarded), so the avg unit cost here is
    // taken over totalPoolQty (all pools), not chosen.qty (winning pool only).
    const avgLandedUnitCostCdf = totalPoolQty > 0 ? totalLandedValueCdf / totalPoolQty : 0;
    const avgLandedUnitCostUsd = totalPoolQty > 0 ? totalLandedValueUsd / totalPoolQty : 0;
    rows.push({
      productId, productName: meta?.productName ?? "—", unit: meta?.unit ?? "Unit",
      quantity, supplierPrice, declarationFee, landedCost, currency: chosen?.currency ?? "USD",
      stockValue: quantity * landedCost,
      stockValueCdf: quantity * avgLandedUnitCostCdf, stockValueUsd: quantity * avgLandedUnitCostUsd,
    });
  }
  return rows.sort((a, b) => a.productName.localeCompare(b.productName));
}

export type DeclarerStockOption = { productId: string; productName: string; unit: string; available: number; landedCost: number; currency: string };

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
  const options = rows.filter((r) => r.quantity > 0).map((r) => ({ productId: r.productId, productName: r.productName, unit: r.unit, available: r.quantity, landedCost: r.landedCost, currency: r.currency }));
  const missing = includeProductIds.filter((id) => !options.some((o) => o.productId === id));
  if (missing.length > 0) {
    const byId = new Map(rows.map((r) => [r.productId, r]));
    const products = await prisma.product.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, unit: true, currency: true } });
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const id of missing) {
      const r = byId.get(id);
      if (r) { options.push({ productId: r.productId, productName: r.productName, unit: r.unit, available: r.quantity, landedCost: r.landedCost, currency: r.currency }); continue; }
      // Not in getDeclarerStockRows at all = exactly zero net stock (that function's own `if
      // (!quantity) continue` skips it) — true available is 0, not a fabricated positive number.
      const p = productById.get(id);
      if (p) options.push({ productId: p.id, productName: p.name, unit: p.unit, available: 0, landedCost: 0, currency: p.currency });
    }
  }
  return options;
}

export type DeclarerTotals = { totalQuantity: number; totalValue: number };

export async function getDeclarerStockTotals(declarerId: string): Promise<DeclarerTotals> {
  const rows = await getDeclarerStockRows(declarerId);
  return { totalQuantity: rows.reduce((a, r) => a + r.quantity, 0), totalValue: rows.reduce((a, r) => a + r.stockValue, 0) };
}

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
      const value = r.currency === targetCurrency ? r.stockValue : (convertOneWay(r.stockValue, r.currency as "CDF" | "USD", currentRate?.rate ?? null) ?? 0);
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
    for (const r of rows) totalValueByCurrency.set(r.currency, (totalValueByCurrency.get(r.currency) ?? 0) + r.stockValue);
    groups.push({
      declarerId: d.id, declarerName: d.name, rows,
      totalQuantity: rows.reduce((a, r) => a + r.quantity, 0), totalValueByCurrency,
    });
  });
  return groups;
}

export type DeclarerProductStockDetail = {
  declarerId: string; declarerName: string;
  productId: string; productName: string; unit: string; category: string | null; status: string;
  openingQuantity: number; openingUnitCost: number; openingCurrency: string;
  purchases: { id: string; date: Date; supplierName: string; invoiceNumber: string; quantity: number; unitCost: number; declarationFee: number; currency: string }[];
  dispatches: { id: string; date: Date; reference: string; status: string; quantity: number; unitCost: number; currency: string }[];
  purchasedQuantity: number; approvedDispatchedQuantity: number;
  quantity: number; landedCost: number; stockValue: number; currency: string;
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
  const [declarer, product, opening, purchaseLines, dispatchLines, stockRows] = await Promise.all([
    prisma.declarer.findUnique({ where: { id: declarerId }, select: { id: true, name: true } }),
    prisma.product.findUnique({ where: { id: productId }, select: { id: true, name: true, unit: true, status: true, currency: true, category: { select: { name: true } } } }),
    prisma.declarerOpeningStock.findUnique({ where: { declarerId_productId: { declarerId, productId } } }),
    prisma.supplierPurchaseLine.findMany({
      where: { productId, purchase: { declarerId, voidedAt: null } },
      select: { id: true, quantity: true, unitCost: true, declarationFee: true, purchase: { select: { date: true, invoiceNumber: true, currency: true, supplier: { select: { name: true } } } } },
      orderBy: { purchase: { date: "asc" } },
    }),
    prisma.declarerDispatchLine.findMany({
      where: { productId, dispatch: { declarerId } },
      select: { id: true, quantity: true, unitCost: true, currency: true, dispatchId: true, dispatch: { select: { date: true, reference: true, status: true } } },
      orderBy: { dispatch: { date: "asc" } },
    }),
    getDeclarerStockRows(declarerId),
  ]);
  if (!declarer || !product) return null;
  const row = stockRows.find((r) => r.productId === productId);
  const approvedDispatchedQuantity = dispatchLines.filter((l) => l.dispatch.status === "approved").reduce((a, l) => a + l.quantity, 0);
  return {
    declarerId, declarerName: declarer.name,
    productId, productName: product.name, unit: product.unit, category: product.category?.name ?? null, status: product.status,
    openingQuantity: opening?.quantity ?? 0, openingUnitCost: opening?.unitCost ?? 0, openingCurrency: opening?.currency ?? product.currency,
    purchases: purchaseLines.map((l) => ({
      id: l.id, date: l.purchase.date, supplierName: l.purchase.supplier.name, invoiceNumber: l.purchase.invoiceNumber,
      quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.declarationFee, currency: l.purchase.currency,
    })),
    dispatches: dispatchLines.map((l) => ({
      id: l.dispatchId, date: l.dispatch.date, reference: l.dispatch.reference, status: l.dispatch.status,
      quantity: l.quantity, unitCost: l.unitCost, currency: l.currency,
    })),
    purchasedQuantity: purchaseLines.reduce((a, l) => a + l.quantity, 0), approvedDispatchedQuantity,
    quantity: row?.quantity ?? 0, landedCost: row?.landedCost ?? 0, stockValue: row?.stockValue ?? 0, currency: row?.currency ?? product.currency,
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
};

export async function getDeclarerOpeningStockRows(declarerId: string): Promise<DeclarerOpeningStockRow[]> {
  const rows = await prisma.declarerOpeningStock.findMany({
    where: { declarerId },
    include: { product: { select: { name: true, unit: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    id: r.id, productId: r.productId, productName: r.product.name, unit: r.product.unit,
    quantity: r.quantity, unitCost: r.unitCost, currency: r.currency, goodsValue: r.goodsValue,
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

  const purchasesForFold = relevantSince(d.purchases, d.openingBalance);
  const paymentsForFold = relevantSince(d.payments.filter((p) => p.status === "approved"), d.openingBalance);
  const fees = purchasesForFold.map((p) => ({ amount: purchaseDeclarationFeeTotal(p.lines), currency: p.currency, exchangeRate: p.exchangeRate }));
  const { balanceCdf, balanceUsd, feesCdf, feesUsd, paidCdf, paidUsd, openingCdf, openingUsd } = foldDeclarerBalance(fees, paymentsForFold, d.openingBalance);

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
  lines: { productName: string; quantity: number; unitCost: number; currency: string; value: number }[];
};

export async function getDeclarerDispatchDetail(id: string): Promise<DeclarerDispatchDetail | null> {
  const d = await prisma.declarerDispatch.findUnique({
    where: { id },
    include: { declarer: { select: { name: true } }, lines: { include: { product: { select: { name: true } } } } },
  });
  if (!d) return null;
  return {
    id: d.id, seq: d.seq, date: fmtDateInput(d.date), arrivalDate: d.arrivalDate ? fmtDateInput(d.arrivalDate) : null,
    reference: d.reference, notes: d.notes, status: d.status, locked: d.locked,
    declarerName: d.declarer.name, driverName: d.driverName, driverNo: d.driverNo,
    advanceAmount: d.advanceAmount, advanceCurrency: d.advanceCurrency,
    lines: d.lines.map((l) => ({ productName: l.product.name, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency, value: l.quantity * l.unitCost })),
  };
}
