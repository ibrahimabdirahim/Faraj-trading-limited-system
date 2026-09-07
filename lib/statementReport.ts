// Data layer for the two Statement of Account report types (Supplier Statement, Branch
// Statement) — see app/(app)/reports/page.tsx's StatementWorkspace.
//
// A statement is one chronological, running-balance ledger: opening balance (the entity's
// balance as of just before the selected period, via the SAME canonical fold functions every
// other Supplier/Branch Accounts screen uses) followed by every transaction dated inside the
// period, each applied to the running balance with the exact same sign the fold functions use
// internally, so the closing balance can never disagree with foldOpeningBalance/
// foldBranchGoodsBalance's own totals — this file only decomposes those formulas into per-row
// deltas for display, it never re-derives them.
//
// `debit`/`credit` are DISPLAY-ONLY (which column an amount appears in) and are deliberately
// decoupled from `delta` (the actual signed effect on the running balance). For Supplier the two
// happen to agree (purchase=+debit, payment/settlement=-credit, exactly foldOpeningBalance's own
// signs). For Branch they do NOT: a dispatch is shown under "Debit" for readability (goods sent
// out) but SUBTRACTS from the balance (deepens the debt — negative = owed), while a payment is
// shown under "Credit" but ADDS (a payment reduces what's owed) — this is foldBranchGoodsBalance's
// own, confirmed convention ("opening − dispatched + paid"; see that function's comment), not a
// generic accounting debit/credit rule. Never invert this to match a generic "debit adds, credit
// subtracts" mental model — that was tried and corrected earlier in this codebase specifically
// because it gave the wrong sign for branch balances.
import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { foldOpeningBalance, foldBranchGoodsBalance, resolveDateRange, type DateRangePreset } from "./metrics";
import { applyCurrencySettlementDirection, type SettlementDirection } from "./currencySettlementMath";
import { paymentNumber, goodsSettlementNumber, branchDispatchNumber, branchPaymentNumber, fmtQty } from "./format";

export { resolveDateRange, type DateRangePreset };

type Kind = "goods" | "payment" | "settlement";
type Entry = {
  date: Date; reference: string; description: string; debit: number; credit: number; delta: number; kind: Kind;
  productName?: string; quantity?: number; unitValue?: number;
  // Purely informational (2026-09-03) — the transaction's own snapshotted rate (Purchase/
  // Dispatch/Payment), never fed into delta/debit/credit above, which stay derived from the real
  // currency-separated amount exactly as before this field existed. Deliberately REQUIRED (not
  // `?:`), not just typed `| null` — a payment-entry construction once silently omitted this
  // field entirely (TypeScript let it slide because it was optional), which left a genuinely
  // cross-currency-settled payment's own stored rate invisible in its own statement row even
  // though the database had it (fixed 2026-09-06). Requiring it means any future entry-
  // construction call site that forgets this field fails to COMPILE instead of silently
  // dropping the rate — pass `exchangeRate: null` explicitly when a transaction type genuinely
  // has none (e.g. Goods Settlement, which has no exchangeRate column at all).
  exchangeRate: number | null;
};

export type StatementRow = {
  date: Date; reference: string; description: string;
  debit: number; credit: number; balance: number; kind: Kind;
  productName?: string; quantity?: number; unitValue?: number;
  // Required for the same reason as Entry.exchangeRate above — see that field's comment.
  exchangeRate: number | null;
};

export type CurrencyStatement = {
  currency: "CDF" | "USD";
  openingBalance: number;
  rows: StatementRow[];
  totalGoods: number; totalPayments: number; totalSettlements: number; totalGoodsQuantity: number;
  closingBalance: number;
};

// A purchase/settlement/dispatch header carries one authoritative total (what
// foldOpeningBalance/foldBranchGoodsBalance actually read) but may have 0..N product lines
// underneath it. When the lines' own lineTotal figures sum to exactly that header total (always
// true for settlements/dispatches, true for the overwhelming majority of purchases — see this
// file's header comment), split into one Entry per product line so the goods are genuinely
// visible in the ledger, letting the running balance step through per product exactly as the
// on-screen table shows it. The LAST line absorbs any sub-cent rounding remainder in its DELTA
// only (never in its displayed debit/credit, which always stays that line's own real lineTotal),
// so sum(delta) === deltaSign * parentTotal exactly, always — the split can never disagree with
// the header total by even a fraction of a cent. When lines don't exist or don't reconcile
// (only possible for a purchase whose totalAmount was manually edited after line entry), fall
// back to a single row exactly as before, with the goods list folded into the description text
// instead of invented per-product amounts.
type LineLike = { productName: string; quantity: number | null; lineTotal: number; unitValue?: number };
function splitEntriesByLines(
  lines: LineLike[],
  parentTotal: number,
  base: { date: Date; reference: string; description: string; kind: Kind; column: "debit" | "credit"; deltaSign: 1 | -1; exchangeRate: number | null },
): Entry[] {
  // A per-product split row's description carries BOTH the transaction type and the product
  // ("Goods Settlement — Bunga"), same "Type — Goods" convention the no-lines-reconcile fallback
  // below already uses — so the transaction type is always visibly identifiable on its own,
  // never silently replaced by the bare product name.
  const mk = (amount: number, delta: number, extra?: { productName: string; quantity?: number; unitValue?: number }): Entry => ({
    date: base.date, reference: base.reference, kind: base.kind,
    description: extra ? `${base.description} — ${extra.productName}` : base.description,
    debit: base.column === "debit" ? amount : 0,
    credit: base.column === "credit" ? amount : 0,
    delta, productName: extra?.productName, quantity: extra?.quantity, unitValue: extra?.unitValue,
    exchangeRate: base.exchangeRate,
  });

  if (lines.length === 0) return [mk(parentTotal, base.deltaSign * parentTotal)];

  const sumLines = lines.reduce((a, l) => a + l.lineTotal, 0);
  if (Math.abs(sumLines - parentTotal) >= 0.01) {
    const goodsList = lines.map((l) => `${l.productName || "—"}${l.quantity != null ? ` (${fmtQty(l.quantity)})` : ""}`).join(", ");
    return [{ ...mk(parentTotal, base.deltaSign * parentTotal), description: `${base.description} — ${goodsList}` }];
  }

  let allocated = 0;
  return lines.map((l, i) => {
    const isLast = i === lines.length - 1;
    const lineDelta = isLast ? base.deltaSign * (parentTotal - allocated) : base.deltaSign * l.lineTotal;
    allocated += l.lineTotal;
    return mk(l.lineTotal, lineDelta, { productName: l.productName || "—", quantity: l.quantity ?? undefined, unitValue: l.unitValue });
  });
}

function buildCurrencyStatement(currency: "CDF" | "USD", openingBalance: number, entries: Entry[]): CurrencyStatement {
  const sorted = [...entries].sort((a, b) => a.date.getTime() - b.date.getTime());
  let running = openingBalance;
  const rows: StatementRow[] = sorted.map((e) => {
    running = running + e.delta;
    return {
      date: e.date, reference: e.reference, description: e.description, debit: e.debit, credit: e.credit, balance: running, kind: e.kind,
      productName: e.productName, quantity: e.quantity, unitValue: e.unitValue, exchangeRate: e.exchangeRate,
    };
  });
  return {
    currency, openingBalance, rows,
    totalGoods: sorted.filter((e) => e.kind === "goods").reduce((a, e) => a + e.debit, 0),
    totalPayments: sorted.filter((e) => e.kind === "payment").reduce((a, e) => a + e.credit, 0),
    totalSettlements: sorted.filter((e) => e.kind === "settlement").reduce((a, e) => a + e.credit, 0),
    totalGoodsQuantity: sorted.filter((e) => e.kind === "goods").reduce((a, e) => a + (e.quantity ?? 0), 0),
    closingBalance: running,
  };
}

// Builds the CDF/USD statement list — a currency filter must only ever GUARANTEE that the
// specifically-requested currency appears (even with zero opening balance and no in-period
// activity, so the caller sees an explicit "nothing here" rather than silent omission); it must
// never SUPPRESS the other currency's real history. Fixed 2026-09-05: the filter previously
// excluded the non-selected currency's statement outright (`wantCdf`/`wantUsd`), which silently
// dropped a supplier/branch's entire CDF (or USD) transaction history — opening balance, every
// purchase/payment/settlement/dispatch row, closing balance — the moment the OTHER currency was
// selected, even though that history was real and relevant to the period. A currency with no
// opening balance and no in-period activity is still omitted (nothing to say about it, and never
// merged into the other) UNLESS it's the one the caller explicitly asked for.
function selectStatements(
  currencyFilter: "CDF" | "USD" | undefined,
  openingCdf: number, openingUsd: number, cdfEntries: Entry[], usdEntries: Entry[],
): CurrencyStatement[] {
  const out: CurrencyStatement[] = [];
  if (currencyFilter === "CDF" || openingCdf !== 0 || cdfEntries.length > 0) {
    out.push(buildCurrencyStatement("CDF", openingCdf, cdfEntries));
  }
  if (currencyFilter === "USD" || openingUsd !== 0 || usdEntries.length > 0) {
    out.push(buildCurrencyStatement("USD", openingUsd, usdEntries));
  }
  if (out.length === 0) out.push(buildCurrencyStatement("CDF", 0, []));
  return out;
}

export type SupplierStatement = {
  supplier: { id: string; name: string; company: string; contactPerson: string; phone: string };
  from: Date; to: Date; generatedAt: Date;
  statements: CurrencyStatement[];
};

// Base fields common to every line-item table; each include below adds its OWN per-unit field
// name on top (unitCost/unitValue/unitPrice) — these differ per model, so a single shared
// `select` can't cover all three at once (Prisma rejects an unknown field per model).
const BASE_LINE_SELECT = { productName: true, quantity: true, lineTotal: true } as const;
const SUPPLIER_INCLUDE = {
  // A voided purchase (see voidSupplierPurchase) is excluded here — its financial effect is
  // reversed, so it never appears as a statement line nor contributes to opening/closing
  // balance; the underlying row and its void reason stay visible on the Supplier Detail page.
  purchases: { where: { voidedAt: null }, orderBy: { date: "asc" as const }, include: { lines: { select: { ...BASE_LINE_SELECT, unitCost: true } } } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  goodsSettlements: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { lines: { select: { ...BASE_LINE_SELECT, unitValue: true } } } },
  openingBalance: true,
} as const;
type SupplierWithLedger = Prisma.SupplierGetPayload<{ include: typeof SUPPLIER_INCLUDE }>;

// Builds one supplier's statement from already-fetched relations — shared by getSupplierStatement
// (one supplier) and getAllSuppliersStatement (every supplier, one batched query) so the two
// paths can never compute a supplier's ledger differently from each other.
function buildSupplierStatement(supplier: SupplierWithLedger, from: Date, to: Date, currency: "CDF" | "USD" | undefined, generatedAt: Date): SupplierStatement {
  const opening = foldOpeningBalance(
    supplier.purchases.filter((p) => p.date < from),
    supplier.payments.filter((p) => p.date < from),
    supplier.goodsSettlements.filter((s) => s.date < from),
    supplier.openingBalance,
  );

  const cdfEntries: Entry[] = [];
  const usdEntries: Entry[] = [];

  for (const p of supplier.purchases) {
    if (p.date < from || p.date >= to) continue;
    const entries = splitEntriesByLines(p.lines.map((l) => ({ ...l, unitValue: l.unitCost })), p.totalAmount, {
      date: p.date, reference: p.invoiceNumber || "—", description: "Goods Received", kind: "goods", column: "debit", deltaSign: 1,
      exchangeRate: p.exchangeRate,
    });
    (p.currency === "USD" ? usdEntries : cdfEntries).push(...entries);
  }
  for (const pay of supplier.payments) {
    if (pay.date < from || pay.date >= to) continue;
    const ref = pay.referenceNumber || paymentNumber(pay.seq);
    if (pay.usdSettlesCdf && pay.cdfSettlesUsd) {
      // "Both" (2026-09-06) — the current, only-user-facing payment model: amountCdf and amountUsd
      // are both real portions of the SAME payment, each ALSO converting into the other currency,
      // so both balances move — see applyCurrencySettlementDirection's own "both" comment. This
      // reuses the two existing booleans (see settleSupplierPayments' matching comment) rather
      // than a competing formula — same shared function every other kind here already calls.
      const applied = applyCurrencySettlementDirection(pay.amountCdf, pay.amountUsd, "both", pay.exchangeRate);
      // Rate is never repeated in the description text — the ledger's own dedicated Rate column
      // (fed by the exchangeRate carried on each entry below) is the ONE authoritative place it's
      // shown; the description only names the currency/amount that got converted.
      const cdfDesc = pay.amountUsd > 0 ? `Payment Made (${pay.method}, incl. $${pay.amountUsd})` : `Payment Made (${pay.method})`;
      const usdDesc = pay.amountCdf > 0 ? `Payment Made (${pay.method}, incl. ${pay.amountCdf} CDF)` : `Payment Made (${pay.method})`;
      if (applied.cdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: cdfDesc, debit: 0, credit: applied.cdf, delta: -applied.cdf, kind: "payment", exchangeRate: pay.exchangeRate });
      if (applied.usd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: usdDesc, debit: 0, credit: applied.usd, delta: -applied.usd, kind: "payment", exchangeRate: pay.exchangeRate });
    } else if (pay.usdSettlesCdf) {
      // Mirrors settleSupplierPayments: the whole payment (CDF portion + USD portion converted
      // via its own stored exchangeRate) reduces Balance CDF only — Balance USD is untouched.
      const converted = pay.amountCdf + pay.amountUsd * (pay.exchangeRate ?? 0);
      if (converted !== 0) {
        // Rate shown only via the dedicated Rate column (exchangeRate below) — never repeated in
        // the description text.
        const desc = pay.amountUsd > 0 ? `Payment Made (${pay.method}, incl. $${pay.amountUsd})` : `Payment Made (${pay.method})`;
        // exchangeRate carried through so the Rate/Equivalent ledger columns can show the rate
        // this payment actually converted at — same "purely informational, never fed into
        // delta/debit/credit" rule this file's header comment already establishes for Goods
        // Dispatched/Purchase; this was previously dropped here, leaving a genuinely-settled
        // cross-currency payment's own stored rate invisible in its own statement row.
        cdfEntries.push({ date: pay.date, reference: ref, description: desc, debit: 0, credit: converted, delta: -converted, kind: "payment", exchangeRate: pay.exchangeRate });
      }
    } else if (pay.cdfSettlesUsd) {
      // Reverse direction: the whole payment (USD portion + CDF portion converted via exchangeRate)
      // reduces Balance USD only — Balance CDF is untouched.
      const converted = pay.amountUsd + (pay.exchangeRate ? pay.amountCdf / pay.exchangeRate : 0);
      if (converted !== 0) {
        // Rate shown only via the dedicated Rate column (exchangeRate below) — never repeated in
        // the description text.
        const desc = pay.amountCdf > 0 ? `Payment Made (${pay.method}, incl. ${pay.amountCdf} CDF)` : `Payment Made (${pay.method})`;
        usdEntries.push({ date: pay.date, reference: ref, description: desc, debit: 0, credit: converted, delta: -converted, kind: "payment", exchangeRate: pay.exchangeRate });
      }
    } else {
      // A plain (non-settling) payment never has a stored rate — see createSupplierPayment,
      // which only ever populates exchangeRate for the usdSettlesCdf/cdfSettlesUsd branches above.
      if (pay.amountCdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: `Payment Made (${pay.method})`, debit: 0, credit: pay.amountCdf, delta: -pay.amountCdf, kind: "payment", exchangeRate: null });
      if (pay.amountUsd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: `Payment Made (${pay.method})`, debit: 0, credit: pay.amountUsd, delta: -pay.amountUsd, kind: "payment", exchangeRate: null });
    }
  }
  for (const s of supplier.goodsSettlements) {
    if (s.date < from || s.date >= to) continue;
    const entries = splitEntriesByLines(s.lines, s.totalValue, {
      // SupplierGoodsSettlement has no exchangeRate column at all (schema) — always null, never
      // a cross-currency settlement in the Payment sense.
      date: s.date, reference: goodsSettlementNumber(s.seq), description: "Goods Settlement", kind: "settlement", column: "credit", deltaSign: -1, exchangeRate: null,
    });
    (s.currency === "USD" ? usdEntries : cdfEntries).push(...entries);
  }

  return {
    supplier: { id: supplier.id, name: supplier.name, company: supplier.company, contactPerson: supplier.contactPerson, phone: supplier.phone },
    from, to, generatedAt,
    statements: selectStatements(currency, opening.balanceCdf, opening.balanceUsd, cdfEntries, usdEntries),
  };
}

export async function getSupplierStatement(input: { supplierId: string; from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<SupplierStatement | null> {
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId }, include: SUPPLIER_INCLUDE });
  if (!supplier) return null;
  return buildSupplierStatement(supplier, input.from, input.to, input.currency, new Date());
}

export type AllSuppliersStatement = { from: Date; to: Date; generatedAt: Date; suppliers: SupplierStatement[] };

// No supplier selected = a complete statement for every supplier, each its own clearly separated
// section — same buildSupplierStatement as the single-supplier path, one batched query instead
// of N round trips.
export async function getAllSuppliersStatement(input: { from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<AllSuppliersStatement> {
  const suppliers = await prisma.supplier.findMany({ orderBy: { name: "asc" }, include: SUPPLIER_INCLUDE });
  const generatedAt = new Date();
  return { from: input.from, to: input.to, generatedAt, suppliers: suppliers.map((s) => buildSupplierStatement(s, input.from, input.to, input.currency, generatedAt)) };
}

export type BranchStatement = {
  branch: { id: string; name: string; manager: string };
  from: Date; to: Date; generatedAt: Date;
  statements: CurrencyStatement[];
};

const BRANCH_INCLUDE = {
  goodsDispatches: { where: { status: "approved" }, orderBy: { date: "asc" as const }, include: { lines: { select: { ...BASE_LINE_SELECT, unitPrice: true } } } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  goodsOpeningBalance: true,
} as const;
type BranchWithLedger = Prisma.BranchGetPayload<{ include: typeof BRANCH_INCLUDE }>;

// Builds one branch's statement from already-fetched relations — shared by getBranchStatement
// (one branch) and getAllBranchesStatement (every branch, one batched query) so the two paths
// can never compute a branch's ledger differently from each other.
function buildBranchStatement(branch: BranchWithLedger, from: Date, to: Date, currency: "CDF" | "USD" | undefined, generatedAt: Date): BranchStatement {
  const opening = foldBranchGoodsBalance(
    branch.goodsDispatches.filter((d) => d.date < from),
    branch.payments.filter((p) => p.date < from),
    branch.goodsOpeningBalance,
  );

  const cdfEntries: Entry[] = [];
  const usdEntries: Entry[] = [];

  for (const d of branch.goodsDispatches) {
    if (d.date < from || d.date >= to) continue;
    // Shown under "Debit" (goods sent out) but SUBTRACTS from the balance — see
    // foldBranchGoodsBalance (negative = owed; a dispatch deepens the debt).
    const entries = splitEntriesByLines(d.lines.map((l) => ({ ...l, unitValue: l.unitPrice })), d.totalValue, {
      date: d.date, reference: branchDispatchNumber(d.seq), description: "Goods Dispatched", kind: "goods", column: "debit", deltaSign: -1,
      exchangeRate: d.exchangeRate,
    });
    (d.currency === "USD" ? usdEntries : cdfEntries).push(...entries);
  }
  for (const p of branch.payments) {
    if (p.date < from || p.date >= to) continue;
    const ref = p.referenceNumber || branchPaymentNumber(p.seq);
    // Same fold the server uses (applyCurrencySettlementDirection) — matching foldBranchGoodsBalance
    // exactly. "both" (2026-09-06, the current payment model) genuinely credits BOTH currencies at
    // once (amountCdf/amountUsd are both real portions of the SAME payment, each also converting
    // into the other) — everything else ("none"/legacy usd_to_cdf/cdf_to_usd) still credits at
    // most one side, exactly as before.
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as SettlementDirection, p.exchangeRate);
    // Mirrors SupplierPayment's own cross-currency description convention above — a settled
    // payment's description names the portion that got converted, instead of looking like a
    // plain same-currency payment.
    const isBoth = p.settlementDirection === "both";
    // Rate is never repeated in the description text — the ledger's own dedicated Rate column
    // (fed by exchangeRate on each entry below) is the ONE authoritative place it's shown.
    const cdfDesc = (isBoth && p.amountUsd > 0) || (p.settlementDirection === "usd_to_cdf" && p.amountUsd > 0) ? `Payment Received (${p.method}, incl. $${p.amountUsd})` : `Payment Received (${p.method})`;
    const usdDesc = (isBoth && p.amountCdf > 0) || (p.settlementDirection === "cdf_to_usd" && p.amountCdf > 0) ? `Payment Received (${p.method}, incl. ${p.amountCdf} CDF)` : `Payment Received (${p.method})`;
    // Shown under "Credit" and ADDS to the balance — see foldBranchGoodsBalance (a payment
    // reduces the debt, moving the balance back toward/through zero). exchangeRate carried
    // through (null for a plain, non-settling payment — see createBranchPayment) so the Rate/
    // Equivalent ledger columns can show the rate a genuinely-settled payment converted at,
    // purely informational — never fed into applied.cdf/applied.usd above.
    if (applied.cdf !== 0) cdfEntries.push({ date: p.date, reference: ref, description: cdfDesc, debit: 0, credit: applied.cdf, delta: applied.cdf, kind: "payment", exchangeRate: p.exchangeRate });
    if (applied.usd !== 0) usdEntries.push({ date: p.date, reference: ref, description: usdDesc, debit: 0, credit: applied.usd, delta: applied.usd, kind: "payment", exchangeRate: p.exchangeRate });
  }

  return {
    branch: { id: branch.id, name: branch.name, manager: branch.manager },
    from, to, generatedAt,
    statements: selectStatements(currency, opening.balanceCdf, opening.balanceUsd, cdfEntries, usdEntries),
  };
}

export async function getBranchStatement(input: { branchId: string; from: Date; to: Date; currency?: "CDF" | "USD" }): Promise<BranchStatement | null> {
  const branch = await prisma.branch.findUnique({ where: { id: input.branchId }, include: BRANCH_INCLUDE });
  if (!branch) return null;
  return buildBranchStatement(branch, input.from, input.to, input.currency, new Date());
}

export type AllBranchesStatement = { from: Date; to: Date; generatedAt: Date; branches: BranchStatement[] };

// No branch selected = a complete statement for every branch the caller is allowed to see, each
// its own clearly separated section — restrictToIds threads a branch-restricted user's own
// allowed branch IDs straight into this query (mirrors every other branch-scoped query in the
// app, e.g. branchIdWhere), never applied as an after-the-fact filter.
export async function getAllBranchesStatement(input: { from: Date; to: Date; currency?: "CDF" | "USD"; restrictToIds?: string[] }): Promise<AllBranchesStatement> {
  const branches = await prisma.branch.findMany({
    where: { type: "branch", active: true, ...(input.restrictToIds ? { id: { in: input.restrictToIds } } : {}) },
    orderBy: { sortOrder: "asc" },
    include: BRANCH_INCLUDE,
  });
  const generatedAt = new Date();
  return { from: input.from, to: input.to, generatedAt, branches: branches.map((b) => buildBranchStatement(b, input.from, input.to, input.currency, generatedAt)) };
}
