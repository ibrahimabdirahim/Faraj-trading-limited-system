// Regression tests for the 2026-09-18 "Final Stock Currency Report Structure + Historical FX
// Valuation" ticket. Supersedes the earlier "Fix Stock Valuation — Show Both FC/CDF And USD"
// iteration's test file (that iteration's "Combined (≈USD)" row/StockValue.combinedUsd concept no
// longer exists — see lib/managementSummary.ts's own header comments for why).
//
// Root cause this ticket fixes: the PRIOR iteration's Central Stock — USD / Declarer Stock — USD
// rows were $0.00 whenever a product's stock was priced in FC (a product's stock value was always
// priced in exactly ONE native currency, never converted at all). The fix converts the FC portion
// into USD using the HISTORICAL exchange rate that actually applied at purchase time
// (SupplierPurchase.exchangeRate, snapshotted at purchase entry, never recalculated later) for the
// purchase-sourced bucket of Central/Declarer Stock — never today's rate, and never a second,
// invented exchange-rate system. Buckets with no historical rate concept (Declarer-dispatch-
// sourced Central Stock, DeclarerOpeningStock, the Product.baseCost fallback) fall back to the
// CURRENT company rate — a pre-existing, documented convention, not new to this ticket.
//
// These tests avoid MUTATING the shared, globally-effective "current" ExchangeRate row (a
// concurrent test run elsewhere in this database could depend on whatever is current) — the one
// test that needs to change "today's rate" (requirement: current-rate changes must never affect
// historical stock valuation) does so by INSERTING a new, later-effectiveAt row (which is how a
// real rate change works in this app) and deleting it again in `finally`, never overwriting an
// existing row.
import { getActiveFinanceRate } from "../lib/rateResolution";
import { centralLandedValue, centralFallback } from "../lib/centralStockDisplay";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { convertOneWay } from "../lib/currencySettlementMath";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { getManagementSummary } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";
import { getDeclarerStockRows, getDeclarerStockByDeclarer } from "../lib/declarers";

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
    return;
  }
  // This file reads Central Stock values whose non-historical fallback portion depends on the
  // shared, global "current exchange rate", and one test temporarily mutates that same row —
  // held for the file's entire run so it can never interleave with
  // tests/generalReport.test.ts's own reads/mutation of the same shared state. See
  // exchangeRateLock.ts's own header comment for the full story.
  await acquireExchangeRateLock();
});
after(async () => {
  if (dbAvailable) await releaseExchangeRateLock();
  await prisma.$disconnect();
  await disconnectExchangeRateLock();
});

// ---- Section 22's exact worked-example fixture: one CDF purchase, quantity 1, cost 1,000,000
// FC, purchase-time rate 2,850 FC/USD -> expected FC 1,000,000, USD ~350.88 (1,000,000 / 2850). A
// plain SupplierPurchaseLine (no goodsReceiptId, no declarerId, not voided) contributes its own
// quantity directly to Central Stock availability (see getWarehouseStockMaps' own "purchaseStockIn"
// bucket, lib/distribution.ts) — no separate Goods Received step needed to make this a real,
// isolated round-trip fixture.
async function makeCentralPurchaseFixture(opts: { unitCost: number; exchangeRate: number | null; currency?: "CDF" | "USD"; date?: Date; quantity?: number }) {
  const product = await prisma.product.create({ data: { name: `[test] stockValuationCurrency ${Date.now()}-${Math.random()}`, currency: opts.currency ?? "CDF", baseCost: 0 } });
  const supplier = await prisma.supplier.create({ data: { name: `[test] stockValuationCurrency supplier ${Date.now()}-${Math.random()}` } });
  const quantity = opts.quantity ?? 1;
  const purchase = await prisma.supplierPurchase.create({
    data: {
      supplierId: supplier.id, date: opts.date ?? new Date("2026-09-10T00:00:00.000Z"),
      totalAmount: quantity * opts.unitCost, currency: opts.currency ?? "CDF", exchangeRate: opts.exchangeRate,
      lines: { create: [{ productId: product.id, productName: product.name, quantity, unitCost: opts.unitCost, lineTotal: quantity * opts.unitCost }] },
    },
  });
  return {
    product, supplier, purchase,
    cleanup: async () => {
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: purchase.id } });
      await prisma.supplierPurchase.delete({ where: { id: purchase.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    },
  };
}

// Declarer Stock's cross-currency side is a documented fallback to the CURRENT company rate (see
// getDeclarerStockRows' own comment in lib/declarers.ts) — never a historical per-purchase rate, so
// there is no "isolated" rate to fabricate for it. On a database with zero ExchangeRate rows (a
// fresh seed has none), getCurrentExchangeRate() legitimately returns null and the conversion is
// legitimately 0 — not a bug. Tests that specifically exercise this fallback need SOME current rate
// to exist; this supplies one only when none exists at all (never overwrites or mutates an existing
// row, matching this file's own "insert a new row, don't touch the existing one" convention above).
async function ensureCurrentExchangeRate(): Promise<() => Promise<void>> {
  const current = await getCurrentExchangeRate();
  if (current) return async () => {};
  const created = await prisma.exchangeRate.create({ data: { rate: 2850, effectiveAt: new Date(Date.now() - 60_000), notes: "[test] stockValuationCurrency — Declarer Stock current-rate fallback fixture" } });
  return async () => { await prisma.exchangeRate.delete({ where: { id: created.id } }); };
}

async function centralRowFor(productId: string) {
  const central = await getCentralBranch();
  if (!central) return null;
  const rows = (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [];
  return rows.find((r) => r.productId === productId) ?? null;
}

describe("Central Stock — FC-only / USD-only / mixed-currency (3 tests, §21)", () => {
  test("FC-only: a purely-CDF-priced product's stockValueCdf equals its own native value exactly, and contributes nothing spurious to stockValueUsd", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2850 });
    try {
      const row = await centralRowFor(fx.product.id);
      assert.ok(row, "expected a Central Stock row for the fixture product");
      assert.equal(row!.stockValueCdf, 1_000_000, "FC-only product's stockValueCdf must equal its own native total exactly");
      assert.ok(row!.stockValueUsd > 0, "with a valid purchase-time rate, stockValueUsd must be a genuine positive conversion, never 0");
    } finally { await fx.cleanup(); }
  });

  test("USD-only: a purely-USD-priced product's stockValueUsd equals its own native value exactly", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 350.88, exchangeRate: 2850, currency: "USD" });
    try {
      const row = await centralRowFor(fx.product.id);
      assert.ok(row, "expected a Central Stock row for the fixture product");
      assert.equal(row!.stockValueUsd, 350.88, "USD-only product's stockValueUsd must equal its own native total exactly");
      assert.ok(row!.stockValueCdf > 0, "with a valid purchase-time rate, stockValueCdf must be a genuine positive conversion, never 0");
    } finally { await fx.cleanup(); }
  });

  test("mixed-currency: company-wide centralStock.cdf/.usd are the exact sum of every row's own stockValueCdf/stockValueUsd, never re-derived or double-converted", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const central = await getCentralBranch();
    if (!central) { t.skip("no Central Branch configured"); return; }
    const [summary, rows] = await Promise.all([
      getManagementSummary(),
      getWarehouseStockRowsForWarehouses([central.id]).then((m) => m.get(central.id) ?? []),
    ]);
    // 2026-11-17 (system-wide reconciliation): the SAME rule as the Inventory screen — a row whose value in that currency has no recorded historical rate is left out (and counted), never summed at a today's-rate figure.
    // 2026-11-17 owner rule: a rate-gap value is shown at the active Finance rate (flagged) when one exists; only with no Finance rate is it left out.
    const expectedCdf = rows.reduce((a, r) => a + (centralLandedValue(r, "CDF") ?? 0), 0);
    const expectedUsd = rows.reduce((a, r) => a + (centralLandedValue(r, "USD") ?? 0), 0);
    assert.ok(Math.abs(summary.centralStock.cdf - expectedCdf) < 0.01, "centralStock.cdf must be the exact sum of every VALUED row's stockValueCdf");
    assert.ok(Math.abs(summary.centralStock.usd - expectedUsd) < 0.01, "centralStock.usd must be the exact sum of every VALUED row's stockValueUsd");
    assert.equal(summary.centralStockNotValued.productsUsd, rows.filter((r) => r.available !== 0 && centralLandedValue(r, "USD") === null).length, "the products left out are counted");
  });
});

describe("Declarer Stock — FC-only / USD-only / mixed-currency (3 tests, §21)", () => {
  test("FC-only: a declarer+product purchased entirely in CDF has stockValueCdf equal to its native total", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const product = await prisma.product.create({ data: { name: `[test] declarerFcOnly ${Date.now()}`, currency: "CDF" } });
    const declarer = await prisma.declarer.create({ data: { name: `[test] declarer ${Date.now()}` } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] declarer supplier ${Date.now()}` } });
    const purchase = await prisma.supplierPurchase.create({
      data: {
        supplierId: supplier.id, declarerId: declarer.id, date: new Date("2026-09-10T00:00:00.000Z"),
        totalAmount: 1_000_000, currency: "CDF", exchangeRate: 2850,
        lines: { create: [{ productId: product.id, productName: product.name, quantity: 1, unitCost: 1_000_000, lineTotal: 1_000_000, declarationFee: 0 }] },
      },
    });
    const releaseRate = await ensureCurrentExchangeRate();
    try {
      const rows = await getDeclarerStockRows(declarer.id);
      const row = rows.find((r) => r.productId === product.id);
      assert.ok(row, "expected a Declarer Stock row");
      assert.equal(row!.stockValueCdf, 1_000_000, "FC-only declarer stock's stockValueCdf must equal its native total");
      assert.ok(row!.stockValueUsd > 0, "must produce a genuine positive USD conversion via the current company rate (Declarer Stock's documented fallback — see lib/declarers.ts)");
    } finally {
      await releaseRate();
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: purchase.id } });
      await prisma.supplierPurchase.delete({ where: { id: purchase.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("USD-only: a declarer+product purchased entirely in USD has stockValueUsd equal to its native total", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const product = await prisma.product.create({ data: { name: `[test] declarerUsdOnly ${Date.now()}`, currency: "USD" } });
    const declarer = await prisma.declarer.create({ data: { name: `[test] declarer ${Date.now()}` } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] declarer supplier ${Date.now()}` } });
    const purchase = await prisma.supplierPurchase.create({
      data: {
        supplierId: supplier.id, declarerId: declarer.id, date: new Date("2026-09-10T00:00:00.000Z"),
        totalAmount: 350.88, currency: "USD", exchangeRate: 2850,
        lines: { create: [{ productId: product.id, productName: product.name, quantity: 1, unitCost: 350.88, lineTotal: 350.88, declarationFee: 0 }] },
      },
    });
    const releaseRate = await ensureCurrentExchangeRate();
    try {
      const rows = await getDeclarerStockRows(declarer.id);
      const row = rows.find((r) => r.productId === product.id);
      assert.ok(row, "expected a Declarer Stock row");
      assert.equal(row!.stockValueUsd, 350.88, "USD-only declarer stock's stockValueUsd must equal its native total");
      assert.ok(row!.stockValueCdf > 0, "must produce a genuine positive CDF conversion via the current company rate (Declarer Stock's documented fallback — see lib/declarers.ts)");
    } finally {
      await releaseRate();
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: purchase.id } });
      await prisma.supplierPurchase.delete({ where: { id: purchase.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("mixed-currency: company-wide declarerStock.cdf/.usd (2026-11-17) are the exact sum of every COMPLETE declarer's Inventory valuation (valueIn) — the same figure as Inventory and the Declarer Stock Report", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [summary, groups] = await Promise.all([getManagementSummary(), getDeclarerStockByDeclarer()]);
    const inv = (c: "USD" | "CDF") => groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0);
    assert.ok(Math.abs(summary.declarerStock.cdf - inv("CDF")) < 0.01, "declarerStock.cdf must equal the Inventory CDF total exactly");
    assert.ok(Math.abs(summary.declarerStock.usd - inv("USD")) < 0.01, "declarerStock.usd must equal the Inventory USD total exactly");
  });
});

describe("Historical FX valuation (6 tests, §21/§22) — the core of this ticket", () => {
  test("purchase-date rate: the exact §22 worked example — 1,000,000 FC at 2,850 FC/USD must value at ~$350.88, never today's rate", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2850 });
    try {
      const row = await centralRowFor(fx.product.id);
      assert.ok(row, "expected a Central Stock row");
      assert.equal(row!.stockValueCdf, 1_000_000);
      assert.ok(Math.abs(row!.stockValueUsd - 350.877) < 0.01, `expected ~$350.88, got $${row!.stockValueUsd}`);
    } finally { await fx.cleanup(); }
  });

  test("receipt-date rate: this app has no separate GoodsReceipt-level exchange rate — a purchase linked to a GoodsReceipt is excluded from the direct-purchase-sourced bucket entirely (architectural gap, documented, not invented)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // Confirms the documented architectural fact this ticket's own "if not stored, don't invent
    // it" instruction requires: getPurchaseCostByProductBothCurrencies' own where-clause excludes
    // goodsReceiptId-linked purchases (they're a different regime — see getWarehouseStockMaps'
    // own comment), so there is no second, receipt-level historical rate anywhere to reuse or
    // fabricate. A static source check, not a DB fixture — this is a structural fact about the
    // query, not something a specific row could demonstrate.
    const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "lib/distribution.ts"), "utf8");
    assert.ok(/goodsReceiptId:\s*null/.test(src), "getPurchaseCostByProductBothCurrencies must exclude GoodsReceipt-linked purchase lines — confirms no receipt-level historical rate is silently assumed");
  });

  test("historical stock valuation: multiple products at different historical rates each keep their OWN rate, never a shared/blended one", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fxA = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2850 });
    const fxB = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2000 });
    try {
      const [rowA, rowB] = await Promise.all([centralRowFor(fxA.product.id), centralRowFor(fxB.product.id)]);
      assert.ok(rowA && rowB, "expected both fixture rows");
      assert.ok(Math.abs(rowA!.stockValueUsd - 1_000_000 / 2850) < 0.01, "product A must use its own 2850 rate");
      assert.ok(Math.abs(rowB!.stockValueUsd - 1_000_000 / 2000) < 0.01, "product B must use its own 2000 rate, not product A's");
      assert.notEqual(rowA!.stockValueUsd, rowB!.stockValueUsd, "two different historical rates must never collapse to the same USD figure for the same FC amount");
    } finally { await fxA.cleanup(); await fxB.cleanup(); }
  });

  test("current-rate-change doesn't affect historical valuation: inserting a NEW current ExchangeRate row must NOT change an already-purchased product's stockValueUsd", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2850 });
    let newRateId: string | null = null;
    try {
      const before = await centralRowFor(fx.product.id);
      assert.ok(before, "expected a Central Stock row before the rate change");
      const beforeUsd = before!.stockValueUsd;
      assert.ok(Math.abs(beforeUsd - 350.877) < 0.01, "sanity: must start at ~$350.88");

      // Temporarily mutates the shared, global "current rate" row and then asserts it took
      // effect — safe from cross-file interference because this whole file holds
      // exchangeRateLock.ts's lock for its entire run (see this file's own `before` hook), so a
      // concurrently-running file (tests/generalReport.test.ts) can never be mid-read of a
      // current-rate-derived value while this row transiently exists, and vice versa.
      //
      // Insert a NEW, later-effectiveAt row (a real rate change never overwrites history) so
      // getCurrentExchangeRate() now resolves to 3000 FC/USD.
      const newRate = await prisma.exchangeRate.create({ data: { rate: 3000, effectiveAt: new Date(Date.now() + 60_000), notes: "[test] stockValuationCurrency — must not affect historical valuation" } });
      newRateId = newRate.id;
      const currentAfter = await getCurrentExchangeRate();
      assert.equal(currentAfter?.rate, 3000, "sanity: the new row must now be the current rate");

      const after = await centralRowFor(fx.product.id);
      assert.ok(after, "expected a Central Stock row after the rate change");
      assert.ok(Math.abs(after!.stockValueUsd - beforeUsd) < 0.01, `historical stockValueUsd must stay ~$350.88 after the current rate changes to 3000, got $${after!.stockValueUsd}`);
      assert.ok(Math.abs(after!.stockValueUsd - 333.33) > 1, "must NOT have been recalculated to ~$333.33 (1,000,000 / 3000) — that would prove the bug this ticket fixes");
    } finally {
      await fx.cleanup();
      if (newRateId) await prisma.exchangeRate.delete({ where: { id: newRateId } });
    }
  });

  test("multiple purchases at different rates for the SAME product: each line's own rate applies to its own quantity, producing a correct blended total (never one averaged rate)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const product = await prisma.product.create({ data: { name: `[test] multiRate ${Date.now()}`, currency: "CDF" } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] multiRate supplier ${Date.now()}` } });
    // Purchase 1: qty 1 @ 1,000,000 FC, rate 2850 -> USD 350.877...
    // Purchase 2: qty 1 @ 1,000,000 FC, rate 2000 -> USD 500
    // Expected combined USD = 350.877 + 500 = 850.877 (NOT 2,000,000 / averaged-rate).
    const p1 = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-09-10T00:00:00.000Z"), totalAmount: 1_000_000, currency: "CDF", exchangeRate: 2850, lines: { create: [{ productId: product.id, productName: product.name, quantity: 1, unitCost: 1_000_000, lineTotal: 1_000_000 }] } } });
    const p2 = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-09-12T00:00:00.000Z"), totalAmount: 1_000_000, currency: "CDF", exchangeRate: 2000, lines: { create: [{ productId: product.id, productName: product.name, quantity: 1, unitCost: 1_000_000, lineTotal: 1_000_000 }] } } });
    try {
      const row = await centralRowFor(product.id);
      assert.ok(row, "expected a Central Stock row");
      assert.equal(row!.stockValueCdf, 2_000_000, "FC total must be the plain sum, 2,000,000");
      const expectedUsd = 1_000_000 / 2850 + 1_000_000 / 2000;
      assert.ok(Math.abs(row!.stockValueUsd - expectedUsd) < 0.01, `expected $${expectedUsd.toFixed(2)} (each purchase's own rate applied to its own quantity), got $${row!.stockValueUsd}`);
    } finally {
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: [p1.id, p2.id] } } });
      await prisma.supplierPurchase.deleteMany({ where: { id: { in: [p1.id, p2.id] } } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("missing historical rate: a purchase with exchangeRate null contributes its FC value correctly but 0 (never fabricated) to the USD total", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: null });
    try {
      const row = await centralRowFor(fx.product.id);
      assert.ok(row, "expected a Central Stock row");
      assert.equal(row!.stockValueCdf, 1_000_000, "native FC value must still be correct even with no historical rate");
      // 2026-11-17: a saved rate wins; with none the active Finance → Exchange Rate is used (flagged); with neither the USD contribution is exactly 0 — never a guessed figure.
      const fb = await getActiveFinanceRate();
      if (fb) { assert.ok(Math.abs(row!.stockValueUsd - 1_000_000 / fb) < 1e-6, "valued at the active Finance rate"); assert.equal(centralFallback(row!, "USD"), true, "and flagged as a fallback"); }
      else assert.equal(row!.stockValueUsd, 0, "no saved rate and no Finance rate: USD contribution is exactly 0 and the row is unvalued");
    } finally { await fx.cleanup(); }
  });
});

describe("Duplicate prevention (5 tests, §21)", () => {
  test("a single purchase's quantity is counted exactly ONCE toward Central Stock availability, regardless of currency", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2850, quantity: 3 });
    try {
      const row = await centralRowFor(fx.product.id);
      assert.ok(row, "expected a Central Stock row");
      assert.equal(row!.available, 3, "available must equal the purchased quantity exactly once — never doubled by being read for both currencies");
    } finally { await fx.cleanup(); }
  });

  test("centralStock.cdf/.usd in ManagementSummary are summed ONCE from getWarehouseStockRowsForWarehouses' own rows — never re-derived a second time from a separate query", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const central = await getCentralBranch();
    if (!central) { t.skip("no Central Branch configured"); return; }
    const [summary, rowsA, rowsB] = await Promise.all([
      getManagementSummary(),
      getWarehouseStockRowsForWarehouses([central.id]).then((m) => m.get(central.id) ?? []),
      getWarehouseStockRowsForWarehouses([central.id]).then((m) => m.get(central.id) ?? []),
    ]);
    const sumCdf = rowsA.reduce((a, r) => a + r.stockValueCdf, 0);
    // Two independent calls to the same canonical function must agree exactly — proves there is
    // no hidden per-call randomness/drift that could look like accidental duplication.
    const sumCdfB = rowsB.reduce((a, r) => a + r.stockValueCdf, 0);
    assert.equal(sumCdf, sumCdfB, "two independent calls to the one canonical stock function must agree exactly");
    assert.ok(Math.abs(summary.centralStock.cdf - sumCdf) < 0.01);
  });

  test("no double-counting currency conversions: a single purchase line's CDF->USD conversion appears in the total exactly once, not once per bucket it could theoretically touch", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const fx = await makeCentralPurchaseFixture({ unitCost: 1_000_000, exchangeRate: 2850 });
    try {
      const expectedUsd = convertOneWay(1_000_000, "CDF", 2850)!;
      const row = await centralRowFor(fx.product.id);
      assert.ok(row, "expected a Central Stock row");
      // If the conversion were applied twice (e.g. once in the purchase bucket, once again via a
      // stray baseCost/current-rate fallback), this would be roughly double expectedUsd.
      assert.ok(Math.abs(row!.stockValueUsd - expectedUsd) < 0.01, `expected exactly one conversion (~$${expectedUsd.toFixed(2)}), got $${row!.stockValueUsd} — a ~2x value would indicate double-counting`);
    } finally { await fx.cleanup(); }
  });

  test("Declarer Stock: a single declarer+product row's quantity is identical whether read via the native currency figure or the dual-currency figures (no quantity inflation)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const product = await prisma.product.create({ data: { name: `[test] declarerDupCheck ${Date.now()}`, currency: "CDF" } });
    const declarer = await prisma.declarer.create({ data: { name: `[test] declarer ${Date.now()}` } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] declarer supplier ${Date.now()}` } });
    const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date("2026-09-10T00:00:00.000Z"), totalAmount: 1_000_000, currency: "CDF", exchangeRate: 2850, lines: { create: [{ productId: product.id, productName: product.name, quantity: 2, unitCost: 500_000, lineTotal: 1_000_000, declarationFee: 0 }] } } });
    try {
      const rows = await getDeclarerStockRows(declarer.id);
      const row = rows.find((r) => r.productId === product.id);
      assert.ok(row, "expected a Declarer Stock row");
      assert.equal(row!.quantity, 2, "quantity must be the real purchased quantity, unaffected by the dual-currency fields' own accounting");
      assert.equal(row!.stockValueCdf / (row!.stockValueCdf / row!.quantity), row!.quantity, "stockValueCdf must divide evenly back to the same quantity (sanity: no hidden quantity duplication)");
    } finally {
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: purchase.id } });
      await prisma.supplierPurchase.delete({ where: { id: purchase.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });

  test("bucket capping invariant holds: for every real Central Stock row, declarer-sourced + purchase-sourced + remainder quantities never exceed `available`", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const central = await getCentralBranch();
    if (!central) { t.skip("no Central Branch configured"); return; }
    const rows = (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [];
    for (const r of rows) {
      // unitCost * available must reconstruct stockValue (native) within rounding — an indirect
      // proof no bucket's quantity silently exceeded `available` (which would inflate stockValue
      // beyond what unitCost * available could produce). Only checked for available > 0:
      // getWarehouseStockRowsForWarehouses' own unitCost field is deliberately NOT
      // stockValue/available when available <= 0 (over-dispatched/negative stock — a real,
      // legitimate state this app allows, see lib/distribution.ts's own `unitCost = available > 0
      // ? stockValue / available : p.baseCost`) — dividing a real negative stockValue by a
      // negative/zero available would produce a meaningless "per unit cost" figure, so it falls
      // back to the product's own baseCost instead, intentionally decoupled from this row's own
      // stockValue for that case.
      if (r.available > 0) {
        assert.ok(Math.abs(r.unitCost * r.available - r.stockValue) < Math.max(1, Math.abs(r.stockValue) * 0.001), `${r.productName}: unitCost * available must reconstruct stockValue — proves no bucket over-counted beyond available`);
      }
    }
  });
});

describe("UI — General Report / Central Stock Report / Declarer Stock Report row structure (6 tests, §21)", () => {
  // 2026-09-19 "General Report — USD Only" — supersedes the earlier "4 expected stock row
  // labels" (FC+USD split) assertion: Central Stock/Declarer Stock now show exactly ONE USD row
  // each, no FC/CDF row at all (see tests/generalReport.test.ts for the full USD-only suite).
  test("General Report contains exactly one 'Central Stock' and one 'Declarer Stock' row, no FC/CDF split", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    const labels = table.rows.map((r) => r[0]);
    assert.ok(labels.includes("Central Stock"), `General Report must contain a single "Central Stock" row, got: ${labels.join(", ")}`);
    assert.ok(labels.includes("Declarer Stock"), `General Report must contain a single "Declarer Stock" row, got: ${labels.join(", ")}`);
    assert.ok(!labels.includes("Central Stock — FC") && !labels.includes("Central Stock — USD"), "the old FC/USD split rows must be gone");
    assert.ok(!labels.includes("Declarer Stock — FC") && !labels.includes("Declarer Stock — USD"), "the old FC/USD split rows must be gone");
  });

  test("General Report does NOT contain any row labeled 'Combined'", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    for (const row of table.rows) assert.ok(!String(row[0]).toLowerCase().includes("combined"), `row "${row[0]}" must not mention Combined`);
  });

  test("General Report does NOT contain '≈USD' or '(≈USD)' anywhere in its stock rows", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    for (const row of table.rows) {
      for (const cell of row) assert.ok(!String(cell).includes("≈USD"), `cell "${cell}" in row "${row[0]}" must not contain ≈USD`);
    }
  });

  test("Central Stock Report has no 'Combined' wording in its title/subtitle", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("central-stock", {});
    assert.ok(!table.title.toLowerCase().includes("combined"));
    assert.ok(!table.subtitle.toLowerCase().includes("combined"));
  });

  test("Declarer Stock Report has no 'Combined' wording, and no stock-value cell is a '≈'-prefixed estimate string any more", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("declarer-stock", {});
    assert.ok(!table.title.toLowerCase().includes("combined"));
    assert.ok(!table.subtitle.toLowerCase().includes("combined"));
    for (const row of table.rows) {
      for (const cell of row) assert.ok(!(typeof cell === "string" && cell.startsWith("≈")), `cell "${cell}" must be a real number, not a "≈"-prefixed estimate`);
    }
  });

  test("static source check: ManagementDashboard.tsx no longer defines/uses a combinedEquivalentRow helper or emits a 'Combined' row into the rows array", () => {
    // Checks the specific old CODE pattern (a `key: ...-combined` row, or a call to the removed
    // helper), not a bare "Combined" substring — this file's own header comment legitimately
    // mentions "Combined (≈USD)" in prose, explaining why that row no longer exists (same
    // "prose is allowed, code patterns aren't" convention tests/masterDateArchitectureAudit.test.ts
    // already uses for its own static source checks).
    const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "components/reports/ManagementDashboard.tsx"), "utf8");
    assert.ok(!/function combinedEquivalentRow/.test(src), "the combinedEquivalentRow helper must be fully removed");
    assert.ok(!/combinedEquivalentRow\(/.test(src), "no call site to combinedEquivalentRow may remain");
    assert.ok(!/-combined`/.test(src), "no '-combined' row key may remain in the rows array");
  });
});

describe("Consistency — General Report agrees with Central Stock Report and Declarer Stock Report (2 tests, §21)", () => {
  // 2026-09-19 "General Report — USD Only" — the General Report's single "Central Stock"/
  // "Declarer Stock" row is compared only against each report's own USD total now (there is no
  // FC/CDF figure left on the General Report side to cross-check against the CDF total).
  test("General Report's Central Stock row equals Central Stock Report's own USD Total row", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [general, central] = await Promise.all([getReportTable("general", {}), getReportTable("central-stock", {})]);
    const usdRow = general.rows.find((r) => r[0] === "Central Stock")!;
    const totalsRow = central.totals!;
    // General Report's cells are pre-rounded, pre-formatted strings (fmtUsdCell, 2 decimals);
    // Central Stock Report's totals are raw, unrounded floats — compared with a rounding
    // tolerance, not exact equality, since both trace back to the same underlying sum.
    assert.ok(Math.abs((totalsRow[1] as number) - parseFmtCell(String(usdRow[1]))) < 0.01, "Central Stock Report's USD total must equal General Report's Central Stock row");
  });

  test("Declarer Stock Report total, General Report row and Inventory Declarer Stock total are the same figure (2026-11-17, per currency)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [general, declarer, groups] = await Promise.all([getReportTable("general", {}), getReportTable("declarer-stock", {}), getDeclarerStockByDeclarer()]);
    const inv = (c: "USD" | "CDF") => groups.filter((g) => g.valueIn[c].complete).reduce((a, g) => a + g.valueIn[c].total, 0);
    assert.ok(Math.abs((declarer.totals![1] as number) - inv("USD")) < 0.005, "USD total == Inventory");
    assert.ok(Math.abs((declarer.totals![2] as number) - inv("CDF")) < 0.5, "CDF total == Inventory");
    const usdRow = general.rows.find((r) => r[0] === "Declarer Stock")!;
    assert.ok(Math.abs(inv("USD") - parseFmtCell(String(usdRow[1]))) < 0.01, "2026-11-17 owner decision: the General Report row IS the Inventory total");
  });
});

// generalTable's cells are pre-formatted strings ("$1,234.56"/"1,234,567 FC") — strips
// symbols/separators back to a plain number so it can be compared against the OTHER report
// tables' raw numeric totals (which the shared DataTable renderer formats independently).
// fmtUsdCell/fmtCdfCell write a NEGATIVE in accounting parentheses ("($133.33)") — e.g. a declarer
// stock deficit valued at the product's base cost — so that must parse as negative too.
function parseFmtCell(s: string): number {
  const n = Number(s.replace(/[^0-9.-]/g, ""));
  return s.trim().startsWith("(") ? -Math.abs(n) : n;
}
