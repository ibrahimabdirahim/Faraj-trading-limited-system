// READ-ONLY reconciliation + data audit for the authoritative account-sign rules (2026-09-21):
//   Supplier: Purchase −   Payment +   Receive Cash −   Goods Settlement +     (negative = Faraj owes the supplier)
//   Branch:   Goods Dispatched +   Give Cash +   Branch Payment −   Goods Settlement −   (positive = the branch owes Faraj)
//   Customer: Sale +   Customer Payment −                                          (positive = the customer owes Faraj)
// The signs themselves come from lib/accountSigns.ts (the one source); the amounts, conversions,
// eligibility and summation below are this script's own arithmetic.
//
// This script only ever SELECTs — it never writes, in any mode. For EVERY supplier, branch and
// customer in whichever database DATABASE_URL points at, it:
//   1. re-derives the balance straight from the raw transaction rows with the signs above, using
//      each row's OWN stored exchange rate (deliberately NOT through the app's balance folds, so a
//      bug in a fold can't hide itself), then
//   2. compares that figure with what the app shows: the account list, the single-account reader,
//      the all-time Statement closing balance, the report cell, and (branches) the account pop-up's
//      transaction-history running balance.
// It also inventories the stored fields that carry a direction (BranchPayment.flowDirection,
// SupplierPayment.kind), cross-currency rows with no stored rate, and Saved Statement snapshots.
//
// Balances are never stored — every figure is computed from the transaction rows on each read —
// so old and new records go through the identical calculation. The only stored per-row direction
// is BranchPayment.flowDirection; correcting it is scripts/fix-branch-payment-flow-direction.ts.
//
// Usage:  npx tsx scripts/reconcile-account-balances.ts            (summary + every mismatch)
//         npx tsx scripts/reconcile-account-balances.ts --all      (also lists every account)
import { prisma } from "../lib/db";
import { getSuppliersWithBalances, getSupplierBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsBalanceOnly, getBranchGoodsDetail } from "../lib/metrics";
import { getCustomersWithBalances, getCustomerBalanceOnly } from "../lib/customers";
// Every import below is free of Next.js's bundler-only `import "server-only"` marker, so this runs
// under plain `npx tsx` — the production shell included. They are the SAME functions the app uses:
// lib/statementReport.ts re-exports statementBuilders, lib/reports.ts's getReportTable dispatches
// to balanceReportTables, and the Branch pop-up renders branchGoodsLedger's buildLedger.
import { getSupplierStatement, getBranchStatement, getCustomerStatement } from "../lib/statementBuilders";
import { outstandingBalanceTable, customerBalanceTable, branchSettlementTable } from "../lib/balanceReportTables";
import { buildLedger } from "../lib/branchGoodsLedger";
import { classifyEra } from "./fix-branch-payment-flow-direction";
import { supplierPaymentAccountSign, supplierPurchaseAccountSign, supplierGoodsSettlementAccountSign, customerSaleAccountSign, customerPaymentAccountSign, branchGoodsDispatchAccountSign, branchGiveCashAccountSign, branchExpenseAccountSign, branchPaymentAccountSign, branchGoodsSettlementAccountSign, openingBalanceSign } from "../lib/accountSigns";

const FAR_PAST = new Date("2000-01-01"), FAR_FUTURE = new Date("2100-01-01");
const TOL_CDF = 1, TOL_USD = 0.01; // report cells are rounded for display; everything else is exact

type Pair = { cdf: number; usd: number };
// Plain arithmetic, written out here on purpose (see the header): `rate` = CDF per 1 USD, always
// the ROW's own stored rate. No rate = no cross-currency value, never today's rate.
function convert(cdf: number, usd: number, direction: "none" | "usd_to_cdf" | "cdf_to_usd" | "both", rate: number | null): Pair {
  const r = rate && rate > 0 ? rate : 0;
  if (direction === "usd_to_cdf") return { cdf: cdf + usd * r, usd: 0 };
  if (direction === "cdf_to_usd") return { cdf: 0, usd: usd + (r ? cdf / r : 0) };
  if (direction === "both") return { cdf: cdf + usd * r, usd: usd + (r ? cdf / r : 0) };
  return { cdf, usd };
}
const flags = (usdSettlesCdf: boolean, cdfSettlesUsd: boolean) => (usdSettlesCdf && cdfSettlesUsd ? "both" : usdSettlesCdf ? "usd_to_cdf" : cdfSettlesUsd ? "cdf_to_usd" : "none") as "none" | "usd_to_cdf" | "cdf_to_usd" | "both";
const native = (total: number, currency: string, rate: number | null) => convert(currency === "CDF" ? total : 0, currency === "USD" ? total : 0, "both", rate);
const settlementAmounts = (s: { totalValue: number; currency: string; amountCdf: number | null; amountUsd: number | null; exchangeRate: number | null }) => {
  const legacy = !s.amountCdf && !s.amountUsd; // rows from before amountCdf/amountUsd existed carry only totalValue/currency
  return convert(legacy ? (s.currency === "CDF" ? s.totalValue : 0) : (s.amountCdf ?? 0), legacy ? (s.currency === "USD" ? s.totalValue : 0) : (s.amountUsd ?? 0), "both", s.exchangeRate);
};
// A report cell is either a raw number or a formatted string; fmtCdfCell/fmtUsdCell write a
// negative in accounting parentheses, a raw number carries its own minus sign.
const parseCell = (v: unknown) => {
  if (typeof v === "number") return v;
  const s = String(v).trim();
  return (s.startsWith("(") || s.startsWith("-") || s.startsWith("−") ? -1 : 1) * Math.abs(Number(s.replace(/[^0-9.]/g, "")) || 0);
};

export type AccountCheck = { kind: "supplier" | "branch" | "customer"; id: string; name: string; transactions: number; expected: Pair; sources: Record<string, Pair | null>; mismatches: string[] };

function compare(check: AccountCheck) {
  for (const [label, got] of Object.entries(check.sources)) {
    if (!got) continue;
    const loose = label.startsWith("report");
    if (Math.abs(got.cdf - check.expected.cdf) > (loose ? TOL_CDF : 0.005)) check.mismatches.push(`${label} CDF ${got.cdf} ≠ expected ${check.expected.cdf}`);
    if (Math.abs(got.usd - check.expected.usd) > (loose ? TOL_USD : 0.00005)) check.mismatches.push(`${label} USD ${got.usd} ≠ expected ${check.expected.usd}`);
  }
}
const closing = (statements: { currency: string; closingBalance: number }[] | undefined): Pair | null =>
  statements ? { cdf: statements.find((s) => s.currency === "CDF")?.closingBalance ?? 0, usd: statements.find((s) => s.currency === "USD")?.closingBalance ?? 0 } : null;

export async function reconcileSuppliers(): Promise<AccountCheck[]> {
  const [suppliers, list, report] = await Promise.all([
    prisma.supplier.findMany({ include: { openingBalance: true, purchases: { where: { voidedAt: null } }, payments: { where: { status: "approved" } }, goodsSettlements: { where: { status: "approved" } } } }),
    getSuppliersWithBalances(), outstandingBalanceTable({}),
  ]);
  const out: AccountCheck[] = [];
  for (const s of suppliers) {
    const since = s.openingBalance?.effectiveDate ?? null;
    const counted = <T extends { date: Date }>(rows: T[]) => (since ? rows.filter((r) => r.date >= since) : rows);
    const bal: Pair = { cdf: s.openingBalance?.amountCdf ?? 0, usd: s.openingBalance?.amountUsd ?? 0 };
    const add = (p: Pair, sign: 1 | -1) => { bal.cdf += sign * p.cdf; bal.usd += sign * p.usd; };
    for (const p of counted(s.purchases)) add(native(p.totalAmount, p.currency, p.exchangeRate), supplierPurchaseAccountSign()); // Purchase = −
    for (const p of counted(s.payments)) add(convert(p.amountCdf, p.amountUsd, flags(p.usdSettlesCdf, p.cdfSettlesUsd), p.exchangeRate), supplierPaymentAccountSign(p.kind)); // Payment = +, Receive Cash = −
    for (const g of counted(s.goodsSettlements)) add(settlementAmounts(g), supplierGoodsSettlementAccountSign()); // Goods Settlement = +
    const l = list.find((x) => x.id === s.id);
    const single = await getSupplierBalanceOnly(s.id);
    const stmt = await getSupplierStatement({ supplierId: s.id, from: FAR_PAST, to: FAR_FUTURE });
    const rowIndex = report.rowIds?.indexOf(s.id) ?? -1;
    const check: AccountCheck = {
      kind: "supplier", id: s.id, name: s.name, transactions: s.purchases.length + s.payments.length + s.goodsSettlements.length, expected: bal, mismatches: [],
      sources: {
        "account list": l ? { cdf: l.balanceCdf, usd: l.balanceUsd } : null,
        "single-account reader": { cdf: single.balanceCdf, usd: single.balanceUsd },
        "statement closing": closing(stmt?.statements),
        ...(rowIndex >= 0 ? { "report (Outstanding Balance)": reportPair(report, rowIndex) } : {}),
      },
    };
    compare(check); out.push(check);
  }
  return out;
}

// Finds the report's USD / CDF balance columns by header, so a column re-order can't silently
// compare the wrong cell.
function reportPair(table: { columns: string[]; rows: (string | number)[][] }, rowIndex: number): Pair | null {
  const find = (cur: RegExp) => table.columns.findIndex((c) => /outstanding|balance/i.test(c) && cur.test(c));
  const iUsd = find(/USD/i), iCdf = find(/CDF|FC/i);
  if (iUsd < 0 || iCdf < 0) return null;
  return { cdf: parseCell(table.rows[rowIndex][iCdf]), usd: parseCell(table.rows[rowIndex][iUsd]) };
}

export async function reconcileBranches(): Promise<AccountCheck[]> {
  const [branches, list, report] = await Promise.all([
    prisma.branch.findMany({ where: { type: "branch" }, include: { goodsOpeningBalance: true, goodsDispatches: { where: { status: "approved" } }, payments: { where: { status: "approved" } }, branchGoodsSettlements: { where: { status: "approved" } }, cashGiven: { where: { status: "approved" } }, companyExpenses: { where: { status: "approved", affectsBranchBalance: true } }, supplierPayments: { where: { status: "approved", affectsBranchBalance: true, kind: "payment" } }, declarerPayments: { where: { status: "approved", affectsBranchBalance: true } }, transportPayments: { where: { status: "approved", affectsBranchBalance: true } }, driverPayments: { where: { status: "approved", affectsBranchBalance: true } }, paidExpenses: { where: { status: "approved" } } } }),
    getBranchesWithGoodsBalances(undefined, undefined, true), branchSettlementTable({ includeInactive: true }),
  ]);
  const out: AccountCheck[] = [];
  for (const b of branches) {
    const since = b.goodsOpeningBalance?.effectiveDate ?? null;
    const counted = <T extends { date: Date }>(rows: T[]) => (since ? rows.filter((r) => r.date >= since) : rows);
    // Each stored opening row is read by its own `convention` marker (business = as-is).
    const bSign = openingBalanceSign(b.goodsOpeningBalance?.convention);
    const bal: Pair = { cdf: bSign * (b.goodsOpeningBalance?.amountCdf ?? 0) || 0, usd: bSign * (b.goodsOpeningBalance?.amountUsd ?? 0) || 0 };
    const add = (p: Pair, sign: 1 | -1) => { bal.cdf += sign * p.cdf; bal.usd += sign * p.usd; };
    for (const d of counted(b.goodsDispatches)) add(native(d.totalValue, d.currency, d.exchangeRate), branchGoodsDispatchAccountSign()); // Goods Dispatched = +
    for (const g of counted(b.cashGiven)) add(convert(g.amountCdf, g.amountUsd, "both", g.exchangeRate), branchGiveCashAccountSign()); // Give Cash = +
    for (const e of counted(b.companyExpenses)) add(native(e.amount, e.currency, e.exchangeRate), branchExpenseAccountSign()); // Expense (paid for the branch) = +
    // Branch Payment = −. A row still storing the obsolete "us_to_branch" is what
    // fix-branch-payment-flow-direction.ts reports; it is honoured here exactly as the app does, so
    // this reconciliation compares like with like and the repair report shows the before/after.
    for (const p of counted(b.payments)) add(convert(p.amountCdf, p.amountUsd, (p.settlementDirection ?? "none") as "none", p.exchangeRate), branchPaymentAccountSign(p.flowDirection));
    for (const g of counted(b.branchGoodsSettlements)) add(settlementAmounts(g), branchGoodsSettlementAccountSign()); // Goods Settlement = −
    for (const p of counted([...b.supplierPayments, ...b.declarerPayments])) add(convert(p.amountCdf, p.amountUsd, "both", p.exchangeRate), branchPaymentAccountSign("branch_to_us")); // payment attributed to the branch = −
    for (const p of counted([...b.transportPayments, ...b.driverPayments])) add(convert(p.currency === "CDF" ? p.amount : 0, p.currency === "USD" ? p.amount : 0, "both", null), branchPaymentAccountSign("branch_to_us")); // transport / driver payment paid with the branch's money = −
    for (const e of counted(b.paidExpenses)) add(convert(e.currency === "CDF" ? e.amount : 0, e.currency === "USD" ? e.amount : 0, "both", e.exchangeRate), branchPaymentAccountSign("branch_to_us")); // General Expense paid with the branch's money = −
    const l = list.find((x) => x.id === b.id);
    const single = await getBranchGoodsBalanceOnly(b.id);
    const stmt = await getBranchStatement({ branchId: b.id, from: FAR_PAST, to: FAR_FUTURE });
    const detail = await getBranchGoodsDetail(b.id);
    const last = (rows: { balanceAfter: number }[]) => (rows.length ? rows[rows.length - 1].balanceAfter : 0);
    const rowIndex = report.rowIds?.indexOf(b.id) ?? -1;
    const check: AccountCheck = {
      kind: "branch", id: b.id, name: b.name, transactions: b.goodsDispatches.length + b.payments.length + b.branchGoodsSettlements.length + b.cashGiven.length + b.companyExpenses.length + b.transportPayments.length + b.driverPayments.length + b.paidExpenses.length + b.supplierPayments.length + b.declarerPayments.length, expected: bal, mismatches: [],
      sources: {
        "account list": l ? { cdf: l.balanceCdf, usd: l.balanceUsd } : null,
        "single-account reader": { cdf: single.balanceCdf, usd: single.balanceUsd },
        "statement closing": closing(stmt?.statements),
        "account pop-up headline": detail ? { cdf: detail.balanceCdf, usd: detail.balanceUsd } : null,
        "account pop-up history": detail ? { cdf: last(buildLedger(detail, "CDF")), usd: last(buildLedger(detail, "USD")) } : null,
        ...(rowIndex >= 0 ? { "report (Branch Settlement)": reportPair(report, rowIndex) } : {}),
      },
    };
    compare(check); out.push(check);
  }
  return out;
}

export async function reconcileCustomers(): Promise<AccountCheck[]> {
  const [customers, list, report] = await Promise.all([
    prisma.customer.findMany({ include: { openingBalance: true, sales: { where: { voidedAt: null } }, payments: { where: { status: "approved" } } } }),
    getCustomersWithBalances(), customerBalanceTable({}),
  ]);
  const out: AccountCheck[] = [];
  for (const c of customers) {
    const since = c.openingBalance?.effectiveDate ?? null;
    const counted = <T extends { date: Date }>(rows: T[]) => (since ? rows.filter((r) => r.date >= since) : rows);
    const cSign = openingBalanceSign(c.openingBalance?.convention);
    const bal: Pair = { cdf: cSign * (c.openingBalance?.amountCdf ?? 0) || 0, usd: cSign * (c.openingBalance?.amountUsd ?? 0) || 0 };
    const add = (p: Pair, sign: 1 | -1) => { bal.cdf += sign * p.cdf; bal.usd += sign * p.usd; };
    for (const s of counted(c.sales)) add(convert(s.amountCdf, s.amountUsd, "both", s.exchangeRate), customerSaleAccountSign()); // Sale = +
    for (const p of counted(c.payments)) add(convert(p.amountCdf, p.amountUsd, flags(p.usdSettlesCdf, p.cdfSettlesUsd), p.exchangeRate), customerPaymentAccountSign()); // Customer Payment = −
    const l = list.find((x) => x.id === c.id);
    const single = await getCustomerBalanceOnly(c.id);
    const stmt = await getCustomerStatement({ customerId: c.id, from: FAR_PAST, to: FAR_FUTURE });
    const rowIndex = report.rowIds?.indexOf(c.id) ?? -1;
    const check: AccountCheck = {
      kind: "customer", id: c.id, name: c.name, transactions: c.sales.length + c.payments.length, expected: bal, mismatches: [],
      sources: {
        "account list": l ? { cdf: l.balanceCdf, usd: l.balanceUsd } : null,
        "single-account reader": single ? { cdf: single.balanceCdf, usd: single.balanceUsd } : null,
        "statement closing": closing(stmt?.statements),
        ...(rowIndex >= 0 ? { "report (Customer Balance)": reportPair(report, rowIndex) } : {}),
      },
    };
    compare(check); out.push(check);
  }
  return out;
}

// How many opening rows are still stored in the legacy convention (0/0 = the legacy branch can be removed).
async function legacyOpeningCounts() {
  const [branch, customer] = await Promise.all([prisma.branchGoodsOpeningBalance.count({ where: { convention: "legacy" } }), prisma.customerOpeningBalance.count({ where: { convention: "legacy" } })]);
  return { branch, customer };
}

// Every stored field that carries a direction or that a conversion depends on.
export async function inventory() {
  const [purchases, supplierPayments, supplierKinds, supplierSettlements, dispatches, branchPayments, flow, cashGiven, branchSettlements, sales, customerPayments, openings, snapshots] = await Promise.all([
    prisma.supplierPurchase.count(), prisma.supplierPayment.count(),
    prisma.supplierPayment.groupBy({ by: ["kind"], _count: true }),
    prisma.supplierGoodsSettlement.count(), prisma.branchGoodsDispatch.count(), prisma.branchPayment.count(),
    prisma.branchPayment.findMany({ select: { flowDirection: true, createdAt: true } }),
    prisma.branchCashGiven.count(), prisma.branchGoodsSettlement.count(), prisma.customerSale.count(), prisma.customerPayment.count(),
    Promise.all([prisma.supplierOpeningBalance.count(), prisma.branchGoodsOpeningBalance.count(), prisma.customerOpeningBalance.count()]),
    prisma.savedStatement.findMany({ select: { id: true, kind: true, entityName: true, periodLabel: true, generatedAt: true, deletedAt: true }, orderBy: { generatedAt: "asc" } }),
  ]);
  const flowByEra: Record<string, number> = {};
  for (const p of flow) { const k = `${p.flowDirection} / era ${classifyEra(p.createdAt)}`; flowByEra[k] = (flowByEra[k] ?? 0) + 1; }
  // A cross-currency value exists only where the row stored a rate. These rows simply have no
  // other-currency effect (in every surface alike) — listed so nobody assumes today's rate is used.
  const noRate = { exchangeRate: null };
  const [pNoRate, dNoRate, sNoRate] = await Promise.all([prisma.supplierPurchase.count({ where: noRate }), prisma.branchGoodsDispatch.count({ where: noRate }), prisma.customerSale.count({ where: noRate })]);
  return {
    counts: { purchases, supplierPayments, supplierSettlements, dispatches, branchPayments, cashGiven, branchSettlements, sales, customerPayments, supplierOpenings: openings[0], branchOpenings: openings[1], customerOpenings: openings[2] },
    supplierPaymentKinds: Object.fromEntries(supplierKinds.map((k) => [k.kind ?? "(null)", k._count])),
    unknownSupplierPaymentKinds: supplierKinds.filter((k) => k.kind !== "payment" && k.kind !== "receive_cash").map((k) => k.kind),
    branchPaymentFlowDirectionByEra: flowByEra,
    rowsWithNoStoredRate: { purchases: pNoRate, dispatches: dNoRate, sales: sNoRate },
    openingRowsStillLegacy: await legacyOpeningCounts(),
    savedStatements: {
      total: snapshots.length,
      byKind: snapshots.reduce<Record<string, number>>((a, s) => ({ ...a, [s.kind]: (a[s.kind] ?? 0) + 1 }), {}),
      firstGeneratedAt: snapshots[0]?.generatedAt.toISOString() ?? null, lastGeneratedAt: snapshots[snapshots.length - 1]?.generatedAt.toISOString() ?? null,
      // Saved Statements are locked documents (SavedStatement.snapshot = "the exact locked ledger")
      // and are NEVER rewritten. Supplier snapshots were always canonical. Every BRANCH snapshot
      // listed here was generated by a build that still mirrored the Branch Statement
      // (closing = 2*opening - canonical) if its generatedAt predates the deployment of this change.
      branchSnapshots: snapshots.filter((x) => x.kind === "branch").map((x) => ({ id: x.id, entity: x.entityName, period: x.periodLabel, generatedAt: x.generatedAt.toISOString(), deleted: !!x.deletedAt })),
    },
  };
}

async function main() {
  const showAll = process.argv.includes("--all");
  const target = (process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@");
  console.log(`READ-ONLY reconciliation — database: ${target}\n`);
  console.log("INVENTORY", JSON.stringify(await inventory(), null, 1), "\n");
  let bad = 0;
  for (const [label, run] of [["SUPPLIERS", reconcileSuppliers], ["BRANCHES", reconcileBranches], ["CUSTOMERS", reconcileCustomers]] as const) {
    const checks = await run();
    const active = checks.filter((c) => c.transactions > 0);
    const failed = checks.filter((c) => c.mismatches.length);
    bad += failed.length;
    console.log(`${label}: ${checks.length} account(s), ${active.length} with transactions, ${checks.length - failed.length} reconciled, ${failed.length} MISMATCHED`);
    for (const c of showAll ? checks : failed) {
      console.log(`  ${c.mismatches.length ? "✖" : "✔"} ${c.name} [${c.id}] — ${c.transactions} txn — CDF ${c.expected.cdf} / USD ${c.expected.usd}`);
      for (const m of c.mismatches) console.log(`      ${m}`);
    }
  }
  console.log(bad ? `\n${bad} account(s) DO NOT reconcile.` : "\nEvery account reconciles: raw rows = list = single reader = statement = report (= pop-up).");
  process.exitCode = bad ? 1 : 0;
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
