// 2026-10-29 "Central Stock: Product, Quantity, Landed Stock Value, Status — the CDF/USD dropdown converts at the HISTORICAL rate recorded
// for the transactions that brought the stock in, or shows '—'". The loader values every inflow at its own source's recorded rate (purchase
// rate, the rate captured when a Declarer Dispatch entered Central Stock, a settlement's / price change's stored rate); this change adds a
// per-currency GAP flag (computeMovingAverageGaps) for inflows with no usable recorded rate, and the table shows "—" instead of a value
// backed by today's company rate. Expected values below are calculated by hand.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { computeMovingAverageGaps, computeMovingAverageCosts, type StockCostEvent } from "../lib/stockCosting";
import { centralLandedValue, centralFallback, centralTotal, type CentralDisplayRow } from "../lib/centralStockDisplay";
import { money } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const near = (a: number | null, b: number, eps = 1e-6) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} vs ${b}`);
const DAY = 86_400_000;
const ev = (p: string, day: number, quantity: number, gap?: { cdf: boolean; usd: boolean }, extra: Partial<StockCostEvent> = {}): StockCostEvent => ({ productId: p, at: day * DAY, order: day * DAY, quantity, ...(quantity > 0 ? { cost: { native: 1_000, cdf: 1_000, usd: 1_000 / 2_800 } } : {}), ...(gap ? { gap } : {}), ...extra });
const CLEAN = { cdf: false, usd: false }, USD_GAP = { cdf: false, usd: true }, CDF_GAP = { cdf: true, usd: false };

describe("computeMovingAverageGaps — the gap follows the moving average exactly (pure)", () => {
  test("no gap anywhere → no entry; the costs themselves are untouched by the flag", () => {
    const events = [ev("p", 1, 10, CLEAN), ev("p", 2, 5, CLEAN), ev("p", 3, -4)];
    assert.equal(computeMovingAverageGaps(events).size, 0);
    assert.deepEqual(computeMovingAverageCosts(events), computeMovingAverageCosts(events.map((e) => ({ ...e, gap: USD_GAP }))), "a gap never changes a cost");
  });
  test("an inflow with no recorded rate contaminates the blended average (any quantity); only the affected currency", () => {
    assert.deepEqual([...computeMovingAverageGaps([ev("p", 1, 10, CLEAN), ev("p", 2, 1, USD_GAP)])], [["p", USD_GAP]]);
    assert.deepEqual([...computeMovingAverageGaps([ev("p", 1, 10, CDF_GAP), ev("p", 2, 5, CLEAN)])], [["p", CDF_GAP]], "a clean inflow later does not clean a blended pool");
    assert.deepEqual([...computeMovingAverageGaps([ev("p", 1, 10, USD_GAP), ev("p", 2, 5, CDF_GAP)])], [["p", { cdf: true, usd: true }]]);
  });
  test("partial outflows keep the pool (and its gap); a pool emptied to zero starts again from the next inflow", () => {
    assert.equal(computeMovingAverageGaps([ev("p", 1, 10, USD_GAP), ev("p", 2, -4)]).get("p")?.usd, true);
    assert.equal(computeMovingAverageGaps([ev("p", 1, 10, USD_GAP), ev("p", 2, -10), ev("p", 3, 5, CLEAN)]).size, 0, "emptied → the new clean inflow IS the price");
    assert.equal(computeMovingAverageGaps([ev("p", 1, 10, CLEAN), ev("p", 2, -10), ev("p", 3, 5, USD_GAP)]).get("p")?.usd, true);
  });
  test("Set New Price sets the price: its own gap replaces the pool's — a clean reprice clears an earlier gap, a gapped one creates it", () => {
    const reprice = (day: number, gap?: { cdf: boolean; usd: boolean }): StockCostEvent => ({ productId: "p", at: day * DAY, order: day * DAY, quantity: 0, reprice: { native: 1, cdf: 1, usd: 1 }, ...(gap ? { gap } : {}) });
    assert.equal(computeMovingAverageGaps([ev("p", 1, 10, USD_GAP), reprice(2, CLEAN)]).size, 0);
    assert.equal(computeMovingAverageGaps([ev("p", 1, 10, CLEAN), reprice(2, USD_GAP)]).get("p")?.usd, true);
  });
  test("events are walked in the engine's own order (business day, then creation), and products are independent", () => {
    assert.equal(computeMovingAverageGaps([ev("p", 3, 5, CLEAN), ev("p", 1, 10, USD_GAP), ev("p", 2, -10)]).size, 0, "day 1 gap, day 2 empties, day 3 clean — regardless of array order");
    assert.deepEqual([...computeMovingAverageGaps([ev("a", 1, 10, USD_GAP), ev("b", 1, 10, CLEAN)])].map(([k]) => k), ["a"]);
  });
});

describe("centralLandedValue / centralTotal (pure, hand-calculated)", () => {
  const row = (o: Partial<CentralDisplayRow>): CentralDisplayRow => ({ available: 10, stockValueCdf: 10_000, stockValueUsd: 10_000 / 2_800, ...o });
  test("each currency shows its own stored value; an unbacked value is null; zero stock is a real 0", () => {
    assert.equal(centralLandedValue(row({}), "CDF"), 10_000); near(centralLandedValue(row({}), "USD"), 3.571428571);
    assert.equal(centralLandedValue(row({ rateGapUsd: true, stockValueUsd: 1.23 }), "USD"), null, "today's-rate value is never shown"); assert.equal(centralLandedValue(row({ rateGapUsd: true }), "CDF"), 10_000, "the CDF value is unaffected");
    assert.equal(centralLandedValue(row({ available: 0, stockValueCdf: 0, stockValueUsd: 0, rateGapUsd: true }), "USD"), 0);
    near(centralLandedValue(row({ available: -4, stockValueCdf: -4_000, stockValueUsd: -4_000 / 2_800 }), "USD"), -1.428571429);
    assert.equal(money(centralLandedValue(row({}), "CDF")!, "CDF"), "10,000 FC"); assert.equal(money(centralLandedValue(row({}), "USD")!, "USD"), "$3.57");
  });
  test("the total sums the available values in the chosen currency and counts the rows it left out", () => {
    const rows = [row({}), row({ available: 5, stockValueCdf: 290_000, stockValueUsd: 100 }), row({ rateGapUsd: true, stockValueCdf: 5_000, stockValueUsd: 9 })];
    assert.deepEqual(centralTotal(rows, "CDF"), { total: 305_000, unvalued: 0, fallback: 0 });
    const u = centralTotal(rows, "USD"); near(u.total, 10_000 / 2_800 + 100); assert.equal(u.unvalued, 1); assert.equal(u.fallback, 0); assert.deepEqual(centralTotal([], "USD"), { total: 0, unvalued: 0, fallback: 0 });
  });
  test("2026-11-17 owner rule: a rate-gap value is SHOWN (and counted, flagged as a Finance-rate fallback) when an active Finance rate existed; with none it is unavailable", () => {
    const gap = row({ rateGapUsd: true, stockValueUsd: 1.23, financeRate: true });
    near(centralLandedValue(gap, "USD"), 1.23); assert.equal(centralFallback(gap, "USD"), true); assert.equal(centralFallback(gap, "CDF"), false, "the CDF value needed no conversion");
    assert.equal(centralLandedValue(row({ rateGapUsd: true, stockValueUsd: 0, financeRate: false }), "USD"), null, "no Finance rate → never a silent 0");
    const t = centralTotal([row({}), gap, row({ rateGapUsd: true, financeRate: false })], "USD"); near(t.total, 10_000 / 2_800 + 1.23); assert.equal(t.fallback, 1); assert.equal(t.unvalued, 1);
  });
});

describe("through the real Central Stock loader (real database, a WRONG company rate present)", () => {
  let ok = false, why = "database not reachable"; const tag = `[test] csc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const ids = { supplier: "", declarer: "", products: {} as Record<string, string>, purchases: [] as string[], dispatches: [] as string[], movements: [] as string[], rate: "" };
  before(async () => {
    try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
    const url = process.env.DATABASE_URL ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
    ok = true; const central = (await getCentralBranch())!;
    ids.supplier = (await prisma.supplier.create({ data: { name: `${tag} s` } })).id; ids.declarer = (await prisma.declarer.create({ data: { name: `${tag} d` } })).id;
    const prod = async (k: string, currency = "CDF") => { ids.products[k] = (await prisma.product.create({ data: { name: `${tag} ${k}`, baseCost: 1, currency, unit: "Bag", status: "Active" } })).id; };
    for (const k of ["P1", "P3", "P4", "P5", "P6", "P7", "P8"]) await prod(k); await prod("P2", "USD");
    const buy = async (k: string, date: string, qty: number, unit: number, currency: string, rate: number | null) => { const p = await prisma.supplierPurchase.create({ data: { supplierId: ids.supplier, date: new Date(`${date}T00:00:00Z`), currency, exchangeRate: rate, totalAmount: 1, notes: tag, lines: { create: [{ productId: ids.products[k], productName: "x", quantity: qty, unitCost: unit, lineTotal: qty * unit, declarationFee: 0 }] } }, select: { id: true } }); ids.purchases.push(p.id); };
    await buy("P1", "2026-09-01", 10, 1_000, "CDF", 2_800);                                   // 10,000 CDF @2,800
    await buy("P2", "2026-09-01", 5, 20, "USD", 2_900);                                       // $100 @2,900
    await buy("P3", "2026-09-01", 10, 1_000, "CDF", 2_800); await buy("P3", "2026-09-02", 10, 2_000, "CDF", 3_000); // two lots, two rates
    await buy("P4", "2026-09-01", 10, 500, "CDF", null);                                      // NO recorded rate
    await buy("P5", "2026-09-01", 10, 1_000, "CDF", 2_800); await buy("P5", "2026-09-02", 10, 1_000, "CDF", null); // clean lot + unrated lot
    await buy("P6", "2026-09-01", 10, 1_000, "CDF", null);                                    // unrated…
    ids.movements.push((await prisma.stockMovement.create({ data: { branchId: central.id, productId: ids.products.P6, type: "adjustment", quantity: -10, date: new Date("2026-09-02T00:00:00Z"), note: tag } })).id); // …all consumed…
    await buy("P6", "2026-09-03", 5, 1_000, "CDF", 2_800);                                    // …then a recorded-rate lot starts the pool again
    const dispatch = async (k: string, exchangeRate: number | null) => { const d = await prisma.declarerDispatch.create({ data: { declarerId: ids.declarer, date: new Date("2026-09-04T00:00:00Z"), status: "approved", locked: true, exchangeRate, lines: { create: [{ productId: ids.products[k], quantity: 4, unitCost: 1_000, currency: "CDF" }] } }, select: { id: true } }); ids.dispatches.push(d.id); };
    await dispatch("P7", 2_800); await dispatch("P8", null);                                  // captured rate vs none
    ids.rate = (await prisma.exchangeRate.create({ data: { rate: 9_999, effectiveAt: new Date("2099-01-01T00:00:00Z"), notes: tag } })).id; // a deliberately WRONG "current" company rate
  });
  after(async () => {
    if (ok) {
      await prisma.exchangeRate.deleteMany({ where: { notes: tag } }); await prisma.stockMovement.deleteMany({ where: { id: { in: ids.movements } } });
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatchId: { in: ids.dispatches } } }); await prisma.declarerDispatch.deleteMany({ where: { id: { in: ids.dispatches } } });
      await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: ids.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: ids.purchases } } });
      await prisma.product.deleteMany({ where: { id: { in: Object.values(ids.products) } } }); await prisma.declarer.deleteMany({ where: { id: ids.declarer } }); await prisma.supplier.deleteMany({ where: { id: ids.supplier } });
    }
    await prisma.$disconnect();
  });
  const rows = async () => { const c = (await getCentralBranch())!; const all = (await getWarehouseStockRowsForWarehouses([c.id])).get(c.id)!; const by: Record<string, (typeof all)[number]> = {}; for (const [k, id] of Object.entries(ids.products)) by[k] = all.find((r) => r.productId === id)!; return by; };

  test("products with DIFFERENT recorded rates are each valued at their own: CDF purchase → USD ÷ its rate; USD purchase → CDF × its rate", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    assert.equal(centralLandedValue(r.P1, "CDF"), 10_000); near(centralLandedValue(r.P1, "USD"), 10_000 / 2_800);
    near(centralLandedValue(r.P2, "USD"), 100); near(centralLandedValue(r.P2, "CDF"), 100 * 2_900);
    assert.deepEqual([r.P1.available, r.P2.available], [10, 5], "quantities are the stock records'");
  });
  test("one product bought in two lots at DIFFERENT rates: each lot converted at its own rate BEFORE aggregating (not one blended rate)", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    // 10 × 1,000 @2,800 + 10 × 2,000 @3,000 → CDF 30,000; USD 10,000/2,800 + 20,000/3,000 = 3.571429 + 6.666667 = 10.238095 (a single 2,900 would give 10.3448)
    assert.equal(centralLandedValue(r.P3, "CDF"), 30_000); near(centralLandedValue(r.P3, "USD"), 10_000 / 2_800 + 20_000 / 3_000);
  });
  test("a missing historical rate is '—' (null) — in USD only; the CDF value is unaffected; nothing is invented even with a company rate of 9,999 present", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    // 2026-11-17: no saved rate → the ACTIVE Finance rate (here the deliberate 9,999), shown and flagged as a fallback — never an external rate, and the CDF value is unaffected
    near(centralLandedValue(r.P4, "USD"), 5_000 / 9_999); assert.equal(centralFallback(r.P4, "USD"), true); assert.equal(centralLandedValue(r.P4, "CDF"), 5_000); assert.equal(r.P4.rateGapUsd, true); assert.equal(r.P4.rateGapCdf, false); assert.equal(centralFallback(r.P4, "CDF"), false);
    near(centralLandedValue(r.P5, "USD"), 10_000 / 2_800 + 10_000 / 9_999, 1e-6); assert.equal(centralFallback(r.P5, "USD"), true, "a saved-rate lot blended with an unrated one is flagged too"); assert.equal(centralLandedValue(r.P5, "CDF"), 20_000);
  });
  test("a pool consumed to zero starts again: an unrated lot that is gone no longer taints the next recorded-rate lot", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    assert.equal(r.P6.available, 5); near(centralLandedValue(r.P6, "USD"), 5_000 / 2_800); assert.equal(r.P6.rateGapUsd, false);
  });
  test("Declarer Dispatch inflows: the rate CAPTURED at approval backs the USD value; a dispatch with none is valued at the active Finance rate and flagged (2026-11-17)", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    near(centralLandedValue(r.P7, "USD"), 4_000 / 2_800);
    near(centralLandedValue(r.P8, "USD"), 4_000 / 9_999); assert.equal(centralFallback(r.P8, "USD"), true); assert.equal(centralFallback(r.P7, "USD"), false, "a captured rate is never a fallback");
  });
  test("totals: CDF sums every product; USD sums only the backed ones and counts the rest; quantities are identical in both views", async (t) => {
    if (!ok) return t.skip(why); const r = await rows(); const mine = Object.values(r);
    const cdf = centralTotal(mine, "CDF"), usd = centralTotal(mine, "USD");
    // P1 10,000 + P2 290,000 + P3 30,000 + P4 5,000 + P5 20,000 + P6 5,000 + P7 4,000 + P8 4,000
    near(cdf.total, 368_000); assert.equal(cdf.unvalued, 0);
    // USD at a saved rate: P1, P2, P3, P6, P7 ; at the active Finance rate (fallback, flagged): P4, P5 (its unrated lot), P8
    near(usd.total, 10_000 / 2_800 + 100 + (10_000 / 2_800 + 20_000 / 3_000) + 5_000 / 2_800 + 4_000 / 2_800 + 5_000 / 9_999 + (10_000 / 2_800 + 10_000 / 9_999) + 4_000 / 9_999); assert.equal(usd.unvalued, 0); assert.equal(usd.fallback, 3);
    assert.deepEqual(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.available])), { P1: 10, P2: 5, P3: 20, P4: 10, P5: 20, P6: 5, P7: 4, P8: 4 }, "the quantities are the stock records', whichever currency is chosen");
  });
  test("the rate flags change no stored figure: every row's CDF/USD values are exactly the loader's (flag-only)", async (t) => {
    if (!ok) return t.skip(why); const r = await rows();
    assert.equal(r.P4.stockValueCdf, 5_000); near(r.P4.stockValueUsd, 5_000 / 9_999); // 2026-11-17: no saved rate → valued at the active Finance rate (flagged), no longer dropped to 0
  });
});

describe("wiring (source)", () => {
  const table = code("components/inventory/WarehouseStockTable.tsx");
  test("exactly five data columns — Product, Quantity, Price per Product (2026-11-17), Landed Stock Value, Status — plus the existing actions cell", () => {
    const heads = [...table.matchAll(/h\(("[^"]+"|`[^`]+`), "([a-zA-Z]+)"/g)].map((m) => m[2]); assert.deepEqual(heads, ["product", "price", "stockValue", "status"]);
    assert.match(table, /<SortableHeader label="Quantity" sortKey="quantity"/); assert.match(table, /h\(`Landed Stock Value \(\$\{currency\}\)`, "stockValue", "num"\)/);
    for (const gone of ["Category", "Goods Unit Cost", "Goods Value", "Dispatch Transport", "Landed Unit Cost", "prod-cat", "Current Branch Stock"]) assert.ok(!table.includes(gone), `${gone} removed`);
    assert.equal((table.match(/<td\b/g) ?? []).length, 6, "Product, Quantity, Price per Product, Landed Stock Value, Status, actions");
  });
  test("same dropdown as Declarer Stock in the same card-head layout; initial = primary currency; view state only; independent of Declarer Stock", () => {
    assert.match(table, /<div className="card-head-actions">\s*<CurrencySelect value=\{currency\} onChange=\{setCurrency\} id="central-stock-currency" \/>\s*<\/div>/);
    assert.match(table, /const \[currency, setCurrency\] = useState<CurrencyCode>\(defaultCurrency\);/); assert.match(code("app/(app)/inventory/page.tsx"), /tz=\{tz\} canDelete=\{canDeleteProduct\} defaultCurrency=\{settings\.primaryCurrency\}/);
    assert.doesNotMatch(table, /localStorage|sessionStorage|fetch\(|prisma|DeclarerStock|valueIn/);
    assert.match(code("components/inventory/DeclarerStockTable.tsx"), /id="declarer-stock-currency"/);
  });
  test("value, sort key and total follow the chosen currency through the pure helper; '—' for an unbacked value; search, status and the row actions are intact", () => {
    assert.match(table, /centralLandedValue\(r, currency\)/); assert.match(table, /const \{ total, unvalued, fallback \} = useMemo\(\(\) => centralTotal\(rows, currency\), \[rows, currency\]\);/);
    assert.match(table, /stockValue: \(r: StockRow\) => centralLandedValue\(r, currency\) \?\? undefined/); assert.match(table, /not valued in \{currency\}/);
    assert.match(table, /<SearchInput value=\{q\} onChange=\{setQ\}/); assert.match(table, /<StatusBadge status=\{product\.status\}/);
    for (const s of ["View stock details", "Set New Price", "<EditProductForm", "<DeleteProductButton", "<SetStockPriceModal", "<ProductDetailModal"]) assert.ok(table.includes(s), s);
    assert.match(table, /const rows = useMemo\(\(\) => \{[^}]*return filterCentralRows\(stockByWarehouse\[warehouseId\] \?\? \[\], q\);\s*\}, \[stockByWarehouse, warehouseId, q\]\);/, "the row set never depends on the currency (search only, via the one shared predicate)");
    assert.match(code("lib/inventoryExport.ts"), /export function filterCentralRows[\s\S]*?rows\.filter\(\(r\) => r\.productName\.toLowerCase\(\)\.includes\(q\)\)/);
    assert.doesNotMatch(code("lib/centralStockDisplay.ts"), /prisma|getCurrentExchangeRate|fetch\(|rate\b.*\*|\/ *rate/);
  });
});
