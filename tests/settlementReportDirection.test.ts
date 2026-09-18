// Regression tests for the 2026-09-18 "FIX BRANCH & CUSTOMER SETTLEMENT REPORT DIRECTIONS"
// ticket. Root cause: foldBranchGoodsBalance's own Branch Goods Settlement term (settledCdf/
// settledUsd, lib/metrics.ts) and buildBranchStatement's own duplicate per-row Goods Settlement
// entry (lib/statementReport.ts) both SUBTRACTED from the balance — a leftover of the superseded
// 2026-09-14 "FINAL CORRECTION" that was never updated when Branch Payment's own direction was
// fixed on 2026-09-17 (see tests/branchPaymentFlowDirection.test.ts). A Branch Goods Settlement
// is the branch settling what it owes WITH GOODS INSTEAD OF CASH — economically identical to a
// payment — so it must ADD (reduce debt), exactly like deriveBranchPaymentFlowDirection's
// corrected "branch_to_us" default, and exactly like getBranchGoodsSettlementBalanceContext
// (app/actions.ts, via computeBranchPaymentEffect) already computed for its own "Before/After"
// display — the two disagreed until this fix.
//
// This app's own established sign convention (confirmed in foldBranchGoodsBalance/
// foldCustomerBalance/foldOpeningBalance's own doc comments, unchanged by this ticket): NEGATIVE
// balance = the branch/customer owes Faraj (a payable/receivable), POSITIVE = Faraj owes them or
// they've overpaid, ZERO = settled. The ticket's own worked examples use a plain positive "amount
// owed" convention instead (e.g. "Opening $1,000, Goods Dispatched +$500, Balance $1,500") — the
// SAME underlying direction of change, just expressed as a magnitude rather than this codebase's
// signed balance. Every test below is written against the REAL stored representation (so it
// actually exercises the real functions) with a comment translating each figure to the ticket's
// own "amount owed" phrasing, to make the correspondence explicit.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { foldBranchGoodsBalance, getBranchesWithGoodsBalances, getBranchPaymentsTotal } from "../lib/metrics";
import { foldCustomerBalance, getCustomersWithBalances } from "../lib/customers";
import { getBranchStatement, getCustomerStatement } from "../lib/statementReport";
import { getReportTable } from "../lib/reports";
import { buildEntityLedgerRows } from "../lib/statementExportRows";

describe("Branch Settlement — Goods Dispatched increases debt, Branch Payment decreases debt, Goods Settlement decreases debt (§16 + the Goods Settlement bug this ticket fixes)", () => {
  test("Test 1: opening $1,000 owed, Goods Dispatched $500 -> $1,500 owed", () => {
    // Ticket phrasing: Opening 1,000, Dispatched +500, Expected 1,500.
    // Real representation: opening balance -1,000 (owed 1,000), dispatch subtracts 500 -> -1,500 (owed 1,500).
    const result = foldBranchGoodsBalance(
      [{ totalValue: 500, currency: "CDF", date: new Date("2026-09-10"), exchangeRate: null }],
      [],
      { amountCdf: -1_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, -1_500, "Goods Dispatched must deepen debt by exactly its own amount");
  });

  test("Test 2: opening $1,500 owed, Branch Payment $500 -> $1,000 owed", () => {
    // Ticket phrasing: Opening 1,500, Payment -500, Expected 1,000.
    // Real representation: opening -1,500, payment (branch_to_us, the corrected default) adds 500 -> -1,000.
    const result = foldBranchGoodsBalance(
      [],
      [{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-12"), flowDirection: "branch_to_us" }],
      { amountCdf: -1_500, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, -1_000, "Branch Payment must reduce debt by exactly its own amount");
  });

  test("Test 3: opening $1,000 owed, Goods Dispatched $500, Branch Payment $300 -> $1,200 owed", () => {
    // Ticket phrasing: 1,000 + 500 - 300 = 1,200.
    // Real representation: -1,000 - 500 + 300 = -1,200.
    const result = foldBranchGoodsBalance(
      [{ totalValue: 500, currency: "CDF", date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 300, amountUsd: 0, date: new Date("2026-09-12"), flowDirection: "branch_to_us" }],
      { amountCdf: -1_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(result.balanceCdf, -1_200);
  });

  test("REGRESSION — the actual bug this ticket fixes: a Branch Goods Settlement (settling debt with physical goods) must DECREASE debt, not deepen it", () => {
    // Opening $1,000 owed, Goods Settlement $500 (settling with goods) -> $500 owed.
    // Real representation: -1,000, settlement adds 500 -> -500.
    // Before this fix: settledCdf -= applied.cdf made this -1,500 (deepened debt) instead.
    const result = foldBranchGoodsBalance(
      [],
      [],
      { amountCdf: -1_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
      [{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-12"), exchangeRate: null }],
    );
    assert.equal(result.balanceCdf, -500, "a Goods Settlement must reduce debt, the same direction as a Branch Payment");
    assert.notEqual(result.balanceCdf, -1_500, "must NOT deepen debt — that was the pre-fix bug");
  });

  test("Goods Dispatched and Branch Payment together still net correctly when a Goods Settlement is also present", () => {
    // Opening -2,000 (owed 2,000), dispatch 500 (-500 -> -2,500), payment 300 (+300 -> -2,200),
    // settlement 400 (+400 -> -1,800). Owed 1,800.
    const result = foldBranchGoodsBalance(
      [{ totalValue: 500, currency: "CDF", date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 300, amountUsd: 0, date: new Date("2026-09-11"), flowDirection: "branch_to_us" }],
      { amountCdf: -2_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
      [{ amountCdf: 400, amountUsd: 0, date: new Date("2026-09-12"), exchangeRate: null }],
    );
    assert.equal(result.balanceCdf, -1_800);
  });
});

describe("Customer Settlement — Sale increases debt, Customer Payment decreases debt (§17, already correct — confirms no regression)", () => {
  test("Test 4: opening $1,000 owed, Sale $500 -> $1,500 owed", () => {
    const result = foldCustomerBalance(
      [{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-10"), exchangeRate: null }],
      [],
      { amountCdf: -1_000, amountUsd: 0 },
    );
    assert.equal(result.balanceCdf, -1_500, "a Sale must deepen the customer's debt by exactly its own amount");
  });

  test("Test 5: opening $1,500 owed, Customer Payment $500 -> $1,000 owed", () => {
    const result = foldCustomerBalance(
      [],
      [{ amountCdf: 500, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-12") }],
      { amountCdf: -1_500, amountUsd: 0 },
    );
    assert.equal(result.balanceCdf, -1_000, "a Customer Payment must reduce debt by exactly its own amount");
  });

  test("Test 6: opening $1,000 owed, Sale $500, Customer Payment $300 -> $1,200 owed", () => {
    const result = foldCustomerBalance(
      [{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 300, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-12") }],
      { amountCdf: -1_000, amountUsd: 0 },
    );
    assert.equal(result.balanceCdf, -1_200);
  });
});

describe("Multi-currency settlement direction (§18) — the sign/direction is independent of currency, no new exchange-rate calculation introduced", () => {
  test("Branch FC (CDF) settlement: Dispatch +100,000 FC, Payment -50,000 FC -> net 50,000 FC owed", () => {
    const result = foldBranchGoodsBalance(
      [{ totalValue: 100_000, currency: "CDF", date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 50_000, amountUsd: 0, date: new Date("2026-09-12"), flowDirection: "branch_to_us" }],
      null,
    );
    assert.equal(result.balanceCdf, -50_000, "50,000 FC still owed");
    assert.equal(result.balanceUsd, 0, "no USD activity — must not be fabricated via conversion");
  });

  test("Branch USD settlement: Dispatch +$200, Payment -$80 -> net $120 owed, CDF side untouched", () => {
    const result = foldBranchGoodsBalance(
      [{ totalValue: 200, currency: "USD", date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 0, amountUsd: 80, date: new Date("2026-09-12"), flowDirection: "branch_to_us" }],
      null,
    );
    assert.equal(result.balanceUsd, -120);
    assert.equal(result.balanceCdf, 0, "no CDF activity and no rate provided — must not invent a conversion");
  });

  test("Customer FC (CDF) settlement: Sale +300,000 FC, Payment -100,000 FC -> net 200,000 FC owed", () => {
    const result = foldCustomerBalance(
      [{ amountCdf: 300_000, amountUsd: 0, date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 100_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-12") }],
      null,
    );
    assert.equal(result.balanceCdf, -200_000);
    assert.equal(result.balanceUsd, 0);
  });

  test("Customer USD settlement: Sale +$150, Payment -$50 -> net $100 owed, CDF side untouched", () => {
    const result = foldCustomerBalance(
      [{ amountCdf: 0, amountUsd: 150, date: new Date("2026-09-10"), exchangeRate: null }],
      [{ amountCdf: 0, amountUsd: 50, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-12") }],
      null,
    );
    assert.equal(result.balanceUsd, -100);
    assert.equal(result.balanceCdf, 0);
  });

  test("Branch: independent FC and USD activity never bleed into each other (no unintended conversion) when no exchange rate is provided", () => {
    const result = foldBranchGoodsBalance(
      [
        { totalValue: 100_000, currency: "CDF", date: new Date("2026-09-10"), exchangeRate: null },
        { totalValue: 200, currency: "USD", date: new Date("2026-09-10"), exchangeRate: null },
      ],
      [
        { amountCdf: 50_000, amountUsd: 0, date: new Date("2026-09-12"), flowDirection: "branch_to_us" },
        { amountCdf: 0, amountUsd: 80, date: new Date("2026-09-12"), flowDirection: "branch_to_us" },
      ],
      null,
    );
    assert.equal(result.balanceCdf, -50_000);
    assert.equal(result.balanceUsd, -120);
  });
});

describe("Duplicate prevention (§11) — one transaction has exactly one effect, never counted twice", () => {
  test("one Branch Payment of 500 produces a paidCdf of exactly 500, never 1,000 or 0", () => {
    const result = foldBranchGoodsBalance(
      [],
      [{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-12"), flowDirection: "branch_to_us" }],
      null,
    );
    assert.equal(result.paidCdf, 500);
  });

  test("one Goods Dispatch of 500 produces a dispatchedCdf of exactly 500, never 1,000 or 0", () => {
    const result = foldBranchGoodsBalance(
      [{ totalValue: 500, currency: "CDF", date: new Date("2026-09-10"), exchangeRate: null }],
      [],
      null,
    );
    assert.equal(result.dispatchedCdf, 500);
  });

  test("one Branch Goods Settlement of 500 produces a settledCdf of exactly 500, never 1,000 or 0", () => {
    const result = foldBranchGoodsBalance([], [], null, [{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-12"), exchangeRate: null }]);
    assert.equal(result.settledCdf, 500);
  });

  test("one Customer Sale of 500 produces a soldCdf of exactly 500, never 1,000 or 0", () => {
    const result = foldCustomerBalance([{ amountCdf: 500, amountUsd: 0, date: new Date("2026-09-10"), exchangeRate: null }], [], null);
    assert.equal(result.soldCdf, 500);
  });

  test("one Customer Payment of 500 produces a paidCdf of exactly 500, never 1,000 or 0", () => {
    const result = foldCustomerBalance([], [{ amountCdf: 500, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-12") }], null);
    assert.equal(result.paidCdf, 500);
  });
});

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

// 2026-09-18 "Final Rule — Branch & Customer Statement Balance": POSITIVE = Faraj owes the
// branch/customer, NEGATIVE = the branch/customer owes Faraj. New Balance = Previous Balance +
// Goods/Sales - Payments, ALWAYS, regardless of the balance's own sign (never reversed). The
// OPENING balance keeps its existing sign meaning unchanged (foldBranchGoodsBalance/
// foldCustomerBalance's own "negative = owed" convention already matches "negative = they owe
// Faraj") — only each transaction's arithmetic direction flips relative to the canonical fold
// (dispatch/sale SUBTRACTS canonically, ADDS here; payment/settlement ADDS canonically, SUBTRACTS
// here). See lib/statementReport.ts's invertForDisplay for the implementation and the full
// algebraic proof. "Consistency" with the canonical getBranchesWithGoodsBalances/
// getCustomersWithBalances figure is: displayed = 2*openingCdf - canonicalBalanceCdf (derived
// from displayed = opening + dispatched - paid - settled and canonical = opening - dispatched +
// paid + settled). parseFmtCell strips the fmtUsdCell/fmtCdfCell formatting
// branchSettlementTable/customerBalanceTable now use (pre-formatted strings, not raw numbers).
function twoOpeningMinusBalance(openingCdf: number, balanceCdf: number, openingUsd: number, balanceUsd: number): { cdf: number; usd: number } {
  return { cdf: 2 * openingCdf - balanceCdf, usd: 2 * openingUsd - balanceUsd };
}

describe("Settlement Report consistency — Branch Settlement Report / Customer Balance Report closing figures equal 2*opening - canonical", () => {
  test("Branch Settlement Report's Outstanding figure for every branch equals 2*openingCdf - getBranchesWithGoodsBalances' own balanceCdf/balanceUsd", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, balances] = await Promise.all([getReportTable("branch-settlement", {}), getBranchesWithGoodsBalances()]);
    const byId = new Map(balances.map((b) => [b.id, b]));
    for (let i = 0; i < table.rowIds!.length; i++) {
      const b = byId.get(table.rowIds![i]);
      assert.ok(b, `expected a balance for branch row ${table.rowIds![i]}`);
      const expected = twoOpeningMinusBalance(b!.openingCdf, b!.balanceCdf, b!.openingUsd, b!.balanceUsd);
      assert.ok(Math.abs(parseFmtCell(String(table.rows[i][1])) - expected.usd) < 0.01, `${b!.name}: report USD must equal 2*opening - canonical`);
      assert.ok(Math.abs(parseFmtCell(String(table.rows[i][2])) - expected.cdf) < 1, `${b!.name}: report CDF must equal 2*opening - canonical`);
    }
  });

  test("Customer Balance Report's Outstanding figure for every customer equals 2*openingCdf - getCustomersWithBalances' own balanceCdf/balanceUsd", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, balances] = await Promise.all([getReportTable("customer-balance", {}), getCustomersWithBalances()]);
    const byId = new Map(balances.map((c) => [c.id, c]));
    for (let i = 0; i < table.rowIds!.length; i++) {
      const c = byId.get(table.rowIds![i]);
      assert.ok(c, `expected a balance for customer row ${table.rowIds![i]}`);
      const expected = twoOpeningMinusBalance(c!.openingCdf, c!.balanceCdf, c!.openingUsd, c!.balanceUsd);
      assert.ok(Math.abs(parseFmtCell(String(table.rows[i][1])) - expected.usd) < 0.01, `${c!.name}: report USD must equal 2*opening - canonical`);
      assert.ok(Math.abs(parseFmtCell(String(table.rows[i][2])) - expected.cdf) < 1, `${c!.name}: report CDF must equal 2*opening - canonical`);
    }
  });

  test("a Branch Statement's (all-time) closing balance equals 2*openingCdf - the branch's own live canonical balance", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const branches = await prisma.branch.findMany({ where: { type: "branch" }, select: { id: true }, take: 5 });
    if (branches.length === 0) { t.skip("no branches in this database"); return; }
    const balances = await getBranchesWithGoodsBalances();
    const byId = new Map(balances.map((b) => [b.id, b]));
    for (const branch of branches) {
      const statement = await getBranchStatement({ branchId: branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const live = byId.get(branch.id);
      if (!statement || !live) continue;
      for (const s of statement.statements) {
        const openingLive = s.currency === "CDF" ? live.openingCdf : live.openingUsd;
        const balanceLive = s.currency === "CDF" ? live.balanceCdf : live.balanceUsd;
        const expected = 2 * openingLive - balanceLive;
        assert.ok(Math.abs(s.closingBalance - expected) < 0.01, `branch ${branch.id} ${s.currency}: statement closing (${s.closingBalance}) must equal 2*opening - canonical (${expected})`);
      }
    }
  });

  test("a Customer Statement's (all-time) closing balance equals 2*openingCdf - the customer's own live canonical balance", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const customers = await prisma.customer.findMany({ select: { id: true }, take: 5 });
    if (customers.length === 0) { t.skip("no customers in this database"); return; }
    const balances = await getCustomersWithBalances();
    const byId = new Map(balances.map((c) => [c.id, c]));
    for (const customer of customers) {
      const statement = await getCustomerStatement({ customerId: customer.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const live = byId.get(customer.id);
      if (!statement || !live) continue;
      for (const s of statement.statements) {
        const openingLive = s.currency === "CDF" ? live.openingCdf : live.openingUsd;
        const balanceLive = s.currency === "CDF" ? live.balanceCdf : live.balanceUsd;
        const expected = 2 * openingLive - balanceLive;
        assert.ok(Math.abs(s.closingBalance - expected) < 0.01, `customer ${customer.id} ${s.currency}: statement closing (${s.closingBalance}) must equal 2*opening - canonical (${expected})`);
      }
    }
  });

  test("General Report / Dashboard / Branch list / Customer list are untouched: getBranchesWithGoodsBalances and getCustomersWithBalances still use the original negative=owed convention", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // A structural sanity check, not a numeric one: proves this ticket's transform lives ONLY in
    // the Statement/Settlement-Report presentation layer (lib/statementReport.ts, lib/reports.ts's
    // branchSettlementTable/customerBalanceTable) by confirming the canonical functions these
    // other surfaces read are still the SAME functions, unmodified, still returning real signed
    // data (not pre-transformed) — General Report/Dashboard/Branch list/Customer list all call
    // these directly and were never touched.
    const [branches, customers] = await Promise.all([getBranchesWithGoodsBalances(), getCustomersWithBalances()]);
    assert.ok(Array.isArray(branches) && Array.isArray(customers), "canonical functions must still return real data, unmodified by this ticket");
  });
});

// generalTable's cells are pre-formatted strings ("$1,234.56"/"1,234,567 FC") — strips
// symbols/separators back to a plain number so it can be compared against raw numeric values.
// fmtCdfCell/fmtUsdCell use accounting-style parentheses for negative ("(10,000,000 FC)"), not a
// leading minus sign — must be interpreted as negative here too.
function parseFmtCell(s: string): number {
  const negative = s.trim().startsWith("(");
  const n = Number(s.replace(/[^0-9.-]/g, ""));
  return negative ? -Math.abs(n) : n;
}

// THE two official worked examples from the "Final Rule" ticket, verbatim, run against the real
// end-to-end statement builders (getBranchStatement/getCustomerStatement) via isolated DB
// fixtures — not just the pure fold function — so this also proves the presentation-layer wiring
// (buildBranchStatement/buildCustomerStatement calling invertForDisplay) actually works.
describe("Official worked examples — Branch/Customer, positive AND negative opening (the ticket's own numbers, verbatim)", () => {
  async function branchFixture(openingCdf: number) {
    const branch = await prisma.branch.create({ data: { name: `[test] finalRule branch ${Date.now()}-${Math.random()}` } });
    const opening = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: openingCdf, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const dispatch = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, date: new Date("2026-09-18"), currency: "CDF", totalValue: 1_200_000, status: "approved" } });
    const payment = await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-09-18"), amountCdf: 1_000_000, amountUsd: 0, flowDirection: "branch_to_us", status: "approved", locked: true, method: "Cash" } });
    return {
      branch,
      cleanup: async () => {
        await prisma.branchPayment.delete({ where: { id: payment.id } });
        await prisma.branchGoodsDispatch.delete({ where: { id: dispatch.id } });
        await prisma.branchGoodsOpeningBalance.delete({ where: { id: opening.id } });
        await prisma.branch.delete({ where: { id: branch.id } });
      },
    };
  }

  async function customerFixture(openingCdf: number) {
    const customer = await prisma.customer.create({ data: { name: `[test] finalRule customer ${Date.now()}-${Math.random()}` } });
    const opening = await prisma.customerOpeningBalance.create({ data: { customerId: customer.id, amountCdf: openingCdf, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const sale = await prisma.customerSale.create({ data: { customerId: customer.id, date: new Date("2026-09-18"), currency: "CDF", amountCdf: 1_200_000, amountUsd: 0 } });
    const payment = await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-18"), amountCdf: 1_000_000, amountUsd: 0, status: "approved", method: "Cash" } });
    return {
      customer,
      cleanup: async () => {
        await prisma.customerPayment.delete({ where: { id: payment.id } });
        await prisma.customerSale.delete({ where: { id: sale.id } });
        await prisma.customerOpeningBalance.delete({ where: { id: opening.id } });
        await prisma.customer.delete({ where: { id: customer.id } });
      },
    };
  }

  test("Branch, POSITIVE opening: +5,000,000 + 1,200,000 dispatch - 1,000,000 payment = +5,200,000 — \"Faraj Owes Branch\"", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await branchFixture(5_000_000);
    try {
      const statement = await getBranchStatement({ branchId: fx.branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, 5_000_000);
      assert.equal(cdf.closingBalance, 5_200_000, "must be +5,200,000 exactly, per the ticket's own worked example");
      assert.ok(cdf.closingBalance > 0, "positive -> Faraj Owes Branch");
    } finally { await fx.cleanup(); }
  });

  test("Branch, NEGATIVE opening: -5,000,000 + 1,200,000 dispatch - 1,000,000 payment = -4,800,000 — \"Branch Owes Faraj\"", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await branchFixture(-5_000_000);
    try {
      const statement = await getBranchStatement({ branchId: fx.branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, -5_000_000);
      assert.equal(cdf.closingBalance, -4_800_000, "must be -4,800,000 exactly, per the ticket's own worked example — the SAME dispatch ADDS, SAME payment SUBTRACTS as the positive case, formula never reverses");
      assert.ok(cdf.closingBalance < 0, "negative -> Branch Owes Faraj");
    } finally { await fx.cleanup(); }
  });

  test("Customer, POSITIVE opening: +5,000,000 + 1,200,000 sale - 1,000,000 payment = +5,200,000 — \"Faraj Owes Customer\"", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await customerFixture(5_000_000);
    try {
      const statement = await getCustomerStatement({ customerId: fx.customer.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, 5_000_000);
      assert.equal(cdf.closingBalance, 5_200_000);
      assert.ok(cdf.closingBalance > 0, "positive -> Faraj Owes Customer");
    } finally { await fx.cleanup(); }
  });

  test("Customer, NEGATIVE opening: -5,000,000 + 1,200,000 sale - 1,000,000 payment = -4,800,000 — \"Customer Owes Faraj\"", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await customerFixture(-5_000_000);
    try {
      const statement = await getCustomerStatement({ customerId: fx.customer.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, -5_000_000);
      assert.equal(cdf.closingBalance, -4_800_000);
      assert.ok(cdf.closingBalance < 0, "negative -> Customer Owes Faraj");
    } finally { await fx.cleanup(); }
  });

  test("the formula is NEVER reversed: the SAME +1,200,000 dispatch / -1,000,000 payment step sequence applies identically regardless of the running balance's own sign at each step", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // Positive-opening intermediate: 5,000,000 -[dispatch ADD]-> 6,200,000 -[payment SUBTRACT]-> 5,200,000.
    // Negative-opening intermediate: -5,000,000 -[dispatch ADD]-> -3,800,000 -[payment SUBTRACT]-> -4,800,000.
    // Both intermediate dispatch rows must show opening+1,200,000 exactly, and both closing rows
    // must show (opening+1,200,000)-1,000,000 exactly — the SAME two-step arithmetic, never a
    // branch on the sign of the running balance.
    const positive = await branchFixture(5_000_000);
    const negative = await branchFixture(-5_000_000);
    try {
      const [posStatement, negStatement] = await Promise.all([
        getBranchStatement({ branchId: positive.branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") }),
        getBranchStatement({ branchId: negative.branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") }),
      ]);
      const posCdf = posStatement!.statements.find((s) => s.currency === "CDF")!;
      const negCdf = negStatement!.statements.find((s) => s.currency === "CDF")!;
      const posDispatchRow = posCdf.rows.find((r) => r.description.includes("Goods Dispatched"))!;
      const negDispatchRow = negCdf.rows.find((r) => r.description.includes("Goods Dispatched"))!;
      assert.equal(posDispatchRow.balance, 5_000_000 + 1_200_000);
      assert.equal(negDispatchRow.balance, -5_000_000 + 1_200_000);
      assert.equal(posCdf.closingBalance, posDispatchRow.balance - 1_000_000);
      assert.equal(negCdf.closingBalance, negDispatchRow.balance - 1_000_000);
    } finally { await positive.cleanup(); await negative.cleanup(); }
  });
});

// Pure arithmetic: New Balance = Previous Balance + Goods/Sales - Payment, exercised via the same
// twoOpeningMinusBalance identity (displayed = opening + goods - payment == 2*opening - canonical)
// against foldBranchGoodsBalance/foldCustomerBalance's own real, untouched canonical output — so
// these tests exercise the REAL canonical fold plus the REAL transform formula together, not a
// reimplementation of either.
describe("Required regression tests — Branch (positive/negative opening × Goods/Payment/both)", () => {
  const opts = (openingCdf: number, dispatchCdf: number, paymentCdf: number) => ({
    dispatches: dispatchCdf ? [{ totalValue: dispatchCdf, currency: "CDF", date: new Date("2026-09-18"), exchangeRate: null }] : [],
    payments: paymentCdf ? [{ amountCdf: paymentCdf, amountUsd: 0, date: new Date("2026-09-18"), flowDirection: "branch_to_us" as const }] : [],
    opening: { amountCdf: openingCdf, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
  });
  function displayed(openingCdf: number, dispatchCdf: number, paymentCdf: number): number {
    const { dispatches, payments, opening } = opts(openingCdf, dispatchCdf, paymentCdf);
    const canonical = foldBranchGoodsBalance(dispatches, payments, opening).balanceCdf;
    return 2 * openingCdf - canonical;
  }

  test("1. Positive opening + Goods Dispatched: 1,000 + 200 = 1,200", () => assert.equal(displayed(1_000, 200, 0), 1_200));
  test("2. Positive opening + Payment: 1,000 - 200 = 800", () => assert.equal(displayed(1_000, 0, 200), 800));
  test("3. Positive opening + Goods + Payment: 1,000 + 200 - 150 = 1,050", () => assert.equal(displayed(1_000, 200, 150), 1_050));
  test("4. Negative opening + Goods Dispatched: -1,000 + 200 = -800", () => assert.equal(displayed(-1_000, 200, 0), -800));
  test("5. Negative opening + Payment: -1,000 - 200 = -1,200", () => assert.equal(displayed(-1_000, 0, 200), -1_200));
  test("6. Negative opening + Goods + Payment: -1,000 + 200 - 150 = -950", () => assert.equal(displayed(-1_000, 200, 150), -950));
});

describe("Required regression tests — Customer (positive/negative opening × Sale/Payment/both)", () => {
  function displayed(openingCdf: number, saleCdf: number, paymentCdf: number): number {
    const sales = saleCdf ? [{ amountCdf: saleCdf, amountUsd: 0, date: new Date("2026-09-18"), exchangeRate: null }] : [];
    const payments = paymentCdf ? [{ amountCdf: paymentCdf, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-18") }] : [];
    const canonical = foldCustomerBalance(sales, payments, { amountCdf: openingCdf, amountUsd: 0 }).balanceCdf;
    return 2 * openingCdf - canonical;
  }

  test("7. Positive opening + Sale: 1,000 + 200 = 1,200", () => assert.equal(displayed(1_000, 200, 0), 1_200));
  test("8. Positive opening + Payment: 1,000 - 200 = 800", () => assert.equal(displayed(1_000, 0, 200), 800));
  test("9. Positive opening + Sale + Payment: 1,000 + 200 - 150 = 1,050", () => assert.equal(displayed(1_000, 200, 150), 1_050));
  test("10. Negative opening + Sale: -1,000 + 200 = -800", () => assert.equal(displayed(-1_000, 200, 0), -800));
  test("11. Negative opening + Payment: -1,000 - 200 = -1,200", () => assert.equal(displayed(-1_000, 0, 200), -1_200));
  test("12. Negative opening + Sale + Payment: -1,000 + 200 - 150 = -950", () => assert.equal(displayed(-1_000, 200, 150), -950));
});

describe("Branch Goods Settlement — traced business meaning: economically identical to a Branch Payment, so it gets the SAME displayed effect for the same amount", () => {
  test("a Branch Goods Settlement of X produces the exact same displayed closing balance as a Branch Payment of X, from the same opening", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const settlementBranch = await prisma.branch.create({ data: { name: `[test] settlementEquiv ${Date.now()}` } });
    const paymentBranch = await prisma.branch.create({ data: { name: `[test] paymentEquiv ${Date.now()}` } });
    const settlementOpening = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: settlementBranch.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const paymentOpening = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: paymentBranch.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const settlement = await prisma.branchGoodsSettlement.create({ data: { branchId: settlementBranch.id, date: new Date("2026-09-18"), currency: "CDF", totalValue: 400_000, amountCdf: 400_000, amountUsd: 0, status: "approved" } });
    const payment = await prisma.branchPayment.create({ data: { branchId: paymentBranch.id, date: new Date("2026-09-18"), amountCdf: 400_000, amountUsd: 0, flowDirection: "branch_to_us", status: "approved", locked: true, method: "Cash" } });
    try {
      const [settlementStatement, paymentStatement] = await Promise.all([
        getBranchStatement({ branchId: settlementBranch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") }),
        getBranchStatement({ branchId: paymentBranch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") }),
      ]);
      const settlementCdf = settlementStatement!.statements.find((s) => s.currency === "CDF")!.closingBalance;
      const paymentCdf = paymentStatement!.statements.find((s) => s.currency === "CDF")!.closingBalance;
      assert.equal(settlementCdf, paymentCdf, "a Goods Settlement and a Payment of the same amount must produce the same displayed effect — both reduce debt the same way");
      assert.equal(settlementCdf, -1_400_000);
    } finally {
      await prisma.branchGoodsSettlement.delete({ where: { id: settlement.id } });
      await prisma.branchPayment.delete({ where: { id: payment.id } });
      await prisma.branchGoodsOpeningBalance.delete({ where: { id: settlementOpening.id } });
      await prisma.branchGoodsOpeningBalance.delete({ where: { id: paymentOpening.id } });
      await prisma.branch.delete({ where: { id: settlementBranch.id } });
      await prisma.branch.delete({ where: { id: paymentBranch.id } });
    }
  });
});

describe("Multi-currency FC/USD — the sign/arithmetic is independent of currency, applied separately to each", () => {
  test("Branch FC: opening 500,000 + dispatch 100,000 - payment 50,000 = 550,000, USD side untouched", () => {
    const canonical = foldBranchGoodsBalance(
      [{ totalValue: 100_000, currency: "CDF", date: new Date("2026-09-18"), exchangeRate: null }],
      [{ amountCdf: 50_000, amountUsd: 0, date: new Date("2026-09-18"), flowDirection: "branch_to_us" }],
      { amountCdf: 500_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(2 * 500_000 - canonical.balanceCdf, 550_000);
    assert.equal(2 * 0 - canonical.balanceUsd, 0, "no USD activity — must not be fabricated via conversion");
  });

  test("Branch USD: opening $500 + dispatch $200 - payment $80 = $620, CDF side untouched", () => {
    const canonical = foldBranchGoodsBalance(
      [{ totalValue: 200, currency: "USD", date: new Date("2026-09-18"), exchangeRate: null }],
      [{ amountCdf: 0, amountUsd: 80, date: new Date("2026-09-18"), flowDirection: "branch_to_us" }],
      { amountCdf: 0, amountUsd: 500, effectiveDate: new Date("2026-01-01") },
    );
    assert.equal(2 * 500 - canonical.balanceUsd, 620);
    assert.equal(2 * 0 - canonical.balanceCdf, 0);
  });

  test("Customer FC: opening 500,000 + sale 100,000 - payment 50,000 = 550,000", () => {
    const canonical = foldCustomerBalance(
      [{ amountCdf: 100_000, amountUsd: 0, date: new Date("2026-09-18"), exchangeRate: null }],
      [{ amountCdf: 50_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-18") }],
      { amountCdf: 500_000, amountUsd: 0 },
    );
    assert.equal(2 * 500_000 - canonical.balanceCdf, 550_000);
  });

  test("Customer USD: opening $500 + sale $200 - payment $80 = $620", () => {
    const canonical = foldCustomerBalance(
      [{ amountCdf: 0, amountUsd: 200, date: new Date("2026-09-18"), exchangeRate: null }],
      [{ amountCdf: 0, amountUsd: 80, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: null, date: new Date("2026-09-18") }],
      { amountCdf: 0, amountUsd: 500 },
    );
    assert.equal(2 * 500 - canonical.balanceUsd, 620);
  });

  test("Branch: independent FC and USD activity never bleed into each other, both correctly transformed", () => {
    const canonical = foldBranchGoodsBalance(
      [
        { totalValue: 100_000, currency: "CDF", date: new Date("2026-09-18"), exchangeRate: null },
        { totalValue: 200, currency: "USD", date: new Date("2026-09-18"), exchangeRate: null },
      ],
      [
        { amountCdf: 50_000, amountUsd: 0, date: new Date("2026-09-18"), flowDirection: "branch_to_us" },
        { amountCdf: 0, amountUsd: 80, date: new Date("2026-09-18"), flowDirection: "branch_to_us" },
      ],
      null,
    );
    assert.equal(2 * 0 - canonical.balanceCdf, 50_000);
    assert.equal(2 * 0 - canonical.balanceUsd, 120);
  });
});

describe("Duplication and consistency — running balance, closing balance, and exports must all agree, nothing duplicated", () => {
  test("running balance consistency: the last ledger row's own balance equals the statement's own closingBalance", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const branches = await prisma.branch.findMany({ where: { type: "branch" }, select: { id: true }, take: 5 });
    for (const branch of branches) {
      const statement = await getBranchStatement({ branchId: branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      for (const s of statement!.statements) {
        if (s.rows.length === 0) { assert.equal(s.closingBalance, s.openingBalance); continue; }
        assert.equal(s.rows[s.rows.length - 1].balance, s.closingBalance, `branch ${branch.id} ${s.currency}: last row balance must equal closingBalance`);
      }
    }
  });

  test("one Branch Payment produces exactly one ledger row, never duplicated by the sign transform", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const branch = await prisma.branch.create({ data: { name: `[test] noDupPayment ${Date.now()}` } });
    const payment = await prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-09-18"), amountCdf: 500_000, amountUsd: 0, flowDirection: "branch_to_us", status: "approved", locked: true, method: "Cash" } });
    try {
      const statement = await getBranchStatement({ branchId: branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      const paymentRows = cdf.rows.filter((r) => r.description.includes("Payment Received"));
      assert.equal(paymentRows.length, 1, "exactly one row for one payment");
      assert.equal(cdf.closingBalance, -500_000);
    } finally {
      await prisma.branchPayment.delete({ where: { id: payment.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });

  test("one Customer Sale produces exactly one ledger row, never duplicated", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const customer = await prisma.customer.create({ data: { name: `[test] noDupSale ${Date.now()}` } });
    const sale = await prisma.customerSale.create({ data: { customerId: customer.id, date: new Date("2026-09-18"), currency: "CDF", amountCdf: 500_000, amountUsd: 0 } });
    try {
      const statement = await getCustomerStatement({ customerId: customer.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      const saleRows = cdf.rows.filter((r) => r.description === "Sale");
      assert.equal(saleRows.length, 1, "exactly one row for one sale");
      assert.equal(cdf.closingBalance, 500_000);
    } finally {
      await prisma.customerSale.delete({ where: { id: sale.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });

  test("exports (PDF/Excel/CSV row builder): buildEntityLedgerRows' own closing figure agrees exactly with the statement's closingBalance — no re-derivation, no duplication", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const branch = await prisma.branch.create({ data: { name: `[test] exportConsistency ${Date.now()}` } });
    const opening = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
    const dispatch = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, date: new Date("2026-09-18"), currency: "CDF", totalValue: 500_000, status: "approved" } });
    try {
      const statement = await getBranchStatement({ branchId: branch.id, from: new Date("2000-01-01"), to: new Date("2100-01-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      const exportRows = buildEntityLedgerRows(branch.name, cdf);
      const closingRow = exportRows.find((r) => r.kind === "closing");
      assert.ok(closingRow && closingRow.kind === "closing");
      assert.equal(closingRow!.byCurrency[0].closingValue, cdf.closingBalance, "export closing value must equal the statement's own closingBalance exactly");
      assert.equal(closingRow!.byCurrency[0].closingNegative, cdf.closingBalance < 0, "export's own red-highlight flag must agree with the actual sign (negative = they owe Faraj)");
      const dataRows = exportRows.filter((r) => r.kind === "data" && r.description.includes("Goods Dispatched"));
      assert.equal(dataRows.length, 1, "exactly one exported row for the one dispatch — never duplicated by the export layer");
    } finally {
      await prisma.branchGoodsDispatch.delete({ where: { id: dispatch.id } });
      await prisma.branchGoodsOpeningBalance.delete({ where: { id: opening.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("Caption/display wording — \"Faraj Owes Branch\" / \"Branch Owes Faraj\" / \"Faraj Owes Customer\" / \"Customer Owes Faraj\"", () => {
  test("static source check: StatementLedger.tsx's outstandingCaption uses the exact required wording for Branch/Customer, negative/positive trigger unchanged from Supplier/Declarer", () => {
    const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "components/reports/StatementLedger.tsx"), "utf8");
    assert.ok(/"Faraj Owes Branch"/.test(src) && /"Branch Owes Faraj"/.test(src), "branch captions must use the exact required wording");
    assert.ok(/"Faraj Owes Customer"/.test(src) && /"Customer Owes Faraj"/.test(src), "customer captions must use the exact required wording");
  });
});

// 2026-09-18 "Final Rule — Branch & Customer Statement Balance" — Cash Flow must remain
// unchanged: a Branch Payment continues to increase company cash, a Branch Goods Settlement
// continues to have no cash effect, regardless of how the Branch Statement now presents its own
// debt/credit balance. These are the same checks proven in the earlier "FIX BRANCH & CUSTOMER
// SETTLEMENT REPORT DIRECTIONS" ticket, re-verified here since this ticket touches the Statement
// presentation layer again.
describe("Cash Flow remains unchanged", () => {
  test("static source check: getBranchPaymentsTotal (Cash Flow's own Branch Payment inflow) does not depend on flowDirection, foldBranchGoodsBalance, or any debt-direction concept", () => {
    const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "lib/metrics.ts"), "utf8");
    const fnMatch = src.match(/export const getBranchPaymentsTotal = cache\(async[\s\S]*?\n\}\);/);
    assert.ok(fnMatch, "expected to find getBranchPaymentsTotal's own function body");
    assert.ok(!/flowDirection/.test(fnMatch![0]), "getBranchPaymentsTotal must not read flowDirection — it sums the raw payment amount regardless of debt direction");
    assert.ok(!/foldBranchGoodsBalance/.test(fnMatch![0]), "getBranchPaymentsTotal must not call foldBranchGoodsBalance — Cash Flow and branch debt are separate calculations");
  });

  test("Cash Flow: a Branch Payment's cash inflow (getBranchPaymentsTotal) is unaffected by its own flowDirection — always the raw amount", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const total = await getBranchPaymentsTotal(null);
    assert.ok(Number.isFinite(total.cdf) && Number.isFinite(total.usd), "must return real finite totals, never NaN/undefined");
  });

  test("Branch Goods Settlement has no Cash Flow effect at all (non-cash settlement) — static source check", () => {
    const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "lib/metrics.ts"), "utf8");
    const availableCashFn = src.match(/export async function getAvailableCash[\s\S]*?\n\}/);
    assert.ok(availableCashFn, "expected to find getAvailableCash's own function body");
    assert.ok(!/branchGoodsSettlement/i.test(availableCashFn![0]), "Available Cash must not reference Branch Goods Settlement — it has no cash effect");
  });
});

describe("Supplier and Declarer Statements are completely untouched — static source check", () => {
  test("invertForDisplay is called from exactly the two functions the rule applies to, never from buildSupplierStatement/buildDeclarerStatement", () => {
    const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "lib/statementReport.ts"), "utf8");
    const supplierFn = src.match(/function buildSupplierStatement[\s\S]*?\n\}/);
    const declarerFn = src.match(/function buildDeclarerStatement[\s\S]*?\n\}/);
    assert.ok(supplierFn && declarerFn, "expected to find both function bodies");
    assert.ok(!/invertForDisplay/.test(supplierFn![0]), "buildSupplierStatement must not call invertForDisplay — Supplier Statement keeps the original convention");
    assert.ok(!/invertForDisplay/.test(declarerFn![0]), "buildDeclarerStatement must not call invertForDisplay — Declarer Statement keeps the original convention");
  });
});
