// GLOBAL rule (2026-09-22), for EVERY product and EVERY declarer:
//
//   Declarer Unit Cost  = the product's Base Cost          (lib/declarerStockCost.ts)
//   Declarer Stock Value = Declarer Quantity × Declarer Unit Cost
//
// Found in production on product AFRICA (Base Cost 28,854 FC, screen showed 28,040 FC): the
// Declarer Stock "Unit Cost" was the quantity-weighted LANDED cost of that declarer's purchases —
// computed, never stored — and the Stock Value came from a different, two-currency pool, so
// 101,126,113 ÷ 3,576 = 28,279 did not even equal the 28,040 beside it.
//
// Three concepts stay separate: Product Base Cost (the product form), Declarer Unit Cost (this
// rule), Central Stock Price (lib/centralStockPrice.ts, weighted average). The REAL landed cost is
// kept as an informational figure and is still what a Declarer Dispatch snapshots — the true cost
// at which goods enter Central Stock — so Central Stock valuation is untouched.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { declarerUnitCost, declarerStockValue } from "../lib/declarerStockCost";
import { getDeclarerStockRows, getAllDeclarerStockRows, getDeclarerStockByDeclarer, getDeclarerProductStockDetail, getDeclarerStockOptions } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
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

async function world() {
  const tag = `[test] duc ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const supplier = await prisma.supplier.create({ data: { name: tag } });
  const driver = await prisma.driver.create({ data: { name: tag, driverNo: "" } });
  const declarerIds: string[] = [], productIds: string[] = [];
  const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); declarerIds.push(d.id); return d.id; };
  const product = async (n: string, baseCost: number, currency = "CDF") => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", baseCost, currency } }); productIds.push(p.id); return p.id; };
  const buy = (declarerId: string, productId: string, quantity: number, unitCost: number, declarationFee: number, currency = "CDF", exchangeRate: number | null = 2_290, date = "2026-08-01") =>
    prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId, date: new Date(date), totalAmount: quantity * unitCost, currency, exchangeRate, lines: { create: [{ productId, productName: "x", quantity, unitCost, declarationFee, lineTotal: quantity * unitCost }] } } });
  const cleanup = async () => {
    await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: { in: declarerIds } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
    await prisma.declarer.deleteMany({ where: { id: { in: declarerIds } } });
    await prisma.driver.delete({ where: { id: driver.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
  };
  return { declarer, product, buy, cleanup, driverId: driver.id, supplierId: supplier.id };
}

describe("the canonical helper (pure) — generic, currency-preserving, full precision", () => {
  test("TEST 2/4: every product resolves to ITS OWN base cost in ITS OWN currency; nothing is product-specific", () => {
    for (const [baseCost, currency] of [[28_854, "CDF"], [35_000, "CDF"], [12_500, "CDF"], [42_750, "CDF"], [12.75, "USD"], [0.333333, "USD"]] as const) {
      assert.deepEqual(declarerUnitCost({ baseCost, currency }, { landedCost: 99, currency: "CDF" }), { unitCost: baseCost, currency, source: "product-base-cost" });
    }
    assert.deepEqual(declarerUnitCost({ baseCost: 0, currency: "CDF" }, { landedCost: 28_040, currency: "CDF" }), { unitCost: 28_040, currency: "CDF", source: "landed-cost-fallback" }, "no base cost set → the real landed cost, flagged");
    assert.deepEqual(declarerUnitCost(null), { unitCost: 0, currency: "CDF", source: "landed-cost-fallback" });
  });

  test("TEST 5/8: value = quantity × unit cost at full precision; the other currency ONLY via the rate passed in, 0 when there is none", () => {
    assert.deepEqual(declarerStockValue(3_576, { unitCost: 28_854, currency: "CDF" }, 2_290), { native: 103_181_904, cdf: 103_181_904, usd: 103_181_904 / 2_290 });
    assert.deepEqual(declarerStockValue(10, { unitCost: 12.75, currency: "USD" }, 2_500), { native: 127.5, cdf: 318_750, usd: 127.5 });
    assert.deepEqual(declarerStockValue(10, { unitCost: 100, currency: "CDF" }, null), { native: 1_000, cdf: 1_000, usd: 0 }, "no rate → never invented");
    assert.equal(declarerStockValue(-5, { unitCost: 100, currency: "CDF" }, null).native, -500, "a deficit stays a deficit");
    assert.doesNotMatch(code("lib/declarerStockCost.ts"), /prisma|server-only|28_?854|AFRICA|name ===|productId ===/i, "pure, and no product-specific value or condition");
  });
});

describe("real database — AFRICA-shaped data, many products, many declarers, every surface", () => {
  test("TEST 1/3/5/7/9: base cost 28,854 while purchases averaged 28,040 (+ a USD batch) → unit cost 28,854 and value 3,576 × 28,854 everywhere", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const prince = await w.declarer("Prince"), second = await w.declarer("Second");
      const africa = await w.product("AFRICA", 28_854), b = await w.product("B", 35_000), c = await w.product("C", 12_500), d = await w.product("D", 42.75, "USD");
      const dashBefore = (await getManagementSummary()).declarerStock;
      // Prince × AFRICA: CDF purchases whose landed cost averages exactly 28,040, plus a minority USD batch.
      await w.buy(prince, africa, 2_000, 27_500, 500);   // landed 28,000
      await w.buy(prince, africa, 1_000, 27_620, 500);   // landed 28,120  → (2000×28000 + 1000×28120)/3000 = 28,040
      await w.buy(prince, africa, 576, 12.5, 0.2, "USD", 2_300);
      await w.buy(prince, b, 100, 30_000, 1_000);
      await w.buy(prince, c, 40, 11_000, 200);
      await w.buy(prince, d, 10, 40, 1, "USD", 2_290);
      await w.buy(second, africa, 500, 26_000, 400);     // another declarer, same product, different landed cost

      const rate = (await getCurrentExchangeRate())?.rate ?? null;
      const rows = await getDeclarerStockRows(prince);
      const row = rows.find((r) => r.productId === africa)!;
      assert.deepEqual([row.quantity, row.unitCost, row.currency, row.unitCostSource], [3_576, 28_854, "CDF", "product-base-cost"]);
      assert.equal(row.stockValue, 3_576 * 28_854, "103,181,904 FC");
      assert.equal(row.stockValueCdf, row.quantity * row.unitCost, "unit cost × quantity = stock value — the old 28,040-vs-28,279 mismatch is gone");
      assert.deepEqual([row.landedCost, row.landedCurrency], [28_040, "CDF"], "the real landed cost is still available, as information");
      assert.equal(row.stockValueUsd, declarerStockValue(3_576, row, rate).usd);

      // TEST 2: every product its own base cost.
      assert.deepEqual(rows.filter((r) => [b, c, d].includes(r.productId)).map((r) => [r.unitCost, r.currency]).sort(), [[12_500, "CDF"], [35_000, "CDF"], [42.75, "USD"]].sort());
      // TEST 8: a USD product stays in USD.
      const usdRow = rows.find((r) => r.productId === d)!;
      assert.deepEqual([usdRow.stockValue, usdRow.stockValueUsd, usdRow.stockValueCdf], [427.5, 427.5, declarerStockValue(10, usdRow, rate).cdf]);
      // TEST 3: another declarer, same product → the same unit cost.
      assert.equal((await getDeclarerStockRows(second)).find((r) => r.productId === africa)!.unitCost, 28_854);

      // TEST 9: every view reads the same figure.
      const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === prince)!.rows.find((r) => r.productId === africa)!;
      const detail = (await getDeclarerProductStockDetail(prince, africa))!;
      const all = (await getAllDeclarerStockRows()).rows.find((r) => r.productId === africa)!;
      const report = await getReportTable("declarer-stock", {});
      const reportRow = report.rows.find((r) => String(r[0]).includes("Prince") && String(r[0]).includes("AFRICA"))!;
      assert.deepEqual([group.unitCost, detail.unitCost, all.unitCost], [28_854, 28_854, 28_854], "Inventory pop-up, product detail, all-declarers total");
      assert.deepEqual([detail.stockValue, Number(reportRow[2])], [3_576 * 28_854, 3_576 * 28_854], "detail + Declarer Stock report (and its PDF/Excel/CSV exports)");
      assert.equal(all.quantity, 4_076);
      assert.equal(all.stockValue, 4_076 * 28_854, "both declarers' AFRICA at the one product price");
      const audit = (await auditDeclarerUnitCosts()).rows.find((r) => r.productId === africa && r.declarer.includes("Prince"))!;
      assert.deepEqual([audit.baseCost, audit.unitCost, audit.landedCost, audit.differenceVsLanded], [28_854, 28_854, 28_040, 814], "the audit script reports the −814 the screen used to show");
      // Dashboard / General Report declarer-stock value moved by exactly the new valuation.
      const dashAfter = (await getManagementSummary()).declarerStock;
      const expectedCdf = [...rows, ...(await getDeclarerStockRows(second))].reduce((a, r) => a + r.stockValueCdf, 0);
      assert.ok(Math.abs(dashAfter.cdf - dashBefore.cdf - expectedCdf) < 1e-3);

      // TEST 1/7: nothing stored was touched.
      assert.equal((await prisma.product.findUnique({ where: { id: africa } }))!.baseCost, 28_854);
      const lines = await prisma.supplierPurchaseLine.findMany({ where: { productId: africa, purchase: { declarerId: prince } }, orderBy: { quantity: "desc" } });
      assert.deepEqual(lines.map((l) => [l.quantity, l.unitCost, l.declarationFee]), [[2_000, 27_500, 500], [1_000, 27_620, 500], [576, 12.5, 0.2]]);
    } finally { await w.cleanup(); }
  });

  test("TEST 6: Central Stock stays separate — a Declarer Dispatch still snapshots the REAL landed cost, and the Central Stock Price is the weighted average of that, never the base cost", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const central = await getCentralBranch();
    if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const prince = await w.declarer("Prince"), p = await w.product("SEPARATE", 28_854);
      await w.buy(prince, p, 100, 27_500, 540); // landed 28,040
      const option = (await getDeclarerStockOptions(prince)).find((o) => o.productId === p)!;
      assert.deepEqual([option.landedCost, option.currency], [28_040, "CDF"], "the dispatch form / createDeclarerDispatch snapshot = real landed cost");
      // Two approved dispatches into Central Stock at two real landed costs.
      await prisma.declarerDispatch.create({ data: { declarerId: prince, driverId: w.driverId, date: new Date("2026-08-05"), status: "approved", locked: true, lines: { create: [{ productId: p, quantity: 60, unitCost: 28_040, currency: "CDF" }] } } });
      await prisma.declarerDispatch.create({ data: { declarerId: prince, driverId: w.driverId, date: new Date("2026-08-06"), status: "approved", locked: true, lines: { create: [{ productId: p, quantity: 20, unitCost: 30_000, currency: "CDF" }] } } });
      const centralRow = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((r) => r.productId === p)!;
      assert.equal(centralRow.available, 80);
      assert.equal(centralRow.unitCost, (60 * 28_040 + 20 * 30_000) / 80, "Central Stock Price = (available value + new value) / (available qty + new qty) = 28,530");
      assert.notEqual(centralRow.unitCost, 28_854, "never the Product Base Cost");
      const left = (await getDeclarerStockRows(prince)).find((r) => r.productId === p)!;
      assert.deepEqual([left.quantity, left.unitCost, left.stockValue], [20, 28_854, 20 * 28_854], "what the declarer still holds is at the base cost");
    } finally { await w.cleanup(); }
  });

  test("a product with NO base cost keeps a real value: it falls back to its landed cost, and says so", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await world();
    try {
      const dcl = await w.declarer("NoBase"), p = await w.product("NOBASE", 0);
      await w.buy(dcl, p, 10, 1_000, 50);
      const row = (await getDeclarerStockRows(dcl)).find((r) => r.productId === p)!;
      assert.deepEqual([row.unitCost, row.unitCostSource, row.stockValue], [1_050, "landed-cost-fallback", 10_500]);
    } finally { await w.cleanup(); }
  });
});

describe("TEST 8/10 — one source, no product-specific logic, screens display the server value", () => {
  test("the unit cost is produced ONLY by lib/declarerStockCost.ts; no screen shows the landed cost as the unit cost", () => {
    const walk = (dir: string, out: string[] = []) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel); } return out; };
    const all = [...walk("lib"), ...walk("app"), ...walk("components"), ...walk("scripts")];
    assert.deepEqual(all.filter((f) => /declarerUnitCost\(/.test(code(f))).sort(), ["lib/declarerStockCost.ts", "lib/declarers.ts"]);
    const declarers = code("lib/declarers.ts");
    assert.doesNotMatch(declarers, /stockValue: quantity \* landedCost|unitCost: t\.value \/ t\.quantity|landedValueCdf|avgLandedUnitCost/, "the old valuations are gone");
    assert.match(declarers, /const cost = declarerUnitCost\(baseCostByProduct\.get\(productId\), \{ landedCost, currency: landedCurrency \}\);/);
    assert.match(code("components/inventory/DeclarerStockGroupModal.tsx"), /unitMoney\(r\.unitCost, r\.currency/);
    assert.doesNotMatch(code("components/inventory/DeclarerStockGroupModal.tsx"), /landedCost/);
    assert.match(code("components/inventory/DeclarerStockDetailModal.tsx"), /unitMoney\(detail\.unitCost, cur\(detail\.currency\)\)/);
    for (const f of all) assert.doesNotMatch(code(f), /name === "AFRICA"|28_?854/, `${f}: no product-specific price`);
    // Product Base Cost is only ever written by the product form's two actions.
    const writers = all.filter((f) => /baseCost: input\.baseCost/.test(code(f)));
    assert.deepEqual(writers, ["app/actions.ts"]);
  });

  test("transaction pricing is untouched: last-purchase-price pre-fills and the read-only audit scripts", () => {
    assert.match(code("lib/distribution.ts"), /export async function getLatestPurchasePriceByProduct\(/);
    for (const f of ["lib/productDefaultPrice.ts", "components/branches/accounts/RecordBranchDispatchForm.tsx", "components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"]) assert.doesNotMatch(code(f), /declarerUnitCost|declarerStockCost/, f);
    for (const f of ["scripts/audit-declarer-unit-cost.ts", "scripts/trace-declarer-stock-cost.ts"]) assert.doesNotMatch(code(f), /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe|\$transaction)\(/, `${f} is read-only`);
  });
});
