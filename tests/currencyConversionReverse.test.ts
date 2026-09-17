// Regression tests for the 2026-09-17 "Currency Exchange — both sides" fix: USD -> CDF is now
// supported alongside the original CDF -> USD, without changing how any existing CDF_TO_USD row
// behaves. See lib/metrics.ts's validateConversionAmounts/getCurrencyConversionCashImpact.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { validateConversionAmounts, getCurrencyConversionCashImpact, DEFAULT_CONVERSION_TYPE } from "../lib/metrics";
import { prisma } from "../lib/db";

describe("validateConversionAmounts — both directions", () => {
  test("CDF_TO_USD: expected = amount / rate (unchanged from before this ticket)", () => {
    assert.equal(validateConversionAmounts("CDF_TO_USD", 2_700_000, 2700, 1000), null, "2,700,000 CDF at 2700 CDF/USD should validate to ~1000 USD");
    assert.notEqual(validateConversionAmounts("CDF_TO_USD", 2_700_000, 2700, 10), null, "10 USD is wildly inconsistent with 2,700,000 CDF at that rate");
  });

  test("USD_TO_CDF: expected = amount * rate (the new reverse direction)", () => {
    assert.equal(validateConversionAmounts("USD_TO_CDF", 1000, 2700, 2_700_000), null, "1000 USD at 2700 CDF/USD should validate to ~2,700,000 CDF");
    assert.notEqual(validateConversionAmounts("USD_TO_CDF", 1000, 2700, 10), null, "10 CDF is wildly inconsistent with 1000 USD at that rate");
  });

  test("rejects non-positive or non-finite amounts for either direction", () => {
    assert.notEqual(validateConversionAmounts("CDF_TO_USD", 0, 2700, 100), null);
    assert.notEqual(validateConversionAmounts("USD_TO_CDF", -5, 2700, 100), null);
    assert.notEqual(validateConversionAmounts("USD_TO_CDF", 1000, 0, 100), null);
  });

  test("DEFAULT_CONVERSION_TYPE is CDF_TO_USD — every existing caller that omits `type` keeps behaving byte-identically", () => {
    assert.equal(DEFAULT_CONVERSION_TYPE, "CDF_TO_USD");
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

describe("getCurrencyConversionCashImpact — both directions, byte-identical regression for the existing one", () => {
  // Scoped to a single day, but the test database may already carry other approved conversions
  // on that same date from other fixtures/tests — every assertion is a before/after DELTA over
  // that exact window, never an absolute expected total.
  const from = new Date("2026-09-17"), to = new Date("2026-09-18");

  test("a CDF_TO_USD row produces the exact same {cdf, usd} the old, single-direction formula gave", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const before = await getCurrencyConversionCashImpact(from, to);
    const row = await prisma.currencyConversion.create({
      data: { date: new Date("2026-09-17"), type: "CDF_TO_USD", amount: 2_700_000, exchangeRate: 2700, convertedAmount: 1000, notes: "[test] byte-identical regression", createdById: null, status: "approved", locked: true, approvedAt: new Date() },
    });
    try {
      const after = await getCurrencyConversionCashImpact(from, to);
      // The old formula (pre-2026-09-17): { cdf: -(amount), usd: convertedAmount } — exactly this.
      assert.equal(after.cdf, before.cdf - 2_700_000, "CDF_TO_USD must still deduct the CDF amount, unchanged");
      assert.equal(after.usd, before.usd + 1000, "CDF_TO_USD must still credit the USD amount, unchanged");
    } finally {
      await prisma.currencyConversion.delete({ where: { id: row.id } });
    }
  });

  test("a USD_TO_CDF row applies the mirror-image effect, never conflated with a CDF_TO_USD row", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const before = await getCurrencyConversionCashImpact(from, to);
    const row = await prisma.currencyConversion.create({
      data: { date: new Date("2026-09-17"), type: "USD_TO_CDF", amount: 1000, exchangeRate: 2700, convertedAmount: 2_700_000, notes: "[test] reverse direction", createdById: null, status: "approved", locked: true, approvedAt: new Date() },
    });
    try {
      const after = await getCurrencyConversionCashImpact(from, to);
      assert.equal(after.usd, before.usd - 1000, "USD_TO_CDF must deduct the USD amount (the source currency)");
      assert.equal(after.cdf, before.cdf + 2_700_000, "USD_TO_CDF must credit the CDF amount (the destination currency)");
    } finally {
      await prisma.currencyConversion.delete({ where: { id: row.id } });
    }
  });

  test("a CDF_TO_USD row and a USD_TO_CDF row on the same date sum independently, never conflated", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const before = await getCurrencyConversionCashImpact(from, to);
    const rowA = await prisma.currencyConversion.create({
      data: { date: new Date("2026-09-17"), type: "CDF_TO_USD", amount: 2_700_000, exchangeRate: 2700, convertedAmount: 1000, notes: "[test] mixed A", createdById: null, status: "approved", locked: true, approvedAt: new Date() },
    });
    const rowB = await prisma.currencyConversion.create({
      data: { date: new Date("2026-09-17"), type: "USD_TO_CDF", amount: 500, exchangeRate: 2700, convertedAmount: 1_350_000, notes: "[test] mixed B", createdById: null, status: "approved", locked: true, approvedAt: new Date() },
    });
    try {
      const after = await getCurrencyConversionCashImpact(from, to);
      // A: cdf -2,700,000, usd +1,000. B: usd -500, cdf +1,350,000. Net delta: cdf -1,350,000, usd +500.
      assert.equal(after.cdf, before.cdf - 2_700_000 + 1_350_000);
      assert.equal(after.usd, before.usd + 1000 - 500);
    } finally {
      await prisma.currencyConversion.deleteMany({ where: { id: { in: [rowA.id, rowB.id] } } });
    }
  });
});
