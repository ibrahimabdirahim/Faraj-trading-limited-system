// The system-wide Central Stock Price rule:
//
//   Central Stock Price = (availableStockValue + newStockValue) / (availableQuantity + newQuantity)
//
// ONE formula (lib/centralStockPrice.ts) → ONE engine (lib/stockCosting.ts walks every stock
// event through it) → ONE reader (getWarehouseStockRowsForWarehouses, lib/distribution.ts) that
// every page, dashboard figure, report and export consumes. The UI only displays server values.
// tests/centralStockWeightedAverage.test.ts covers the engine's event rules (dates, outflows,
// goods-received pricing); this file pins the formula itself and the cross-module consistency.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { calculateCentralStockPrice } from "../lib/centralStockPrice";
import { computeMovingAverageCosts, type StockCostEvent } from "../lib/stockCosting";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getManagementSummary } from "../lib/managementSummary";
import { getReportTable } from "../lib/reports";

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
const DAY = 86_400_000;

describe("calculateCentralStockPrice — the formula", () => {
  test("TEST 1: (1,000,000 + 600,000) / (100 + 50) = 10,666.666… — full precision, no rounding", () => {
    const price = calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 1_000_000, newQuantity: 50, newStockValue: 600_000 });
    assert.equal(price, 1_600_000 / 150);
    assert.ok(Math.abs(price - 10_666.666666666666) < 1e-9);
    assert.notEqual(price, Math.round(price), "never rounded inside the business calculation");
  });

  test("TEST 2: nothing available, 100 new worth 500,000 = 5,000/unit", () => {
    assert.equal(calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 100, newStockValue: 500_000 }), 5_000);
  });

  test("TEST 3: 100 available worth 500,000, nothing new = 5,000/unit (unchanged)", () => {
    assert.equal(calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 500_000, newQuantity: 0, newStockValue: 0 }), 5_000);
  });

  test("TEST 4: weighted by QUANTITY — never the simple average of the two prices", () => {
    // 900 units @ 1,000 already on hand; 100 new units @ 2,000.
    const price = calculateCentralStockPrice({ availableQuantity: 900, availableStockValue: 900 * 1_000, newQuantity: 100, newStockValue: 100 * 2_000 });
    assert.equal(price, 1_100);
    assert.notEqual(price, (1_000 + 2_000) / 2, "(old price + new price) / 2 = 1,500 is WRONG");
    // …and the mirror image lands near the other price.
    assert.equal(calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 100 * 1_000, newQuantity: 900, newStockValue: 900 * 2_000 }), 1_900);
  });

  test("TEST 5: zero total quantity is safe — the price is simply unchanged (currentPrice, or 0), never NaN/Infinity", () => {
    const zero = { availableQuantity: 0, availableStockValue: 0, newQuantity: 0, newStockValue: 0 };
    assert.equal(calculateCentralStockPrice(zero), 0);
    assert.equal(calculateCentralStockPrice({ ...zero, currentPrice: 4_200 }), 4_200, "an empty shelf keeps its last price until the next receipt");
    for (const bad of [{ ...zero, newStockValue: 999 }, { availableQuantity: -5, availableStockValue: 0, newQuantity: 5, newStockValue: 100 }, { ...zero, newQuantity: NaN }, { ...zero, newQuantity: Infinity, newStockValue: 1 }]) {
      const p = calculateCentralStockPrice({ ...bad, currentPrice: 7 });
      assert.ok(Number.isFinite(p), `finite for ${JSON.stringify(bad)}`);
      assert.equal(p, 7);
    }
  });

  test("TEST 6: receipt 1 + receipt 2 + receipt 3, applied one after another, equals the single combined calculation", () => {
    const receipts = [{ q: 100, v: 1_000_000 }, { q: 50, v: 600_000 }, { q: 250, v: 3_100_000 }];
    let qty = 0, price = 0;
    for (const r of receipts) {
      price = calculateCentralStockPrice({ availableQuantity: qty, availableStockValue: qty * price, newQuantity: r.q, newStockValue: r.v, currentPrice: price });
      qty += r.q;
    }
    const combined = calculateCentralStockPrice({ availableQuantity: 0, availableStockValue: 0, newQuantity: 400, newStockValue: 4_700_000 });
    assert.equal(combined, 11_750);
    assert.ok(Math.abs(price - combined) < 1e-9, `${price} vs ${combined}`);
    // The engine, fed the same three receipts as events, gives the same answer.
    const events: StockCostEvent[] = receipts.map((r, i) => ({ productId: "P", at: (i + 1) * DAY, order: i, quantity: r.q, cost: { native: r.v / r.q, cdf: r.v / r.q, usd: 0 } }));
    assert.ok(Math.abs(computeMovingAverageCosts(events).get("P")!.unitCost.native - combined) < 1e-9);
  });

  test("an outflow never re-prices: stock leaves AT the current price, and the next receipt averages against what is LEFT (no double counting)", () => {
    const events: StockCostEvent[] = [
      { productId: "P", at: 1 * DAY, order: 1, quantity: 100, cost: { native: 10_000, cdf: 10_000, usd: 0 } },
      { productId: "P", at: 2 * DAY, order: 2, quantity: -60 },
      { productId: "P", at: 3 * DAY, order: 3, quantity: 50, cost: { native: 12_000, cdf: 12_000, usd: 0 } },
    ];
    const result = computeMovingAverageCosts(events).get("P")!;
    // available = 40 @ 10,000 = 400,000; new = 50 @ 12,000 = 600,000 → 1,000,000 / 90.
    assert.equal(result.quantity, 90);
    assert.equal(result.unitCost.native, calculateCentralStockPrice({ availableQuantity: 40, availableStockValue: 400_000, newQuantity: 50, newStockValue: 600_000 }));
    assert.ok(Math.abs(result.unitCost.native - 11_111.111111111111) < 1e-9);
  });

  test("TEST 8: each valuation currency is averaged on its OWN values — the formula converts nothing", () => {
    // Two receipts whose USD cost came from two DIFFERENT stored purchase rates (2,500 and 2,800).
    const events: StockCostEvent[] = [
      { productId: "P", at: 1 * DAY, order: 1, quantity: 100, cost: { native: 10_000, cdf: 10_000, usd: 10_000 / 2_500 } },
      { productId: "P", at: 2 * DAY, order: 2, quantity: 100, cost: { native: 14_000, cdf: 14_000, usd: 14_000 / 2_800 } },
    ];
    const c = computeMovingAverageCosts(events).get("P")!.unitCost;
    assert.equal(c.cdf, 12_000);
    assert.equal(c.usd, (100 * 4 + 100 * 5) / 200, "USD = 4.5: averaged from each receipt's own already-converted USD cost");
    assert.notEqual(c.usd, c.cdf / 2_800, "never re-derived from the CDF average through a single rate");
    assert.doesNotMatch(read("lib/centralStockPrice.ts").replace(/^\s*\/\/.*$/gm, ""), /rate|convert|exchange|USD|CDF/i, "the formula file knows nothing about currencies or rates");
  });
});

describe("ONE formula, ONE engine, ONE reader — nothing else derives a Central Stock price", () => {
  const walk = (dir: string, out: string[] = []) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel); } return out; };
  const code = (f: string) => read(f).replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

  test("the formula is written once; the engine, the goods-received lot price and the Branch Stock carrying average all call it", () => {
    const users = [...walk("lib"), ...walk("app"), ...walk("components"), ...walk("scripts")].filter((f) => /calculateCentralStockPrice\(/.test(code(f))).sort();
    // 2026-10-07: lib/branchStockValuation.ts reuses the same formula (Σ value ÷ Σ quantity) for a branch's costed pool — reuse, not a copy.
    assert.deepEqual(users, ["lib/branchStockValuation.ts", "lib/centralStockPrice.ts", "lib/distribution.ts", "lib/stockCosting.ts"]);
    assert.doesNotMatch(code("lib/branchStockValuation.ts"), /\) \/ \(|\/ chosen\.qty|value \/ qty/, "no copy of the division there either");
    assert.doesNotMatch(code("lib/stockCosting.ts"), /\/ total\b|\) \/ \(/, "the engine no longer carries its own copy of the division");
    assert.doesNotMatch(code("lib/distribution.ts"), /sum\.(native|cdf|usd) \/ qty/, "nor does the lot-price calculation");
  });

  test("the engine is fed from one loader and read through one function; no page, component, report or script re-implements it", () => {
    const all = [...walk("lib"), ...walk("app"), ...walk("components"), ...walk("scripts")];
    assert.deepEqual(all.filter((f) => /computeMovingAverageCosts\(/.test(code(f))).sort(), ["lib/distribution.ts", "lib/stockCosting.ts"]);
    const simpleAverage = /\(\s*\w*([pP]rice|[cC]ost)\w*\s*\+\s*\w*([pP]rice|[cC]ost)\w*\s*\)\s*\/\s*2/;
    assert.deepEqual(all.filter((f) => simpleAverage.test(code(f))), [], "no (oldPrice + newPrice) / 2 anywhere");
    // Client code never computes a stock price: no component divides a value by a quantity.
    const clientDivision = /([vV]alue|[cC]ost|[tT]otal)\w*\s*\/\s*\w*([qQ]uantity|[qQ]ty|available)\b/;
    assert.deepEqual(walk("components").filter((f) => /inventory|warehouse|dashboard/i.test(f) && clientDivision.test(code(f))), []);
  });

  test("SCOPE (2026-10-08 owner rule): the after-Central forms pre-fill from the CURRENT Central Stock price through the canonical reader — never by computing the formula themselves; the Purchase form keeps the last purchase price", () => {
    assert.match(read("lib/centralStockPrice.ts"), /ALSO the DEFAULT transaction price the[\s\S]{0,40}after-Central forms pre-fill/);
    const afterCentral = ["components/customers/SaleProductLines.tsx", "components/branches/accounts/RecordBranchDispatchForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx"];
    for (const f of [...afterCentral, "lib/productDefaultPrice.ts"]) assert.doesNotMatch(code(f), /calculateCentralStockPrice|computeMovingAverageCosts/, `${f} never computes the price itself`);
    for (const f of afterCentral) assert.match(code(f), /centralUnitCost|centralProductPrice|defaultCentralPriceIn/, `${f} pre-fills from the Central Stock price`);
    for (const f of afterCentral) assert.doesNotMatch(code(f), /lastPurchasePrice \?\?|savedProductPrice\(|defaultUnitPriceIn\(/, `${f} no longer pre-fills from the last purchase price`);
    // Before Central: the Purchase form has no price autofill (the price IS the input) and Declarer Dispatch prices from its declarer landed cost — neither reads a Central price.
    for (const f of ["components/suppliers/RecordPurchaseForm.tsx", "components/suppliers/TransactionProductLines.tsx", "components/suppliers/DeclarerDispatchForm.tsx"]) assert.doesNotMatch(code(f), /centralUnitCost|defaultCentralPriceIn|getCentralStockPrices/, `${f}: before Central, never the Central price`);
    assert.match(code("components/suppliers/DeclarerDispatchForm.tsx"), /unitCost: opt\?\.landedCost \?\? 0/);
    assert.match(code("lib/distribution.ts"), /export async function getCentralStockPrices\(/);
    assert.match(code("lib/distribution.ts"), /export async function getLatestPurchasePriceByProduct\(/);
  });

  test("Declarer Stock is a separate pool: its unit cost comes from its own remaining FIFO purchase layers (lib/declarerFifo.ts), never routed through the Central Stock Price", () => {
    const declarers = read("lib/declarers.ts");
    assert.match(declarers, /NOT the Central Stock Price \(lib\/centralStockPrice\.ts\) and deliberately not routed through it/);
    assert.doesNotMatch(code("lib/declarers.ts"), /calculateCentralStockPrice|computeMovingAverageCosts/);
    assert.match(code("lib/declarers.ts"), /replayFifo\(v\.inflows, v\.outflows, v\.reprices\)/, "per declarer + product, the one canonical FIFO engine (2026-11-16)");
    assert.doesNotMatch(code("lib/declarerFifo.ts"), /calculateCentralStockPrice|computeMovingAverageCosts|centralStockPrice/, "the FIFO engine never calls the Central Stock rule");
    // The company-wide Declarer Stock row (getAllDeclarerStockRows) blends several declarers'
    // OWN averages as total value ÷ total quantity — a consolidation of already-final figures,
    // not a price engine; it is the only place that division appears.
    assert.equal(code("lib/declarers.ts").split("t.value / t.quantity").length - 1, 1);
    assert.doesNotMatch(code("lib/declarerStockCost.ts"), /calculateCentralStockPrice|computeMovingAverageCosts/, "the two rules never call each other");
  });
});

describe("TEST 7 + cross-module consistency — real database", () => {
  test("historical purchases stay included, and Inventory, the Central Stock Report, the General Report / dashboard total all show the SAME price and value", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const tag = `[test] csp ${Date.now()}-${Math.random()}`;
    const supplier = await prisma.supplier.create({ data: { name: tag } });
    const product = await prisma.product.create({ data: { name: `${tag} product`, unit: "Unit", status: "Active", baseCost: 1, currency: "CDF", openingQuantity: 0 } });
    const buy = (quantity: number, unitCost: number, date: string, exchangeRate: number) =>
      prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: new Date(date), totalAmount: quantity * unitCost, currency: "CDF", exchangeRate, lines: { create: [{ productId: product.id, productName: "x", quantity, unitCost, lineTotal: quantity * unitCost }] } } });
    const rowOf = async () => ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === product.id)!;
    try {
      const dashBefore = (await getManagementSummary()).centralStock;
      await buy(100, 10_000, "2024-03-01", 2_500); // a HISTORICAL purchase, two years before today
      const first = await rowOf();
      assert.deepEqual([first.available, first.unitCost, first.stockValue], [100, 10_000, 1_000_000], "TEST 2 through the real loader");

      await buy(50, 12_000, "2026-09-20", 2_800); // a new receipt
      const row = await rowOf();
      const expectedPrice = calculateCentralStockPrice({ availableQuantity: 100, availableStockValue: 1_000_000, newQuantity: 50, newStockValue: 600_000 });
      assert.equal(row.available, 150, "the historical 100 are still counted — nothing restarts from zero");
      assert.ok(Math.abs(row.unitCost - expectedPrice) < 1e-9, "TEST 1 through the real loader: 10,666.67");
      assert.ok(Math.abs(row.stockValue - 1_600_000) < 1e-6, "value = available × price = available value + new value, never double counted");
      // USD: each purchase converted at its OWN stored rate (2,500 then 2,800), then averaged by quantity.
      const expectedUsdValue = 100 * (10_000 / 2_500) + 50 * (12_000 / 2_800);
      assert.ok(Math.abs(row.stockValueUsd - expectedUsdValue) < 1e-6, `${row.stockValueUsd} vs ${expectedUsdValue}`);

      // Central Stock Report (also what its PDF / Excel / CSV exports render).
      const report = await getReportTable("central-stock", {});
      const cells = report.rows[report.rowIds!.indexOf(product.id)];
      assert.ok(Math.abs(Number(cells[2]) - row.stockValueCdf) < 1e-6 && Math.abs(Number(cells[1]) - row.stockValueUsd) < 1e-6, "report row = inventory row");
      // General Report / dashboard Central Stock total moved by exactly this product's value.
      const dashAfter = (await getManagementSummary()).centralStock;
      assert.ok(Math.abs(dashAfter.cdf - dashBefore.cdf - row.stockValueCdf) < 1e-3, "dashboard/General Report CDF");
      assert.ok(Math.abs(dashAfter.usd - dashBefore.usd - row.stockValueUsd) < 1e-6, "dashboard/General Report USD");
      // Nothing about the historical rows was rewritten.
      const stored = await prisma.supplierPurchase.findMany({ where: { supplierId: supplier.id }, orderBy: { date: "asc" }, include: { lines: true } });
      assert.deepEqual(stored.map((p) => [p.exchangeRate, p.lines[0].quantity, p.lines[0].unitCost]), [[2_500, 100, 10_000], [2_800, 50, 12_000]]);
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});
