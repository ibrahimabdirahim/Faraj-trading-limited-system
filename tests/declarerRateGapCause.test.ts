// 2026-10-20 "Declarer Stock — unavailable USD valuation names its verified cause". Production evidence: every
// Opening Goods line saved before 2026-10-19 has no exchange rate, which blanks the product's USD value BY DESIGN.
// These tests pin that the app now says WHICH kind of record lacks the rate (and the supported correction), for
// each source, while every figure, row, quantity and rule stays exactly as before (no invented/current-rate fallback).
import { getActiveFinanceRate } from "../lib/rateResolution";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";
import { landedCostInOtherCurrency, declarerValuationIn, valuationCell, rateGapLabel, rateGapExplanation } from "../lib/declarerStockCost";
import { money } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] rgc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const ids = { supplier: "", product: "", declarers: {} as Record<string, string>, purchases: [] as string[] };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  ids.supplier = (await prisma.supplier.create({ data: { name: `${tag} s` } })).id;
  ids.product = (await prisma.product.create({ data: { name: `${tag} P`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } })).id;
  const dec = async (k: string) => (ids.declarers[k] = (await prisma.declarer.create({ data: { name: `${tag} ${k}` } })).id);
  const buy = async (d: string, date: string, q: number, rate: number | null) => { const p = await prisma.supplierPurchase.create({ data: { supplierId: ids.supplier, declarerId: d, date: new Date(date), currency: "CDF", exchangeRate: rate, totalAmount: 1, notes: tag, lines: { create: [{ productId: ids.product, productName: "x", quantity: q, unitCost: 1000, lineTotal: q * 1000, declarationFee: 0 }] } }, select: { id: true } }); ids.purchases.push(p.id); };
  const A = await dec("A valued"), B = await dec("B opening no rate"), C = await dec("C purchase no rate"), D = await dec("D price change no rate"), E = await dec("E opening + purchase no rate");
  await buy(A, "2026-09-01T00:00:00Z", 10, 2800);
  await prisma.declarerOpeningStock.create({ data: { declarerId: B, productId: ids.product, quantity: 7, unitCost: 900, currency: "CDF", goodsValue: 6300, date: new Date("2026-08-01T00:00:00Z") } }); // exchangeRate omitted = null (the production case)
  await buy(C, "2026-09-01T00:00:00Z", 10, null);
  await buy(D, "2026-09-01T00:00:00Z", 10, null); // superseded by the price change below → must NOT be named as a cause
  await prisma.stockPriceChange.create({ data: { productId: ids.product, declarerId: D, unitCost: 1200, currency: "CDF", previousUnitCost: 1000, quantity: 10, date: new Date("2026-09-10T00:00:00Z") } });
  await prisma.declarerOpeningStock.create({ data: { declarerId: E, productId: ids.product, quantity: 4, unitCost: 900, currency: "CDF", goodsValue: 3600, date: new Date("2026-08-01T00:00:00Z") } });
  await buy(E, "2026-09-02T00:00:00Z", 6, null);
});
after(async () => {
  if (dbAvailable) {
    const d = Object.values(ids.declarers);
    await prisma.stockPriceChange.deleteMany({ where: { declarerId: { in: d } } }); await prisma.declarerOpeningStock.deleteMany({ where: { declarerId: { in: d } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: ids.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: ids.purchases } } });
    await prisma.declarer.deleteMany({ where: { id: { in: d } } }); await prisma.product.deleteMany({ where: { id: ids.product } }); await prisma.supplier.deleteMany({ where: { id: ids.supplier } });
  }
  await prisma.$disconnect();
});
const mine = async () => (await getDeclarerStockByDeclarer()).filter((g) => g.declarerName.startsWith(tag));
const by = (g: Awaited<ReturnType<typeof mine>>, k: string) => g.find((x) => x.declarerName === `${tag} ${k}`)!;

describe("the unavailable USD valuation names its cause (real database)", () => {
  test("every declarer is still listed in both views with identical quantities — only the valuation differs", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const g = await mine();
    assert.deepEqual(g.map((x) => [x.declarerName.slice(tag.length + 1), x.rows.length, x.totalQuantity]), [["A valued", 1, 10], ["B opening no rate", 1, 7], ["C purchase no rate", 1, 10], ["D price change no rate", 1, 10], ["E opening + purchase no rate", 1, 10]]);
    assert.deepEqual(g.map((x) => x.valueIn.CDF.complete), [true, true, true, true, true], "CDF always valued");
    // 2026-11-17: with an active Finance rate every declarer is valued (rate-less lines as flagged Finance-rate estimates); with none, only the declarer with a rate on every line is.
    const fb = await getActiveFinanceRate();
    assert.deepEqual(g.map((x) => x.valueIn.USD.complete), fb ? [true, true, true, true, true] : [true, false, false, false, false], fb ? "USD: all valued — the rate-less ones at the Finance rate (estimated)" : "USD: only the declarer with a rate on every line");
  });

  test("the cause is the right kind of record for each production-shaped case; the valued declarer has none", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const g = await mine();
    assert.deepEqual(by(g, "A valued").rows[0].rateGap, []);
    assert.deepEqual(by(g, "B opening no rate").rows[0].rateGap, ["opening"], "the production case: Opening Goods saved before the rate column existed");
    assert.deepEqual(by(g, "C purchase no rate").rows[0].rateGap, ["purchase"]);
    assert.deepEqual(by(g, "D price change no rate").rows[0].rateGap, ["purchase"], "2026-11-16 FIFO: a Set New Price record no longer restarts the pool, so the missing rate is the PURCHASE layer beneath it");
    assert.deepEqual([...by(g, "E opening + purchase no rate").rows[0].rateGap].sort(), ["opening", "purchase"]);
    const fb = await getActiveFinanceRate();
    if (fb) assert.ok(by(g, "B opening no rate").valueIn.USD.estimatedRows >= 1, "with a Finance rate the gap is carried as an ESTIMATED row, not a missing source"); else assert.deepEqual(by(g, "B opening no rate").valueIn.USD.missingSources, ["opening"], "carried to the declarer's total cell");
  });

  test("no figure changed and nothing was invented: native values are exact, the other-currency value is null, never a current-rate guess", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const g = await mine();
    assert.equal(by(g, "B opening no rate").valueIn.CDF.total, 6_300, "7 × 900 CDF");
    assert.equal(by(g, "B opening no rate").rows[0].valueAtPurchaseRates.USD, null);
    const fb = await getActiveFinanceRate();
    if (fb) assert.ok(Math.abs(by(g, "B opening no rate").valueIn.USD.total - 6_300 / fb) < 1e-6); else assert.equal(by(g, "B opening no rate").valueIn.USD.total, 0, "an incomplete valuation is shown as unavailable, never a partial number");
    assert.equal(by(g, "A valued").valueIn.USD.total, 10_000 / 2_800, "10 × 1,000 CDF at its own 2,800");
  });
});

describe("the wording (pure)", () => {
  test("labels and explanations per source, with the supported correction and never 'use today's rate'", () => {
    assert.equal(rateGapLabel(["opening"]), "no Opening Goods rate"); assert.equal(rateGapLabel(["purchase"]), "no purchase rate"); assert.equal(rateGapLabel(["priceChange"]), "no price rate");
    assert.equal(rateGapLabel(["opening", "purchase"]), "no recorded rate"); assert.equal(rateGapLabel([]), "no recorded rate");
    assert.match(rateGapExplanation(["opening"]), /Opening Goods have no recorded exchange rate — enter the real rate on the Opening Goods in Edit Declarer/);
    assert.match(rateGapExplanation(["purchase"]), /enter that purchase's real rate in Edit Purchase/);
    assert.match(rateGapExplanation(["priceChange"]), /needs an authorized correction/);
    for (const s of ["opening", "purchase", "priceChange"] as const) assert.doesNotMatch(rateGapExplanation([s]), /today|current|company rate/i);
  });
  test("the cell note keeps its original sentence and appends the cause; valued cells are untouched", () => {
    const row = (v: number | null) => ({ stockValue: 1_000, currency: "CDF", valueAtPurchaseRates: { CDF: 1_000, USD: v }, rateGap: v == null ? (["opening"] as const).slice() : [] });
    const cell = valuationCell(declarerValuationIn([row(null)], "USD"), money);
    assert.equal(cell.text, "—"); assert.equal(cell.missing, true);
    assert.match(cell.note ?? "", /^1 product priced in CDF — no recorded purchase exchange rate to express it in USD/);
    assert.match(cell.note ?? "", /cause: its Opening Goods have no recorded exchange rate — enter the real rate on the Opening Goods in Edit Declarer/);
    assert.deepEqual(valuationCell(declarerValuationIn([row(0.5)], "USD"), money), { text: "$0.50", note: "includes $0.50 converted at the recorded purchase exchange rates", missing: false });
  });
  test("line sources never change the computed pool cost (same result with and without a source tag)", () => {
    const base = [{ quantity: 10, unitCost: 1_000, declarationFee: 0, transportCost: 0, currency: "CDF", exchangeRate: 2_800 }];
    const tagged = base.map((l) => ({ ...l, source: "purchase" as const }));
    assert.equal(landedCostInOtherCurrency(tagged, { currency: "CDF", poolQuantity: 10 }, "USD").unitCost, landedCostInOtherCurrency(base, { currency: "CDF", poolQuantity: 10 }, "USD").unitCost);
  });
  test("UI wiring: the dialog row's visible note and tooltip use the cause; the table keeps its pinned 'no valuation in <currency>' note and shows the cause in the tooltip", () => {
    const modal = read("components/inventory/DeclarerStockGroupModal.tsx"), table = read("components/inventory/DeclarerStockTable.tsx");
    // 2026-11-18 simplified View All: the cause moved into the small ⚠ tooltip (warn text) — the long per-row note is gone; the table itself keeps its cause tooltip
    assert.match(modal, /const warn = r\.unknownCostQuantity > 0/); assert.match(modal, /className="decl-warn" title=\{warn\}/);
    assert.match(table, /title=\{c\.note \?\? undefined\}/); assert.match(table, /no valuation in \{currency\}/);
  });
});
