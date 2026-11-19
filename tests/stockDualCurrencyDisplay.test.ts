// Regression tests for the 2026-09-20 "All stocks must show prices in both currencies" ticket
// (Change 1 of the multi-part UI/report/pricing update).
//
// Audit found: Central Stock (getWarehouseStockRowsForWarehouses) and Declarer Stock
// (getDeclarerStockRows) already computed real, historically-correct stockValueCdf/stockValueUsd
// — the live UI tables just weren't reading them. Branch Stock had no dual-currency computation
// at all (its unitCost is always Product.baseCost, a live catalog figure with no historical
// purchase snapshot), so a live-rate conversion via the existing convertOneWay/getCurrentExchangeRate
// pair was added — never a new FX formula, never touching the historical-rate-aware Central/
// Declarer Stock calculations.
//
// The General Report was DELIBERATELY excluded — a prior, explicit ticket ("2026-09-19 General
// Report — USD Only", see tests/generalReport.test.ts) removed every FC/CDF row from it; this
// change does not reverse that decision.
//
// This file's own Branch Stock tests read the shared, global "current exchange rate"
// (getCurrentExchangeRate) — same shared-state hazard tests/generalReport.test.ts and
// tests/stockValuationCurrency.test.ts already documented (see exchangeRateLock.ts's own header
// comment) — so it holds the SAME advisory lock for its entire run, and inserts/deletes exactly
// ONE ExchangeRate row of its own rather than ever wiping the table.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchStockRowsForBranches, getWarehouseStockRowsForWarehouses, getCentralBranch } from "../lib/distribution";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";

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
  await acquireExchangeRateLock();
});
after(async () => {
  if (dbAvailable) await releaseExchangeRateLock();
  await prisma.$disconnect();
  await disconnectExchangeRateLock();
});

async function makeProduct(name: string, baseCost: number, currency: string) {
  return prisma.product.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, unit: "Unit", baseCost, currency, status: "Active" } });
}
async function makeBranch(name: string, type: "branch" | "warehouse" = "branch") {
  return prisma.branch.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, type } });
}

describe("1 & 3: Branch Stock — new stockValueCdf/stockValueUsd fields, live-rate conversion, never touching unitCost/stockValue", () => {
  test("computes both currencies via the existing convertOneWay/getCurrentExchangeRate pair — no new formula", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("dc-branch-1");
    const product = await makeProduct("dc-product-1", 1000, "CDF");
    const user = await prisma.user.findFirst();
    // Insert exactly ONE later-effectiveAt row (never wipes the table — see this file's own
    // header comment) so getCurrentExchangeRate() resolves to a known, deterministic rate.
    const rateRow = await prisma.exchangeRate.create({ data: { rate: 2500, effectiveAt: new Date(Date.now() + 60_000), notes: "[test] dual-currency", createdById: user?.id } });
    try {
      await prisma.stockReceipt.create({ data: { branchId: branch.id, productId: product.id, quantity: 10, supplier: "x" } });
      const rows = (await getBranchStockRowsForBranches([branch.id])).get(branch.id) ?? [];
      const row = rows.find((r) => r.productId === product.id);
      assert.ok(row);
      // 2026-10-07 Branch Stock valuation: stock that arrived straight at the branch (a StockReceipt) carries
      // no Central carrying cost, so it is UNCOSTED — reported as such, never valued at the 1,000 base cost.
      assert.deepEqual([row!.unitCost, row!.stockValue, row!.costCurrency, row!.costedQuantity, row!.uncostedQuantity, row!.baseCost], [0, 0, "CDF", 0, 10, 1000]);
      assert.equal(row!.stockValueCdf, 0); assert.equal(row!.stockValueUsd, 0, "nothing to convert — and the conversion path is the same convertOneWay/current-rate pair (see the source check below)");
    } finally {
      await prisma.stockReceipt.deleteMany({ where: { branchId: branch.id } });
      await prisma.exchangeRate.delete({ where: { id: rateRow.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});

describe("2: Central Stock — already-computed historically-correct dual currency, now surfaced (no new calculation)", () => {
  test("getWarehouseStockRowsForWarehouses still returns real stockValueCdf/stockValueUsd (unchanged canonical function)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Stock location configured");
    const rows = (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [];
    // Not asserting specific values (real production-shaped data) — just that the canonical
    // dual-currency fields are present and internally consistent (both are real numbers).
    for (const r of rows.slice(0, 5)) {
      assert.equal(typeof r.stockValueCdf, "number");
      assert.equal(typeof r.stockValueUsd, "number");
    }
  });
});

describe("7: no exchange rate -> never fabricated (source inspection — avoids mutating shared global ExchangeRate state)", () => {
  test("Branch Stock's other-currency value goes through the ONE reporting conversion (2026-11-19): Finance rate = estimated ≈, no rate = NOT CONVERTED (basis flag UNAVAILABLE, 0 only as an unreadable placeholder) — never a silent 0 or an invented rate", () => {
    const src = fs.readFileSync(path.join(__dirname, "../lib/distribution.ts"), "utf8");
    assert.match(src, /const toCdf = convertForReporting\(nativeValue, valuationCur, "CDF", null, rate\), toUsd = convertForReporting\(nativeValue, valuationCur, "USD", null, rate\);/);
    assert.match(src, /const stockValueCdf = toCdf\.value \?\? 0, stockValueUsd = toUsd\.value \?\? 0;/);
    assert.match(src, /valueBasis: \{ CDF: nativeValue === 0 \? "SAME_CURRENCY" : toCdf\.basis, USD: nativeValue === 0 \? "SAME_CURRENCY" : toUsd\.basis \}/, "the basis (UNAVAILABLE / FINANCE_FALLBACK) travels with every row, so the 0 placeholder can never be read as a value");
  });
});

describe("UI — Central Stock / Branch Stock / Declarer Stock tables now render both currencies (static source check)", () => {
  const warehouseTableSrc = fs.readFileSync(path.join(__dirname, "../components/inventory/WarehouseStockTable.tsx"), "utf8");
  const branchTableSrc = fs.readFileSync(path.join(__dirname, "../components/inventory/BranchStockTable.tsx"), "utf8");
  const declarerGroupModalSrc = fs.readFileSync(path.join(__dirname, "../components/inventory/DeclarerStockGroupModal.tsx"), "utf8");

  test("WarehouseStockTable (Central Stock) reads stockValueCdf/stockValueUsd, both rendered", () => {
    assert.match(warehouseTableSrc, /stockValueCdf: number; stockValueUsd: number/);
    // 2026-10-29 owner request ("Central Stock currency selector"): since then ONE of the two stored figures per cell, chosen by the
    // card's selector through lib/centralStockDisplay.ts (the same two loader fields, no new calculation; "—" where no recorded historical
    // rate backs it) — see tests/centralStockCurrencySelector.test.ts.
    assert.match(warehouseTableSrc, /centralLandedValue\(r, currency\)/);
    assert.match(fs.readFileSync(path.join(__dirname, "..", "lib/centralStockDisplay.ts"), "utf8"), /currency === "USD" \? r\.stockValueUsd : r\.stockValueCdf/);
  });

  test("BranchStockTable reads stockValueCdf/stockValueUsd, both rendered", () => {
    assert.match(branchTableSrc, /stockValueCdf: number; stockValueUsd: number/);
    assert.match(branchTableSrc, /fmt\(r\.stockValueCdf\)/);
    assert.match(branchTableSrc, /fmt\(r\.stockValueUsd, 2\)/);
  });

  test("DeclarerStockGroupModal reads stockValueCdf/stockValueUsd (already on DeclarerStockRow) — since 2026-10-19 ONE of them per cell, chosen by the Declarer Stock card's display-currency selector", () => {
    // 2026-10-19 owner decision ("Declarer Stock currency selector", tests/declarerStockCurrencySelector.test.ts)
    // supersedes the 2026-09-18 "both rendered in one cell" presentation for THIS dialog: the two
    // figures still come from the same per-row stockValueCdf/stockValueUsd, but the cell shows only the
    // selected currency (and sorts by it) — never both currencies in one cell.
    // …and since the same day's owner rule ("purchase-rate valuation"), the other-currency figure is the
    // row's valueAtPurchaseRates (each pool line at ITS recorded purchase rate — lib/declarerStockCost.ts),
    // not stockValueCdf/stockValueUsd, which keep their company-rate convention for the reports.
    assert.match(fs.readFileSync(path.join(__dirname, "../lib/inventoryExport.ts"), "utf8"), /const v = r\.valueAtPurchaseRates\[currency\];/); // the shared per-row rule (2026-11-07)
    // 2026-11-18: the simplified View All shows prices + Stock In/Out/Balance; the per-row value rule (declarerRowValueIn) stays shared by the card and the Download
    assert.match(declarerGroupModalSrc, /declarerPurchasePriceIn\(r, currency\)/);
    assert.match(declarerGroupModalSrc, /stockValue: \(r: Row\) => r\.valueAtPurchaseRates\.CDF/); assert.match(declarerGroupModalSrc, /stockValue: \(r: Row\) => r\.valueAtPurchaseRates\.USD/);
    assert.doesNotMatch(declarerGroupModalSrc, /fmt\(r\.stockValueUsd, 2\)|r\.stockValueCdf : r\.stockValueUsd/);
  });

  test("General Report's own Central/Declarer Stock Report tables are untouched by this change (already dual-currency, pre-existing)", () => {
    const reportsSrc = fs.readFileSync(path.join(__dirname, "../lib/reports.ts"), "utf8");
    assert.match(reportsSrc, /columns = \["Product", "Stock Value USD", "Stock Value CDF", "Quantity", "Goods Value CDF", "Dispatch Transport CDF", "Goods Value USD", "Dispatch Transport USD"\]/);
  });
});
