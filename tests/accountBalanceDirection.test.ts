// THE authoritative account-sign regression suite (2026-09-21, final).
//
//   CUSTOMER and BRANCH — POSITIVE = the entity OWES Faraj, NEGATIVE = Faraj owes the entity:
//     Customer:  Sale +                 Customer Payment −
//     Branch:    Goods Dispatched +     Give Cash +     Branch Payment −     Goods Settlement −
//   SUPPLIER — its own, unchanged convention — NEGATIVE = Faraj owes the supplier:
//     Purchase −     Payment +     Receive Cash −     Goods Settlement +
//
// Cash-flow direction is SEPARATE from the account sign. Every surface — canonical balance, list,
// statement, report, pop-up, export, reconciliation — shows the ONE signed balance: no display
// inversion, no Math.abs. Signs live ONLY in lib/accountSigns.ts.
//
// Everything runs through the real canonical functions against the real (local test) database,
// on throwaway "[test]" rows removed in `finally`.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getSuppliersWithBalances, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getAvailableCash, getOverallCashCollected, getCashLedger, foldOpeningBalance, foldBranchGoodsBalance } from "../lib/metrics";
import { getCustomerBalanceOnly, getCustomersWithBalances, getCustomerDetail, foldCustomerBalance } from "../lib/customers";
import { getSupplierStatement, getBranchStatement, getCustomerStatement } from "../lib/statementReport";
import { buildCrossCurrencyLedgerRows } from "../lib/statementExportRows";
import { getReportTable } from "../lib/reports";
import { applyCurrencySettlementDirection, deriveBranchPaymentFlowDirection, computeBranchPaymentEffect, computeBranchCashGivenEffect, computeBranchDispatchEffect, computeBranchGoodsSettlementEffect, computeCustomerSaleEffect, computeCustomerPaymentEffect } from "../lib/currencySettlementMath";
import { SUPPLIER_RECEIVE_CASH, supplierPaymentAccountSign, customerSaleAccountSign, customerPaymentAccountSign, branchGoodsDispatchAccountSign, branchGiveCashAccountSign, branchPaymentAccountSign, branchGoodsSettlementAccountSign, storedOpeningBalanceSign } from "../lib/accountSigns";
import { buildLedger } from "../lib/branchGoodsLedger";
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
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const ALL = { from: D("2000-01-01"), to: D("2100-01-01") };
const RATE = 2290;
const cash = async () => getAvailableCash(await getOverallCashCollected());
// fmtCdfCell/fmtUsdCell render a negative in accounting parentheses; a raw number carries its own sign.
const cell = (v: unknown) => (typeof v === "number" ? v : ((s: string) => (s.startsWith("(") || s.startsWith("-") ? -1 : 1) * Math.abs(Number(s.replace(/[^0-9.]/g, "")) || 0))(String(v).trim()));
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

const supplierRow = (supplierId: string, n: number, amountCdf: number, kind: string) =>
  prisma.supplierPayment.create({ data: { supplierId, kind, date: day(n), amountCdf, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: null, status: "approved", locked: true } });

async function makeSupplier(label: string) {
  const s = await prisma.supplier.create({ data: { name: `[test] abd-supplier-${label} ${uniq()}` } });
  return { id: s.id, name: s.name, cleanup: async () => {
    await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: s.id } });
    await prisma.supplier.delete({ where: { id: s.id } });
  } };
}
async function makeBranch(label: string) {
  const b = await prisma.branch.create({ data: { name: `[test] abd-branch-${label} ${uniq()}`, type: "branch" } });
  return { id: b.id, name: b.name, cleanup: async () => {
    await prisma.supplierGoodsSettlement.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: b.id } });
    await prisma.branchCashGiven.deleteMany({ where: { branchId: b.id } });
    await prisma.branchPayment.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } });
    await prisma.branch.delete({ where: { id: b.id } });
  } };
}
async function makeCustomer(label: string) {
  const c = await prisma.customer.create({ data: { name: `[test] abd-customer-${label} ${uniq()}` } });
  return { id: c.id, name: c.name, cleanup: async () => {
    await prisma.customerPayment.deleteMany({ where: { customerId: c.id } });
    await prisma.customerSale.deleteMany({ where: { customerId: c.id } });
    await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } });
    await prisma.customer.delete({ where: { id: c.id } });
  } };
}
const branchPay = (branchId: string, date: Date, amountCdf: number, extra: Record<string, unknown> = {}) =>
  prisma.branchPayment.create({ data: { branchId, date, amountCdf, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved", ...extra } });

// Every surface that shows a Customer's balance, read independently.
async function customerSurfaces(id: string) {
  const stmt = (await getCustomerStatement({ customerId: id, ...ALL }))!;
  const closing = (cur: string) => stmt.statements.find((s) => s.currency === cur)?.closingBalance ?? 0;
  const exportRows = buildCrossCurrencyLedgerRows([{ name: "c", statements: (await getCustomerStatement({ customerId: id, ...ALL, currency: "CDF" }))!.statements }], "CDF");
  const closingRow = exportRows.find((r) => r.kind === "closing");
  const report = await getReportTable("customer-balance", {});
  const row = report.rows[report.rowIds!.indexOf(id)];
  const detail = (await getCustomerDetail(id))!;
  return {
    canonical: (await getCustomerBalanceOnly(id))!.balanceCdf,
    list: (await getCustomersWithBalances()).find((x) => x.id === id)!.balanceCdf,
    statement: closing("CDF"), statementUsd: closing("USD"),
    popup: detail.balanceCdf,
    report: cell(row[2]),
    exported: closingRow && closingRow.kind === "closing" ? closingRow.byCurrency.find((c) => c.currency === "CDF")!.closingValue : NaN,
  };
}
async function branchSurfaces(id: string) {
  const stmt = (await getBranchStatement({ branchId: id, ...ALL }))!;
  const closing = (cur: string) => stmt.statements.find((s) => s.currency === cur)?.closingBalance ?? 0;
  const exportRows = buildCrossCurrencyLedgerRows([{ name: "b", statements: (await getBranchStatement({ branchId: id, ...ALL, currency: "CDF" }))!.statements }], "CDF");
  const closingRow = exportRows.find((r) => r.kind === "closing");
  const report = await getReportTable("branch-settlement", { includeInactive: true });
  const row = report.rows[report.rowIds!.indexOf(id)];
  const detail = (await getBranchGoodsDetail(id))!;
  const ledger = buildLedger(detail, "CDF"), ledgerUsd = buildLedger(detail, "USD");
  const recon = (await reconcileBranches()).find((r) => r.id === id)!;
  return {
    canonical: (await getBranchGoodsBalanceOnly(id)).balanceCdf, canonicalUsd: (await getBranchGoodsBalanceOnly(id)).balanceUsd,
    list: (await getBranchesWithGoodsBalances([id]))[0].balanceCdf,
    statement: closing("CDF"), statementUsd: closing("USD"),
    popupHeadline: detail.balanceCdf,
    popupHistory: ledger.length ? ledger[ledger.length - 1].balanceAfter : 0,
    popupHistoryUsd: ledgerUsd.length ? ledgerUsd[ledgerUsd.length - 1].balanceAfter : 0,
    report: cell(row[2]),
    exported: closingRow && closingRow.kind === "closing" ? closingRow.byCurrency.find((c) => c.currency === "CDF")!.closingValue : NaN,
    reconExpected: recon.expected.cdf, reconMismatches: recon.mismatches,
    ledger,
  };
}
const allEqual = (s: Record<string, unknown>, keys: string[], expected: number, what: string) => { for (const k of keys) assert.equal(s[k], expected, `${what}: ${k}`); };
const CUSTOMER_KEYS = ["canonical", "list", "statement", "popup", "report", "exported"];
const BRANCH_KEYS = ["canonical", "list", "statement", "popupHeadline", "popupHistory", "report", "exported", "reconExpected"];

describe("the ONE canonical sign source (lib/accountSigns.ts)", () => {
  test("Customer: Sale +, Payment −. Branch: Dispatch +, Give Cash +, Payment −, Goods Settlement −. Supplier unchanged: Payment +, Receive Cash −", () => {
    assert.equal(customerSaleAccountSign(), 1);
    assert.equal(customerPaymentAccountSign(), -1);
    assert.equal(branchGoodsDispatchAccountSign(), 1);
    assert.equal(branchGiveCashAccountSign(), 1);
    assert.equal(branchGoodsSettlementAccountSign(), -1);
    assert.equal(branchPaymentAccountSign("branch_to_us"), -1);
    assert.equal(branchPaymentAccountSign(deriveBranchPaymentFlowDirection()), -1, "every new/edited Branch Payment REDUCES what is owed");
    assert.equal(branchPaymentAccountSign("us_to_branch"), 1, "a stored historical us_to_branch row is the only payment that increases it");
    assert.equal(supplierPaymentAccountSign("payment"), 1);
    assert.equal(supplierPaymentAccountSign(null), 1, "rows written before `kind` existed are payments");
    assert.equal(supplierPaymentAccountSign(SUPPLIER_RECEIVE_CASH), -1);
    assert.equal(storedOpeningBalanceSign(), -1, "stored opening rows keep 'negative = owes'; translated once, in the folds and the save actions");
  });

  test("the effect helpers (form previews + server before/after) use those signs — your worked examples", () => {
    assert.equal(computeCustomerSaleEffect(0, 0, { cdf: 274_800, usd: 120 }).afterUsd, 120, "0 + 120 = +120");
    assert.equal(computeCustomerSaleEffect(0, 0, { cdf: 274_800, usd: 120 }).afterCdf, 274_800, "$120 × 2,290 = +274,800 CDF");
    assert.equal(computeCustomerPaymentEffect(274_800, 120, { cdf: 114_500, usd: 50 }).afterUsd, 70, "+120 − 50 = +70");
    assert.equal(computeBranchDispatchEffect(0, 0, { cdf: 274_800, usd: 0 }).afterCdf, 274_800);
    assert.equal(computeBranchCashGivenEffect(274_800, 0, 100_000, 0, null).afterCdf, 374_800);
    assert.equal(computeBranchPaymentEffect(374_800, 0, 50_000, 0, null).afterCdf, 324_800);
    assert.equal(computeBranchGoodsSettlementEffect(324_800, 0, 25_000, 0, null).afterCdf, 299_800, "your §8 example: +299,800");
    assert.equal(computeBranchPaymentEffect(100, 0, 250, 0, null).afterCdf, -150, "crossing zero is never clamped: Faraj then owes the branch 150");
  });

  test("no other file hard-codes an account sign: no `? -1 : 1` on kind/flowDirection, no hand-written fold formula, no Math.abs on a balance", () => {
    const hits: string[] = [];
    const patterns: [RegExp, string][] = [
      [/("receive_cash"|SUPPLIER_RECEIVE_CASH|"us_to_branch"|"branch_to_us")\s*\?\s*-?1\s*:/, "inline payment sign"],
      [/opening\w*\s*-\s*sold\.(cdf|usd)|-\s*dispatched(Cdf|Usd)\s*-\s*given/, "old hand-written fold formula"],
      // Customer/Branch previews only — Supplier and Declarer keep their own, unchanged code.
      [/balance(Cdf|Usd)\s*-\s*dispatchApplied|beforeCdf\s*-\s*applied\.cdf|selectedCustomer\.balanceCdf\s*[+-]\s*applied\.cdf/, "inline customer/branch preview arithmetic"],
      [/Math\.abs\(\s*(detail|row|r|c|b|statement|s)\.(balance(Cdf|Usd)|closing(Balance|Value))/, "Math.abs hiding a balance"],
      [/invertForDisplay|OutstandingForReport|applyCustomerPositiveDisplay/, "display inversion"],
    ];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { walk(rel); continue; }
        if (!/\.(ts|tsx)$/.test(e.name) || rel === "lib/accountSigns.ts") continue;
        const src = read(rel).replace(/^\s*\/\/.*$/gm, "");
        for (const [re, what] of patterns) if (re.test(src)) hits.push(`${rel}: ${what}`);
      }
    };
    for (const d of ["lib", "app", "components", "scripts"]) walk(d);
    assert.deepEqual(hits, []);
    for (const [f, fn] of [
      ["lib/customers.ts", "customerSaleAccountSign"], ["lib/customers.ts", "customerPaymentAccountSign"], ["lib/customers.ts", "storedOpeningBalanceSign"],
      ["lib/metrics.ts", "branchGoodsDispatchAccountSign"], ["lib/metrics.ts", "branchGiveCashAccountSign"], ["lib/metrics.ts", "branchPaymentAccountSign"], ["lib/metrics.ts", "branchGoodsSettlementAccountSign"], ["lib/metrics.ts", "storedOpeningBalanceSign"], ["lib/metrics.ts", "supplierPaymentAccountSign"],
      ["lib/statementBuilders.ts", "customerSaleAccountSign"], ["lib/statementBuilders.ts", "customerPaymentAccountSign"], ["lib/statementBuilders.ts", "branchGoodsDispatchAccountSign"], ["lib/statementBuilders.ts", "branchGiveCashAccountSign"], ["lib/statementBuilders.ts", "branchPaymentAccountSign"], ["lib/statementBuilders.ts", "branchGoodsSettlementAccountSign"], ["lib/statementBuilders.ts", "supplierPaymentAccountSign"],
      ["lib/branchGoodsLedger.ts", "branchGoodsDispatchAccountSign"], ["lib/branchGoodsLedger.ts", "branchPaymentAccountSign"],
      ["lib/currencySettlementMath.ts", "customerSaleAccountSign"], ["lib/currencySettlementMath.ts", "branchGiveCashAccountSign"],
      ["scripts/reconcile-account-balances.ts", "customerSaleAccountSign"], ["scripts/reconcile-account-balances.ts", "branchGoodsDispatchAccountSign"],
      ["app/actions.ts", "storedOpeningBalanceSign"],
    ]) assert.match(read(f), new RegExp(`${fn}\\(`), `${f} takes ${fn} from the helper`);
  });
});

describe("CUSTOMER — Sale +, Payment − (positive = the customer owes Faraj)", () => {
  test("1–4 + 9–12: 0 + $120 = +120 (= +274,800 CDF at the sale's own 2,290); − $50 = +70 — canonical = list = statement = pop-up = report = export", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await makeCustomer("sale");
    try {
      await prisma.customerSale.create({ data: { customerId: c.id, date: day(2), currency: "USD", amountUsd: 120, exchangeRate: RATE } });
      let bal = (await getCustomerBalanceOnly(c.id))!;
      assert.equal(bal.balanceUsd, 120, "1: 0 + 120 = +120");
      assert.equal(bal.balanceCdf, 274_800, "3: $120 × 2,290 = +274,800 CDF");
      allEqual(await customerSurfaces(c.id), CUSTOMER_KEYS, 274_800, "after the sale");

      await prisma.customerPayment.create({ data: { customerId: c.id, date: day(3), amountUsd: 50, amountCdf: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: RATE, status: "approved" } });
      bal = (await getCustomerBalanceOnly(c.id))!;
      assert.equal(bal.balanceUsd, 70, "2 + 4: +120 − 50 = +70 — a payment REDUCES what is owed");
      const s = await customerSurfaces(c.id);
      allEqual(s, CUSTOMER_KEYS, 274_800 - 50 * RATE, "after the payment");
      assert.equal(s.statementUsd, 70, "9: USD statement closes on +70");

      const usd = (await getCustomerStatement({ customerId: c.id, ...ALL, currency: "USD" }))!.statements.find((x) => x.currency === "USD")!;
      assert.deepEqual(usd.rows.filter((r) => r.debit || r.credit).map((r) => [r.debit, r.credit, r.balance]), [[120, 0, 120], [0, 50, 70]], "Sale under Debit → +120; Payment under Credit → +70");
    } finally { await c.cleanup(); }
  });

  test("5–8: opening balance (stored −X = owes X) reads +X; a row before the opening date is excluded, ON and AFTER are included", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await makeCustomer("opening");
    try {
      await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: -4_000_000, amountUsd: 0, effectiveDate: day(10) } });
      assert.equal((await getCustomerBalanceOnly(c.id))!.balanceCdf, 4_000_000, "5: the stored row is untouched; the account shows +4,000,000 owed");
      assert.equal((await getCustomersWithBalances()).find((x) => x.id === c.id)!.openingCdf, 4_000_000, "the list's opening figure is in the account convention too");
      await prisma.customerSale.create({ data: { customerId: c.id, date: day(5), currency: "CDF", amountCdf: 900_000 } });
      assert.equal((await getCustomerBalanceOnly(c.id))!.balanceCdf, 4_000_000, "6: before the opening date — excluded");
      await prisma.customerSale.create({ data: { customerId: c.id, date: day(10), currency: "CDF", amountCdf: 1_000_000 } });
      assert.equal((await getCustomerBalanceOnly(c.id))!.balanceCdf, 5_000_000, "7: exactly ON the opening date — included");
      await prisma.customerPayment.create({ data: { customerId: c.id, date: day(11), amountCdf: 250_000, status: "approved" } });
      allEqual(await customerSurfaces(c.id), CUSTOMER_KEYS, 4_750_000, "8: after the opening date — included; every surface agrees");
    } finally { await c.cleanup(); }
  });

  test("zero and NEGATIVE are shown as they are — a credit is −, never an absolute value", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await makeCustomer("credit");
    try {
      await prisma.customerSale.create({ data: { customerId: c.id, date: day(2), currency: "CDF", amountCdf: 1_000 } });
      await prisma.customerPayment.create({ data: { customerId: c.id, date: day(3), amountCdf: 1_000, status: "approved" } });
      allEqual(await customerSurfaces(c.id), CUSTOMER_KEYS, 0, "settled");
      await prisma.customerPayment.create({ data: { customerId: c.id, date: day(4), amountCdf: 500, status: "approved" } });
      allEqual(await customerSurfaces(c.id), CUSTOMER_KEYS, -500, "overpaid by 500: Faraj owes the customer");
    } finally { await c.cleanup(); }
  });
});

describe("BRANCH — Dispatch +, Give Cash +, Payment −, Goods Settlement − (positive = the branch owes Faraj)", () => {
  test("1–4 + 10–14: 0 + 274,800 + 100,000 − 50,000 − 25,000 = +299,800 — canonical = list = statement = pop-up = report = export = reconciliation", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("example");
    try {
      const bal = async () => (await getBranchGoodsBalanceOnly(b.id)).balanceCdf;
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 274_800, status: "approved" } });
      assert.equal(await bal(), 274_800, "1: Goods Dispatched increases outstanding");
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(3), amountCdf: 100_000 } });
      assert.equal(await bal(), 374_800, "2: Give Cash increases outstanding");
      await branchPay(b.id, day(4), 50_000);
      assert.equal(await bal(), 324_800, "3: Branch Payment decreases outstanding");
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 25_000, amountCdf: 25_000, status: "approved" } });
      assert.equal(await bal(), 299_800, "4: Goods Settlement decreases outstanding");
      const s = await branchSurfaces(b.id);
      allEqual(s, BRANCH_KEYS, 299_800, "every surface");
      assert.deepEqual(s.reconMismatches, [], "14: the reconciliation agrees");
      assert.deepEqual(s.ledger.map((r) => r.amount), [274_800, 100_000, -50_000, -25_000], "pop-up history carries the signs");
      const stmt = (await getBranchStatement({ branchId: b.id, ...ALL, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      assert.deepEqual(stmt.rows.map((r) => [r.debit, r.credit, r.balance]), [[274_800, 0, 274_800], [100_000, 0, 374_800], [0, 50_000, 324_800], [0, 25_000, 299_800]], "columns unchanged; the running balance is the signed account");
    } finally { await b.cleanup(); }
  });

  test("your first example: 0 → +274,800 after the dispatch → +174,800 after a 100,000 payment", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("first");
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 274_800, status: "approved" } });
      assert.equal((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, 274_800);
      await branchPay(b.id, day(3), 100_000);
      allEqual(await branchSurfaces(b.id), BRANCH_KEYS, 174_800, "after the payment");
    } finally { await b.cleanup(); }
  });

  test("5: a cross-currency dispatch counts at its OWN stored rate, in both currencies, on every surface", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("fx");
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "USD", totalValue: 1_000, exchangeRate: 2_500, status: "approved" } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(3), currency: "CDF", totalValue: 500_000, exchangeRate: 2_800, status: "approved" } });
      await branchPay(b.id, day(4), 280_000, { exchangeRate: 2_800, settlementDirection: "both" });
      const s = await branchSurfaces(b.id);
      allEqual(s, BRANCH_KEYS, 1_000 * 2_500 + 500_000 - 280_000, "CDF");
      const expectedUsd = 1_000 + 500_000 / 2_800 - 280_000 / 2_800;
      near(s.canonicalUsd, expectedUsd, "USD canonical"); near(s.statementUsd, expectedUsd, "USD statement"); near(s.popupHistoryUsd, expectedUsd, "USD pop-up history");
      const row = s.ledger.find((r) => r.type === "Goods Dispatched" && r.amount === 2_500_000);
      assert.ok(row, "the $1,000 dispatch is IN the CDF history as +2,500,000 (its own 2,500 — not 2,800, not today's rate)");
      assert.match(row!.description, /\$1,000 @ 2,500/);
    } finally { await b.cleanup(); }
  });

  test("6–9: opening balance (stored −X = owes X) reads +X; before the opening date excluded, ON and AFTER included", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("opening");
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: -10_000_000, amountUsd: 0, effectiveDate: day(10) } });
      assert.equal((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, 10_000_000, "6: stored row untouched; the account shows +10,000,000 owed");
      assert.equal((await getBranchesWithGoodsBalances([b.id]))[0].openingCdf, 10_000_000, "the list's opening figure is in the account convention");
      for (const create of [
        () => prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 900_000, status: "approved" } }),
        () => branchPay(b.id, day(5), 800_000),
        () => prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(5), amountCdf: 700_000 } }),
        () => prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 600_000, amountCdf: 600_000, status: "approved" } }),
      ]) await create();
      assert.equal((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, 10_000_000, "7: all four kinds dated before the opening date — excluded");
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(10), currency: "CDF", totalValue: 2_000_000, status: "approved" } });
      assert.equal((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, 12_000_000, "8: exactly ON the opening date — included");
      await branchPay(b.id, day(11), 500_000);
      allEqual(await branchSurfaces(b.id), BRANCH_KEYS, 11_500_000, "9: after the opening date — included; every surface agrees");
      // The ranged report mode carries a computed balance forward as a synthetic opening — it must not be re-translated.
      const ranged = (await getBranchesWithGoodsBalances([b.id], { from: day(11), to: day(20) }))[0];
      assert.deepEqual([ranged.openingCdf, ranged.balanceCdf], [12_000_000, 11_500_000], "ranged mode: opening carried forward as-is, closing = canonical");
    } finally { await b.cleanup(); }
  });

  test("zero and NEGATIVE: a branch that overpays goes to −, shown as − everywhere; a 'credit' opening (stored +X) reads −X", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("credit"), b2 = await makeBranch("credit-opening");
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 1_000, status: "approved" } });
      await branchPay(b.id, day(3), 1_000);
      allEqual(await branchSurfaces(b.id), BRANCH_KEYS, 0, "settled");
      await branchPay(b.id, day(4), 500);
      allEqual(await branchSurfaces(b.id), BRANCH_KEYS, -500, "overpaid by 500: Faraj owes the branch");
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b2.id, amountCdf: 10_000_000, amountUsd: 0, effectiveDate: day(1) } });
      allEqual(await branchSurfaces(b2.id), BRANCH_KEYS, -10_000_000, "a stored 'we owe branch' opening");
    } finally { await b.cleanup(); await b2.cleanup(); }
  });

  test("a historical stored us_to_branch payment still INCREASES what is owed (until the repair script corrects it) — consistently on every surface", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await makeBranch("reversed");
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 1_000_000, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: day(3), amountCdf: 300_000, amountUsd: 0, flowDirection: "us_to_branch", status: "approved" } });
      allEqual(await branchSurfaces(b.id), BRANCH_KEYS, 1_300_000, "1,000,000 + 300,000 (mechanically wrong direction, honoured as stored)");
      assert.equal(foldBranchGoodsBalance([], [{ amountCdf: 300_000, amountUsd: 0, date: day(3), flowDirection: "us_to_branch" }], null).paidCdf, -300_000, "paidCdf stays 'how much payments reduced the debt'");
    } finally { await b.cleanup(); }
  });
});

describe("SUPPLIER — unchanged: Purchase −, Payment +, Receive Cash −, Goods Settlement +", () => {
  test("0 − 10M + 3M − 2M + 1M = −8,000,000 on the balance, the list and the statement; crossing zero is decided by the sign, never the running balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("A"), b = await makeBranch("A-settle");
    try {
      const bal = async () => (await getSupplierBalanceOnly(s.id)).balanceCdf;
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 10_000_000, currency: "CDF" } });
      assert.equal(await bal(), -10_000_000, "Purchase −");
      await supplierRow(s.id, 3, 3_000_000, "payment");
      assert.equal(await bal(), -7_000_000, "Payment +");
      await supplierRow(s.id, 4, 2_000_000, SUPPLIER_RECEIVE_CASH);
      assert.equal(await bal(), -9_000_000, "Receive Cash −");
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId: b.id, date: day(5), currency: "CDF", totalValue: 1_000_000, amountCdf: 1_000_000, status: "approved" } });
      assert.equal(await bal(), -8_000_000, "Goods Settlement +");
      assert.equal((await getSuppliersWithBalances()).find((x) => x.id === s.id)!.balanceCdf, -8_000_000);
      const stmt = (await getSupplierStatement({ supplierId: s.id, ...ALL, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      assert.deepEqual(stmt.rows.map((r) => r.balance), [-10_000_000, -7_000_000, -9_000_000, -8_000_000]);
      assert.deepEqual((await reconcileSuppliers()).find((r) => r.id === s.id)!.mismatches, []);
    } finally { await s.cleanup(); await b.cleanup(); }
    const opening = { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: D("2026-01-01") };
    const row = (kind: string) => [{ amountCdf: 2_000_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: null, date: day(2), kind }];
    assert.equal(foldOpeningBalance([], row("payment"), [], opening).balanceCdf, 1_000_000, "−1M + Payment 2M = +1M");
    assert.equal(foldOpeningBalance([], row(SUPPLIER_RECEIVE_CASH), [], opening).balanceCdf, -3_000_000, "−1M + Receive Cash 2M = −3M");
    assert.equal(foldOpeningBalance([], [], [], opening).balanceCdf, -1_000_000, "a SUPPLIER opening row is read as stored — storedOpeningBalanceSign is Customer/Branch only");
  });
});

describe("CASH FLOW — independent of every account sign, and unchanged", () => {
  test("Supplier Payment out, Supplier Receive Cash in, Give Cash out, Branch Payment in, Customer Payment in; sales/dispatches/settlements move no cash — one ledger row each", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await makeSupplier("H"), b = await makeBranch("H"), c = await makeCustomer("H");
    try {
      const delta = async (fn: () => Promise<unknown>) => { const x = await cash(); await fn(); const y = await cash(); return y.cdf - x.cdf; };
      const ledgerBefore = (await getCashLedger({})).length;
      assert.equal(await delta(() => supplierRow(s.id, 2, 3_000_000, "payment")), -3_000_000, "Supplier Payment: account +, cash OUT");
      assert.equal(await delta(() => supplierRow(s.id, 3, 2_000_000, SUPPLIER_RECEIVE_CASH)), 2_000_000, "Supplier Receive Cash: account −, cash IN");
      assert.equal(await delta(() => prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(4), amountCdf: 2_000_000 } })), -2_000_000, "Give Cash: account +, cash OUT");
      assert.equal(await delta(() => branchPay(b.id, day(5), 3_000_000)), 3_000_000, "Branch Payment: account −, cash IN");
      assert.equal(await delta(() => prisma.customerPayment.create({ data: { customerId: c.id, date: day(6), amountCdf: 3_000_000, status: "approved" } })), 3_000_000, "Customer Payment: account −, cash IN");
      assert.equal((await getCashLedger({})).length - ledgerBefore, 5, "exactly one cash-flow row per cash transaction");
      assert.equal(await delta(() => prisma.customerSale.create({ data: { customerId: c.id, date: day(7), currency: "CDF", amountCdf: 9_000_000 } })), 0, "a Sale moves no cash");
      assert.equal(await delta(() => prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(7), currency: "CDF", totalValue: 9_000_000, status: "approved" } })), 0, "a Dispatch moves no cash");
      assert.equal((await getCashLedger({})).length - ledgerBefore, 5);
    } finally { await s.cleanup(); await b.cleanup(); await c.cleanup(); }
  });

  test("source: the cash functions never import or call an account-sign helper", () => {
    const metrics = read("lib/metrics.ts");
    for (const fn of ["export async function getAvailableCash", "export async function getCashLedger"]) {
      const body = metrics.slice(metrics.indexOf(fn));
      const end = body.indexOf("\n}\n");
      assert.doesNotMatch(body.slice(0, end), /AccountSign\(|storedOpeningBalanceSign\(/, `${fn} is independent of account signs`);
    }
  });
});

describe("RECONCILIATION — every account in the database, under the new convention", () => {
  test("raw rows = canonical = list = statement = report (= pop-up) for every supplier, branch and customer", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    for (const c of [...(await reconcileSuppliers()), ...(await reconcileBranches()), ...(await reconcileCustomers())]) assert.deepEqual(c.mismatches, [], `${c.kind} ${c.name}`);
  });

  test("pure folds: zero / positive / negative, and the customer fold's own worked example", () => {
    assert.equal(foldCustomerBalance([], []).balanceCdf, 0);
    const sale = { amountCdf: 0, amountUsd: 120, exchangeRate: RATE, date: day(2) };
    const pay = (usd: number) => ({ amountCdf: 0, amountUsd: usd, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: RATE, date: day(3) });
    assert.deepEqual([foldCustomerBalance([sale], []).balanceUsd, foldCustomerBalance([sale], []).balanceCdf], [120, 274_800]);
    assert.equal(foldCustomerBalance([sale], [pay(50)]).balanceUsd, 70);
    assert.equal(foldCustomerBalance([sale], [pay(200)]).balanceUsd, -80, "overpaid: Faraj owes the customer 80");
    assert.deepEqual(applyCurrencySettlementDirection(0, 120, "both", RATE), { cdf: 274_800, usd: 120 }, "the conversion architecture itself is untouched");
    assert.equal(foldBranchGoodsBalance([], [], null).balanceCdf, 0);
  });
});
