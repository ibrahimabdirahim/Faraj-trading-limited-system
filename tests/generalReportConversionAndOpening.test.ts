// 2026-10-01 "General Report accounting accuracy & reconciliation".
//   1. Missing-rate visibility for the four balance rows: each canonical fold now reports the signed
//      CDF part of its balance that has no USD counterpart (unconvertedCdf) — the opening balance
//      plus every row with no stored rate — and the General Report states it, never estimates it.
//   2. Opening-balance eligibility by date: an opening counts only once in force by the report's
//      END date, consistently in every "as of" balance, the ranged branch balance, the branch
//      snapshotter and all four statement builders; rows before its effective date stay excluded.
//   3. Reconciliation of every balance row against the canonical balances and statement closings.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { unconvertedAfterSettlement, sumUnconverted, paymentSettlementDirection } from "../lib/currencySettlementMath";
import { openingAmountsAsOf, isOpeningEffectiveBy, eligibleSinceOpening } from "../lib/openingEligibility";
import { foldOpeningBalance, foldBranchGoodsBalance, getSupplierBalancesAsOf, getSuppliersWithBalances, getBranchesWithGoodsBalances, getBranchBalanceSnapshotter, sumBalances, getAvailableCash, getOverallCashCollected } from "../lib/metrics";
import { foldCustomerBalance, getCustomerBalancesAsOf, getCustomersWithBalances } from "../lib/customers";
import { foldDeclarerBalance, getDeclarerBalancesAsOf, getDeclarersWithBalances } from "../lib/declarers";
import { getSupplierStatement, getBranchStatement, getCustomerStatement, getDeclarerStatement, getAllSuppliersStatement, getAllBranchesStatement, getAllCustomersStatement, getAllDeclarersStatement } from "../lib/statementBuilders";
import { buildEntityLedgerRows } from "../lib/statementExportRows";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getReportTable, parseReportFilters } from "../lib/reports";
import { missingRateNote, unconvertedEntries, describeGeneralReportScope, UNCONVERTED_REASON_TEXT } from "../lib/generalReportPeriod";
import { parseBusinessDate } from "../lib/businessDate";
import { fmtUsdCell, roundCents } from "../lib/format";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";
import { assertEventually } from "./assertEventually";

const D = (s: string) => parseBusinessDate(s);
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
// The exclusive end bound of a single business date, exactly as the General Report builds it.
const endOf = (single: string) => parseReportFilters(new URLSearchParams({ from: single, to: single })).to!;
const tag = () => `[test] grco ${Date.now()}${Math.floor(Math.random() * 1e6)}`;

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  await acquireExchangeRateLock();
});
after(async () => { if (dbAvailable) await releaseExchangeRateLock(); await prisma.$disconnect(); await disconnectExchangeRateLock(); });

// ---------- pure ----------
describe("1a. unconvertedAfterSettlement — the CDF (resp. USD) a row leaves out of the other currency, per direction", () => {
  test("both: with a rate nothing is left out; without one, each amount is absent from the other currency", () => {
    assert.deepEqual(unconvertedAfterSettlement(280_000, 10, "both", 2_800), { cdfNotInUsd: 0, usdNotInCdf: 0 });
    assert.deepEqual(unconvertedAfterSettlement(280_000, 10, "both", null), { cdfNotInUsd: 280_000, usdNotInCdf: 10 });
    assert.deepEqual(unconvertedAfterSettlement(280_000, 10, "both", 0), { cdfNotInUsd: 280_000, usdNotInCdf: 10 });
  });
  test("none: each currency stays its own, so the CDF amount is always absent from USD", () => {
    assert.deepEqual(unconvertedAfterSettlement(100_000, 5, "none", 2_800), { cdfNotInUsd: 100_000, usdNotInCdf: 5 });
  });
  test("legacy single directions: usd_to_cdf lands everything in CDF (all absent from USD); cdf_to_usd lands everything in USD, and a rate-less row drops its CDF outright", () => {
    assert.deepEqual(unconvertedAfterSettlement(100_000, 10, "usd_to_cdf", 2_800), { cdfNotInUsd: 128_000, usdNotInCdf: 0 });
    assert.deepEqual(unconvertedAfterSettlement(100_000, 10, "cdf_to_usd", 2_800), { cdfNotInUsd: 0, usdNotInCdf: 0 });
    assert.deepEqual(unconvertedAfterSettlement(100_000, 10, "cdf_to_usd", null), { cdfNotInUsd: 100_000, usdNotInCdf: 0 });
  });
  test("sumUnconverted applies the account sign; paymentSettlementDirection is the one boolean→direction mapping", () => {
    assert.deepEqual(sumUnconverted([{ amountCdf: 1_000, amountUsd: 0, direction: "both", rate: null, sign: -1 }, { amountCdf: 300, amountUsd: 2, direction: "none", rate: null, sign: 1 }]), { cdf: -700, usd: 2 });
    assert.equal(paymentSettlementDirection({ usdSettlesCdf: true, cdfSettlesUsd: true }), "both");
    assert.equal(paymentSettlementDirection({ usdSettlesCdf: true, cdfSettlesUsd: false }), "usd_to_cdf");
    assert.equal(paymentSettlementDirection({ usdSettlesCdf: false, cdfSettlesUsd: true }), "cdf_to_usd");
    assert.equal(paymentSettlementDirection({ usdSettlesCdf: false, cdfSettlesUsd: false }), "none");
  });
});

describe("1b. the folds report their unconverted part without changing any balance", () => {
  test("foldCustomerBalance: opening (no rate) + rate-less sale are unconverted; a rated sale is not; balance unchanged", () => {
    const r = foldCustomerBalance(
      [{ amountCdf: 50_000, amountUsd: 0, exchangeRate: null, date: D("2026-09-20") }, { amountCdf: 280_000, amountUsd: 0, exchangeRate: 2_800, date: D("2026-09-25") }],
      [{ amountCdf: 10_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: D("2026-09-26") }],
      { amountCdf: 500_000, amountUsd: 20, convention: "business" },
    );
    assert.equal(r.balanceCdf, 500_000 + 50_000 + 280_000 - 10_000); assert.ok(near(r.balanceUsd, 20 + 100));
    assert.equal(r.unconvertedCdf, 500_000 + 50_000 - 10_000, "signed: the payment reduces the unconverted part too");
    assert.equal(r.unconvertedUsd, 20);
    assert.ok(near(r.balanceCdf - r.unconvertedCdf, 280_000), "what IS represented in USD = the rated sale");
  });
  test("foldOpeningBalance (supplier): opening + rate-less purchase + 'none' payment are unconverted; a rated USD purchase is not", () => {
    const r = foldOpeningBalance(
      [{ totalAmount: 300_000, currency: "CDF", exchangeRate: null, date: D("2026-09-20") }, { totalAmount: 100, currency: "USD", exchangeRate: 2_800, date: D("2026-09-22") }],
      [{ amountCdf: 100_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: D("2026-09-25"), kind: "payment" }],
      [], { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: D("2026-09-15") },
    );
    assert.equal(r.balanceCdf, -1_000_000 - 300_000 - 280_000 + 100_000); assert.ok(near(r.balanceUsd, -100));
    assert.equal(r.unconvertedCdf, -1_000_000 - 300_000 + 100_000); assert.equal(r.unconvertedUsd, 0);
  });
  test("foldBranchGoodsBalance: a carried-forward opening passes its own unconverted figure through (never recounted); legacy rows keep their rule", () => {
    const period = foldBranchGoodsBalance(
      [{ totalValue: 500_000, currency: "CDF", date: D("2026-09-18"), exchangeRate: null }],
      [{ amountCdf: 200_000, amountUsd: 0, date: D("2026-09-20"), settlementDirection: "none", exchangeRate: null, flowDirection: "branch_to_us" }],
      { amountCdf: 2_000_000, amountUsd: 0, effectiveDate: D("2026-09-16"), carriedForward: true, unconvertedCdf: 1_500_000, unconvertedUsd: 0 },
    );
    assert.equal(period.balanceCdf, 2_300_000); assert.equal(period.unconvertedCdf, 1_500_000 + 500_000 - 200_000);
    const live = foldBranchGoodsBalance([], [], { amountCdf: 2_000_000, amountUsd: 0, effectiveDate: D("2026-09-15"), convention: "business" });
    assert.deepEqual([live.balanceCdf, live.unconvertedCdf], [2_000_000, 2_000_000]);
  });
  test("foldDeclarerBalance: opening USD is unconvertedUsd; a rate-less CDF fee is unconvertedCdf with the fee's sign", () => {
    const r = foldDeclarerBalance([{ amount: 2_000, currency: "CDF", exchangeRate: null }], [], { amountCdf: 0, amountUsd: 50 });
    assert.deepEqual([r.balanceCdf, r.balanceUsd, r.unconvertedCdf, r.unconvertedUsd], [-2_000, 50, -2_000, 50]);
  });
});

describe("2a. opening eligibility by date — the one rule", () => {
  const opening = { effectiveDate: D("2026-09-15"), amountCdf: 500_000, amountUsd: 20, notes: "n" };
  test("in force once the period's exclusive end is after the effective date; otherwise the SAME row with zero amounts (effective date kept for the cut-off)", () => {
    assert.equal(isOpeningEffectiveBy(opening, endOf("2026-09-14")), false);
    assert.equal(isOpeningEffectiveBy(opening, endOf("2026-09-15")), true, "effective ON the selected date counts");
    assert.equal(isOpeningEffectiveBy(opening, endOf("2026-09-16")), true);
    assert.equal(isOpeningEffectiveBy(null, endOf("2026-09-16")), false);
    assert.equal(openingAmountsAsOf(opening, endOf("2026-09-20")), opening);
    assert.deepEqual(openingAmountsAsOf(opening, endOf("2026-09-14")), { ...opening, amountCdf: 0, amountUsd: 0 });
    assert.equal(openingAmountsAsOf(null, endOf("2026-09-14")), null);
    const zeroed = openingAmountsAsOf(opening, endOf("2026-09-14"))!;
    assert.deepEqual(eligibleSinceOpening([{ date: D("2026-09-10") }, { date: D("2026-09-15") }], zeroed), [{ date: D("2026-09-15") }], "pre-effective rows stay excluded even when the opening is not yet in force");
  });
});

describe("1c. the heading", () => {
  test("missingRateNote: grouped by reason, each row once, signed CDF, no ' — '; null when nothing is left out", () => {
    const note = missingRateNote([
      { label: "Suppliers", cdf: -1_200_000, reason: "stored" }, { label: "Customers", cdf: 550_000, reason: "stored" }, { label: "Branches", cdf: 0, reason: "stored" },
      { label: "Cash", cdf: 9_997_000, reason: "current" }, { label: "Transport", cdf: 0.4, reason: "current" },
    ])!;
    assert.equal(note, `CDF amounts not included in the USD figures or in Variance: Suppliers -1,200,000 FC, Customers 550,000 FC (${UNCONVERTED_REASON_TEXT.stored}); Cash 9,997,000 FC (${UNCONVERTED_REASON_TEXT.current})`);
    assert.ok(!note.includes(" — ")); assert.equal((note.match(/Suppliers/g) ?? []).length, 1);
    assert.equal(missingRateNote([{ label: "Cash", cdf: 0, reason: "current" }]), null);
    const entries = unconvertedEntries({ unconvertedCdf: { suppliers: 1, branches: 2, customers: 3, declarers: 4, centralStock: 5, declarerStock: 6, expenses: 7, cash: 8, transport: 9 } });
    assert.deepEqual(entries.map((e) => e.label), ["Suppliers", "Branches", "Customers", "Declarers", "Central Stock", "Declarer Stock", "Expenses", "Cash", "Transport"]);
    assert.deepEqual(entries.map((e) => e.reason), ["stored", "stored", "stored", "stored", "current", "stored", "stored", "stored", "stored"]); // Declarer Stock (2026-11-17): the Inventory valuation — unconverted only when no SAVED rate exists, independent of today's rate; // Expenses / Transport (2026-11-04): valued at the rate stored on each record, so what is left out has no STORED rate
    const scope = describeGeneralReportScope({ from: "2026-09-28", to: "2026-09-28" }, "01 Oct 2026", entries);
    assert.equal(scope.periodText, "28 Sep 2026", "2026-10-01 simplification: the heading is period-only; the note stays available on the scope object");
    assert.ok(scope.rateNote && !scope.periodText.includes(" — "));
  });
});

// ---------- database fixtures ----------
type Cleanup = () => Promise<void>;
async function withCustomer(fn: (id: string) => Promise<void>) {
  const c = await prisma.customer.create({ data: { name: `${tag()} cust` } });
  const cleanup: Cleanup = async () => { await prisma.customerPayment.deleteMany({ where: { customerId: c.id } }); await prisma.customerSale.deleteMany({ where: { customerId: c.id } }); await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } }); await prisma.customer.delete({ where: { id: c.id } }); };
  try {
    await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: 500_000, amountUsd: 20, convention: "business", effectiveDate: D("2026-09-15") } });
    const sale = (date: string, amountCdf: number, rate: number | null, amountUsd = 0) => prisma.customerSale.create({ data: { customerId: c.id, date: D(date), currency: amountUsd ? "USD" : "CDF", amountCdf, amountUsd, exchangeRate: rate } });
    await sale("2026-09-10", 999_999, 2_800);        // before the effective date: inside the opening, never counted
    await sale("2026-09-15", 7_000, 2_800);          // ON the effective date: counts
    await sale("2026-09-20", 50_000, null);          // rate-less: counts in CDF only (unconverted)
    await sale("2026-09-25", 280_000, 2_800);        // rated: counts in both
    await prisma.customerPayment.create({ data: { customerId: c.id, date: D("2026-09-26"), amountCdf: 10_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, status: "approved" } }); // "none": CDF only
    await fn(c.id);
  } finally { await cleanup(); }
}
const CUST = { cdf30: 500_000 + 7_000 + 50_000 + 280_000 - 10_000, usd30: 20 + 2.5 + 100, unconv30: 500_000 + 50_000 - 10_000 };

describe("2b/3. Customer — eligibility, unconverted, reconciliation (real database)", () => {
  test("as-of balances: before the effective date = 0 (opening not in force, pre-effective sale excluded); on it = opening + that day's sale; later = full closing with its unconverted part", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withCustomer(async (id) => {
      const at = async (single: string) => (await getCustomerBalancesAsOf(endOf(single), [id]))[0];
      assert.deepEqual([(await at("2026-09-14")).balanceCdf, (await at("2026-09-14")).balanceUsd, (await at("2026-09-14")).unconvertedCdf], [0, 0, 0]);
      const on = await at("2026-09-15");
      assert.equal(on.balanceCdf, 500_000 + 7_000); assert.ok(near(on.balanceUsd, 20 + 2.5)); assert.equal(on.unconvertedCdf, 500_000);
      const end = await at("2026-09-30");
      assert.equal(end.balanceCdf, CUST.cdf30); assert.ok(near(end.balanceUsd, CUST.usd30)); assert.equal(end.unconvertedCdf, CUST.unconv30); assert.equal(end.unconvertedUsd, 20);
      const live = (await getCustomersWithBalances()).find((c) => c.id === id)!;
      assert.deepEqual([live.balanceCdf, live.unconvertedCdf], [CUST.cdf30, CUST.unconv30], "the live balance is unchanged by this work");
      assert.equal((await getCustomerBalancesAsOf(D("2026-10-01"), [id]))[0].balanceCdf, CUST.cdf30, "a custom range ending 30 Sep closes on the same figure");
    });
  });
  test("statements apply the same rule: a period ending before the effective date has no opening (and says so); one spanning it includes it (and says so); closings equal the as-of balances", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withCustomer(async (id) => {
      const stmt = async (from: string, to: string) => (await getCustomerStatement({ customerId: id, from: D(from), to: endOf(to) }))!.statements.find((s) => s.currency === "CDF")!;
      const early = await stmt("2026-09-01", "2026-09-14");
      assert.equal(early.openingBalance, 0); assert.equal(early.closingBalance, 0); assert.equal(early.rows.length, 0, "the 10 Sep sale is inside the opening, never a row");
      assert.match(early.openingNote ?? "", /opening balance effective 15 Sep 2026 is not yet in force in this period/);
      assert.match(buildEntityLedgerRows("C", early).find((r) => r.kind === "separator")!.openingLabel, /not yet in force/);
      const spanning = await stmt("2026-09-01", "2026-09-30");
      assert.equal(spanning.openingBalance, 500_000, "the opening is the statement's opening figure even though it becomes effective inside the period");
      assert.match(spanning.openingNote ?? "", /includes the opening balance effective 15 Sep 2026/);
      assert.equal(spanning.closingBalance, CUST.cdf30);
      const later = await stmt("2026-09-16", "2026-09-30");
      assert.equal(later.openingBalance, 500_000 + 7_000); assert.equal(later.openingNote, undefined); assert.equal(later.closingBalance, CUST.cdf30);
    });
  });
});

async function withSupplier(fn: (id: string) => Promise<void>) {
  const s = await prisma.supplier.create({ data: { name: `${tag()} sup` } });
  try {
    await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: D("2026-09-15") } });
    await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: D("2026-09-10"), currency: "CDF", totalAmount: 777_777, exchangeRate: 2_800 } }); // pre-effective
    await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: D("2026-09-20"), currency: "CDF", totalAmount: 300_000, exchangeRate: null } });
    await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: D("2026-09-22"), currency: "USD", totalAmount: 100, exchangeRate: 2_800 } });
    await prisma.supplierPayment.create({ data: { supplierId: s.id, date: D("2026-09-25"), amountCdf: 100_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, kind: "payment", status: "approved" } });
    await fn(s.id);
  } finally {
    await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: s.id } }); await prisma.supplier.delete({ where: { id: s.id } });
  }
}
const SUP = { cdf30: -1_000_000 - 300_000 - 280_000 + 100_000, usd30: -100, unconv30: -1_000_000 - 300_000 + 100_000 };

describe("Supplier and Declarer — eligibility and unconverted (real database)", () => {
  test("supplier: as-of before the effective date is 0; after it the balance, its unconverted part and the statement agree", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withSupplier(async (id) => {
      const at = async (single: string) => (await getSupplierBalancesAsOf(endOf(single), [id]))[0];
      assert.deepEqual([(await at("2026-09-14")).balanceCdf, (await at("2026-09-14")).unconvertedCdf], [0, 0]);
      const end = await at("2026-09-30");
      assert.equal(end.balanceCdf, SUP.cdf30); assert.ok(near(end.balanceUsd, SUP.usd30)); assert.equal(end.unconvertedCdf, SUP.unconv30);
      assert.equal((await getSuppliersWithBalances()).find((s) => s.id === id)!.balanceCdf, SUP.cdf30);
      const st = (await getSupplierStatement({ supplierId: id, from: D("2026-09-01"), to: endOf("2026-09-30") }))!.statements;
      assert.equal(st.find((s) => s.currency === "CDF")!.closingBalance, SUP.cdf30); assert.ok(near(st.find((s) => s.currency === "USD")!.closingBalance, SUP.usd30));
      const early = (await getSupplierStatement({ supplierId: id, from: D("2026-09-01"), to: endOf("2026-09-14") }))!.statements.find((s) => s.currency === "CDF")!;
      assert.deepEqual([early.openingBalance, early.closingBalance], [0, 0]); assert.match(early.openingNote ?? "", /not yet in force/);
    });
  });
  test("declarer: opening USD effective 15 Sep + a rate-less CDF fee on 20 Sep — as-of 14 Sep is 0; as-of 30 Sep carries both unconverted parts; statement agrees", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const supplier = await prisma.supplier.create({ data: { name: `${tag()} sup` } });
    const d = await prisma.declarer.create({ data: { name: `${tag()} decl` } });
    let productId = "";
    try {
      await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: 0, amountUsd: 50, effectiveDate: D("2026-09-15") } });
      await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: d.id, date: D("2026-09-20"), currency: "CDF", totalAmount: 2_000, exchangeRate: null, lines: { create: [{ productName: "A", quantity: 2, unitCost: 1_000, lineTotal: 2_000, declarationFee: 1_000 }] } } });
      const product = await prisma.product.create({ data: { name: `${tag()} prod`, currency: "CDF", baseCost: 0 } }); productId = product.id;
      await prisma.supplierPurchaseLine.updateMany({ where: { purchase: { supplierId: supplier.id } }, data: { productId: product.id } });
      const at = async (single: string) => (await getDeclarerBalancesAsOf(endOf(single), [d.id]))[0];
      assert.equal((await at("2026-09-30")).balanceCdf, -2_000, "the purchase itself is the charge (2 × 1,000, rate-less so unconverted)");
      await prisma.declarerDispatch.create({ data: { declarerId: d.id, date: D("2026-09-21"), status: "approved", lines: { create: [{ productId: product.id, quantity: 2, unitCost: 1_000, currency: "CDF" }] } } }); // a dispatch adds nothing
      assert.deepEqual([(await at("2026-09-14")).balanceUsd, (await at("2026-09-14")).unconvertedUsd], [0, 0]);
      const end = await at("2026-09-30");
      assert.deepEqual([end.balanceCdf, end.balanceUsd, end.unconvertedCdf, end.unconvertedUsd], [-2_000, 50, -2_000, 50]);
      assert.deepEqual((await getDeclarersWithBalances()).filter((x) => x.id === d.id).map((x) => [x.balanceCdf, x.unconvertedCdf]), [[-2_000, -2_000]]);
      const st = (await getDeclarerStatement({ declarerId: d.id, from: D("2026-09-01"), to: endOf("2026-09-30") }))!.statements;
      assert.equal(st.find((s) => s.currency === "CDF")!.closingBalance, -2_000); assert.equal(st.find((s) => s.currency === "USD")!.closingBalance, 50);
      assert.match(st[0].openingNote ?? "", /includes the opening balance effective 15 Sep 2026/);
    } finally {
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: d.id } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } }); await prisma.declarerOpeningBalance.deleteMany({ where: { declarerId: d.id } });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.declarer.delete({ where: { id: d.id } }); await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});

async function withBranch(fn: (id: string) => Promise<void>) {
  const b = await prisma.branch.create({ data: { name: `${tag()} branch`, type: "branch" } });
  try {
    await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: 2_000_000, amountUsd: 0, convention: "business", effectiveDate: D("2026-09-15") } });
    const dispatch = (date: string, totalValue: number, rate: number | null) => prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: D(date), currency: "CDF", exchangeRate: rate, status: "approved", totalValue, lines: { create: [{ productName: "P", quantity: 1, unitPrice: totalValue, lineTotal: totalValue }] } } });
    await dispatch("2026-09-12", 100_000, 2_800); // before the effective date: inside the opening, never counted
    await dispatch("2026-09-18", 500_000, null);
    await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-20"), amountCdf: 200_000, amountUsd: 0, settlementDirection: "none", flowDirection: "branch_to_us", exchangeRate: null, method: "Cash", status: "approved" } });
    await fn(b.id);
  } finally {
    await prisma.branchPayment.deleteMany({ where: { branchId: b.id } }); await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } }); await prisma.branch.delete({ where: { id: b.id } });
  }
}
const BR = { closing: 2_000_000 + 500_000 - 200_000 };

describe("Branch — ranged balance, snapshotter and statement apply the same eligibility (real database)", () => {
  test("ranged: a period ending before the effective date = 0; spanning it = closing 2,300,000 with the pre-effective dispatch excluded even though it is inside the period; a later period carries the opening's unconverted part through", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withBranch(async (id) => {
      const ranged = async (from: string, to: string) => (await getBranchesWithGoodsBalances([id], { from: D(from), to: endOf(to) }))[0];
      const early = await ranged("2026-09-01", "2026-09-14");
      assert.deepEqual([early.balanceCdf, early.openingCdf, early.unconvertedCdf], [0, 0, 0]);
      const span = await ranged("2026-09-01", "2026-09-30");
      assert.equal(span.balanceCdf, BR.closing, "the 12 Sep dispatch is before the opening's effective date — not counted on top of it");
      assert.equal(span.openingCdf, 2_000_000); assert.equal(span.dispatchedCdf, 500_000); assert.equal(span.unconvertedCdf, BR.closing);
      const later = await ranged("2026-09-16", "2026-09-30");
      assert.deepEqual([later.openingCdf, later.balanceCdf, later.unconvertedCdf], [2_000_000, BR.closing, BR.closing], "carried-forward opening: unconverted passed through once, not recounted");
      const live = (await getBranchesWithGoodsBalances([id]))[0];
      assert.deepEqual([live.balanceCdf, live.unconvertedCdf], [BR.closing, BR.closing]);
      const snap = (await getBranchBalanceSnapshotter([id]))!;
      assert.equal(snap.balanceAsOf(id, D("2026-09-14")).balanceCdf, 0); assert.equal(snap.balanceAsOf(id, D("2026-09-15")).balanceCdf, 2_000_000); assert.equal(snap.balanceAsOf(id, D("2026-09-30")).balanceCdf, BR.closing);
      const st = async (from: string, to: string) => (await getBranchStatement({ branchId: id, from: D(from), to: endOf(to) }))!.statements.find((s) => s.currency === "CDF")!;
      const sEarly = await st("2026-09-01", "2026-09-14"); assert.deepEqual([sEarly.openingBalance, sEarly.closingBalance, sEarly.rows.length], [0, 0, 0]);
      const sSpan = await st("2026-09-01", "2026-09-30"); assert.deepEqual([sSpan.openingBalance, sSpan.closingBalance], [2_000_000, BR.closing]); assert.match(sSpan.openingNote ?? "", /includes the opening balance effective 15 Sep 2026/);
      const sLater = await st("2026-09-16", "2026-09-30"); assert.deepEqual([sLater.openingBalance, sLater.closingBalance, sLater.openingNote], [2_000_000, BR.closing, undefined]);
    });
  });
});

describe("5/7/8. General Report — every balance row reconciles, and its unconverted CDF is stated (real database)", () => {
  test("live, single date 14 Sep (before every fixture's effective date) and 30 Sep: Suppliers/Branches/Customers/Declarers = Σ canonical as-of balances = Σ statement closings; unconvertedCdf = Σ per-entity; the stored-rate residual is exposed on GeneralReportUsd (the heading itself is period-only)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withCustomer(async (cid) => { await withSupplier(async (sid) => { await withBranch(async (bid) => {
      for (const single of [null, "2026-09-14", "2026-09-30"]) {
        await assertEventually(async () => {
          const range = single ? { from: D(single), to: endOf(single) } : undefined;
          const far = { from: D("2000-01-01"), to: range ? range.to : D("2100-01-01") };
          const [summary, sup, br, cu, de, ss, bs, cs, ds] = await Promise.all([
            getManagementSummary(undefined, range),
            range ? getSupplierBalancesAsOf(range.to) : getSuppliersWithBalances(), getBranchesWithGoodsBalances(undefined, range),
            range ? getCustomerBalancesAsOf(range.to) : getCustomersWithBalances(), range ? getDeclarerBalancesAsOf(range.to) : getDeclarersWithBalances(),
            getAllSuppliersStatement(far), getAllBranchesStatement(far), getAllCustomersStatement(far), getAllDeclarersStatement(far),
          ]);
          const closing = (list: { statements: { currency: string; closingBalance: number }[] }[]) => list.reduce((a, e) => ({ cdf: a.cdf + (e.statements.find((s) => s.currency === "CDF")?.closingBalance ?? 0), usd: a.usd + (e.statements.find((s) => s.currency === "USD")?.closingBalance ?? 0) }), { cdf: 0, usd: 0 });
          const unconv = (rows: { unconvertedCdf: number }[]) => rows.reduce((a, r) => a + r.unconvertedCdf, 0);
          const checks: [string, { cdf: number; usd: number }, { cdf: number; usd: number }, { cdf: number; usd: number }, number, number][] = [
            ["suppliers", summary.suppliers, sumBalances(sup), closing(ss.suppliers), summary.unconvertedCdf.suppliers, unconv(sup)],
            ["branches", summary.branches, sumBalances(br), closing(bs.branches), summary.unconvertedCdf.branches, unconv(br)],
            ["customers", summary.customers, sumBalances(cu), closing(cs.customers), summary.unconvertedCdf.customers, unconv(cu)],
            ["declarers", summary.declarers, sumBalances(de), closing(ds.declarers), summary.unconvertedCdf.declarers, unconv(de)],
          ];
          for (const [name, rep, canon, stmt, repUnconv, canonUnconv] of checks) {
            assert.ok(near(rep.cdf, canon.cdf) && near(rep.usd, canon.usd), `${single ?? "live"} ${name}: report = canonical balances`);
            assert.ok(near(rep.cdf, stmt.cdf) && near(rep.usd, stmt.usd), `${single ?? "live"} ${name}: report = statement closings`);
            assert.ok(near(repUnconv, canonUnconv), `${single ?? "live"} ${name}: unconverted = Σ per entity`);
          }
          // the fixtures' own figures are inside the totals exactly once
          const mine = { c: cu.find((x) => x.id === cid)!, s: sup.find((x) => x.id === sid)!, b: br.find((x) => x.id === bid)! };
          if (single === "2026-09-14") assert.deepEqual([mine.c.balanceCdf, mine.s.balanceCdf, mine.b.balanceCdf], [0, 0, 0]);
          if (single === "2026-09-30" || !single) assert.deepEqual([mine.c.balanceCdf, mine.s.balanceCdf, mine.b.balanceCdf], [CUST.cdf30, SUP.cdf30, BR.closing]);
          const usd = await getGeneralReportUsd(summary);
          const table = await getReportTable("general", range ? { from: range.from, to: range.to } : {});
          assert.deepEqual(table.rows.slice(0, 4).map((r) => r[1]), [usd.suppliers, usd.branches, usd.customers, usd.declarers].map(fmtUsdCell));
          // 2026-10-01 simplification: the heading and exports carry only the period; the stored-rate
          // residual is still computed and exposed on GeneralReportUsd (backend diagnostics).
          const stored = unconvertedEntries(usd).filter((e) => e.reason === "stored" && Math.round(e.cdf) !== 0);
          assert.ok((table.notes ?? []).every((n) => /^(Management view|Suppliers:|Branches:|Customers:|Declarers:|All shown parties:|Selected period |Reporting basis:)/.test(n)), "2026-11-19: the only notes are the party-row notes and (with a period) the live/period basis note"); assert.doesNotMatch(table.subtitle, /exchange rate/);
          if (stored.length > 0) {
            const note = missingRateNote(unconvertedEntries(usd))!;
            assert.match(note, new RegExp(`\\(${UNCONVERTED_REASON_TEXT.stored.replace(/[()]/g, "\\$&")}\\)`));
            for (const e of stored) assert.equal((note.match(new RegExp(`${e.label} `, "g")) ?? []).length, 1, `${e.label} named exactly once`);
          }
        });
      }
    }); }); });
  });
  test("display-only: generating the report moves no cash and no balance; the Variance row is the sum of the nine USD figures AS DISPLAYED (each to the cent, 2026-11-04)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withCustomer(async (cid) => {
      const cash0 = await getAvailableCash(await getOverallCashCollected());
      const before = (await getCustomersWithBalances()).find((c) => c.id === cid)!;
      for (const f of [{}, parseReportFilters(new URLSearchParams({ from: "2026-09-14", to: "2026-09-14" }))]) {
        const table = await getReportTable("general", f);
        const summary = await getManagementSummary(undefined, f.from && f.to ? { from: f.from, to: f.to } : undefined);
        const usd = await getGeneralReportUsd(summary, { range: f.from && f.to ? { from: f.from, to: f.to } : undefined, branchIds: undefined });
        const nine = [usd.suppliers, usd.branches, usd.customers, usd.declarers, usd.centralStock, usd.declarerStock, usd.expenses, usd.cash, usd.transport];
        assert.equal(table.totals?.[1], fmtUsdCell(roundCents(nine.reduce((a, b) => a + roundCents(b), 0))));
      }
      assert.deepEqual(await getAvailableCash(await getOverallCashCollected()), cash0);
      const after = (await getCustomersWithBalances()).find((c) => c.id === cid)!;
      assert.deepEqual([after.balanceCdf, after.balanceUsd, after.unconvertedCdf], [before.balanceCdf, before.balanceUsd, before.unconvertedCdf]);
    });
  });
});
