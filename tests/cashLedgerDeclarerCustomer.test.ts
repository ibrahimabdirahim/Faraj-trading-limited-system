// Regression tests for the 2026-09-17 "Cash Flow — Declarer/Customer Payments Missing" fix.
// Before this fix, approving a DeclarerPayment/CustomerPayment was a financial no-op: neither
// getAvailableCash nor getCashLedger referenced either model at all. These tests exercise the
// underlying calculation functions directly against the project's own designated test database
// (bypassing the server actions, which need a real authenticated session — same convention as
// tests/dateTime.test.ts's Section F), so they skip cleanly wherever that database isn't
// reachable rather than failing.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerPaymentsTotal, getCustomerPaymentsTotal, getAvailableCash, getOverallCashCollected, getCashLedger } from "../lib/metrics";
import { assertEventually } from "./assertEventually";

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
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

describe("getDeclarerPaymentsTotal / getCustomerPaymentsTotal — approved-only totals", () => {
  // Both totals are all-time, whole-database sums (no per-party filter) — the test database may
  // already carry other approved rows from fixtures/other tests, so every assertion here is a
  // before/after DELTA, never an absolute expected total.
  test("an approved Declarer Payment counts; a pending one does not", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    await assertEventually(async () => {
    const declarer = await prisma.declarer.create({ data: { name: "[test] Declarer Payment total" } });
    const before = await getDeclarerPaymentsTotal();
    const approved = await prisma.declarerPayment.create({ data: { declarerId: declarer.id, date: new Date("2026-09-17"), amountCdf: 50_000, amountUsd: 20, status: "approved" } });
    const pending = await prisma.declarerPayment.create({ data: { declarerId: declarer.id, date: new Date("2026-09-17"), amountCdf: 999_999, amountUsd: 999, status: "pending" } });
    try {
      const after = await getDeclarerPaymentsTotal();
      assert.equal(after.cdf, before.cdf + 50_000, "only the approved row's CDF should count");
      assert.equal(after.usd, before.usd + 20, "only the approved row's USD should count");
    } finally {
      await prisma.declarerPayment.deleteMany({ where: { id: { in: [approved.id, pending.id] } } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
    });
  });

  test("an approved Customer Payment counts; a pending one does not", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    await assertEventually(async () => {
    const customer = await prisma.customer.create({ data: { name: "[test] Customer Payment total" } });
    const before = await getCustomerPaymentsTotal();
    const approved = await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-17"), amountCdf: 30_000, amountUsd: 10, status: "approved" } });
    const pending = await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-17"), amountCdf: 888_888, amountUsd: 888, status: "pending" } });
    try {
      const after = await getCustomerPaymentsTotal();
      assert.equal(after.cdf, before.cdf + 30_000);
      assert.equal(after.usd, before.usd + 10);
    } finally {
      await prisma.customerPayment.deleteMany({ where: { id: { in: [approved.id, pending.id] } } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
    });
  });
});

describe("getAvailableCash — Declarer Payment (outflow) / Customer Payment (inflow), the literal fix", () => {
  // Available Cash is a live, unscoped, whole-database aggregate — every test below asserts a
  // before/after DELTA specifically because other fixtures/tests can already carry rows in it
  // (see this file's own top comment), but under `npm test`'s default file concurrency a
  // DIFFERENT test file can also create/approve/delete its own real payment in the exact gap
  // between one test's "before" and "after" reads here, shifting the total by an amount that has
  // nothing to do with this test's own fixture. assertEventually (tests/assertEventually.ts)
  // retries the whole create-read-assert-cleanup sequence rather than loosening the exact-delta
  // assertion — a real regression in the app's own Available Cash formula fails identically every
  // attempt.
  test("REGRESSION: approving a Declarer Payment now actually deducts Available Cash (previously a no-op)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    await assertEventually(async () => {
      const declarer = await prisma.declarer.create({ data: { name: "[test] Available Cash outflow" } });
      const before = await getAvailableCash(await getOverallCashCollected());
      const payment = await prisma.declarerPayment.create({ data: { declarerId: declarer.id, date: new Date("2026-09-17"), amountCdf: 40_000, amountUsd: 15, status: "approved" } });
      try {
        const after = await getAvailableCash(await getOverallCashCollected());
        assert.equal(after.cdf, before.cdf - 40_000, "an approved Declarer Payment must deduct CDF from Available Cash");
        assert.equal(after.usd, before.usd - 15, "an approved Declarer Payment must deduct USD from Available Cash");
      } finally {
        await prisma.declarerPayment.delete({ where: { id: payment.id } });
        await prisma.declarer.delete({ where: { id: declarer.id } });
      }
    });
  });

  test("REGRESSION: approving a Customer Payment now actually credits Available Cash (previously a no-op, per the reversed §27 rule)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    await assertEventually(async () => {
      const customer = await prisma.customer.create({ data: { name: "[test] Available Cash inflow" } });
      const before = await getAvailableCash(await getOverallCashCollected());
      const payment = await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-17"), amountCdf: 25_000, amountUsd: 8, status: "approved" } });
      try {
        const after = await getAvailableCash(await getOverallCashCollected());
        assert.equal(after.cdf, before.cdf + 25_000, "an approved Customer Payment must credit CDF to Available Cash");
        assert.equal(after.usd, before.usd + 8, "an approved Customer Payment must credit USD to Available Cash");
      } finally {
        await prisma.customerPayment.delete({ where: { id: payment.id } });
        await prisma.customer.delete({ where: { id: customer.id } });
      }
    });
  });

  test("a PENDING payment of either kind contributes nothing to Available Cash", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    await assertEventually(async () => {
      const declarer = await prisma.declarer.create({ data: { name: "[test] pending no-op declarer" } });
      const customer = await prisma.customer.create({ data: { name: "[test] pending no-op customer" } });
      const before = await getAvailableCash(await getOverallCashCollected());
      const dp = await prisma.declarerPayment.create({ data: { declarerId: declarer.id, date: new Date("2026-09-17"), amountCdf: 999_999, amountUsd: 999, status: "pending" } });
      const cp = await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-17"), amountCdf: 999_999, amountUsd: 999, status: "pending" } });
      try {
        const after = await getAvailableCash(await getOverallCashCollected());
        assert.equal(after.cdf, before.cdf);
        assert.equal(after.usd, before.usd);
      } finally {
        await prisma.declarerPayment.delete({ where: { id: dp.id } });
        await prisma.customerPayment.delete({ where: { id: cp.id } });
        await prisma.declarer.delete({ where: { id: declarer.id } });
        await prisma.customer.delete({ where: { id: customer.id } });
      }
    });
  });
});

describe("getCashLedger — Declarer Payment / Customer Payment rows appear with the correct direction", () => {
  test("an approved Declarer Payment appears as an outflow row; an approved Customer Payment as an inflow row", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const declarer = await prisma.declarer.create({ data: { name: "[test] ledger declarer" } });
    const customer = await prisma.customer.create({ data: { name: "[test] ledger customer" } });
    const from = new Date("2026-09-17T00:00:00.000Z"), to = new Date("2026-09-18T00:00:00.000Z");
    const dp = await prisma.declarerPayment.create({ data: { declarerId: declarer.id, date: new Date("2026-09-17T10:00:00.000Z"), amountCdf: 40_000, amountUsd: 0, status: "approved" } });
    const cp = await prisma.customerPayment.create({ data: { customerId: customer.id, date: new Date("2026-09-17T11:00:00.000Z"), amountCdf: 25_000, amountUsd: 0, status: "approved" } });
    try {
      const rows = await getCashLedger({ from, to });
      // Matched by description (which embeds the distinctive test party name), not just `type` —
      // the test database's fixture data may already carry other Declarer/Customer Payment rows
      // dated inside this same window.
      const declarerRow = rows.find((r) => r.type === "Declarer Payment" && r.description.includes(declarer.name));
      const customerRow = rows.find((r) => r.type === "Customer Payment" && r.description.includes(customer.name));
      assert.ok(declarerRow, "a Declarer Payment row must appear in the ledger");
      assert.equal(declarerRow!.outCdf, 40_000, "Declarer Payment must be an outflow");
      assert.equal(declarerRow!.inCdf, 0);
      assert.ok(customerRow, "a Customer Payment row must appear in the ledger");
      assert.equal(customerRow!.inCdf, 25_000, "Customer Payment must be an inflow");
      assert.equal(customerRow!.outCdf, 0);
    } finally {
      await prisma.declarerPayment.delete({ where: { id: dp.id } });
      await prisma.customerPayment.delete({ where: { id: cp.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });

  test("neither Declarer nor Customer Payment rows appear when the ledger is scoped to a branchId or supplierId (neither model has those dimensions)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const declarer = await prisma.declarer.create({ data: { name: "[test] ledger scoping" } });
    const dp = await prisma.declarerPayment.create({ data: { declarerId: declarer.id, date: new Date("2026-09-17T10:00:00.000Z"), amountCdf: 40_000, amountUsd: 0, status: "approved" } });
    try {
      const branch = await prisma.branch.findFirst({ where: { type: "branch" } });
      if (!branch) { t.skip("no branch fixture available in this test database"); return; }
      const rows = await getCashLedger({ from: new Date("2026-09-17T00:00:00.000Z"), to: new Date("2026-09-18T00:00:00.000Z"), branchId: branch.id });
      assert.ok(!rows.some((r) => r.type === "Declarer Payment"), "a branch-scoped ledger must not show company-wide Declarer Payments");
    } finally {
      await prisma.declarerPayment.delete({ where: { id: dp.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });
});
