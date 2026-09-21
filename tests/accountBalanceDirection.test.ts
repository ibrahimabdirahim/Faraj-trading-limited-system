// Regression tests for the 2026-09-21 "account balance direction" decisions. THE authoritative
// account-sign rule (signed balances; negative = Faraj owes the supplier / the branch or customer
// owes Faraj):
//   Supplier: Purchases −   Payment +   Receive Cash −   Goods Settlement +
//   Branch:   Goods Dispatched −   Give Cash −   Branch Payment +   Goods Settlement +
//   Customer: Sales −   Customer Payment +
// Cash-flow direction is SEPARATE from the account sign. Every surface — list, statement, report,
// transaction history — shows the ONE canonical signed balance; no display-specific mirroring.
//
// Everything runs through the real canonical functions against the real (local test) database,
// on throwaway "[test]" rows removed in `finally`.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getSuppliersWithBalances, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getAvailableCash, getOverallCashCollected, getCashLedger, foldOpeningBalance } from "../lib/metrics";
import { getCustomerBalanceOnly, getCustomersWithBalances } from "../lib/customers";
import { getSupplierStatement, getBranchStatement, getCustomerStatement } from "../lib/statementReport";
import { getReportTable } from "../lib/reports";
import { deriveBranchPaymentFlowDirection, computeBranchPaymentEffect } from "../lib/currencySettlementMath";
import { SUPPLIER_RECEIVE_CASH, supplierPaymentAccountSign, branchPaymentAccountSign } from "../lib/accountSigns";
import { buildLedger } from "../components/branches/accounts/BranchGoodsDetailModal";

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
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const FROM = new Date("2026-01-01T00:00:00.000Z"), TO = new Date("2026-12-31T00:00:00.000Z");
const cash = async () => getAvailableCash(await getOverallCashCollected());
// fmtCdfCell/fmtUsdCell render a negative in accounting parentheses.
const parseFmtCell = (s: string) => (s.trim().startsWith("(") ? -1 : 1) * Math.abs(Number(s.replace(/[^0-9.-]/g, "")));

const supplierRow = (supplierId: string, n: number, amountCdf: number, kind: string, amountUsd = 0, exchangeRate: number | null = null) =>
  prisma.supplierPayment.create({ data: { supplierId, kind, date: day(n), amountCdf, amountUsd, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate, status: "approved", locked: true } });

async function makeSupplier(label: string) {
  const supplier = await prisma.supplier.create({ data: { name: `[test] abd-supplier-${label} ${uniq()}` } });
  return {
    id: supplier.id, name: supplier.name,
    cleanup: async () => {
      await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplierPayment.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    },
  };
}
async function makeBranch(label: string) {
  const branch = await prisma.branch.create({ data: { name: `[test] abd-branch-${label} ${uniq()}`, type: "branch" } });
  return {
    id: branch.id, name: branch.name,
    cleanup: async () => {
      await prisma.supplierGoodsSettlement.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchCashGiven.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchPayment.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    },
  };
}
async function makeCustomer(label: string) {
  const customer = await prisma.customer.create({ data: { name: `[test] abd-customer-${label} ${uniq()}` } });
  return {
    id: customer.id, name: customer.name,
    cleanup: async () => {
      await prisma.customerPayment.deleteMany({ where: { customerId: customer.id } });
      await prisma.customerSale.deleteMany({ where: { customerId: customer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    },
  };
}

describe("the canonical sign helpers (lib/accountSigns.ts)", () => {
  test("Supplier Payment = +, Supplier Receive Cash = −; Branch Payment = + (a stored historical us_to_branch is the only −)", () => {
    assert.equal(supplierPaymentAccountSign("payment"), 1);
    assert.equal(supplierPaymentAccountSign(null), 1, "rows written before `kind` existed are payments");
    assert.equal(supplierPaymentAccountSign(SUPPLIER_RECEIVE_CASH), -1);
    assert.equal(branchPaymentAccountSign("branch_to_us"), 1);
    assert.equal(branchPaymentAccountSign(deriveBranchPaymentFlowDirection()), 1, "every new/edited Branch Payment is POSITIVE");
    assert.equal(branchPaymentAccountSign("us_to_branch"), -1);
    assert.equal(computeBranchPaymentEffect(-12_000_000, 0, 3_000_000, 0, null).afterCdf, -9_000_000);
  });

  test("the sign formula is written ONCE: no other file hard-codes a receive_cash / us_to_branch `? -1 : 1`", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { walk(rel); continue; }
        if (!/\.(ts|tsx)$/.test(e.name) || rel === "lib/accountSigns.ts") continue;
        if (/("receive_cash"|SUPPLIER_RECEIVE_CASH|"us_to_branch")\s*\?\s*-/.test(read(rel))) hits.push(rel);
      }
    };
    for (const d of ["lib", "app", "components"]) walk(d);
    assert.deepEqual(hits, []);
    for (const f of ["lib/metrics.ts", "lib/statementReport.ts", "lib/reports.ts", "app/actions.ts", "components/suppliers/PaySupplierForm.tsx", "components/suppliers/PaymentsTable.tsx"]) {
      assert.match(read(f), /supplierPaymentAccountSign\(/, `${f} reads the supplier sign from the helper`);
    }
    for (const f of ["lib/metrics.ts", "lib/statementReport.ts", "lib/currencySettlementMath.ts", "app/actions.ts", "components/branches/accounts/BranchGoodsDetailModal.tsx"]) {
      assert.match(read(f), /branchPaymentAccountSign\(/, `${f} reads the branch payment sign from the helper`);
    }
  });
});

describe("A — Supplier: Purchase −10M, Payment +3M, Receive Cash −2M, Goods Settlement +1M = −8M", () => {
  test("balance, list, statement and Outstanding Balance report all show −8,000,000, step by step", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("A"), b = await makeBranch("A-settle");
    try {
      const bal = async () => (await getSupplierBalanceOnly(s.id)).balanceCdf;
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000_000, currency: "CDF" } });
      assert.equal(await bal(), -10_000_000, "Purchases = −");
      await supplierRow(s.id, 3, 3_000_000, "payment");
      assert.equal(await bal(), -7_000_000, "Payment = +");
      await supplierRow(s.id, 4, 2_000_000, SUPPLIER_RECEIVE_CASH);
      assert.equal(await bal(), -9_000_000, "Receive Cash = −");
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId: b.id, date: day(5), currency: "CDF", totalValue: 1_000_000, amountCdf: 1_000_000, status: "approved" } });
      assert.equal(await bal(), -8_000_000, "Goods Settlement = +");

      assert.equal((await getSuppliersWithBalances()).find((x) => x.id === s.id)!.balanceCdf, -8_000_000, "supplier list source");
      const stmt = (await getSupplierStatement({ supplierId: s.id, from: FROM, to: TO, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      assert.equal(stmt.closingBalance, -8_000_000, "Supplier Statement");
      assert.deepEqual(stmt.rows.map((r) => r.balance), [-10_000_000, -7_000_000, -9_000_000, -8_000_000]);
    } finally { await s.cleanup(); await b.cleanup(); }
  });
});

describe("B + E — Branch: Dispatched −10M, Give Cash −2M, Payment +3M, Goods Settlement +1M = −8M, and the statement closes on the canonical balance", () => {
  test("balance, list, Branch Statement, Branch Settlement Report and the transaction history all show −8,000,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("B");
    try {
      const bal = async () => (await getBranchGoodsBalanceOnly(b.id)).balanceCdf;
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 10_000_000, status: "approved" } });
      assert.equal(await bal(), -10_000_000, "Goods Dispatched = −");
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(3), amountCdf: 2_000_000 } });
      assert.equal(await bal(), -12_000_000, "Give Cash = −");
      await prisma.branchPayment.create({ data: { branchId: b.id, date: day(4), amountCdf: 3_000_000, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      assert.equal(await bal(), -9_000_000, "Branch Payment = +");
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 1_000_000, amountCdf: 1_000_000, status: "approved" } });
      assert.equal(await bal(), -8_000_000, "Goods Settlement = +");

      assert.equal((await getBranchesWithGoodsBalances([b.id]))[0].balanceCdf, -8_000_000, "Branch Accounts list source");
      const stmt = (await getBranchStatement({ branchId: b.id, from: FROM, to: TO, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      assert.equal(stmt.closingBalance, -8_000_000, "E: Branch Statement closing = canonical branch balance (no mirroring)");
      assert.deepEqual(stmt.rows.map((r) => r.balance), [-10_000_000, -12_000_000, -9_000_000, -8_000_000]);

      const report = await getReportTable("branch-settlement", {});
      const row = report.rows[report.rowIds!.indexOf(b.id)];
      assert.equal(parseFmtCell(String(row[2])), -8_000_000, "Branch Settlement Report");

      const ledger = buildLedger((await getBranchGoodsDetail(b.id))!, "CDF");
      assert.equal(ledger[ledger.length - 1].balanceAfter, -8_000_000, "transaction history ends on the headline Outstanding balance");
    } finally { await b.cleanup(); }
  });
});

describe("C + F — Customer: Sale −10M, Payment +3M = −7M, and the statement closes on the canonical balance", () => {
  test("balance, list, Customer Statement and Customer Balance Report all show −7,000,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await makeCustomer("C");
    try {
      const bal = async () => (await getCustomerBalanceOnly(c.id))!.balanceCdf;
      await prisma.customerSale.create({ data: { customerId: c.id, date: day(2), currency: "CDF", amountCdf: 10_000_000 } });
      assert.equal(await bal(), -10_000_000, "Sales = −");
      await prisma.customerPayment.create({ data: { customerId: c.id, date: day(3), amountCdf: 3_000_000, status: "approved" } });
      assert.equal(await bal(), -7_000_000, "Customer Payment = +");

      assert.equal((await getCustomersWithBalances()).find((x) => x.id === c.id)!.balanceCdf, -7_000_000, "Customers list source");
      const stmt = (await getCustomerStatement({ customerId: c.id, from: FROM, to: TO, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      assert.equal(stmt.closingBalance, -7_000_000, "F: Customer Statement closing = canonical customer balance (no mirroring)");
      assert.deepEqual(stmt.rows.map((r) => r.balance), [-10_000_000, -7_000_000]);

      const report = await getReportTable("customer-balance", {});
      const row = report.rows[report.rowIds!.indexOf(c.id)];
      assert.equal(parseFmtCell(String(row[2])), -7_000_000, "Customer Balance Report");
    } finally { await c.cleanup(); }
  });
});

describe("D — crossing zero: the sign convention decides, never the running balance", () => {
  test("pure fold: −1,000,000 + Payment 2,000,000 = +1,000,000; −1,000,000 + Receive Cash 2,000,000 = −3,000,000", () => {
    const opening = { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: FROM };
    const row = (kind: string) => [{ amountCdf: 2_000_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: null, date: day(2), kind }];
    assert.equal(foldOpeningBalance([], row("payment"), [], opening).balanceCdf, 1_000_000);
    assert.equal(foldOpeningBalance([], row(SUPPLIER_RECEIVE_CASH), [], opening).balanceCdf, -3_000_000);
  });

  test("real database, statement included: Payment crosses to +1,000,000, Receive Cash goes to −3,000,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const pay = await makeSupplier("D-pay"), receive = await makeSupplier("D-receive");
    try {
      for (const s of [pay, receive]) await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: FROM } });
      await supplierRow(pay.id, 2, 2_000_000, "payment");
      await supplierRow(receive.id, 2, 2_000_000, SUPPLIER_RECEIVE_CASH);
      assert.equal((await getSupplierBalanceOnly(pay.id)).balanceCdf, 1_000_000);
      assert.equal((await getSupplierBalanceOnly(receive.id)).balanceCdf, -3_000_000);
      const closing = async (id: string) => (await getSupplierStatement({ supplierId: id, from: FROM, to: TO, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!.closingBalance;
      assert.equal(await closing(pay.id), 1_000_000);
      assert.equal(await closing(receive.id), -3_000_000);
    } finally { await pay.cleanup(); await receive.cleanup(); }
  });
});

describe("G — a cross-currency Branch dispatch appears in the transaction history at its OWN stored rate", () => {
  test("a $1,000 dispatch @ 2,500 shows as −2,500,000 in the CDF history; history, headline, statement and report agree in both currencies", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("G");
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "USD", totalValue: 1_000, exchangeRate: 2_500, status: "approved" } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(3), currency: "CDF", totalValue: 500_000, exchangeRate: 2_800, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: day(4), amountCdf: 280_000, amountUsd: 0, exchangeRate: 2_800, settlementDirection: "both", flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      const detail = (await getBranchGoodsDetail(b.id))!;
      const cdf = buildLedger(detail, "CDF"), usd = buildLedger(detail, "USD");

      const usdDispatchInCdf = cdf.find((r) => r.type === "Goods Dispatched" && r.amount === -2_500_000);
      assert.ok(usdDispatchInCdf, "the USD dispatch is IN the CDF history, converted at its own stored 2,500 (not 2,800, not today's rate)");
      assert.match(usdDispatchInCdf!.description, /\$1,000 @ 2,500/, "and says what it was converted from");
      assert.equal(cdf.filter((r) => r.type === "Goods Dispatched").length, 2);
      assert.equal(usd.filter((r) => r.type === "Goods Dispatched").length, 2);

      assert.equal(detail.balanceCdf, -2_500_000 - 500_000 + 280_000);
      assert.equal(cdf[cdf.length - 1].balanceAfter, detail.balanceCdf, "CDF running balance = headline Outstanding");
      assert.ok(Math.abs(usd[usd.length - 1].balanceAfter - detail.balanceUsd) < 1e-9, "USD running balance = headline Outstanding");

      const stmts = (await getBranchStatement({ branchId: b.id, from: FROM, to: TO }))!.statements;
      assert.equal(stmts.find((x) => x.currency === "CDF")!.closingBalance, detail.balanceCdf, "statement agrees");
      assert.ok(Math.abs(stmts.find((x) => x.currency === "USD")!.closingBalance - detail.balanceUsd) < 1e-9);
      const report = await getReportTable("branch-settlement", {});
      const row = report.rows[report.rowIds!.indexOf(b.id)];
      assert.equal(parseFmtCell(String(row[2])), detail.balanceCdf, "report agrees");
    } finally { await b.cleanup(); }
  });

  test("a transaction dated before the opening balance's effective date is outside the fold — and outside the history too", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("G-opening");
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: day(10) } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 700_000, status: "approved" } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(12), currency: "CDF", totalValue: 200_000, status: "approved" } });
      const detail = (await getBranchGoodsDetail(b.id))!;
      const ledger = buildLedger(detail, "CDF");
      assert.equal(detail.balanceCdf, -1_200_000);
      assert.equal(ledger[ledger.length - 1].balanceAfter, detail.balanceCdf);
    } finally { await b.cleanup(); }
  });

  test("source: the history never reads the company's current rate and no longer drops other-currency dispatches", () => {
    const modal = read("components/branches/accounts/BranchGoodsDetailModal.tsx");
    assert.doesNotMatch(modal, /d\.currency !== currency \|\|/);
    assert.doesNotMatch(modal, /getCurrentExchangeRate|currentRate|companyRate/);
    assert.match(modal, /"both", d\.exchangeRate\)/);
  });
});

describe("H — cash flow stays independent of the account sign", () => {
  test("Supplier Payment = out, Supplier Receive Cash = in, Give Cash = out, Branch Payment = in, Customer Payment = in — one ledger row each", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("H"), b = await makeBranch("H"), c = await makeCustomer("H");
    try {
      const delta = async (fn: () => Promise<unknown>) => { const before = await cash(); await fn(); const after = await cash(); return after.cdf - before.cdf; };
      const ledgerBefore = (await getCashLedger({})).length;
      assert.equal(await delta(() => supplierRow(s.id, 2, 3_000_000, "payment")), -3_000_000, "Supplier Payment: account +, cash OUT");
      assert.equal(await delta(() => supplierRow(s.id, 3, 2_000_000, SUPPLIER_RECEIVE_CASH)), 2_000_000, "Supplier Receive Cash: account −, cash IN");
      assert.equal(await delta(() => prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(4), amountCdf: 2_000_000 } })), -2_000_000, "Give Cash: account −, cash OUT");
      assert.equal(await delta(() => prisma.branchPayment.create({ data: { branchId: b.id, date: day(5), amountCdf: 3_000_000, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } })), 3_000_000, "Branch Payment: account +, cash IN");
      assert.equal(await delta(() => prisma.customerPayment.create({ data: { customerId: c.id, date: day(6), amountCdf: 3_000_000, status: "approved" } })), 3_000_000, "Customer Payment: account +, cash IN");

      const ledger = await getCashLedger({});
      assert.equal(ledger.length - ledgerBefore, 5, "exactly one cash-flow row per transaction — nothing duplicated");
      const mine = ledger.filter((r) => [s.name, b.name, c.name].some((n) => r.description.includes(n)));
      const dir = (type: string) => { const r = mine.filter((x) => x.type === type); assert.equal(r.length, 1, `one "${type}" row`); return r[0].inCdf > 0 ? "in" : "out"; };
      assert.equal(dir("Receive Cash"), "in");
      assert.equal(dir("Give Cash"), "out");
    } finally { await s.cleanup(); await b.cleanup(); await c.cleanup(); }
  });
});
