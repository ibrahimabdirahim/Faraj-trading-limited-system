// 2026-10-01 "Declarer Dispatch transport not included in cost of goods".
//
// ROOT CAUSE: DeclarerDispatchLine.transportCost was saved correctly (resolveLineTransportAmount in
// createDeclarerDispatch/updateDeclarerDispatch, app/actions.ts) and its payable was recorded (the
// dispatch's lineAllocated Transport row via syncLineTransport) — but the ONE costing reader of
// dispatch lines, getCentralStockCostEvents (lib/distribution.ts), never selected it: an approved
// dispatch line entered Central Stock at the bare `unitCost` snapshot only. The snapshot is the
// declarer's landed cost at dispatch time (supplier price + declaration fee + PURCHASE transport);
// the DISPATCH's own transport — the second, separate leg, declarer → Central Stock — reached no
// unit cost, no stock value and no report.
//
// FIX: that bucket now adds this line's own dispatch transport per unit (line amount ÷ quantity,
// exactly how the purchase bucket already folds SupplierPurchaseLine.transportCost) on top of the
// snapshot. Once, read-time, in Central Stock only: Declarer Stock itself (lib/declarerStockCost.ts,
// getDeclarerStockRows) never reads dispatch transport — a dispatch only ever REMOVES quantity from
// the declarer. Currency: a dispatch stores NO exchange rate of its own, so — exactly like every
// other cross-currency expression of a dispatch value (lib/dispatchSummary.ts, and this same bucket's
// pre-existing cross-currency rule) — a transport recorded in a different currency than the line is
// expressed at the company's CURRENT configured rate; unconvertible → 0, never fabricated. The stored
// snapshot, the Transport obligation, supplier/declarer balances and cash are all untouched.
//
// Illustrative case from the ticket: 100 units landed at 1,700 FC, dispatch transport 10,000 FC
// (100 FC/unit) → Central Stock 1,800 FC/unit, 180,000 FC.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getCentralStockCostEvents, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { traceMovingAverageCost } from "../lib/stockCosting";
import { convertOneWay } from "../lib/currencySettlementMath";
import { getReportTable } from "../lib/reports";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).replace(/^\s*\/\/.*$/gm, "");

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  // The cross-currency case reads the shared "current rate" — held for the file's run so it can't
  // interleave with tests that insert a later-effective rate (see tests/exchangeRateLock.ts).
  await acquireExchangeRateLock();
});
after(async () => {
  if (dbAvailable) await releaseExchangeRateLock();
  await prisma.$disconnect();
  await disconnectExchangeRateLock();
});

type Line = { productId: string; quantity: number; unitCost: number; currency?: string; transportCost?: number };

async function world() {
  const tag = `[test] dtlc ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const supplier = await prisma.supplier.create({ data: { name: tag } });
  const driver = await prisma.driver.create({ data: { name: tag, driverNo: "" } });
  const declarerIds: string[] = [], productIds: string[] = [], transportIds: string[] = [];
  const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); declarerIds.push(d.id); return d.id; };
  const product = async (n: string, currency = "CDF") => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, unit: "Piece", status: "Active", currency, baseCost: 0, openingQuantity: 0 } }); productIds.push(p.id); return p.id; };
  // A declarer-routed purchase whose landed cost is exactly unitCost + declarationFee + purchase
  // transport per unit (the purchase bucket's already-tested rule) — e.g. 1,500 + 100 + 100 = 1,700.
  const buy = async (declarerId: string, productId: string, quantity: number, unitCost: number, declarationFee: number, purchaseTransportPerUnit = 0) => {
    const transportCost = purchaseTransportPerUnit * quantity;
    const p = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId, date: new Date("2026-08-01"), totalAmount: quantity * unitCost, currency: "CDF", exchangeRate: 2_290, lines: { create: [{ productId, productName: "x", quantity, unitCost, declarationFee, transportCost, lineTotal: quantity * unitCost }] } } });
    if (transportCost) { const t = await prisma.transport.create({ data: { purchaseId: p.id, lineAllocated: true, amount: transportCost, currency: "CDF", date: new Date("2026-08-01") } }); transportIds.push(t.id); }
    return p.id;
  };
  // An APPROVED dispatch: each line's unitCost is the landed snapshot the real action would take
  // from getDeclarerStockOptions; transportCost is the stored LINE amount (quantity × per unit, as
  // resolveLineTransportAmount stores it); the dispatch's ONE lineAllocated Transport row carries
  // the sum in `transportCurrency` — exactly the shape syncLineTransport leaves behind.
  const dispatch = async (declarerId: string, lines: Line[], transportCurrency = "CDF", date = "2026-08-05") => {
    const d = await prisma.declarerDispatch.create({ data: { declarerId, driverId: driver.id, date: new Date(date), status: "approved", locked: true, lines: { create: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency ?? "CDF", transportCost: l.transportCost ?? 0 })) } } });
    const total = lines.reduce((a, l) => a + (l.transportCost ?? 0), 0);
    if (total > 0) { const t = await prisma.transport.create({ data: { dispatchId: d.id, lineAllocated: true, amount: total, currency: transportCurrency, date: new Date(date) } }); transportIds.push(t.id); }
    return d.id;
  };
  const cleanup = async () => {
    await prisma.transport.deleteMany({ where: { id: { in: transportIds } } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: { in: declarerIds } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
    await prisma.declarer.deleteMany({ where: { id: { in: declarerIds } } });
    await prisma.driver.delete({ where: { id: driver.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
  };
  return { tag, declarer, product, buy, dispatch, cleanup };
}
const centralRow = async (centralId: string, productId: string) => ((await getWarehouseStockRowsForWarehouses([centralId])).get(centralId) ?? []).find((r) => r.productId === productId)!;
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("real database — an approved Declarer Dispatch enters Central Stock at its landed snapshot PLUS its own dispatch transport per unit", () => {
  test("1: zero dispatch transport — unchanged: 100 units snapshotted at 1,700 enter at exactly 1,700 (170,000)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 100, 1_500, 100, 100); // lands 1,700 (purchase transport included)
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700 }]); // no dispatch transport
      const row = await centralRow(central.id, p);
      assert.deepEqual([row.available, row.unitCost, row.stockValue], [100, 1_700, 170_000]);
    } finally { await w.cleanup(); }
  });

  test("2: the ticket's case — 100 units at 1,700 + dispatch transport 10,000 (100/unit) → 1,800/unit, 180,000; the trace shows the dispatch step's new value as 180,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 100, 1_500, 100, 100);
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700, transportCost: 10_000 }]);
      const row = await centralRow(central.id, p);
      assert.deepEqual([row.available, row.unitCost, row.stockValue], [100, 1_800, 180_000], "1,700 + 10,000 / 100 = 1,800");
      const rate = (await getCurrentExchangeRate())?.rate ?? null;
      const { steps } = traceMovingAverageCost(await getCentralStockCostEvents(central.id, [{ id: p, baseCost: 0, currency: "CDF", openingQuantity: 0 }], rate), p);
      assert.deepEqual(steps.map((s) => [s.source, s.newQuantity, s.newStockValue.native, s.price.native]), [["declarer dispatch (snapshotted landed cost)", 100, 180_000, 1_800]]);
      // The report every dashboard/export reads shows the same valuation.
      const reportRow = (await getReportTable("central-stock", {})).rows.find((r) => String(r[0]).includes(w.tag))!;
      assert.ok(near(Number(reportRow[2]), 180_000), "Central Stock report = 180,000");
    } finally { await w.cleanup(); }
  });

  test("3: multiple products with different quantities in ONE dispatch — each line gets ITS OWN per-unit share, never a pooled average", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), a = await w.product("A"), b = await w.product("B");
      await w.buy(d, a, 100, 1_500, 100, 100); // lands 1,700
      await w.buy(d, b, 40, 2_000, 0, 0);      // lands 2,000
      // A: 10,000 over 100 units = 100/unit; B: 2,000 over 40 units = 50/unit (one Transport row of 12,000).
      await w.dispatch(d, [{ productId: a, quantity: 100, unitCost: 1_700, transportCost: 10_000 }, { productId: b, quantity: 40, unitCost: 2_000, transportCost: 2_000 }]);
      const ra = await centralRow(central.id, a), rb = await centralRow(central.id, b);
      assert.deepEqual([ra.unitCost, ra.stockValue], [1_800, 180_000]);
      assert.deepEqual([rb.unitCost, rb.stockValue], [2_050, 82_000], "B: 2,000 + 2,000 / 40 = 2,050 — not (12,000 / 140) spread evenly");
    } finally { await w.cleanup(); }
  });

  test("4: currency — a USD transport on a CDF-landed line is expressed per unit at the company rate: for a dispatch with no captured rate (every one approved before 2026-10-07) that is the CURRENT rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    // A rate must exist for anything to convert; insert one only when none does (never mutate an existing row).
    let tempRateId: string | null = null;
    if (!(await getCurrentExchangeRate())) tempRateId = (await prisma.exchangeRate.create({ data: { rate: 2_850, effectiveAt: new Date(Date.now() - 60_000), notes: "[test] dispatchTransportLandedCost — current-rate fixture" } })).id;
    const w = await world();
    try {
      const rate = (await getCurrentExchangeRate())!.rate;
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 100, 1_500, 100, 100); // lands 1,700 CDF
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700, transportCost: 4 }], "USD"); // $4 total for 100 units
      const row = await centralRow(central.id, p);
      const expectedPerUnit = convertOneWay(4, "USD", rate)! / 100;
      assert.ok(near(row.unitCost, 1_700 + expectedPerUnit), `1,700 + ($4 × ${rate}) / 100`);
      assert.ok(near(row.stockValue, 100 * (1_700 + expectedPerUnit)));
    } finally {
      await w.cleanup();
      if (tempRateId) await prisma.exchangeRate.delete({ where: { id: tempRateId } });
    }
  });

  test("5: partial dispatch — only the dispatched 40 enter Central Stock (at 1,700 + 4,000 / 40 = 1,800); the 60 still with the declarer stay at the purchase landed cost, untouched by dispatch transport", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 100, 1_500, 100, 100);
      await w.dispatch(d, [{ productId: p, quantity: 40, unitCost: 1_700, transportCost: 4_000 }]);
      const row = await centralRow(central.id, p);
      assert.deepEqual([row.available, row.unitCost, row.stockValue], [40, 1_800, 72_000]);
      const left = (await getDeclarerStockRows(d)).find((r) => r.productId === p)!;
      assert.deepEqual([left.quantity, left.unitCost, left.stockValue], [60, 1_700, 102_000], "Declarer Stock never reads dispatch transport — it only lost the 40 units");
    } finally { await w.cleanup(); }
  });

  test("6/7: no double counting — the snapshot already holds the PURCHASE transport (100 of the 1,700); the DISPATCH transport is added exactly once on top (1,800, never 1,900), reading the rows twice gives the same figure, and a second dispatch with its own transport re-averages correctly", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 200, 1_500, 100, 100); // lands 1,700 — of which 100 is purchase transport
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700, transportCost: 10_000 }]);
      const first = await centralRow(central.id, p);
      assert.equal(first.unitCost, 1_800, "purchase transport is NOT re-added (that would be 1,900)");
      assert.equal((await centralRow(central.id, p)).unitCost, 1_800, "a second read changes nothing — read-time fold, no stored mutation");
      // Second dispatch of the remaining 100 with a different transport: 20,000 → 1,900/unit; the
      // moving average = (100 × 1,800 + 100 × 1,900) / 200 = 1,850.
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700, transportCost: 20_000 }], "CDF", "2026-08-06");
      const second = await centralRow(central.id, p);
      assert.deepEqual([second.available, second.unitCost, second.stockValue], [200, 1_850, 370_000]);
      // Nothing stored was rewritten: the dispatch lines still hold the plain snapshot and their line transport.
      const lines = await prisma.declarerDispatchLine.findMany({ where: { productId: p }, orderBy: { transportCost: "asc" } });
      assert.deepEqual(lines.map((l) => [l.unitCost, l.transportCost]), [[1_700, 10_000], [1_700, 20_000]]);
    } finally { await w.cleanup(); }
  });

  test("8: Supplier Purchase transport costing is unchanged — a direct (non-declarer) purchase of 100 at 1,500 with 10,000 transport still enters Central Stock at 1,600", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const p = await w.product("P");
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: (await prisma.supplier.findFirst({ where: { name: w.tag } }))!.id, date: new Date("2026-08-02"), totalAmount: 150_000, currency: "CDF", exchangeRate: 2_290, lines: { create: [{ productId: p, productName: "x", quantity: 100, unitCost: 1_500, transportCost: 10_000, lineTotal: 150_000 }] } } });
      const tr = await prisma.transport.create({ data: { purchaseId: purchase.id, lineAllocated: true, amount: 10_000, currency: "CDF", date: new Date("2026-08-02") } });
      try {
        const row = await centralRow(central.id, p);
        assert.deepEqual([row.unitCost, row.stockValue], [1_600, 160_000]);
      } finally { await prisma.transport.delete({ where: { id: tr.id } }); }
    } finally { await w.cleanup(); }
  });
});

describe("source — exactly one fold, in the one costing seam; the pure formula/engine and Declarer Stock never read dispatch transport", () => {
  test("getCentralStockCostEvents selects DeclarerDispatchLine.transportCost + the dispatch's lineAllocated Transport currency + the dispatch's captured exchangeRate, and adds the per-unit share on top of the snapshot at that captured rate (current rate only for a legacy dispatch with none)", () => {
    const src = code("lib/distribution.ts");
    assert.match(src, /productId: true, quantity: true, unitCost: true, currency: true, transportCost: true,\n\s+dispatch: \{ select: \{ declarerId: true, date: true, createdAt: true, exchangeRate: true, transports: \{ where: \{ lineAllocated: true \}, select: \{ currency: true \} \} \} \},/);
    assert.match(src, /const dispatchRate = l\.dispatch\.exchangeRate \?\? rate;\n\s+const transportCurrency = l\.dispatch\.transports\[0\]\?\.currency \?\? l\.currency;\n\s+const dispatchShare = transportPerUnit\(l, l\.currency, transportCurrency, dispatchRate\);\n\s+const unitWithTransport = l\.unitCost \+ dispatchShare;/);
    // 2026-10-07: DeclarerDispatch.exchangeRate — the company rate captured at approval (see tests/declarerDispatchTransportCosting.test.ts).
    assert.match(read("database/prisma/schema.prisma").slice(read("database/prisma/schema.prisma").indexOf("model DeclarerDispatch {"), read("database/prisma/schema.prisma").indexOf("model DeclarerDispatchLine {")), /exchangeRate\s+Float\?/);
    assert.match(src, /transportInCurrency\(line\.transportCost, transportCurrency as "CDF" \| "USD", lineCurrency as "CDF" \| "USD", rateForConversion\) \?\? 0;/, "unconvertible → 0, never fabricated");
  });
  test("the stored snapshot is untouched: createDeclarerDispatch still snapshots the plain landed cost and stores transport beside it, never inside unitCost; the pure formula/engine and Declarer Stock never see dispatch transport", () => {
    // 2026-11-16 FIFO: the snapshot is the cost of the units the line actually takes (fifoLineCost) — still the plain landed cost, never transport — and transport is stored beside it.
    assert.match(code("app/actions.ts"), /unitCost: cost\.unitCost, currency: cost\.currency \|\| opt\?\.currency \|\| "USD", transportCost: resolveLineTransportAmount\(l\) \}\);/);
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/declarerStockCost.ts"]) assert.doesNotMatch(code(f), /dispatch/i, `${f} never reads a dispatch`);
    assert.doesNotMatch(code("lib/declarerFifo.ts"), /transport.*dispatch|dispatch.*transport/i, "the FIFO engine carries purchase transport inside each layer only — a dispatch contributes a quantity, never a transport");
    const declarers = code("lib/declarers.ts");
    const stockRows = declarers.slice(declarers.indexOf("export async function getDeclarerStockRows"), declarers.indexOf("export type DeclarerStockOption"));
    assert.doesNotMatch(stockRows, /dispatch\.transports|dispatchLine[^;]*transportCost/, "Declarer Stock's own valuation never reads dispatch lines' transport — a dispatch only removes quantity");
    const loader = declarers.slice(declarers.indexOf("export async function loadDeclarerFifoInputs"), declarers.indexOf("const toDisplay"));
    assert.match(loader, /declarerDispatchLine\.findMany\(\{ where: \{ dispatch: \{ status: "approved"[\s\S]*?\} \}, select: \{ id: true, productId: true, quantity: true, dispatch:/, "the loader reads an approved dispatch line's QUANTITY (and when it happened) — nothing else");
  });
});

describe("breakdown (2026-10-01) — the SAME landed figures decomposed into goods vs dispatch transport by the one engine walked twice, on every Central Stock view", () => {
  const fields = (r: Awaited<ReturnType<typeof centralRow>>) => ({ qty: r.available, goodsUnit: r.goodsUnitCost, goodsValue: r.goodsValue, transportUnit: r.dispatchTransportUnitCost, transportValue: r.dispatchTransportValue, landedUnit: r.unitCost, landedValue: r.stockValue });

  test("the ticket's example: 20 units at 1,700 + dispatch transport 2,000 → goods 34,000 + transport 2,000 = landed 36,000; landed unit cost 1,800 = goods 1,700 + transport 100 — and the Central Stock report shows the same split", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 20, 1_500, 100, 100); // lands 1,700
      await w.dispatch(d, [{ productId: p, quantity: 20, unitCost: 1_700, transportCost: 2_000 }]);
      const r = await centralRow(central.id, p);
      assert.deepEqual(fields(r), { qty: 20, goodsUnit: 1_700, goodsValue: 34_000, transportUnit: 100, transportValue: 2_000, landedUnit: 1_800, landedValue: 36_000 });
      assert.deepEqual([r.goodsValueCdf, r.dispatchTransportValueCdf, r.stockValueCdf], [34_000, 2_000, 36_000]);
      const row = (await getReportTable("central-stock", {})).rows.find((x) => String(x[0]).includes(w.tag))!;
      assert.deepEqual([Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5])], [36_000, 20, 34_000, 2_000], "[2] stock value CDF unchanged in position; quantity, goods and dispatch transport appended");
    } finally { await w.cleanup(); }
  });

  test("zero dispatch transport: the transport portion is 0 and goods === landed", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 100, 1_500, 100, 100);
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700 }]);
      assert.deepEqual(fields(await centralRow(central.id, p)), { qty: 100, goodsUnit: 1_700, goodsValue: 170_000, transportUnit: 0, transportValue: 0, landedUnit: 1_700, landedValue: 170_000 });
    } finally { await w.cleanup(); }
  });

  test("multiple products: each line's own split — A goods 170,000 + transport 10,000; B goods 80,000 + transport 2,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), a = await w.product("A"), b = await w.product("B");
      await w.buy(d, a, 100, 1_500, 100, 100); await w.buy(d, b, 40, 2_000, 0, 0);
      await w.dispatch(d, [{ productId: a, quantity: 100, unitCost: 1_700, transportCost: 10_000 }, { productId: b, quantity: 40, unitCost: 2_000, transportCost: 2_000 }]);
      const ra = fields(await centralRow(central.id, a)), rb = fields(await centralRow(central.id, b));
      assert.deepEqual([ra.goodsValue, ra.transportValue, ra.landedValue], [170_000, 10_000, 180_000]);
      assert.deepEqual([rb.goodsValue, rb.transportValue, rb.landedValue], [80_000, 2_000, 82_000]);
    } finally { await w.cleanup(); }
  });

  test("partial dispatch, then a second one with different transport: both parts are moving averages over the same quantities, so goods + transport always equals the landed value (40: 68,000 + 4,000; then 200: 340,000 + 30,000 = 370,000)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world();
    try {
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 200, 1_500, 100, 100);
      await w.dispatch(d, [{ productId: p, quantity: 40, unitCost: 1_700, transportCost: 4_000 }]);
      assert.deepEqual(fields(await centralRow(central.id, p)), { qty: 40, goodsUnit: 1_700, goodsValue: 68_000, transportUnit: 100, transportValue: 4_000, landedUnit: 1_800, landedValue: 72_000 });
      await w.dispatch(d, [{ productId: p, quantity: 160, unitCost: 1_700, transportCost: 26_000 }], "CDF", "2026-08-06"); // 162.5/unit
      const r = fields(await centralRow(central.id, p));
      // transport avg = (40 × 100 + 160 × 162.5) / 200 = 150; goods avg stays 1,700.
      assert.ok(near(r.transportUnit, 150) && near(r.goodsUnit, 1_700) && near(r.landedUnit, 1_850), JSON.stringify(r));
      assert.ok(near(r.goodsValue + r.transportValue, r.landedValue) && near(r.landedValue, 370_000));
    } finally { await w.cleanup(); }
  });

  test("currency: a USD dispatch transport's portion is converted at the current rate exactly like the landed figure; goods stay at the snapshot", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    let tempRateId: string | null = null;
    if (!(await getCurrentExchangeRate())) tempRateId = (await prisma.exchangeRate.create({ data: { rate: 2_850, effectiveAt: new Date(Date.now() - 60_000), notes: "[test] dispatchTransportLandedCost — current-rate fixture" } })).id;
    const w = await world();
    try {
      const rate = (await getCurrentExchangeRate())!.rate;
      const d = await w.declarer("D"), p = await w.product("P");
      await w.buy(d, p, 100, 1_500, 100, 100);
      await w.dispatch(d, [{ productId: p, quantity: 100, unitCost: 1_700, transportCost: 4 }], "USD");
      const r = fields(await centralRow(central.id, p));
      const perUnit = convertOneWay(4, "USD", rate)! / 100;
      assert.ok(near(r.transportUnit, perUnit) && near(r.goodsUnit, 1_700) && near(r.landedUnit, 1_700 + perUnit), JSON.stringify(r));
    } finally { await w.cleanup(); if (tempRateId) await prisma.exchangeRate.delete({ where: { id: tempRateId } }); }
  });

  test("existing data, read-only: for EVERY current Central Stock row on this database, goods + dispatch transport = landed value in each currency and transport is never negative — historical dispatches are included by the same live read, never a migration", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const rows = (await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? [];
    if (rows.length === 0) return t.skip("no products in the local test DB yet");
    const tol = (v: number) => Math.max(1e-6, Math.abs(v) * 1e-9);
    for (const r of rows) {
      assert.ok(Math.abs(r.goodsValue + r.dispatchTransportValue - r.stockValue) <= tol(r.stockValue), `${r.productName}: native split`);
      assert.ok(Math.abs(r.goodsValueCdf + r.dispatchTransportValueCdf - r.stockValueCdf) <= tol(r.stockValueCdf), `${r.productName}: CDF split`);
      assert.ok(Math.abs(r.goodsValueUsd + r.dispatchTransportValueUsd - r.stockValueUsd) <= tol(r.stockValueUsd), `${r.productName}: USD split`);
      assert.ok(r.dispatchTransportUnitCost >= 0, `${r.productName}: transport portion never negative`);
      assert.ok(near(r.goodsUnitCost + r.dispatchTransportUnitCost, r.unitCost), `${r.productName}: unit split`);
    }
  });

  test("source: ONE engine walked twice in the ONE reader; every view reads the breakdown from those rows — table, detail modal (both pages), report; the pure formula/engine untouched", () => {
    const dist = code("lib/distribution.ts");
    assert.match(dist, /export type CentralStockCostEvent = StockCostEvent & \{ transport\?: StockUnitCost \};/);
    assert.match(dist, /const averages = centralRequested \? computeMovingAverageCosts\(events\) : new Map<string, MovingAverageCost>\(\);/);
    // Set New Price (2026-10-07): a reprice event restarts the transport portion at 0 in the second walk; everything else is unchanged.
    assert.match(dist, /computeMovingAverageCosts\(events\.map\(\(e\) => \(e\.reprice \? \{ \.\.\.e, reprice: ZERO_COST \} : e\.quantity > 0 \? \{ \.\.\.e, cost: e\.transport \?\? ZERO_COST \} : e\)\)\)/, "the same events, transport portion only");
    assert.equal((dist.match(/computeMovingAverageCosts\(/g) ?? []).length, 2, "exactly the two walks, nowhere else");
    assert.match(dist, /goodsUnitCost: unit\.native - tUnit\.native, goodsValue: available \* \(unit\.native - tUnit\.native\)/);
    const table = code("components/inventory/WarehouseStockTable.tsx");
    // 2026-10-29 (owner request): the Central Stock TABLE shows only Product, Quantity, Landed Stock Value and Status — the goods/transport breakdown is
    // still produced by the one loader (asserted above) and shown by the detail modal and the report below.
    assert.ok(table.includes("h(`Landed Stock Value (${currency})`"), "Landed Stock Value");
    for (const gone of ["Goods Unit Cost", "Goods Value", "Dispatch Transport", "Landed Unit Cost", "Category"]) assert.ok(!table.includes(`h("${gone}"`) && !table.includes("h(`" + gone), `${gone} column removed`);
    const modal = code("components/products/ProductDetailModal.tsx");
    for (const label of ["Goods Unit Cost", "Goods Value", "Dispatch Transport", "Inventory Unit Cost", "Inventory Value"]) assert.match(modal, new RegExp(label));
    for (const pg of ["app/(app)/inventory/page.tsx", "app/(app)/products/page.tsx"]) assert.match(code(pg), /goodsUnitCost: v\.goodsUnitCost, goodsValue: v\.goodsValue, dispatchTransportValue: v\.dispatchTransportValue/, pg);
    assert.match(code("lib/reports.ts"), /"Goods Value CDF", "Dispatch Transport CDF", "Goods Value USD", "Dispatch Transport USD"\]/);
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts"]) assert.doesNotMatch(code(f), /transport|dispatch/i, f);
  });
});
