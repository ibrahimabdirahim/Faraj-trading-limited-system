// The "Complete Account Balance Audit" specification (2026-09-21), verbatim:
//
//   Supplier Balance = Opening − Purchases + Supplier Payments − Cash Received + Goods Settlements
//   Branch Balance   = Opening + Goods Dispatched + Cash Given − Branch Payments − Goods Settlements
//   Customer Balance = Opening + Sales − Customer Payments
//
// §24 (totals) and §25 (sequential running balance) are run for all three account types against
// the real database, and the resulting figure is read back from EVERY surface: the canonical
// single-account reader, the account list (what the pages and API actions return), the statement
// (running + closing), the report, the account pop-up, the export rows, the dashboard / General
// Report totals, the reconciliation script, and each transaction's "balance after".
// tests/accountBalanceDirection.test.ts covers opening-date eligibility, credits crossing zero,
// cross-currency dispatches, cash flow and the single-sign-source guard.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getSuppliersWithBalances, getSupplierDetail, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, sumBalances } from "../lib/metrics";
import { getCustomerBalanceOnly, getCustomersWithBalances, getCustomerDetail } from "../lib/customers";
import { getManagementSummary } from "../lib/managementSummary";
import { getSupplierStatement, getBranchStatement, getCustomerStatement } from "../lib/statementReport";
import { buildCrossCurrencyLedgerRows } from "../lib/statementExportRows";
import { getReportTable } from "../lib/reports";
import { buildLedger } from "../lib/branchGoodsLedger";
import { applyCurrencySettlementDirection, deriveBranchPaymentFlowDirection, computeBranchPaymentEffect, computeBranchCashGivenEffect, computeBranchDispatchEffect, computeBranchGoodsSettlementEffect, computeCustomerSaleEffect, computeCustomerPaymentEffect } from "../lib/currencySettlementMath";
import { SUPPLIER_RECEIVE_CASH, supplierPurchaseAccountSign, supplierPaymentAccountSign, supplierGoodsSettlementAccountSign } from "../lib/accountSigns";
import { reconcileSuppliers, reconcileBranches, reconcileCustomers } from "../scripts/reconcile-account-balances";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const ALL = { from: new Date("2000-01-01"), to: new Date("2100-01-01") };
const cell = (v: unknown) => (typeof v === "number" ? v : ((s: string) => (s.startsWith("(") || s.startsWith("-") ? -1 : 1) * Math.abs(Number(s.replace(/[^0-9.]/g, "")) || 0))(String(v).trim()));
type Statements = { currency: string; closingBalance: number; rows: { balance: number; debit: number; credit: number }[] }[];
const cdfOf = (st: Statements) => st.find((s) => s.currency === "CDF")!;
const exportClosing = (st: Statements) => {
  const row = buildCrossCurrencyLedgerRows([{ name: "x", statements: st as never }], "CDF").find((r) => r.kind === "closing");
  return row && row.kind === "closing" ? row.byCurrency.find((c) => c.currency === "CDF")!.closingValue : NaN;
};
// Steps where money/goods actually moved (informational zero rows excluded).
const running = (st: Statements) => cdfOf(st).rows.filter((r) => r.debit || r.credit).map((r) => r.balance);

async function makeSupplier() {
  const s = await prisma.supplier.create({ data: { name: `[test] spec-supplier ${uniq()}` } });
  return { id: s.id, cleanup: async () => {
    await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplier.delete({ where: { id: s.id } });
  } };
}
async function makeBranch() {
  const b = await prisma.branch.create({ data: { name: `[test] spec-branch ${uniq()}`, type: "branch" } });
  return { id: b.id, cleanup: async () => {
    await prisma.supplierGoodsSettlement.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: b.id } });
    await prisma.branchCashGiven.deleteMany({ where: { branchId: b.id } });
    await prisma.branchPayment.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } });
    await prisma.branch.delete({ where: { id: b.id } });
  } };
}
async function makeCustomer() {
  const c = await prisma.customer.create({ data: { name: `[test] spec-customer ${uniq()}` } });
  return { id: c.id, cleanup: async () => {
    await prisma.customerPayment.deleteMany({ where: { customerId: c.id } });
    await prisma.customerSale.deleteMany({ where: { customerId: c.id } });
    await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } });
    await prisma.customer.delete({ where: { id: c.id } });
  } };
}
const supplierPay = (supplierId: string, n: number, amountCdf: number, kind: string) =>
  prisma.supplierPayment.create({ data: { supplierId, kind, date: day(n), amountCdf, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, status: "approved", locked: true } });

describe("SUPPLIER — Opening − Purchases + Payments − Cash Received + Goods Settlements", () => {
  test("§24: 0 − 10,000 + 4,000 − 1,000 + 500 = −6,500 on every surface; the dashboard total moves by exactly −6,500", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier(), b = await makeBranch();
    try {
      const dashBefore = (await getManagementSummary()).suppliers.cdf;
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000, currency: "CDF" } });
      await supplierPay(s.id, 3, 4_000, "payment");
      await supplierPay(s.id, 4, 1_000, SUPPLIER_RECEIVE_CASH);
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId: b.id, date: day(5), currency: "CDF", totalValue: 500, amountCdf: 500, status: "approved" } });
      const st = (await getSupplierStatement({ supplierId: s.id, ...ALL, currency: "CDF" }))!.statements;
      const report = await getReportTable("outstanding-balance", {});
      const surfaces = {
        canonical: (await getSupplierBalanceOnly(s.id)).balanceCdf,
        list: (await getSuppliersWithBalances()).find((x) => x.id === s.id)!.balanceCdf,
        popup: (await getSupplierDetail(s.id))!.balanceCdf,
        statement: cdfOf(st).closingBalance,
        exported: exportClosing(st),
        report: cell(report.rows[report.rowIds!.indexOf(s.id)][2]),
        reconciliation: (await reconcileSuppliers()).find((r) => r.id === s.id)!.expected.cdf,
        dashboardDelta: (await getManagementSummary()).suppliers.cdf - dashBefore,
      };
      for (const [k, v] of Object.entries(surfaces)) assert.equal(v, -6_500, k);
      assert.deepEqual((await reconcileSuppliers()).find((r) => r.id === s.id)!.mismatches, []);
    } finally { await s.cleanup(); await b.cleanup(); }
  });

  test("§25 sequential: 0 → −10,000 → −7,000 → −8,000 → −6,000; and the balance-after rule for each transaction type", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier(), b = await makeBranch();
    try {
      const bal = async () => (await getSupplierBalanceOnly(s.id)).balanceCdf;
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000, currency: "CDF" } });
      assert.equal(await bal(), -10_000);
      await supplierPay(s.id, 3, 3_000, "payment");
      assert.equal(await bal(), -7_000);
      await supplierPay(s.id, 4, 1_000, SUPPLIER_RECEIVE_CASH);
      assert.equal(await bal(), -8_000);
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId: b.id, date: day(5), currency: "CDF", totalValue: 2_000, amountCdf: 2_000, status: "approved" } });
      assert.equal(await bal(), -6_000);
      assert.deepEqual(running((await getSupplierStatement({ supplierId: s.id, ...ALL, currency: "CDF" }))!.statements), [-10_000, -7_000, -8_000, -6_000], "statement running balance");
    } finally { await s.cleanup(); await b.cleanup(); }
    // §11 balance-after: current −6,500; Purchase 1,000 → −7,500; Payment 1,000 → −5,500.
    assert.equal(-6_500 + supplierPurchaseAccountSign() * 1_000, -7_500);
    assert.equal(-6_500 + supplierPaymentAccountSign("payment") * 1_000, -5_500);
    assert.equal(-6_500 + supplierPaymentAccountSign(SUPPLIER_RECEIVE_CASH) * 1_000, -7_500);
    assert.equal(-6_500 + supplierGoodsSettlementAccountSign() * 1_000, -5_500);
  });

  test("opening balance is used as stored; USD; and a cross-currency purchase uses its OWN stored rate", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier();
    try {
      await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -1_000_000, amountUsd: -500, effectiveDate: day(1) } });
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 1_000, currency: "USD", exchangeRate: 2_500 } });
      await prisma.supplierPayment.create({ data: { supplierId: s.id, kind: "payment", date: day(3), amountUsd: 400, amountCdf: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_800, status: "approved" } });
      const bal = await getSupplierBalanceOnly(s.id);
      assert.equal(bal.balanceUsd, -500 - 1_000 + 400);
      assert.equal(bal.balanceCdf, -1_000_000 - 1_000 * 2_500 + 400 * 2_800, "each row at its own stored rate");
      const st = (await getSupplierStatement({ supplierId: s.id, ...ALL }))!.statements;
      assert.equal(cdfOf(st).closingBalance, bal.balanceCdf);
      assert.equal(st.find((x) => x.currency === "USD")!.closingBalance, bal.balanceUsd);
    } finally { await s.cleanup(); }
  });
});

describe("BRANCH — Opening + Goods Dispatched + Cash Given − Branch Payments − Goods Settlements", () => {
  const pay = (branchId: string, n: number, amountCdf: number) => prisma.branchPayment.create({ data: { branchId, date: day(n), amountCdf, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });

  test("§24: 0 + 10,000 + 2,000 − 4,000 − 1,000 = 7,000 on every surface; the dashboard total moves by exactly +7,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch();
    try {
      const dashBefore = (await getManagementSummary()).branches.cdf;
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 10_000, status: "approved" } });
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(3), amountCdf: 2_000 } });
      await pay(b.id, 4, 4_000);
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 1_000, amountCdf: 1_000, status: "approved" } });
      const st = (await getBranchStatement({ branchId: b.id, ...ALL, currency: "CDF" }))!.statements;
      const report = await getReportTable("branch-settlement", { includeInactive: true });
      const detail = (await getBranchGoodsDetail(b.id))!, ledger = buildLedger(detail, "CDF");
      const list = await getBranchesWithGoodsBalances(undefined, undefined, true);
      const surfaces = {
        canonical: (await getBranchGoodsBalanceOnly(b.id)).balanceCdf,
        list: list.find((x) => x.id === b.id)!.balanceCdf,
        popupHeadline: detail.balanceCdf,
        popupHistory: ledger[ledger.length - 1].balanceAfter,
        statement: cdfOf(st).closingBalance,
        exported: exportClosing(st),
        report: cell(report.rows[report.rowIds!.indexOf(b.id)][2]),
        reconciliation: (await reconcileBranches()).find((r) => r.id === b.id)!.expected.cdf,
        dashboardDelta: (await getManagementSummary()).branches.cdf - dashBefore,
      };
      for (const [k, v] of Object.entries(surfaces)) assert.equal(v, 7_000, k);
      assert.deepEqual((await reconcileBranches()).find((r) => r.id === b.id)!.mismatches, []);
      assert.equal(sumBalances(list.filter((x) => x.id === b.id)).cdf, 7_000, "the dashboard's own summing helper over the same list rows");
    } finally { await b.cleanup(); }
  });

  test("§25 sequential: 0 → 10,000 → 12,000 → 9,000 → 8,000, on the balance, the statement and the pop-up history", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch();
    try {
      const bal = async () => (await getBranchGoodsBalanceOnly(b.id)).balanceCdf;
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 10_000, status: "approved" } });
      assert.equal(await bal(), 10_000);
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(3), amountCdf: 2_000 } });
      assert.equal(await bal(), 12_000);
      await pay(b.id, 4, 3_000);
      assert.equal(await bal(), 9_000);
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 1_000, amountCdf: 1_000, status: "approved" } });
      assert.equal(await bal(), 8_000);
      assert.deepEqual(running((await getBranchStatement({ branchId: b.id, ...ALL, currency: "CDF" }))!.statements), [10_000, 12_000, 9_000, 8_000]);
      assert.deepEqual(buildLedger((await getBranchGoodsDetail(b.id))!, "CDF").map((r) => r.balanceAfter), [10_000, 12_000, 9_000, 8_000]);
    } finally { await b.cleanup(); }
  });

  test("pairs: dispatch→payment, dispatch→settlement, cash given→payment; and §11 balance-after (1,000 + 500 = 1,500; 1,000 − 300 = 700)", () => {
    assert.equal(computeBranchPaymentEffect(computeBranchDispatchEffect(0, 0, { cdf: 1_000, usd: 0 }).afterCdf, 0, 300, 0, null).afterCdf, 700);
    assert.equal(computeBranchGoodsSettlementEffect(computeBranchDispatchEffect(0, 0, { cdf: 1_000, usd: 0 }).afterCdf, 0, 400, 0, null).afterCdf, 600);
    assert.equal(computeBranchPaymentEffect(computeBranchCashGivenEffect(0, 0, 2_000, 0, null).afterCdf, 0, 500, 0, null).afterCdf, 1_500);
    assert.equal(computeBranchDispatchEffect(1_000, 0, { cdf: 500, usd: 0 }).afterCdf, 1_500);
    assert.equal(computeBranchPaymentEffect(1_000, 0, 300, 0, null).afterCdf, 700);
    assert.equal(computeBranchCashGivenEffect(1_000, 0, 250, 0, null).afterCdf, 1_250);
    assert.equal(computeBranchGoodsSettlementEffect(1_000, 0, 250, 0, null).afterCdf, 750);
  });

  test("USD, and a cross-currency payment at its OWN stored rate", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch();
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "USD", totalValue: 1_000, exchangeRate: 2_500, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: day(3), amountUsd: 400, amountCdf: 0, settlementDirection: "both", exchangeRate: 2_800, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      const bal = await getBranchGoodsBalanceOnly(b.id);
      assert.equal(bal.balanceUsd, 600);
      assert.equal(bal.balanceCdf, 1_000 * 2_500 - 400 * 2_800);
      const st = (await getBranchStatement({ branchId: b.id, ...ALL }))!.statements;
      assert.equal(cdfOf(st).closingBalance, bal.balanceCdf);
      assert.equal(st.find((x) => x.currency === "USD")!.closingBalance, 600);
    } finally { await b.cleanup(); }
  });
});

describe("CUSTOMER — Opening + Sales − Customer Payments", () => {
  const sale = (customerId: string, n: number, amountCdf: number) => prisma.customerSale.create({ data: { customerId, date: day(n), currency: "CDF", amountCdf } });
  const pay = (customerId: string, n: number, amountCdf: number) => prisma.customerPayment.create({ data: { customerId, date: day(n), amountCdf, status: "approved" } });

  test("§24: 0 + 10,000 − 4,000 = 6,000 on every surface; the dashboard total moves by exactly +6,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await makeCustomer();
    try {
      const dashBefore = (await getManagementSummary()).customers.cdf;
      await sale(c.id, 2, 10_000);
      await pay(c.id, 3, 4_000);
      const st = (await getCustomerStatement({ customerId: c.id, ...ALL, currency: "CDF" }))!.statements;
      const report = await getReportTable("customer-balance", {});
      const surfaces = {
        canonical: (await getCustomerBalanceOnly(c.id))!.balanceCdf,
        list: (await getCustomersWithBalances()).find((x) => x.id === c.id)!.balanceCdf,
        popup: (await getCustomerDetail(c.id))!.balanceCdf,
        statement: cdfOf(st).closingBalance,
        exported: exportClosing(st),
        report: cell(report.rows[report.rowIds!.indexOf(c.id)][2]),
        reconciliation: (await reconcileCustomers()).find((r) => r.id === c.id)!.expected.cdf,
        dashboardDelta: (await getManagementSummary()).customers.cdf - dashBefore,
      };
      for (const [k, v] of Object.entries(surfaces)) assert.equal(v, 6_000, k);
      assert.deepEqual((await reconcileCustomers()).find((r) => r.id === c.id)!.mismatches, []);
    } finally { await c.cleanup(); }
  });

  test("§25 sequential: sale 10,000 → payment 3,000 → sale 2,000 → payment 1,000 = 10,000 → 7,000 → 9,000 → 8,000; payment-before-sale works too", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await makeCustomer(), c2 = await makeCustomer();
    try {
      const bal = async (id: string) => (await getCustomerBalanceOnly(id))!.balanceCdf;
      await sale(c.id, 2, 10_000); assert.equal(await bal(c.id), 10_000);
      await pay(c.id, 3, 3_000); assert.equal(await bal(c.id), 7_000);
      await sale(c.id, 4, 2_000); assert.equal(await bal(c.id), 9_000);
      await pay(c.id, 5, 1_000); assert.equal(await bal(c.id), 8_000);
      assert.deepEqual(running((await getCustomerStatement({ customerId: c.id, ...ALL, currency: "CDF" }))!.statements), [10_000, 7_000, 9_000, 8_000]);
      await pay(c2.id, 2, 500); assert.equal(await bal(c2.id), -500, "a payment first: −500, shown as −500 (never an absolute value)");
      await sale(c2.id, 3, 2_000); assert.equal(await bal(c2.id), 1_500);
    } finally { await c.cleanup(); await c2.cleanup(); }
  });

  test("§11 balance-after: 500 + sale 120 = 620; 500 − payment 120 = 380; USD sale of $120 at its stored 2,290 = +274,800 CDF", () => {
    assert.equal(computeCustomerSaleEffect(500, 0, { cdf: 120, usd: 0 }).afterCdf, 620);
    assert.equal(computeCustomerPaymentEffect(500, 0, { cdf: 120, usd: 0 }).afterCdf, 380);
    const applied = applyCurrencySettlementDirection(0, 120, "both", 2_290);
    assert.deepEqual(computeCustomerSaleEffect(0, 0, applied), { afterCdf: 274_800, afterUsd: 120 });
  });
});
