// 2026-10-20 OWNER DECISION: "show the same amount in dollars" — a declarer whose other-currency value has no
// recorded historical rate is expressed at the CURRENT COMPANY RATE (marked as an estimate) instead of "—".
// Recorded purchase / Opening Goods / price rates ALWAYS win; with no company rate at all the value stays unavailable.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { declarerValuationIn, valuationCell } from "../lib/declarerStockCost";
import { money } from "../lib/format";

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const row = (stockValue: number, currency: string, purchase: number | null, company: number | null, other: "CDF" | "USD" = currency === "CDF" ? "USD" : "CDF") =>
  ({ stockValue, currency, valueAtPurchaseRates: { CDF: null, USD: null, [currency]: stockValue, [other]: purchase } as Record<"CDF" | "USD", number | null>, valueAtCompanyRate: { CDF: null, USD: null, [currency]: stockValue, [other]: company } as Record<"CDF" | "USD", number | null>, rateGap: ["opening" as const] });

describe("pure valuation (hand-calculated)", () => {
  test("a rated row keeps its recorded value; an unrated row falls back to the company rate; the total sums both and says how much is an estimate", () => {
    // 2,800,000 CDF with a recorded rate 2,800 → $1,000 exactly; 2,300,000 CDF with none, company rate 2,300 → $1,000 estimated.
    const v = declarerValuationIn([row(2_800_000, "CDF", 1_000, 1_217.39), row(2_300_000, "CDF", null, 1_000)], "USD");
    assert.equal(v.complete, true); near(v.total, 2_000); near(v.converted, 1_000); near(v.estimated, 1_000); assert.equal(v.estimatedRows, 1); assert.equal(v.unconvertibleRows, 0);
    assert.equal(valuationCell(v, money).note, "includes $1,000 converted at the recorded purchase exchange rates and $1,000 at the current company exchange rate (no recorded historical rate)");
  });
  test("the recorded rate always wins over the company rate", () => {
    const v = declarerValuationIn([row(2_800_000, "CDF", 1_000, 5_000)], "USD");
    near(v.total, 1_000); assert.equal(v.estimatedRows, 0);
  });
  test("no company rate and no recorded rate → still unavailable, never a guess; a zero stays 0; a deficit keeps its sign", () => {
    const v = declarerValuationIn([row(2_300_000, "CDF", null, null)], "USD");
    assert.equal(v.complete, false); assert.equal(v.total, 0); assert.equal(valuationCell(v, money).text, "—");
    assert.equal(declarerValuationIn([row(0, "CDF", 0, 0)], "USD").complete, true);
    near(declarerValuationIn([row(-2_300_000, "CDF", null, -1_000)], "USD").total, -1_000);
  });
  test("CDF view of a USD pool follows the same rule in the other direction ($ × rate)", () => {
    near(declarerValuationIn([row(100, "USD", null, 230_000)], "CDF").total, 230_000);
  });
});

describe("persisted records (real database, temporary tagged company rate)", () => {
  let ok = false, why = "database not reachable"; const tag = `[test] cfb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const ids = { supplier: "", product: "", rate: "", declarers: [] as string[], purchases: [] as string[] };
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    const url = process.env.DATABASE_URL ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
    ok = true;
    ids.supplier = (await prisma.supplier.create({ data: { name: `${tag} s` } })).id;
    ids.product = (await prisma.product.create({ data: { name: `${tag} P`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } })).id;
    const A = (await prisma.declarer.create({ data: { name: `${tag} A rated` } })).id, B = (await prisma.declarer.create({ data: { name: `${tag} B opening no rate` } })).id;
    ids.declarers.push(A, B);
    const p = await prisma.supplierPurchase.create({ data: { supplierId: ids.supplier, declarerId: A, date: new Date("2026-09-01T00:00:00Z"), currency: "CDF", exchangeRate: 2_800, totalAmount: 1, notes: tag, lines: { create: [{ productId: ids.product, productName: "x", quantity: 10, unitCost: 1_000, lineTotal: 10_000, declarationFee: 0 }] } }, select: { id: true } }); ids.purchases.push(p.id);
    await prisma.declarerOpeningStock.create({ data: { declarerId: B, productId: ids.product, quantity: 10, unitCost: 1_000, currency: "CDF", goodsValue: 10_000, date: new Date("2026-08-01T00:00:00Z") } });
    ids.rate = (await prisma.exchangeRate.create({ data: { rate: 2_500, effectiveAt: new Date("2099-01-01T00:00:00Z"), notes: tag } })).id; // temporary; removed in after()
  });
  after(async () => {
    if (ok) {
      await prisma.exchangeRate.deleteMany({ where: { notes: tag } }); await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: { in: ids.declarers } } });
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: ids.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: ids.purchases } } });
      await prisma.declarer.deleteMany({ where: { id: { in: ids.declarers } } }); await prisma.product.deleteMany({ where: { id: ids.product } }); await prisma.supplier.deleteMany({ where: { id: ids.supplier } });
    }
    await prisma.$disconnect();
  });
  test("both declarers show the SAME 10,000 CDF and a dollar value: A at its recorded 2,800, B (Opening Goods, no rate) at the company rate 2,500 and marked estimated", async (t) => {
    if (!ok) return t.skip(why);
    const g = (await getDeclarerStockByDeclarer()).filter((x) => x.declarerName.startsWith(tag));
    assert.deepEqual(g.map((x) => [x.declarerName.slice(tag.length + 1), x.totalQuantity, x.valueIn.CDF.total]), [["A rated", 10, 10_000], ["B opening no rate", 10, 10_000]], "identical quantities and CDF value");
    const [a, b] = g;
    near(a.valueIn.USD.total, 10_000 / 2_800); assert.equal(a.valueIn.USD.estimatedRows, 0, "recorded rate wins, not an estimate");
    near(b.valueIn.USD.total, 10_000 / 2_500); assert.equal(b.valueIn.USD.estimatedRows, 1); near(b.valueIn.USD.estimated, 4); assert.equal(b.valueIn.USD.complete, true);
    assert.deepEqual(g.map((x) => x.valueIn.USD.complete), [true, true], "every declarer valued in USD — nothing hidden or '—'");
    assert.deepEqual(b.rows[0].rateGap, ["opening"], "the cause is still recorded and shown in the tooltip");
  });
});
