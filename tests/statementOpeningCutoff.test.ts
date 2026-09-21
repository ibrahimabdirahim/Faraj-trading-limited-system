// Regression tests for the production "Liboi store" mismatch (2026-09-21). An opening balance with
// effective date E already incorporates everything before E, so the canonical balance ignores any
// transaction dated before E. The live statement builders applied no such cut-off: Liboi's
// statement showed a $1,000 @ 2,290 Supplier Payment dated 2026-08-21 although the opening balance
// was effective 2026-09-10, so the statement closed +1,000 USD / +2,290,000 CDF above the balance.
//
// Fix: ONE eligibility rule (lib/openingEligibility.ts) used by every balance fold AND every
// statement builder. Signs, conversions, ordering and descriptions are untouched; no data changes.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { eligibleSinceOpening } from "../lib/openingEligibility";
import { getSupplierBalanceOnly, getBranchGoodsBalanceOnly, foldOpeningBalance, foldBranchGoodsBalance } from "../lib/metrics";
import { getCustomerBalanceOnly } from "../lib/customers";
import { getDeclarerBalanceOnly } from "../lib/declarers";
import { getSupplierStatement, getBranchStatement, getCustomerStatement, getDeclarerStatement } from "../lib/statementReport";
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
const ALL = { from: D("2000-01-01"), to: D("2100-01-01") };
const E = D("2026-09-10"); // Liboi's own opening effective date
const RATE = 2290;

type Closing = { cdf: number; usd: number; refs: string[] };
const closing = (statements: { currency: string; closingBalance: number; rows: { reference: string }[] }[]): Closing => ({
  cdf: statements.find((s) => s.currency === "CDF")?.closingBalance ?? 0,
  usd: statements.find((s) => s.currency === "USD")?.closingBalance ?? 0,
  refs: statements.flatMap((s) => s.rows.map((r) => r.reference)),
});

async function makeSupplier(withOpening: boolean) {
  const s = await prisma.supplier.create({ data: { name: `[test] cutoff-supplier ${uniq()}` } });
  if (withOpening) await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -53_620_350, amountUsd: -23_415, effectiveDate: E, notes: "BBF" } });
  return s.id;
}
async function cleanupSupplier(id: string) {
  await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: id } });
  await prisma.supplierPayment.deleteMany({ where: { supplierId: id } });
  await prisma.supplierPurchase.deleteMany({ where: { supplierId: id } });
  await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: id } });
  await prisma.supplier.delete({ where: { id } });
}
const pay = (supplierId: string, date: string, amountUsd: number, referenceNumber: string, kind = "payment") =>
  prisma.supplierPayment.create({ data: { supplierId, kind, date: D(date), amountUsd, amountCdf: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: RATE, referenceNumber, status: "approved", locked: true } });

describe("the canonical eligibility rule (lib/openingEligibility.ts)", () => {
  test("before E is out; ON E and after E are in; no opening balance = everything is in", () => {
    const rows = [{ date: D("2026-08-21") }, { date: E }, { date: D("2026-09-11") }];
    assert.deepEqual(eligibleSinceOpening(rows, { effectiveDate: E }), rows.slice(1));
    assert.deepEqual(eligibleSinceOpening(rows, null), rows);
    assert.deepEqual(eligibleSinceOpening(rows, undefined), rows);
  });

  test("it is the ONE copy: folds, relevantSince/relevantSinceCustomer and all four statement builders use it", () => {
    for (const f of ["lib/metrics.ts", "lib/customers.ts", "lib/declarers.ts", "lib/statementBuilders.ts"]) {
      assert.match(read(f), /eligibleSinceOpening\(/, `${f} uses the helper`);
      assert.doesNotMatch(read(f), /\.date >= opening\.effectiveDate/, `${f} no longer hand-writes the cut-off`);
    }
    const builders = read("lib/statementBuilders.ts");
    for (const fn of ["buildSupplierStatement", "buildDeclarerStatement", "buildCustomerStatement", "buildBranchStatement"]) {
      const body = builders.slice(builders.indexOf(`function ${fn}(`));
      assert.match(body.slice(0, 1500), /eligibleSinceOpening\(/, `${fn} filters its ledger before doing anything else`);
    }
  });

  test("10: the canonical balance itself did not change — same results, with and without an opening balance", () => {
    const opening = { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: E };
    const payments = ["2026-08-21", "2026-09-10", "2026-09-11"].map((d) => ({ amountCdf: 100_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: null, date: D(d), kind: "payment" }));
    assert.equal(foldOpeningBalance([], payments, [], opening).balanceCdf, -800_000, "the pre-opening payment is ignored, the two eligible ones count");
    assert.equal(foldOpeningBalance([], payments, [], null).balanceCdf, 300_000, "no opening balance: all three count");
    const dispatches = ["2026-08-21", "2026-09-10"].map((d) => ({ totalValue: 100_000, currency: "CDF", date: D(d), exchangeRate: null }));
    // Branch: positive = owes Faraj (2026-09-21). The stored opening −1,000,000 ("owes") reads as +1,000,000.
    assert.equal(foldBranchGoodsBalance(dispatches, [], opening).balanceCdf, 1_100_000);
    assert.equal(foldBranchGoodsBalance(dispatches, [], null).balanceCdf, 200_000);
  });
});

describe("Supplier — the Liboi case", () => {
  test("1: opening effective 2026-09-10, $1,000 @ 2,290 payment dated 2026-08-21 — excluded by the balance AND by the live statement; no +1,000 / +2,290,000 gap", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const id = await makeSupplier(true);
    try {
      await pay(id, "2026-08-21", 1000, "Hussein bills");
      const bal = await getSupplierBalanceOnly(id);
      assert.deepEqual([bal.balanceCdf, bal.balanceUsd], [-53_620_350, -23_415], "canonical balance = the opening figure; the payment is already inside it");
      const c = closing((await getSupplierStatement({ supplierId: id, ...ALL }))!.statements);
      assert.deepEqual([c.cdf, c.usd], [bal.balanceCdf, bal.balanceUsd], "statement closing = canonical balance");
      assert.ok(!c.refs.includes("Hussein bills"), "the pre-opening payment is not a statement row");
      // A statement window that itself starts before E must behave the same.
      const early = closing((await getSupplierStatement({ supplierId: id, from: D("2026-08-01"), to: D("2026-10-01") }))!.statements);
      assert.deepEqual([early.cdf, early.usd], [bal.balanceCdf, bal.balanceUsd]);
    } finally { await cleanupSupplier(id); }
  });

  test("2 + 3 + 5 + 6 + 7 + 8: rows ON and AFTER the effective date stay in, with their own signs and their OWN stored rates", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const id = await makeSupplier(true), branch = await prisma.branch.create({ data: { name: `[test] cutoff-gs-branch ${uniq()}`, type: "branch" } });
    try {
      await pay(id, "2026-08-21", 1000, "PRE-OPENING"); // ignored
      await pay(id, "2026-09-10", 1000, "ON-E"); // Payment = + : +1,000 / +2,290,000
      await prisma.supplierPurchase.create({ data: { supplierId: id, date: D("2026-09-12"), totalAmount: 2_000, currency: "USD", exchangeRate: 2_500, invoiceNumber: "INV-AFTER" } }); // − : −2,000 / −5,000,000
      await pay(id, "2026-09-13", 500, "RC-AFTER", "receive_cash"); // Receive Cash = − : −500 / −1,145,000
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: id, branchId: branch.id, date: D("2026-09-14"), currency: "USD", totalValue: 300, amountUsd: 300, exchangeRate: 2_800, status: "approved" } }); // + : +300 / +840,000
      const expectedUsd = -23_415 + 1_000 - 2_000 - 500 + 300;
      const expectedCdf = -53_620_350 + 1_000 * 2_290 - 2_000 * 2_500 - 500 * 2_290 + 300 * 2_800;
      const bal = await getSupplierBalanceOnly(id);
      assert.deepEqual([bal.balanceCdf, bal.balanceUsd], [expectedCdf, expectedUsd]);
      const c = closing((await getSupplierStatement({ supplierId: id, ...ALL }))!.statements);
      assert.deepEqual([c.cdf, c.usd], [expectedCdf, expectedUsd], "statement = balance");
      for (const ref of ["ON-E", "INV-AFTER", "RC-AFTER"]) assert.ok(c.refs.includes(ref), `${ref} is on the statement`);
      assert.ok(!c.refs.includes("PRE-OPENING"));
      const usd = (await getSupplierStatement({ supplierId: id, ...ALL, currency: "USD" }))!.statements.find((s) => s.currency === "USD")!;
      const rc = usd.rows.find((r) => r.reference === "RC-AFTER")!;
      assert.ok(rc.debit === 500 && rc.credit === 0 && /^Receive Cash/.test(rc.description), "Receive Cash: still under Debit, still NEGATIVE, still worded as Receive Cash");
      assert.deepEqual(usd.rows.map((r) => r.reference).filter((r, i, a) => a.indexOf(r) === i).slice(0, 3), ["ON-E", "INV-AFTER", "RC-AFTER"], "chronological order preserved");
    } finally {
      await cleanupSupplier(id);
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("4: a supplier with NO opening balance is unchanged — every row counts, on the balance and on the statement", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const id = await makeSupplier(false);
    try {
      await pay(id, "2026-08-21", 1000, "EARLY");
      await prisma.supplierPurchase.create({ data: { supplierId: id, date: D("2026-09-12"), totalAmount: 5_000_000, currency: "CDF" } });
      const bal = await getSupplierBalanceOnly(id);
      assert.deepEqual([bal.balanceCdf, bal.balanceUsd], [2_290_000 - 5_000_000, 1_000]);
      const c = closing((await getSupplierStatement({ supplierId: id, ...ALL }))!.statements);
      assert.deepEqual([c.cdf, c.usd], [bal.balanceCdf, bal.balanceUsd]);
      assert.ok(c.refs.includes("EARLY"));
    } finally { await cleanupSupplier(id); }
  });
});

describe("9: the same cut-off in the other three statement builders", () => {
  test("Branch: a pre-opening dispatch, payment, Give Cash and goods settlement are all excluded; statement = balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await prisma.branch.create({ data: { name: `[test] cutoff-branch ${uniq()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: -10_000_000, amountUsd: 0, effectiveDate: E } });
      const pre = D("2026-08-21");
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: pre, currency: "CDF", totalValue: 900_000, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: pre, amountCdf: 800_000, status: "approved" } });
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: pre, amountCdf: 700_000 } });
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: pre, currency: "CDF", totalValue: 600_000, amountCdf: 600_000, status: "approved" } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: E, currency: "CDF", totalValue: 2_000_000, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-11"), amountCdf: 500_000, status: "approved" } });
      const bal = await getBranchGoodsBalanceOnly(b.id);
      assert.equal(bal.balanceCdf, 10_000_000 + 2_000_000 - 500_000, "stored opening −10M (owes) = +10M; dispatch +; payment −");
      const stmt = (await getBranchStatement({ branchId: b.id, ...ALL }))!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(stmt.closingBalance, bal.balanceCdf);
      assert.equal(stmt.rows.length, 2, "only the ON-date dispatch and the later payment");
    } finally {
      for (const m of ["branchGoodsSettlement", "branchCashGiven", "branchPayment", "branchGoodsDispatch", "branchGoodsOpeningBalance"] as const) await (prisma[m] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany({ where: { branchId: b.id } });
      await prisma.branch.delete({ where: { id: b.id } });
    }
  });

  test("Customer: a pre-opening sale and payment are excluded — from the statement's opening figure too", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await prisma.customer.create({ data: { name: `[test] cutoff-customer ${uniq()}` } });
    try {
      await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: -4_000_000, amountUsd: 0, effectiveDate: E } });
      await prisma.customerSale.create({ data: { customerId: c.id, date: D("2026-08-21"), currency: "CDF", amountCdf: 900_000 } });
      await prisma.customerPayment.create({ data: { customerId: c.id, date: D("2026-08-22"), amountCdf: 300_000, status: "approved" } });
      await prisma.customerSale.create({ data: { customerId: c.id, date: E, currency: "CDF", amountCdf: 1_000_000 } });
      await prisma.customerPayment.create({ data: { customerId: c.id, date: D("2026-09-11"), amountCdf: 250_000, status: "approved" } });
      const bal = (await getCustomerBalanceOnly(c.id))!;
      assert.equal(bal.balanceCdf, 4_000_000 + 1_000_000 - 250_000, "stored opening −4M (owes) = +4M; sale +; payment −");
      const all = (await getCustomerStatement({ customerId: c.id, ...ALL }))!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(all.closingBalance, bal.balanceCdf);
      assert.equal(all.rows.length, 2);
      // A window opening AFTER the old rows: they used to leak into the opening figure.
      const later = (await getCustomerStatement({ customerId: c.id, from: D("2026-09-11"), to: D("2026-10-01") }))!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(later.openingBalance, 5_000_000, "opening = +4,000,000 + the ON-date sale; the August rows are not in it");
      assert.equal(later.closingBalance, bal.balanceCdf);
    } finally {
      await prisma.customerPayment.deleteMany({ where: { customerId: c.id } });
      await prisma.customerSale.deleteMany({ where: { customerId: c.id } });
      await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } });
      await prisma.customer.delete({ where: { id: c.id } });
    }
  });

  test("Declarer: a pre-opening payment is excluded; statement = balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const d = await prisma.declarer.create({ data: { name: `[test] cutoff-declarer ${uniq()}` } });
    try {
      await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: 3_000_000, amountUsd: 0, effectiveDate: E } });
      await prisma.declarerPayment.create({ data: { declarerId: d.id, date: D("2026-08-21"), amountCdf: 400_000, amountUsd: 0, status: "approved" } });
      await prisma.declarerPayment.create({ data: { declarerId: d.id, date: D("2026-09-11"), amountCdf: 150_000, amountUsd: 0, status: "approved" } });
      const bal = await getDeclarerBalanceOnly(d.id);
      const stmt = (await getDeclarerStatement({ declarerId: d.id, ...ALL }))!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(stmt.closingBalance, bal!.balanceCdf, "statement = canonical declarer balance");
      assert.equal(stmt.rows.length, 1, "only the eligible payment is a row");
    } finally {
      await prisma.declarerPayment.deleteMany({ where: { declarerId: d.id } });
      await prisma.declarerOpeningBalance.deleteMany({ where: { declarerId: d.id } });
      await prisma.declarer.delete({ where: { id: d.id } });
    }
  });
});

describe("the reconciliation script agrees", () => {
  test("with a Liboi-shaped supplier in the database, every supplier, branch and customer reconciles", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const id = await makeSupplier(true);
    try {
      await pay(id, "2026-08-21", 1000, "Hussein bills");
      await prisma.supplierPurchase.create({ data: { supplierId: id, date: D("2026-09-15"), totalAmount: 1_500, currency: "USD", exchangeRate: 2_300 } });
      for (const c of [...(await reconcileSuppliers()), ...(await reconcileBranches()), ...(await reconcileCustomers())]) assert.deepEqual(c.mismatches, [], `${c.kind} ${c.name}`);
    } finally { await cleanupSupplier(id); }
  });
});
