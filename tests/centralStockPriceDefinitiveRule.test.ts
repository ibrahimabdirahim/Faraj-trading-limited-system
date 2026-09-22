// CENTRAL STOCK PRICE — DEFINITIVE BUSINESS RULE (2026-09-22)
//
//   Central Stock Price = (Available Stock Value + New Stock Value) / (Available Quantity + New Quantity)
//   availableStockValue = availableQuantity × availableUnitPrice;  newStockValue = newQuantity × newUnitPrice
//
// ONE canonical calculation (lib/centralStockPrice.ts), ONE engine feeding it values and quantities
// (lib/stockCosting.ts), ONE reader every consumer goes through (getWarehouseStockRowsForWarehouses).
// It is never a Product Base Cost, a Declarer Unit Cost, an average landed purchase cost, a last
// purchase price, a stored price, or a plain average of unit prices.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { calculateCentralStockPrice } from "../lib/centralStockPrice";
import { computeMovingAverageCosts, traceMovingAverageCost, type StockCostEvent } from "../lib/stockCosting";
import { getCentralBranch, getCentralStockCostEvents, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { getReportTable } from "../lib/reports";
import { getManagementSummary } from "../lib/managementSummary";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const DAY = 86_400_000;
let seq = 0;
const inflow = (productId: string, day: number, quantity: number, price: number, usdRate = 2_000): StockCostEvent => ({ productId, at: day * DAY, order: ++seq, quantity, cost: { native: price, cdf: price, usd: price / usdRate } });
const outflow = (productId: string, day: number, quantity: number): StockCostEvent => ({ productId, at: day * DAY, order: ++seq, quantity: -quantity });
const priceOf = (events: StockCostEvent[], id = "A") => computeMovingAverageCosts(events).get(id)!;

describe("the formula — values and quantities in, one price out", () => {
  test("the required example: available 100 @ 20,000 (2,000,000) + new 50 @ 30,000 (1,500,000) → 3,500,000 / 150 = 23,333.333…", () => {
    const availableQuantity = 100, availableUnitPrice = 20_000, newQuantity = 50, newUnitPrice = 30_000;
    const availableStockValue = availableQuantity * availableUnitPrice, newStockValue = newQuantity * newUnitPrice;
    assert.deepEqual([availableStockValue, newStockValue], [2_000_000, 1_500_000]);
    const price = calculateCentralStockPrice({ availableQuantity, availableStockValue, newQuantity, newStockValue });
    assert.equal(price, 3_500_000 / 150);
    assert.ok(Math.abs(price - 23_333.333333333) < 1e-6);
    assert.notEqual(price, 23_333, "no intermediate rounding");
    assert.notEqual(price, (availableUnitPrice + newUnitPrice) / 2, "never the average of two unit prices");
    // Values are what count: the same 3,500,000 / 150 whatever way the values were built.
    assert.equal(calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 2_000_000, newQuantity: 50, newStockValue: 1_500_000 }), price);
  });

  test("different quantities and prices — always Σvalue / Σquantity", () => {
    for (const [aq, ap, nq, np] of [[10, 5, 90, 15], [1, 1_000_000, 999, 1], [250, 12.5, 250, 12.5], [3, 33.3, 7, 66.6], [0, 0, 40, 28_880]]) {
      assert.equal(calculateCentralStockPrice({ availableQuantity: aq, availableStockValue: aq * ap, newQuantity: nq, newStockValue: nq * np }), (aq * ap + nq * np) / (aq + nq));
    }
  });

  test("decimal quantities keep full precision", () => {
    const price = calculateCentralStockPrice({ availableQuantity: 0.5, availableStockValue: 0.5 * 1_000, newQuantity: 1.25, newStockValue: 1.25 * 1_600 });
    assert.equal(price, (500 + 2_000) / 1.75);
    assert.ok(Math.abs(price - 1_428.5714285714) < 1e-9);
  });

  test("zero total quantity: no division by zero, no invented price — the price is simply unchanged (currentPrice, or 0)", () => {
    assert.equal(calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 0, newStockValue: 0 }), 0);
    assert.equal(calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 0, newStockValue: 0, currentPrice: 20_000 }), 20_000);
    assert.equal(calculateCentralStockPrice({ availableQuantity: 5, availableStockValue: 100, newQuantity: -5, newStockValue: -100, currentPrice: 20 }), 20);
    for (const v of [calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 0, newStockValue: 0 }), calculateCentralStockPrice({ availableQuantity: Infinity, availableStockValue: 1, newQuantity: 1, newStockValue: 1, currentPrice: 7 })]) assert.ok(Number.isFinite(v));
  });
});

describe("the engine — feeds the formula available VALUE and new VALUE, never unit prices", () => {
  test("multiple new-stock inflows: applied one after another equals the single combined calculation", () => {
    const stepwise = priceOf([inflow("A", 1, 100, 20_000), inflow("A", 2, 50, 30_000), inflow("A", 3, 25, 10_000)]);
    assert.equal(stepwise.quantity, 175);
    assert.equal(stepwise.unitCost.native, (100 * 20_000 + 50 * 30_000 + 25 * 10_000) / 175);
    assert.equal(priceOf([inflow("A", 1, 100, 20_000), inflow("A", 2, 50, 30_000)]).unitCost.native, 3_500_000 / 150, "the required example, through the engine");
  });

  test("existing stock + multiple new entries, with stock leaving in between: available = what is actually left, valued at the current price", () => {
    const r = priceOf([inflow("A", 1, 100, 20_000), outflow("A", 2, 40), inflow("A", 3, 50, 30_000), inflow("A", 4, 10, 50_000)]);
    const afterSecond = (60 * 20_000 + 50 * 30_000) / 110;
    assert.equal(r.quantity, 120);
    assert.equal(r.unitCost.native, (110 * afterSecond + 10 * 50_000) / 120);
    const { steps } = traceMovingAverageCost([inflow("A", 1, 100, 20_000), outflow("A", 2, 40), inflow("A", 3, 50, 30_000)], "A");
    assert.deepEqual(steps.map((s) => [s.availableQuantity, s.availableStockValue.native, s.newQuantity, s.newStockValue.native, s.price.native]), [[0, 0, 100, 2_000_000, 20_000], [60, 1_200_000, 50, 1_500_000, afterSecond]], "the trace reports the exact four inputs of each step");
  });

  test("zero quantity in the engine: selling out keeps the last price (nothing to average), and the next receipt starts fresh from ITS price", () => {
    assert.equal(priceOf([inflow("A", 1, 100, 20_000), outflow("A", 2, 100)]).unitCost.native, 20_000);
    assert.equal(priceOf([inflow("A", 1, 100, 20_000), outflow("A", 2, 100), inflow("A", 3, 50, 30_000)]).unitCost.native, 30_000);
  });

  test("CDF and USD: each currency's price is Σvalue / Σquantity of ITS OWN values — never converted from the other, never averaged together", () => {
    const r = computeMovingAverageCosts([
      { productId: "A", at: DAY, order: 1, quantity: 100, cost: { native: 20_000, cdf: 20_000, usd: 8 } },
      { productId: "A", at: 2 * DAY, order: 2, quantity: 50, cost: { native: 30_000, cdf: 30_000, usd: 15 } },
    ]).get("A")!;
    assert.equal(r.unitCost.cdf, 3_500_000 / 150);
    assert.equal(r.unitCost.usd, (100 * 8 + 50 * 15) / 150);
    const usdProduct = computeMovingAverageCosts([{ productId: "U", at: DAY, order: 1, quantity: 10, cost: { native: 12.5, cdf: 28_625, usd: 12.5 } }, { productId: "U", at: 2 * DAY, order: 2, quantity: 30, cost: { native: 10, cdf: 22_900, usd: 10 } }]).get("U")!;
    assert.deepEqual([usdProduct.unitCost.native, usdProduct.unitCost.usd, usdProduct.unitCost.cdf], [(125 + 300) / 40, (125 + 300) / 40, (286_250 + 687_000) / 40]);
  });

  test("products with different Base Costs or Declarer Unit Costs: the engine has no such input — two products with identical inflows get identical prices", () => {
    const events = [inflow("cheap-base", 1, 100, 20_000), inflow("cheap-base", 2, 50, 30_000), inflow("dear-base", 1, 100, 20_000), inflow("dear-base", 2, 50, 30_000)];
    const res = computeMovingAverageCosts(events);
    assert.equal(res.get("cheap-base")!.unitCost.native, res.get("dear-base")!.unitCost.native);
    assert.equal(res.get("dear-base")!.unitCost.native, 3_500_000 / 150);
  });
});

describe("source-level protection — the Central Stock Price can never silently become another cost", () => {
  test("formula + engine mention no base cost, declarer cost, landed cost, last purchase price or stored price; the formula is written once and takes values + quantities", () => {
    const formula = code("lib/centralStockPrice.ts"), engine = code("lib/stockCosting.ts");
    assert.doesNotMatch(formula + engine, /baseCost|declarerUnitCost|declarerStockCost|LandedPurchaseCost|landedCost|lastPurchasePrice|getLatestPurchasePrice|prisma|centralStockPrice:/);
    assert.match(formula, /const totalQuantity = availableQuantity \+ newQuantity;\n\s+if \(!\(totalQuantity > 0\) \|\| !Number\.isFinite\(totalQuantity\)\) return currentPrice;\n\s+const price = \(availableStockValue \+ newStockValue\) \/ totalQuantity;/);
    assert.match(engine, /availableStockValue: StockUnitCost = \{ native: onHand \* s\.unitCost\.native/, "available VALUE = available quantity × current price");
    assert.match(engine, /newStockValue: StockUnitCost = \{ native: e\.quantity \* cost\.native/, "new VALUE = new quantity × incoming price");
    assert.match(engine, /availableQuantity: onHand, availableStockValue: availableValue, newQuantity: e\.quantity, newStockValue: newValue, currentPrice: current,/);
    assert.equal(engine.split("calculateCentralStockPrice(").length - 1, 1, "the engine calls the formula in exactly one place");
    assert.doesNotMatch(engine, /\(\s*\w*(price|cost)\w*\s*\+\s*\w*(price|cost)\w*\s*\)\s*\/\s*2/i, "no average of unit prices");
  });

  test("every consumer reads the ONE reader (getWarehouseStockRowsForWarehouses); none re-derives a price", () => {
    for (const f of ["app/(app)/inventory/page.tsx", "lib/dashboardOverview.ts", "lib/managementSummary.ts", "lib/reports.ts"]) {
      assert.match(code(f), /getWarehouseStockRowsForWarehouses\(/, `${f} reads the canonical rows`);
      assert.doesNotMatch(code(f), /calculateCentralStockPrice|computeMovingAverageCosts|traceMovingAverageCost/, `${f} never computes a price itself`);
    }
    // CSV / Excel / PDF exports render getReportTable's rows; the reports module is the only price-bearing input.
    for (const f of ["app/api/reports/[type]/csv/route.ts", "app/api/reports/[type]/excel/route.ts", "app/api/reports/[type]/pdf/route.ts"]) assert.doesNotMatch(code(f), /baseCost|calculateCentralStockPrice|computeMovingAverageCosts|stockCosting/, f);
    // The Central Stock report's cells are the rows' own stockValueUsd/stockValueCdf.
    assert.match(code("lib/reports.ts"), /const rows = rows_\.map\(\(r\) => \[r\.productName, r\.stockValueUsd, r\.stockValueCdf\]\);/);
    // The reader: Central Stock's unit cost is the engine's result; the base-cost fallback exists only for a product with no costed history at all.
    assert.match(code("lib/distribution.ts"), /const unit: StockUnitCost = average\?\.unitCost \?\? \{\n\s+native: p\.baseCost,/);
  });
});

describe("real database — three concepts on one product, and the displayed price IS the traced formula result", () => {
  test("base cost 28,854, declarer unit cost 28,880, Central Stock 100 @ 20,000 then 50 @ 30,000 → displayed 23,333.333…; trace shows all four inputs of each step", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const tag = `[test] cspdef ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const supplier = await prisma.supplier.create({ data: { name: tag } });
    const declarer = await prisma.declarer.create({ data: { name: `${tag} Prince` } });
    const product = await prisma.product.create({ data: { name: `${tag} AFRICA`, unit: "Piece", status: "Active", baseCost: 28_854, currency: "CDF" } });
    const buy = (quantity: number, unitCost: number, date: string, extra: { declarerId?: string; declarationFee?: number } = {}) =>
      prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: extra.declarerId, date: new Date(date), totalAmount: quantity * unitCost, currency: "CDF", exchangeRate: 2_290, lines: { create: [{ productId: product.id, productName: "x", quantity, unitCost, declarationFee: extra.declarationFee ?? 0, lineTotal: quantity * unitCost }] } } });
    try {
      const before = (await getManagementSummary()).centralStock;
      await buy(1_788, 27_880, "2026-08-01", { declarerId: declarer.id, declarationFee: 500 }); // declarer pool → 28,880
      await buy(1_788, 28_880, "2026-08-01", { declarerId: declarer.id, declarationFee: 500 });
      await buy(100, 20_000, "2026-08-02");   // Central Stock inflows
      await buy(50, 30_000, "2026-08-03");

      const row = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === product.id)!;
      assert.deepEqual([row.available, row.unitCost, row.stockValue, row.stockValueCdf], [150, 3_500_000 / 150, 3_500_000, 3_500_000], "displayed Central Stock Price = 23,333.333…");
      assert.equal((await getDeclarerStockRows(declarer.id)).find((r) => r.productId === product.id)!.unitCost, 28_880, "Declarer Unit Cost, independent");
      assert.equal((await prisma.product.findUnique({ where: { id: product.id } }))!.baseCost, 28_854, "Product Base Cost, independent and unchanged");

      // The trace — same loader, same engine — reproduces the displayed price from its four inputs.
      const rate = (await getCurrentExchangeRate())?.rate ?? null;
      const events = await getCentralStockCostEvents(central.id, [{ id: product.id, baseCost: 28_854, currency: "CDF", openingQuantity: 0 }], rate);
      const { steps, final } = traceMovingAverageCost(events, product.id);
      assert.deepEqual(steps.map((s) => [s.source, s.availableQuantity, s.availableStockValue.native, s.newQuantity, s.newStockValue.native, s.price.native]), [
        ["supplier purchase (own unit cost)", 0, 0, 100, 2_000_000, 20_000],
        ["supplier purchase (own unit cost)", 100, 2_000_000, 50, 1_500_000, 3_500_000 / 150],
      ]);
      assert.equal(final!.unitCost.native, row.unitCost, "traced result === displayed price");

      // Report / dashboard read the same rows.
      const reportRow = (await getReportTable("central-stock", {})).rows.find((r) => String(r[0]).includes(tag))!;
      assert.equal(Number(reportRow[2]), 3_500_000);
      const after = (await getManagementSummary()).centralStock;
      assert.ok(Math.abs(after.cdf - before.cdf - 3_500_000) < 1e-6, "dashboard / General Report Central Stock moved by exactly 150 × 23,333.333…");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});
