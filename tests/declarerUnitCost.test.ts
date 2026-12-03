// GLOBAL rule (2026-09-22, superseding the same-day "= Product Base Cost" rule), for EVERY product
// and EVERY declarer:
//
//   Declarer Unit Cost   = Average Landed Purchase Cost   (lib/declarerStockCost.ts)
//   Declarer Stock Value = Declarer Quantity × Declarer Unit Cost
//
// Production, Prince → AFRICA: Product Base Cost 28,854 FC, Central Stock Price 30,000 FC, Avg
// Landed Purchase Cost 28,880 FC. The Declarer Unit Cost must be 28,880 FC, so 3,576 Piece are
// worth 3,576 × 28,880 = 103,274,880 FC. The three values stay independent: Product Base Cost
// (product form), Central Stock Price (lib/centralStockPrice.ts), Declarer Unit Cost (this rule).
import { declarerRowValueIn } from "../lib/inventoryExport";
import { previewFifoDraws, fifoLineCost } from "../lib/declarerFifo";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDeclarerAverageLandedPurchaseCost, declarerUnitCost, declarerStockValue } from "../lib/declarerStockCost";
import { getDeclarerStockRows, getAllDeclarerStockRows, getDeclarerStockByDeclarer, getDeclarerProductStockDetail, getDeclarerStockOptions } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { calculateCentralStockPrice } from "../lib/centralStockPrice";
import { computeMovingAverageCosts } from "../lib/stockCosting";
import { getManagementSummary } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";
import { auditDeclarerUnitCosts } from "../scripts/audit-declarer-unit-cost";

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

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const L = (quantity: number, unitCost: number, declarationFee: number, currency = "CDF", transportCost = 0) => ({ quantity, unitCost, declarationFee, transportCost, currency });

async function world() {
  const tag = `[test] duc ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const supplier = await prisma.supplier.create({ data: { name: tag } });
  const driver = await prisma.driver.create({ data: { name: tag, driverNo: "" } });
  const declarerIds: string[] = [], productIds: string[] = [];
  const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); declarerIds.push(d.id); return d.id; };
  const product = async (n: string, baseCost: number, currency = "CDF") => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", baseCost, currency } }); productIds.push(p.id); return p.id; };
  const buy = (declarerId: string, productId: string, quantity: number, unitCost: number, declarationFee: number, currency = "CDF", exchangeRate: number | null = 2_290, date = "2026-08-01") =>
    prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId, date: new Date(date), totalAmount: quantity * unitCost, currency, exchangeRate, lines: { create: [{ productId, productName: "x", quantity, unitCost, declarationFee, lineTotal: quantity * unitCost }] } } });
  const dispatch = (declarerId: string, productId: string, quantity: number, unitCost: number, currency = "CDF", date = "2026-08-05") =>
    prisma.declarerDispatch.create({ data: { declarerId, driverId: driver.id, date: new Date(date), status: "approved", locked: true, lines: { create: [{ productId, quantity, unitCost, currency }] } } });
  // A plain purchase (no declarer, no goods receipt) — goes straight into Central Stock at its own price.
  const buyCentral = (productId: string, quantity: number, unitCost: number, date = "2026-08-02") =>
    prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date(date), totalAmount: quantity * unitCost, currency: "CDF", exchangeRate: 2_290, lines: { create: [{ productId, productName: "x", quantity, unitCost, lineTotal: quantity * unitCost }] } } });
  const cleanup = async () => {
    await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: { in: declarerIds } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
    await prisma.declarer.deleteMany({ where: { id: { in: declarerIds } } });
    await prisma.driver.delete({ where: { id: driver.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
  };
  return { declarer, product, buy, dispatch, buyCentral, cleanup, driverId: driver.id, supplierId: supplier.id };
}

// Three separate costing concepts that must never be merged (2026-09-22):
//   Product Base Cost              → product master value (the product form)
//   Average Landed Purchase Cost   → Declarer Unit Cost (lib/declarerStockCost.ts)
//   (available value + new value) ÷ (available qty + new qty) → Central Stock Price
//                                    (lib/centralStockPrice.ts, driven by lib/stockCosting.ts)
describe("three independent costing concepts — Product Base Cost, Declarer Unit Cost, Central Stock Price", () => {
  const DAY = 86_400_000;
  const c = (price: number) => ({ native: price, cdf: price, usd: price / 2_290 });

  test("pure: 28,854 / 28,880 / 30,000 come from three different rules on the same product, and none is an input to another", () => {
    const baseCost = 28_854;
    const declarer = declarerUnitCost(getDeclarerAverageLandedPurchaseCost([L(1_788, 27_880, 500), L(1_788, 28_880, 500)]));
    const central = calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 100, newStockValue: 100 * 30_000 });
    assert.deepEqual([baseCost, declarer.unitCost, central], [28_854, 28_880, 30_000]);
    assert.equal(declarerStockValue(3_576, declarer, null).native, 103_274_880, "Declarer Stock Value = 3,576 × 28,880");
    // When the declarer's goods later ENTER Central Stock, Central Stock re-prices by the weighted
    // average of what entered (the dispatch line's snapshot) — the 30,000 is never replaced by the
    // declarer unit cost or the base cost, and the declarer unit cost is never replaced by 30,000.
    assert.equal(calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 100 * 30_000, newQuantity: 50, newStockValue: 50 * 28_880 }), (100 * 30_000 + 50 * 28_880) / 150);
    assert.equal(declarer.unitCost, 28_880);
  });

  test("Central Stock weighted average: (100 × 20,000 + 50 × 30,000) / (100 + 50) = 23,333.333… — full precision, not the simple average", () => {
    const price = calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 100 * 20_000, newQuantity: 50, newStockValue: 50 * 30_000 });
    assert.equal(price, 3_500_000 / 150);
    assert.ok(Math.abs(price - 23_333.333333333) < 1e-6);
    assert.notEqual(price, 23_333, "not rounded");
    assert.notEqual(price, 25_000, "not (20,000 + 30,000) / 2");
    // …and the engine feeds the formula exactly that way: available = on hand × current price.
    const r = computeMovingAverageCosts([
      { productId: "A", at: DAY, order: 1, quantity: 100, cost: c(20_000) },
      { productId: "A", at: 2 * DAY, order: 2, quantity: 50, cost: c(30_000) },
    ]).get("A")!;
    assert.deepEqual([r.quantity, r.unitCost.native], [150, 3_500_000 / 150]);
  });

  test("source: the Central Stock formula is unchanged and byte-for-byte the required one; the three rules never import each other's price", () => {
    const formula = code("lib/centralStockPrice.ts"), engine = code("lib/stockCosting.ts");
    assert.match(formula, /const totalQuantity = availableQuantity \+ newQuantity;/);
    assert.match(formula, /const price = \(availableStockValue \+ newStockValue\) \/ totalQuantity;/);
    assert.match(engine, /availableStockValue: StockUnitCost = \{ native: onHand \* s\.unitCost\.native/, "available VALUE = on-hand quantity × current price");
    assert.match(engine, /newStockValue: StockUnitCost = \{ native: e\.quantity \* cost\.native/, "new VALUE = new quantity × incoming price");
    assert.match(engine, /availableQuantity: onHand, availableStockValue: availableValue, newQuantity: e\.quantity, newStockValue: newValue, currentPrice: current,/);
    assert.doesNotMatch(formula + engine, /declarerStockCost|declarerUnitCost|LandedPurchaseCost|baseCost/);
    assert.doesNotMatch(code("lib/declarerStockCost.ts"), /centralStockPrice|stockCosting|calculateCentralStockPrice|baseCost/);
    // Central Stock's declarer-sourced inflow is the dispatch line's own stored snapshot — the
    // loader never asks the live Declarer Unit Cost for it.
    assert.doesNotMatch(code("lib/distribution.ts"), /getDeclarerStockRows|declarerUnitCost|getDeclarerAverageLandedPurchaseCost|declarerStockCost/);
  });

  test("real database: base cost 28,854 + declarer unit cost 28,880 + Central Stock Price 30,000 on ONE product at once; a dispatch re-prices Central Stock by the formula alone", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const prince = await w.declarer("Prince"), africa = await w.product("AFRICA", 28_854);
      await w.buy(prince, africa, 1_788, 27_880, 500);
      await w.buy(prince, africa, 1_788, 28_880, 500);   // declarer average 28,880
      await w.buyCentral(africa, 100, 30_000);            // Central Stock's own stock at 30,000
      const centralRow = () => getWarehouseStockRowsForWarehouses([central.id]).then((m) => (m.get(central.id) ?? []).find((r) => r.productId === africa)!);
      const declarerRow = () => getDeclarerStockRows(prince).then((rows) => rows.find((r) => r.productId === africa)!);

      let cr = await centralRow(), dr = await declarerRow();
      assert.equal((await prisma.product.findUnique({ where: { id: africa } }))!.baseCost, 28_854, "1/3: Product Base Cost");
      assert.deepEqual([dr.quantity, dr.unitCost, dr.stockValue], [3_576, 28_880, 103_274_880], "2: Declarer Unit Cost = average landed cost");
      assert.deepEqual([cr.available, cr.unitCost, cr.stockValueCdf], [100, 30_000, 3_000_000], "3: Central Stock Price = 30,000, untouched by the declarer rule");
      // 4/5: the Central Stock report reads the same Central Stock Price; the Declarer report the new unit cost.
      const centralReport = (await getReportTable("central-stock", {})).rows.find((r) => String(r[0]).includes("AFRICA") && String(r[0]).includes("[test] duc"))!;
      const declarerReport = (await getReportTable("declarer-stock", {})).rows.find((r) => String(r[0]).includes("Prince") && String(r[0]).includes("AFRICA"))!;
      assert.deepEqual([Number(centralReport[2]), Number(declarerReport[2])], [3_000_000, 103_274_880]);

      // 50 leave the declarer for Central Stock at the dispatch's own snapshot (28,880).
      await w.dispatch(prince, africa, 50, 28_880);
      cr = await centralRow(); dr = await declarerRow();
      assert.equal(cr.available, 150);
      assert.equal(cr.unitCost, (100 * 30_000 + 50 * 28_880) / 150, "Central Stock Price = (available value + new value) / (available qty + new qty) = 29,626.666…");
      assert.notEqual(cr.unitCost, 28_880); assert.notEqual(cr.unitCost, 28_854);
      // FIFO (2026-11-16): the 50 dispatched left from the OLDEST layer (1,788 @ 28,380 landed), so what remains is 1,738 @ 28,380 + 1,788 @ 29,380 — not the 28,880 average of everything ever bought.
      assert.deepEqual([dr.quantity, dr.unitCost], [3_526, (1_738 * 28_380 + 1_788 * 29_380) / 3_526], "the declarer's remaining stock is valued from the layers that are left");
      assert.equal((await prisma.product.findUnique({ where: { id: africa } }))!.baseCost, 28_854, "6: nothing stored changed");
    } finally { await w.cleanup(); }
  });
});

describe("the canonical helper (pure) — getDeclarerAverageLandedPurchaseCost", () => {
  test("TEST 1/9: quantity-weighted supplier price + quantity-weighted declaration fee, full precision; the unit cost IS that figure", () => {
    const landed = getDeclarerAverageLandedPurchaseCost([L(2_000, 27_500, 500), L(1_000, 27_620, 500)]);
    assert.deepEqual(landed, { supplierPrice: 27_540, declarationFee: 500, transportCost: 0, landedCost: 28_040, currency: "CDF", poolQuantity: 3_000, source: "average-landed-purchase-cost" });
    assert.deepEqual(declarerUnitCost(landed), { unitCost: 28_040, currency: "CDF", source: "average-landed-purchase-cost" });
    const fees = getDeclarerAverageLandedPurchaseCost([L(10, 1_000, 100), L(30, 1_000, 300)]);
    assert.equal(fees.declarationFee, 250, "fees are weighted by quantity, never averaged as plain numbers");
    assert.equal(fees.landedCost, 1_250, "declaration fees are part of the landed cost");
    assert.equal(getDeclarerAverageLandedPurchaseCost([L(3, 10, 0.1), L(1, 11, 0.3)]).landedCost, (3 * 10 + 11) / 4 + (3 * 0.1 + 0.3) / 4, "no rounding");
  });

  test("TEST 5: AFRICA-shaped — purchases that land at 28,880 give unit cost 28,880 and 3,576 × 28,880 = 103,274,880; no base cost is even an input", () => {
    // 1,788 @ 27,880 + 500 fee and 1,788 @ 28,880 + 500 fee → supplier 28,380 + fee 500 = 28,880 exactly.
    const landed = getDeclarerAverageLandedPurchaseCost([L(1_788, 27_880, 500), L(1_788, 28_880, 500)]);
    assert.deepEqual([landed.supplierPrice, landed.declarationFee, landed.landedCost, landed.currency, landed.poolQuantity], [28_380, 500, 28_880, "CDF", 3_576]);
    const cost = declarerUnitCost(landed);
    assert.equal(cost.unitCost, 28_880, "Declarer Unit Cost = Avg Landed Purchase Cost, not the 28,854 base cost");
    assert.deepEqual(declarerStockValue(3_576, cost, 2_290), { native: 103_274_880, cdf: 103_274_880, usd: 103_274_880 / 2_290 });
    assert.equal(declarerUnitCost.length, 1, "the unit cost takes ONLY the landed figure — there is no product/base-cost parameter to fall back to");
  });

  test("TEST 8: currencies — one pool per purchase currency; the larger-quantity pool supplies the unit cost in ITS currency; the minority pool is excluded, never converted", () => {
    const mixed = getDeclarerAverageLandedPurchaseCost([L(300, 1_000, 50), L(100, 0.5, 0.01, "USD")]);
    assert.deepEqual([mixed.landedCost, mixed.currency, mixed.poolQuantity], [1_050, "CDF", 300], "USD lines do not move the CDF average");
    const usdWins = getDeclarerAverageLandedPurchaseCost([L(100, 1_000, 50), L(300, 0.5, 0.01, "USD")]);
    assert.deepEqual([usdWins.landedCost, usdWins.currency], [0.51, "USD"]);
    assert.deepEqual([getDeclarerAverageLandedPurchaseCost([L(10, 5, 0, "USD")]).landedCost, getDeclarerAverageLandedPurchaseCost([L(10, 5, 0, "USD")]).currency], [5, "USD"], "USD-only stays USD");
    assert.equal(getDeclarerAverageLandedPurchaseCost([L(10, 1, 0, "CDF"), L(10, 2, 0, "USD")]).currency, "CDF", "a tie keeps the pool met first");
  });

  test("zero / missing: no lines → 0 in the product's currency, flagged; ≤ 0 quantity lines are ignored; an opening-stock line is a full landed cost with fee 0; deficits stay negative", () => {
    assert.deepEqual(getDeclarerAverageLandedPurchaseCost([], "USD"), { supplierPrice: 0, declarationFee: 0, transportCost: 0, landedCost: 0, currency: "USD", poolQuantity: 0, source: "no-purchase-history" });
    assert.equal(getDeclarerAverageLandedPurchaseCost([L(0, 999, 999), L(-5, 999, 999)]).source, "no-purchase-history");
    assert.equal(getDeclarerAverageLandedPurchaseCost([L(100, 27_500, 540), L(100, 28_040, 0)]).landedCost, 28_040, "opening stock @ 28,040 blends with a purchase landing at 28,040");
    assert.equal(declarerStockValue(-5, { unitCost: 100, currency: "CDF" }, null).native, -500);
    assert.deepEqual(declarerStockValue(10, { unitCost: 100, currency: "CDF" }, null), { native: 1_000, cdf: 1_000, usd: 0 }, "no rate → the other currency is 0, never invented");
  });

  test("source: pure, generic, and the base cost is not in this file at all", () => {
    const src = code("lib/declarerStockCost.ts");
    assert.doesNotMatch(src, /baseCost|prisma|server-only|28_?8[58]\d|AFRICA|name ===|productId ===/i);
    assert.match(src, /return \{ unitCost: landed\.landedCost, currency: landed\.currency, source: landed\.source \};/);
  });
});

describe("real database — AFRICA-shaped data, many products, many declarers, every surface", () => {
  test("TEST 1–7/10/12: base cost 28,854 while the purchases land at 28,880 → unit cost 28,880 and value 3,576 × 28,880 = 103,274,880 everywhere; another declarer's own average is its own", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const prince = await w.declarer("Prince"), second = await w.declarer("Second");
      const africa = await w.product("AFRICA", 28_854), b = await w.product("B", 35_000), c = await w.product("C", 12_500), d = await w.product("D", 42.75, "USD");
      const dashBefore = (await getManagementSummary()).declarerStock;
      await w.buy(prince, africa, 1_788, 27_880, 500);   // lands 28,380
      await w.buy(prince, africa, 1_788, 28_880, 500);   // lands 29,380  → average 28,880
      await w.buy(prince, b, 100, 30_000, 1_000);        // lands 31,000 (base 35,000)
      await w.buy(prince, c, 40, 11_000, 200);           // lands 11,200 (base 12,500)
      await w.buy(prince, d, 10, 40, 1, "USD", 2_290);   // lands $41   (base $42.75)
      await w.buy(second, africa, 500, 26_000, 400);     // same product, another declarer: lands 26,400

      const rate = (await getCurrentExchangeRate())?.rate ?? null;
      const rows = await getDeclarerStockRows(prince);
      const row = rows.find((r) => r.productId === africa)!;
      assert.deepEqual([row.quantity, row.unitCost, row.currency, row.unitCostSource], [3_576, 28_880, "CDF", "fifo-remaining-layers"]);
      assert.equal(row.stockValue, 103_274_880, "3,576 × 28,880");
      assert.equal(row.stockValueCdf, 103_274_880);
      assert.equal(row.stockValueUsd, declarerStockValue(3_576, row, rate).usd);
      assert.deepEqual([row.supplierPrice, row.declarationFee, row.landedCost, row.landedCurrency], [28_380, 500, 28_880, "CDF"]);
      assert.notEqual(row.unitCost, 28_854, "TEST 2: the Product Base Cost does not determine it");

      // TEST 6: every product its own average landed cost — never its base cost.
      assert.deepEqual(rows.filter((r) => [b, c, d].includes(r.productId)).map((r) => [r.unitCost, r.currency]).sort(), [[11_200, "CDF"], [31_000, "CDF"], [41, "USD"]].sort());
      const usdRow = rows.find((r) => r.productId === d)!;
      assert.deepEqual([usdRow.stockValue, usdRow.stockValueUsd, usdRow.stockValueCdf], [410, 410, declarerStockValue(10, usdRow, rate).cdf], "TEST 8: a USD pool stays USD");
      // TEST 7: another declarer, same product → ITS OWN average, so the unit cost differs per declarer.
      const secondRow = (await getDeclarerStockRows(second)).find((r) => r.productId === africa)!;
      assert.deepEqual([secondRow.unitCost, secondRow.stockValue], [26_400, 500 * 26_400]);

      // TEST 12: every view / report / export / API reads the same figure.
      const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === prince)!.rows.find((r) => r.productId === africa)!;
      const detail = (await getDeclarerProductStockDetail(prince, africa))!;
      const all = (await getAllDeclarerStockRows()).rows.find((r) => r.productId === africa)!;
      const report = await getReportTable("declarer-stock", {});
      const reportRow = report.rows.find((r) => String(r[0]).includes("Prince") && String(r[0]).includes("AFRICA"))!;
      assert.deepEqual([group.unitCost, detail.unitCost, detail.unitCostSource], [28_880, 28_880, "fifo-remaining-layers"], "Inventory pop-up + product detail (the API action)");
      assert.deepEqual([group.stockValueCdf, detail.stockValue, Number(reportRow[2])], [103_274_880, 103_274_880, 103_274_880], "group modal, detail, Declarer Stock report (and its CSV/Excel/PDF)");
      assert.equal(all.quantity, 4_076);
      assert.equal(all.stockValue, 103_274_880 + 500 * 26_400, "company-wide: each declarer at its own average");
      assert.ok(Math.abs(all.unitCost - all.stockValue / 4_076) < 1e-9, "company-wide unit cost = blended value ÷ quantity");
      const option = (await getDeclarerStockOptions(prince)).find((o) => o.productId === africa)!;
      // FIFO (2026-11-16): the dispatch form prices the units it ACTUALLY sends — the oldest layer first — instead of one figure for the product.
      assert.deepEqual([option.landedCost, option.currency, option.layers.map((l) => [l.remaining, l.landedUnitCost])], [28_380, "CDF", [[1_788, 28_380], [1_788, 29_380]]], "the next unit to leave costs 28,380; the layers behind it are listed");
      const sent = (qty: number) => { const c = fifoLineCost(previewFifoDraws(option.layers, [qty])[0].draws, null); assert.ok(c.ok); return c.ok ? c.unitCost : NaN; };
      assert.equal(sent(100), 28_380, "100 units come entirely from the oldest layer"); assert.equal(sent(2_000), (1_788 * 28_380 + 212 * 29_380) / 2_000, "2,000 units span both layers at their own costs");
      const audit = (await auditDeclarerUnitCosts()).rows.find((r) => r.productId === africa && r.declarer.includes("Prince"))!;
      assert.deepEqual([audit.quantity, audit.baseCost, audit.landedCost, audit.unitCost, audit.previousUnitCost, audit.differenceBaseVsUnit, audit.stockValue, audit.currency, audit.source],
        [3_576, 28_854, 28_880, 28_880, 28_854, -26, 103_274_880, "CDF", "fifo-remaining-layers"], "the audit lists base cost, average landed cost, unit cost, difference, value, currency, source");
      // Dashboard / General Report declarer-stock value moved by exactly the new valuation.
      const dashAfter = (await getManagementSummary()).declarerStock;
      // 2026-11-17: the report value is the Inventory valuation (saved rates), no longer the company-rate stockValueCdf.
      const expectedCdf = [...rows, secondRow].reduce((a, r) => a + (declarerRowValueIn(r, "CDF").value ?? 0), 0);
      assert.ok(Math.abs(dashAfter.cdf - dashBefore.cdf - expectedCdf) < 1e-3);

      // TEST 10: nothing stored was touched — purchase rows, fees, rates and the base cost are as entered.
      assert.equal((await prisma.product.findUnique({ where: { id: africa } }))!.baseCost, 28_854, "Product Base Cost remains 28,854");
      const lines = await prisma.supplierPurchaseLine.findMany({ where: { productId: africa, purchase: { declarerId: prince } }, include: { purchase: { select: { exchangeRate: true, currency: true } } }, orderBy: { unitCost: "asc" } });
      assert.deepEqual(lines.map((l) => [l.quantity, l.unitCost, l.declarationFee, l.purchase.currency, l.purchase.exchangeRate]), [[1_788, 27_880, 500, "CDF", 2_290], [1_788, 28_880, 500, "CDF", 2_290]]);
    } finally { await w.cleanup(); }
  });

  test("TEST 3/11: Central Stock stays separate — a dispatch enters Central Stock at the landed snapshot, the Central Stock Price is its weighted average, and neither is the Declarer Unit Cost's input", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const prince = await w.declarer("Prince"), p = await w.product("SEPARATE", 28_854);
      await w.buy(prince, p, 100, 27_500, 540); // lands 28,040
      await w.dispatch(prince, p, 60, 28_040);
      await w.dispatch(prince, p, 20, 30_000, "CDF", "2026-08-06");
      const centralRow = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === p)!;
      assert.equal(centralRow.available, 80);
      assert.equal(centralRow.unitCost, (60 * 28_040 + 20 * 30_000) / 80, "Central Stock Price = weighted average of what entered = 28,530");
      const left = (await getDeclarerStockRows(prince)).find((r) => r.productId === p)!;
      assert.deepEqual([left.quantity, left.unitCost, left.stockValue], [20, 28_040, 20 * 28_040], "the declarer's remaining 20 stay at the purchase average — not 28,530, not 28,854");
    } finally { await w.cleanup(); }
  });

  test("no purchase history (held only through a dispatch → deficit): unit cost 0, flagged — never the Product Base Cost as a substitute", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const dcl = await w.declarer("Deficit"), p = await w.product("NOHISTORY", 9_999);
      await w.dispatch(dcl, p, 5, 1_000);
      const row = (await getDeclarerStockRows(dcl)).find((r) => r.productId === p)!;
      assert.deepEqual([row.quantity, row.unitCost, row.unitCostSource, row.currency], [-5, 0, "no-purchase-history", "CDF"]);
      assert.equal(row.stockValue, 0);
      assert.equal((await getDeclarerProductStockDetail(dcl, p))!.unitCostSource, "no-purchase-history");
    } finally { await w.cleanup(); }
  });
});

describe("source inspection — one canonical source; `-> product.baseCost` can never quietly return", () => {
  test("the unit cost is produced ONLY by lib/declarerStockCost.ts from the average landed cost; lib/declarers.ts never reads a base cost", () => {
    const walk = (dir: string, out: string[] = []) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel); } return out; };
    const all = [...walk("lib"), ...walk("app"), ...walk("components"), ...walk("scripts")];
    // FIFO (2026-11-16): Declarer Stock rows are built from the remaining cost layers (lib/declarerFifo.ts); the old pooled average survives only as the dry-run "before" figure, never in lib/declarers.ts.
    // (the read-only dry-run and reconciliation scripts reproduce the OLD rule as their "before" figure — they are not screens and write nothing)
    assert.deepEqual(all.filter((f) => /declarerUnitCost\(/.test(code(f))).sort(), ["lib/declarerStockCost.ts", "scripts/declarerFifoDryRun.ts", "scripts/declarerFifoReconcile.ts"]);
    const declarers = code("lib/declarers.ts");
    assert.doesNotMatch(declarers, /baseCost/, "lib/declarers.ts does not read Product.baseCost anywhere");
    assert.match(declarers, /const replay = replayFifo\(v\.inflows, v\.outflows, v\.reprices\);/); assert.match(declarers, /declarerStockRowFromFifo\(productId, productById\.get\(productId\), replay, rate/);
    assert.doesNotMatch(declarers, /getDeclarerAverageLandedPurchaseCost\(linesByProduct/, "no pooled average is built any more");
    assert.doesNotMatch(declarers, /stockValue: quantity \* landedCost|landedValueCdf|avgLandedUnitCost/, "no second valuation");
    for (const f of all) {
      assert.doesNotMatch(code(f), /declarerUnitCost\([^)]*baseCost/, `${f}: the base cost is never handed to the unit-cost seam`);
      assert.doesNotMatch(code(f), /name === "AFRICA"|28_?8[58]\d/, `${f}: no product-specific price`);
    }
    // 2026-11-17: the unit columns follow the selected display currency (declarerLandedCostIn / declarerPurchasePriceIn, lib/inventoryExport.ts) — still read from the FIFO layers
    assert.match(code("components/inventory/DeclarerStockGroupModal.tsx"), /declarerLandedCostIn\(r, currency\)/);
    assert.match(code("components/inventory/DeclarerStockDetailModal.tsx"), /declarerLandedCostIn\(detail, dcur\)/); // 2026-11-19: the header reads the same shared helper; every history cost is copied from the FIFO layers
    assert.doesNotMatch(code("components/inventory/DeclarerStockDetailModal.tsx") + code("components/suppliers/DeclarerDetailModal.tsx"), /Product Base Cost\)/, "no screen labels the unit cost as the Product Base Cost");
    // Product Base Cost is only ever written by the product form's actions; Central Stock costing untouched.
    assert.deepEqual(all.filter((f) => /baseCost: input\.baseCost/.test(code(f))), ["app/actions.ts"]);
    assert.doesNotMatch(code("lib/centralStockPrice.ts") + code("lib/stockCosting.ts"), /declarerStockCost|declarerUnitCost/);
    // 2026-10-01: the dispatch's OWN transport leg is folded in on top of the snapshot (see
    // tests/dispatchTransportLandedCost.test.ts) — the snapshot itself (l.unitCost) is still the
    // only thing read from Declarer Stock; the live Declarer Unit Cost is never re-asked for.
    assert.match(code("lib/distribution.ts"), /for \(const l of declarerLines\) \{\n\s+const productCurrency = productById\.get\(l\.productId\)\?\.currency;\n\s+if \(productCurrency\) \{[\s\S]*?const dispatchRate = l\.dispatch\.exchangeRate \?\? rate;\n\s+const transportCurrency = l\.dispatch\.transports\[0\]\?\.currency \?\? l\.currency;\n\s+const dispatchShare = transportPerUnit\(l, l\.currency, transportCurrency, dispatchRate\);\n\s+const unitWithTransport = l\.unitCost \+ dispatchShare;[\s\S]*?push\(l\.productId, l\.quantity, l\.dispatch\.date, l\.dispatch\.createdAt, "declarer dispatch \(snapshotted landed cost\)", costFrom\(unitWithTransport, l\.currency, productCurrency, historical\), dispatchShare \? costFrom\(dispatchShare, l\.currency, productCurrency, historical\) : undefined,\s*orGap\(costGap\(unitWithTransport, l\.currency, sourceRate\), transportGap\(l, l\.currency, transportCurrency, l\.dispatch\.exchangeRate \?\? sourceRate\)\)\);/, "a Declarer Dispatch still feeds Central Stock at its own snapshotted landed cost (+ its own dispatch transport)");
  });

  test("transaction pricing is untouched and the audit scripts are read-only", () => {
    assert.match(code("lib/distribution.ts"), /export async function getLatestPurchasePriceByProduct\(/);
    for (const f of ["lib/productDefaultPrice.ts", "components/branches/accounts/RecordBranchDispatchForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"]) assert.doesNotMatch(code(f), /declarerUnitCost|declarerStockCost/, f);
    for (const f of ["scripts/audit-declarer-unit-cost.ts", "scripts/trace-declarer-stock-cost.ts"]) assert.doesNotMatch(code(f), /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe|\$transaction)\(/, `${f} is read-only`);
  });
});
