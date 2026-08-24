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
// out) but SUBTRACTS from the balance, and a payment is shown under "Credit" but ADDS — this is
// foldBranchGoodsBalance's own, deliberately-corrected convention ("opening − dispatched + paid";
// see that function's comment), not a generic accounting debit/credit rule. Never invert this to
// match a generic "debit adds, credit subtracts" mental model — that was tried and corrected
// earlier in this codebase specifically because it gave the wrong sign for branch balances.
import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { foldOpeningBalance, foldBranchGoodsBalance, resolveDateRange, type DateRangePreset } from "./metrics";
import { paymentNumber, goodsSettlementNumber, branchDispatchNumber, branchPaymentNumber } from "./format";

export { resolveDateRange, type DateRangePreset };

type Kind = "goods" | "payment" | "settlement";
type Entry = { date: Date; reference: string; description: string; debit: number; credit: number; delta: number; kind: Kind };

export type StatementRow = {
  date: Date; reference: string; description: string;
  debit: number; credit: number; balance: number; kind: Kind;
};

export type CurrencyStatement = {
  currency: "CDF" | "USD";
  openingBalance: number;
  rows: StatementRow[];
  totalGoods: number; totalPayments: number; totalSettlements: number;
  closingBalance: number;
};

function buildCurrencyStatement(currency: "CDF" | "USD", openingBalance: number, entries: Entry[]): CurrencyStatement {
  const sorted = [...entries].sort((a, b) => a.date.getTime() - b.date.getTime());
  let running = openingBalance;
  const rows: StatementRow[] = sorted.map((e) => {
    running = running + e.delta;
    return { date: e.date, reference: e.reference, description: e.description, debit: e.debit, credit: e.credit, balance: running, kind: e.kind };
  });
  return {
    currency, openingBalance, rows,
    totalGoods: sorted.filter((e) => e.kind === "goods").reduce((a, e) => a + e.debit, 0),
    totalPayments: sorted.filter((e) => e.kind === "payment").reduce((a, e) => a + e.credit, 0),
    totalSettlements: sorted.filter((e) => e.kind === "settlement").reduce((a, e) => a + e.credit, 0),
    closingBalance: running,
  };
}

// Builds the CDF/USD statement list for a currency filter — always at least one statement (CDF,
// possibly empty) so the UI never renders nothing, and never both when the caller asked for one
// specific currency only. A currency with no opening balance and no in-period activity is
// omitted when the filter is "both" (nothing to say about it), never merged into the other.
function selectStatements(
  currencyFilter: "CDF" | "USD" | undefined,
  openingCdf: number, openingUsd: number, cdfEntries: Entry[], usdEntries: Entry[],
): CurrencyStatement[] {
  const out: CurrencyStatement[] = [];
  const wantCdf = currencyFilter !== "USD";
  const wantUsd = currencyFilter !== "CDF";
  if (wantCdf && (currencyFilter === "CDF" || openingCdf !== 0 || cdfEntries.length > 0)) {
    out.push(buildCurrencyStatement("CDF", openingCdf, cdfEntries));
  }
  if (wantUsd && (currencyFilter === "USD" || openingUsd !== 0 || usdEntries.length > 0)) {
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

const SUPPLIER_INCLUDE = {
  purchases: { orderBy: { date: "asc" as const } },
  payments: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
  goodsSettlements: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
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
    const entry: Entry = { date: p.date, reference: p.invoiceNumber || "—", description: "Goods Received", debit: p.totalAmount, credit: 0, delta: p.totalAmount, kind: "goods" };
    (p.currency === "USD" ? usdEntries : cdfEntries).push(entry);
  }
  for (const pay of supplier.payments) {
    if (pay.date < from || pay.date >= to) continue;
    const ref = pay.referenceNumber || paymentNumber(pay.seq);
    if (pay.usdSettlesCdf) {
      // Mirrors settleSupplierPayments: the whole payment (CDF portion + USD portion converted
      // via its own stored exchangeRate) reduces Balance CDF only — Balance USD is untouched.
      const converted = pay.amountCdf + pay.amountUsd * (pay.exchangeRate ?? 0);
      if (converted !== 0) {
        const desc = pay.amountUsd > 0 ? `Payment Received (${pay.method}, incl. $${pay.amountUsd} @ ${pay.exchangeRate})` : `Payment Received (${pay.method})`;
        cdfEntries.push({ date: pay.date, reference: ref, description: desc, debit: 0, credit: converted, delta: -converted, kind: "payment" });
      }
    } else {
      if (pay.amountCdf !== 0) cdfEntries.push({ date: pay.date, reference: ref, description: `Payment Received (${pay.method})`, debit: 0, credit: pay.amountCdf, delta: -pay.amountCdf, kind: "payment" });
      if (pay.amountUsd !== 0) usdEntries.push({ date: pay.date, reference: ref, description: `Payment Received (${pay.method})`, debit: 0, credit: pay.amountUsd, delta: -pay.amountUsd, kind: "payment" });
    }
  }
  for (const s of supplier.goodsSettlements) {
    if (s.date < from || s.date >= to) continue;
    const entry: Entry = { date: s.date, reference: goodsSettlementNumber(s.seq), description: "Goods Settlement", debit: 0, credit: s.totalValue, delta: -s.totalValue, kind: "settlement" };
    (s.currency === "USD" ? usdEntries : cdfEntries).push(entry);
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
  goodsDispatches: { where: { status: "approved" }, orderBy: { date: "asc" as const } },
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
    // Shown under "Debit" (goods sent out) but SUBTRACTS from the balance — see foldBranchGoodsBalance.
    const entry: Entry = { date: d.date, reference: branchDispatchNumber(d.seq), description: "Goods Dispatched", debit: d.totalValue, credit: 0, delta: -d.totalValue, kind: "goods" };
    (d.currency === "USD" ? usdEntries : cdfEntries).push(entry);
  }
  for (const p of branch.payments) {
    if (p.date < from || p.date >= to) continue;
    const ref = p.referenceNumber || branchPaymentNumber(p.seq);
    // Shown under "Credit" but ADDS to the balance — see foldBranchGoodsBalance.
    if (p.amountCdf !== 0) cdfEntries.push({ date: p.date, reference: ref, description: `Payment Received (${p.method})`, debit: 0, credit: p.amountCdf, delta: p.amountCdf, kind: "payment" });
    if (p.amountUsd !== 0) usdEntries.push({ date: p.date, reference: ref, description: `Payment Received (${p.method})`, debit: 0, credit: p.amountUsd, delta: p.amountUsd, kind: "payment" });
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
