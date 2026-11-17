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
    // 2026-11-17: the report's cells are the rows' own stockValueUsd/stockValueCdf, "—" where the shared rule (centralLandedValue) says the value is not backed by a recorded rate.
    assert.match(code("lib/reports.ts"), /const rows = rows_\.map\(\(r\) => \[r\.productName, cell\(r, "USD", r\.stockValueUsd\), cell\(r, "CDF", r\.stockValueCdf\), r\.available,/); assert.match(code("lib/reports.ts"), /centralTotal\(rows_, "USD"\)/);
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

// FINAL CORRECTION (2026-09-22): "available stock" is the ACTUAL CURRENT Central Stock immediately
// before a receipt — opening + every earlier inflow − every earlier approved outflow, valued at the
// price in force at that moment — never the Product Opening Stock. Exact case:
//   opening 0, in 8,400 @ 28,880, out 5,424  → available 2,976 worth 85,946,880
//   + 1,000 @ 30,000 (30,000,000)            → (85,946,880 + 30,000,000) / (2,976 + 1,000) = 29,161.690140845…
const EXACT_PRICE = 115_946_880 / 3_976;
describe("available stock = the actual current Central Stock, never the Opening Stock", () => {
  test("engine — the exact case: available 2,976 / 85,946,880 after the outflow; + 1,000 @ 30,000 → 29,161.690140845…", () => {
    const { steps, final } = traceMovingAverageCost([inflow("A", 1, 8_400, 28_880), outflow("A", 2, 5_424), inflow("A", 3, 1_000, 30_000)], "A");
    const last = steps[steps.length - 1];
    assert.deepEqual([last.availableQuantity, last.availableStockValue.native, last.newQuantity, last.newStockValue.native], [2_976, 85_946_880, 1_000, 30_000_000]);
    assert.equal(last.availableQuantity + last.newQuantity, 3_976);
    assert.equal(last.availableStockValue.native + last.newStockValue.native, 115_946_880);
    assert.equal(last.price.native, EXACT_PRICE);
    assert.ok(Math.abs(last.price.native - 29_161.690140845) < 1e-9);
    assert.deepEqual([final!.quantity, final!.unitCost.native], [3_976, EXACT_PRICE]);
    // The two WRONG readings this rule forbids — both would have produced 30,000 here:
    assert.notEqual(last.price.native, 30_000, "Opening Stock (0) + new quantity would have made the new receipt the whole price");
    assert.notEqual(last.price.native, calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 1_000, newStockValue: 30_000_000 }));
  });

  test("engine — opening stock is only the FIRST inflow; the available figure at a later receipt is the running net, not the opening quantity", () => {
    // opening 500 @ 28,000 (catalog) then 8,400 @ 28,880, 5,424 out, 1,000 @ 30,000
    const openingEvent: StockCostEvent = { productId: "A", at: -Infinity, order: -Infinity, quantity: 500, cost: { native: 28_000, cdf: 28_000, usd: 28_000 / 2_000 }, source: "opening quantity" };
    const { steps } = traceMovingAverageCost([openingEvent, inflow("A", 1, 8_400, 28_880), outflow("A", 2, 5_424), inflow("A", 3, 1_000, 30_000)], "A");
    assert.equal(steps[0].source, "opening quantity");
    const afterOpeningAndPurchase = (500 * 28_000 + 8_400 * 28_880) / 8_900;
    const last = steps[2];
    assert.equal(last.availableQuantity, 500 + 8_400 - 5_424, "3,476 on hand — not the 500 opening, not 8,400");
    assert.ok(Math.abs(last.availableStockValue.native - 3_476 * afterOpeningAndPurchase) < 1e-6);
    assert.ok(Math.abs(last.price.native - (3_476 * afterOpeningAndPurchase + 30_000_000) / 4_476) < 1e-9);
    assert.notEqual(last.availableQuantity, 500);
  });

  test("engine — partial remaining after several outflows, multiple receipts, decimals, CDF and USD independently", () => {
    const { steps, final } = traceMovingAverageCost([inflow("A", 1, 100.5, 20_000, 2_000), outflow("A", 2, 30.25), outflow("A", 3, 20), inflow("A", 4, 50, 30_000, 2_000), outflow("A", 5, 10), inflow("A", 6, 0.75, 40_000, 2_000)], "A");
    const s2 = steps[1], s3 = steps[2];
    assert.deepEqual([s2.availableQuantity, s2.availableStockValue.native], [50.25, 50.25 * 20_000]);
    const p2 = (50.25 * 20_000 + 50 * 30_000) / 100.25;
    assert.equal(s2.price.native, p2);
    assert.deepEqual([s3.availableQuantity, s3.availableStockValue.native], [90.25, 90.25 * p2]);
    assert.equal(s3.price.native, (90.25 * p2 + 0.75 * 40_000) / 91);
    assert.equal(final!.quantity, 91);
    assert.equal(final!.unitCost.usd, (90.25 * ((50.25 * 10 + 50 * 15) / 100.25) + 0.75 * 20) / 91, "USD walks its own values");
    assert.equal(final!.unitCost.cdf, final!.unitCost.native);
  });

  test("real database — opening 0, 8,400 in via an approved declarer dispatch @ 28,880, 5,424 out via approved branch dispatches, then a 1,000 @ 30,000 purchase → displayed 29,161.690140845…", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const tag = `[test] cspavail ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const supplier = await prisma.supplier.create({ data: { name: tag } });
    const declarer = await prisma.declarer.create({ data: { name: `${tag} Prince` } });
    const driver = await prisma.driver.create({ data: { name: tag, driverNo: "" } });
    const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
    const product = await prisma.product.create({ data: { name: `${tag} AFRICA`, unit: "Piece", status: "Active", baseCost: 28_854, currency: "CDF", openingQuantity: 0 } });
    const dispatchOut = async (quantity: number, date: string) => {
      const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, warehouseId: central.id, date: new Date(date), currency: "CDF", totalValue: quantity, status: "approved" } });
      await prisma.stockMovement.create({ data: { branchId: central.id, productId: product.id, type: "dispatch", quantity: -quantity, date: new Date(date), dispatchId: d.id } });
    };
    try {
      // Purchases routed through the declarer (8,400), landed 28,880, then dispatched into Central Stock at that snapshot.
      await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId: declarer.id, date: new Date("2026-08-01"), totalAmount: 8_400 * 28_380, currency: "CDF", exchangeRate: 2_290, lines: { create: [{ productId: product.id, productName: "x", quantity: 8_400, unitCost: 28_380, declarationFee: 500, lineTotal: 8_400 * 28_380 }] } } });
      await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, driverId: driver.id, date: new Date("2026-08-05"), status: "approved", locked: true, lines: { create: [{ productId: product.id, quantity: 8_400, unitCost: 28_880, currency: "CDF" }] } } });
      await dispatchOut(3_000, "2026-08-06");
      await dispatchOut(2_424, "2026-08-07");
      const before = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === product.id)!;
      assert.deepEqual([before.available, before.unitCost, before.stockValue], [2_976, 28_880, 85_946_880], "current available stock: 8,400 − 5,424 = 2,976 worth 85,946,880 — opening stock is 0");
      // The new receipt: 1,000 @ 30,000 straight into Central Stock.
      await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date("2026-08-08"), totalAmount: 30_000_000, currency: "CDF", exchangeRate: 2_290, lines: { create: [{ productId: product.id, productName: "x", quantity: 1_000, unitCost: 30_000, lineTotal: 30_000_000 }] } } });
      const row = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === product.id)!;
      assert.equal(row.available, 3_976);
      assert.equal(row.unitCost, EXACT_PRICE, "displayed Central Stock Price = (85,946,880 + 30,000,000) / (2,976 + 1,000)");
      assert.ok(Math.abs(row.stockValue - 115_946_880) < 1e-6);
      assert.notEqual(row.unitCost, 30_000, "would be 30,000 if Opening Stock (0) were used as the available stock");
      assert.notEqual(row.unitCost, 28_854, "never the Product Base Cost");
      // The trace shows the four inputs of the final step, from the same loader the screen uses.
      const rate = (await getCurrentExchangeRate())?.rate ?? null;
      const events = await getCentralStockCostEvents(central.id, [{ id: product.id, baseCost: 28_854, currency: "CDF", openingQuantity: 0 }], rate);
      const { steps, outflows } = traceMovingAverageCost(events, product.id);
      assert.deepEqual(steps.map((s) => [s.source, s.availableQuantity, s.availableStockValue.native, s.newQuantity, s.newStockValue.native, s.price.native]), [
        ["declarer dispatch (snapshotted landed cost)", 0, 0, 8_400, 242_592_000, 28_880],
        ["supplier purchase (own unit cost)", 2_976, 85_946_880, 1_000, 30_000_000, EXACT_PRICE],
      ]);
      assert.deepEqual(outflows.map((o) => o.quantity).sort((a, b) => a - b), [-3_000, -2_424]);
      // The Central Stock report and the dashboard read the same figure.
      assert.ok(Math.abs(Number((await getReportTable("central-stock", {})).rows.find((r) => String(r[0]).includes(tag))![2]) - 115_946_880) < 1e-6);
    } finally {
      await prisma.stockMovement.deleteMany({ where: { productId: product.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: branch.id } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
      await prisma.driver.delete({ where: { id: driver.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});
