// Regression tests for the 2026-09-21 "fix Branch & Customer outstanding balance direction" ticket.
//
//   new outstanding = previous outstanding + goods/sales − payments      (Branches and Customers)
//
// OUTSTANDING is the amount still owed. Both ledgers are stored SIGNED with NEGATIVE = owes (see
// foldBranchGoodsBalance / foldCustomerBalance), so `owed(x) = -x` is the business figure. Tracing
// all four transaction types showed three already obeyed the rule; the one that did not was the
// Branch Payment, which (since 2026-09-20) subtracted from the signed balance and so INCREASED the
// debt. These tests pin all four directions in outstanding terms, against the real database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { foldBranchGoodsBalance, getBranchGoodsBalanceOnly, foldOpeningBalance } from "../lib/metrics";
import { foldCustomerBalance, getCustomerBalanceOnly } from "../lib/customers";
import { computeBranchPaymentEffect, computeCustomerSaleEffect, computeCustomerPaymentEffect, deriveBranchPaymentFlowDirection, applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { getBranchStatement, getCustomerStatement } from "../lib/statementReport";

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

// 2026-09-21: the Branch/Customer account IS the amount owed (positive = owes Faraj —
// lib/accountSigns.ts), so this is the identity; kept so each assertion still reads "owed(...)".
const owed = (balance: number) => balance;
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const day = (n: number) => new Date(Date.UTC(2026, 8, n)); // September 2026
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const RATE = 2290;

describe("BRANCH — outstanding = previous + goods dispatched − payments (real database)", () => {
  test("§18: 10,000,000 +2,000,000 = 12,000,000; −3,000,000 = 9,000,000; +1,000,000 = 10,000,000 — and the statement closes on the same figure", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await prisma.branch.create({ data: { name: `[test] dir-branch ${uniq()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -10_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
      const outstanding = async () => owed((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf);
      assert.equal(await outstanding(), 10_000_000);

      const dispatch = (n: number, totalValue: number) => prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, date: day(n), currency: "CDF", totalValue, status: "approved" } });
      // Exactly what createBranchPayment persists: approved + the derived constant direction.
      const pay = (n: number, amountCdf: number) => prisma.branchPayment.create({ data: { branchId: branch.id, date: day(n), amountCdf, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });

      await dispatch(2, 2_000_000);
      assert.equal(await outstanding(), 12_000_000, "1: a Goods Dispatch increases outstanding");

      // 9: the payment form's preview, computed BEFORE saving, must equal the server balance after.
      const before = await getBranchGoodsBalanceOnly(branch.id);
      const preview = computeBranchPaymentEffect(before.balanceCdf, before.balanceUsd, 3_000_000, 0, null);
      await pay(3, 3_000_000);
      assert.equal(await outstanding(), 9_000_000, "2: a Branch Payment decreases outstanding");
      assert.equal((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf, preview.afterCdf, "9: saved server result = form preview");

      await dispatch(4, 1_000_000);
      assert.equal(await outstanding(), 10_000_000, "5: the whole sequence reconciles");

      await dispatch(5, 500_000); await dispatch(6, 500_000);
      assert.equal(await outstanding(), 11_000_000, "3: multiple dispatches accumulate");
      await pay(7, 250_000); await pay(8, 750_000);
      assert.equal(await outstanding(), 10_000_000, "4: multiple payments reduce");

      // 8: statement running balance reconciles with the canonical balance.
      const statement = await getBranchStatement({ branchId: branch.id, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" });
      const cdf = statement?.statements.find((st) => st.currency === "CDF");
      assert.ok(cdf, "CDF statement present");
      assert.equal(Math.abs(cdf!.closingBalance), 10_000_000, "8: the statement closes on the same outstanding figure");
    } finally {
      await prisma.branchPayment.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("6/7: both currencies — a USD dispatch raises USD owed and (through its own stored rate) CDF owed; a payment lowers both", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await prisma.branch.create({ data: { name: `[test] dir-branch-usd ${uniq()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -27_574_635, amountUsd: -12_041.33, effectiveDate: OPENING_DATE } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, date: day(2), currency: "USD", totalValue: 1_200, exchangeRate: RATE, status: "approved" } });
      let b = await getBranchGoodsBalanceOnly(branch.id);
      assert.ok(Math.abs(owed(b.balanceUsd) - 13_241.33) < 1e-6, "12,041.33 + 1,200 = 13,241.33 USD outstanding");
      assert.equal(owed(b.balanceCdf), 27_574_635 + 1_200 * RATE, "27,574,635 + 2,748,000 = 30,322,635 CDF outstanding");

      const applied = applyCurrencySettlementDirection(0, 1_000, "both", RATE);
      await prisma.branchPayment.create({ data: { branchId: branch.id, date: day(3), amountCdf: 0, amountUsd: 1_000, settlementDirection: "both", exchangeRate: RATE, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      b = await getBranchGoodsBalanceOnly(branch.id);
      assert.ok(Math.abs(owed(b.balanceUsd) - 12_241.33) < 1e-6, "13,241.33 − 1,000 = 12,241.33 USD outstanding");
      assert.equal(owed(b.balanceCdf), 30_322_635 - applied.cdf);
    } finally {
      await prisma.branchPayment.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("§20: 0 + 1,000 = 1,000; 1,000 − 1,000 = 0; 1,000 − 1,500 follows the existing policy (a 500 credit, never clamped)", () => {
    const d = (v: number) => ({ totalValue: v, currency: "CDF", date: day(2) });
    const p = (v: number) => ({ amountCdf: v, amountUsd: 0, date: day(3), flowDirection: deriveBranchPaymentFlowDirection() });
    assert.equal(owed(foldBranchGoodsBalance([d(1_000)], [], null).balanceCdf), 1_000);
    assert.equal(owed(foldBranchGoodsBalance([d(1_000)], [p(1_000)], null).balanceCdf), 0);
    assert.equal(foldBranchGoodsBalance([d(1_000)], [p(1_500)], null).balanceCdf, -500, "a 500 credit = −500: Faraj owes the branch");
  });
});

describe("CUSTOMER — outstanding = previous + sales − payments (real database)", () => {
  test("§19: 20,000,000 +5,000,000 = 25,000,000; −7,000,000 = 18,000,000; +2,000,000 = 20,000,000 — previews and statement agree", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const customer = await prisma.customer.create({ data: { name: `[test] dir-customer ${uniq()}` } });
    try {
      await prisma.customerOpeningBalance.create({ data: { customerId: customer.id, amountCdf: -20_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
      const balance = async () => (await getCustomerBalanceOnly(customer.id))!;
      const outstanding = async () => owed((await balance()).balanceCdf);
      assert.equal(await outstanding(), 20_000_000);
      const sale = (n: number, amountCdf: number) => prisma.customerSale.create({ data: { customerId: customer.id, date: day(n), currency: "CDF", amountCdf } });
      const pay = (n: number, amountCdf: number) => prisma.customerPayment.create({ data: { customerId: customer.id, date: day(n), amountCdf, status: "approved" } });

      // 18: the forms preview through the same helpers the server uses (Sale +, Payment −).
      let before = await balance();
      const salePreview = computeCustomerSaleEffect(before.balanceCdf, before.balanceUsd, applyCurrencySettlementDirection(5_000_000, 0, "both", null)).afterCdf;
      await sale(2, 5_000_000);
      assert.equal(await outstanding(), 25_000_000, "10: a Sale increases outstanding");
      assert.equal((await balance()).balanceCdf, salePreview, "18: saved result = sale form preview");

      before = await balance();
      const payPreview = computeCustomerPaymentEffect(before.balanceCdf, before.balanceUsd, applyCurrencySettlementDirection(7_000_000, 0, "none", null)).afterCdf;
      await pay(3, 7_000_000);
      assert.equal(await outstanding(), 18_000_000, "11: a Customer Payment decreases outstanding");
      assert.equal((await balance()).balanceCdf, payPreview, "18: saved result = payment form preview");

      await sale(4, 2_000_000);
      assert.equal(await outstanding(), 20_000_000, "14: the sequence reconciles");
      await sale(5, 1_000_000); await sale(6, 1_000_000);
      assert.equal(await outstanding(), 22_000_000, "12: multiple sales accumulate");
      await pay(7, 500_000); await pay(8, 1_500_000);
      assert.equal(await outstanding(), 20_000_000, "13: multiple payments reduce");

      const statement = await getCustomerStatement({ customerId: customer.id, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" });
      const cdf = statement?.statements.find((st) => st.currency === "CDF");
      assert.ok(cdf, "CDF statement present");
      assert.equal(cdf!.closingBalance, 20_000_000, "17: the statement closes on the same SIGNED outstanding figure (+ = owes Faraj)");
    } finally {
      await prisma.customerPayment.deleteMany({ where: { customerId: customer.id } });
      await prisma.customerSale.deleteMany({ where: { customerId: customer.id } });
      await prisma.customerOpeningBalance.deleteMany({ where: { customerId: customer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });

  test("the reported case, 15/16 both currencies: 19,968,800 FC + 10,000 = 19,978,800; then −1,000,000 = 18,978,800; USD follows the sale's own rate", () => {
    const opening = { amountCdf: -19_968_800, amountUsd: -8_720 };
    const afterSale = foldCustomerBalance([{ amountCdf: 10_000, amountUsd: 0, exchangeRate: RATE, date: day(2) }], [], opening);
    assert.equal(owed(afterSale.balanceCdf), 19_978_800);
    assert.ok(Math.abs(owed(afterSale.balanceUsd) - (8_720 + 10_000 / RATE)) < 1e-6, "the sale also raises USD outstanding, at its own stored rate");
    const afterPay = foldCustomerBalance([{ amountCdf: 10_000, amountUsd: 0, exchangeRate: RATE, date: day(2) }], [{ amountCdf: 1_000_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: day(3) }], opening);
    assert.equal(owed(afterPay.balanceCdf), 18_978_800);
  });

  test("§20: 0 + 1,000 = 1,000; 1,000 − 1,000 = 0; 1,000 − 1,500 = a 500 credit (existing policy)", () => {
    const s = (v: number) => ({ amountCdf: v, amountUsd: 0, date: day(2) });
    const p = (v: number) => ({ amountCdf: v, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: day(3) });
    assert.equal(owed(foldCustomerBalance([s(1_000)], []).balanceCdf), 1_000);
    assert.equal(owed(foldCustomerBalance([s(1_000)], [p(1_000)]).balanceCdf), 0);
    assert.equal(foldCustomerBalance([s(1_000)], [p(1_500)]).balanceCdf, -500, "a 500 credit = −500: Faraj owes the customer");
  });
});

describe("the form previews use the same direction as the server folds", () => {
  test("dispatch and sale previews ADD to the balance (debt grows, positive = owes Faraj); both payment previews SUBTRACT — all through the canonical effect helpers", () => {
    assert.match(read("components/branches/accounts/RecordBranchDispatchForm.tsx"), /computeBranchDispatchEffect\(balance\.balanceCdf, balance\.balanceUsd, dispatchApplied\)/);
    assert.match(read("components/customers/RecordSaleForm.tsx"), /computeCustomerSaleEffect\(beforeCdf, beforeUsd, applied\)/);
    assert.match(read("components/customers/ReceiveCustomerPaymentForm.tsx"), /computeCustomerPaymentEffect\(selectedCustomer\.balanceCdf, selectedCustomer\.balanceUsd, applied\)/);
    assert.match(read("components/branches/accounts/RecordBranchPaymentForm.tsx"), /computeBranchPaymentEffect\(/);
    assert.equal(computeBranchPaymentEffect(12_000_000, 0, 3_000_000, 0, null).afterCdf, 9_000_000);
  });

  test("every path that creates a Branch Payment takes its direction from the one canonical function", () => {
    const actions = read("app/actions.ts");
    assert.equal(actions.split("const flowDirection = deriveBranchPaymentFlowDirection();").length - 1, 1, "createBranchPayment only — since 2026-11-30 an edit keeps the saved row's own direction");
    assert.match(read("lib/branchDailyLink.ts"), /const flowDirection = deriveBranchPaymentFlowDirection\(\);/);
    assert.doesNotMatch(actions, /flowDirection: "us_to_branch"/);
  });
});

describe("19–24: other domains are untouched", () => {
  test("Supplier: a purchase still increases what Faraj owes and a payment still reduces it (negative = Faraj owes)", () => {
    const purchase = [{ totalAmount: 1_000_000, currency: "CDF", date: day(2), exchangeRate: null }];
    const afterPurchase = foldOpeningBalance(purchase, [], [], null);
    assert.equal(afterPurchase.balanceCdf, -1_000_000);
    const afterPayment = foldOpeningBalance(purchase, [{ amountCdf: 400_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: day(3), kind: "payment" }], [], null);
    assert.equal(afterPayment.balanceCdf, -600_000);
  });

  test("the only calculation file this ticket changed is lib/currencySettlementMath.ts's Branch Payment constant", () => {
    const math = read("lib/currencySettlementMath.ts");
    assert.match(math, /export function deriveBranchPaymentFlowDirection\(\): BranchPaymentFlowDirection \{\n  return "branch_to_us";\n\}/);
    // Supplier/Declarer/Customer/Transport/stock code never reads the Branch Payment direction.
    for (const f of ["lib/declarers.ts", "lib/customers.ts", "lib/transport.ts", "lib/stockCosting.ts", "lib/lineTransport.ts"]) {
      assert.doesNotMatch(read(f), /deriveBranchPaymentFlowDirection|flowDirection/, f);
    }
  });

  test("cash flow still counts every Branch Payment as an inflow and never reads its direction", () => {
    const metrics = read("lib/metrics.ts");
    const fn = metrics.slice(metrics.indexOf("export async function getBranchPaymentsTotal("));
    assert.doesNotMatch(fn.slice(0, fn.indexOf("\n}\n")), /flowDirection/);
  });
});
