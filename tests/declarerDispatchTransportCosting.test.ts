// 2026-10-07 "Declarer → Central Stock transport costing".
//
// What Central Stock receives from an approved Declarer Dispatch line is its snapshotted landed
// cost (supplier price + declaration fee + purchase transport — each once, from the purchase)
// PLUS the dispatch's own transport ÷ quantity (once, here). The one thing that was wrong: any
// currency conversion that needed (transport in a different currency than the landed cost, or a
// landed cost in a different currency than the product's catalog currency) used the company rate
// at READ time — no rate configured meant the transport (or the whole value) silently contributed
// 0, and a later rate change re-valued history. Now approveDeclarerDispatch captures the company
// rate on the dispatch (DeclarerDispatch.exchangeRate) and refuses to approve when a conversion is
// needed and no rate exists; getCentralStockCostEvents values the line at that captured rate.
// Server actions need a session, so the approval wiring is proven by source inspection; the
// valuation is proven on the local test database with tagged temporary rows, removed afterwards.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getCentralStockCostEvents, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { convertOneWay } from "../lib/currencySettlementMath";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const tag = `[test] ddtc ${Date.now()}`;
const PDATE = new Date("2026-09-20T00:00:00.000Z"), DDATE = new Date("2026-10-01T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", declarerId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'DeclarerDispatch' AND column_name = 'exchangeRate'`;
  if (!col[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma (migration 20261007150000_declarer_dispatch_exchange_rate)"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.transport.deleteMany({ where: { OR: [{ dispatch: { notes: tag } }, { purchase: { notes: tag } }] } });
    await prisma.declarerDispatch.deleteMany({ where: { notes: tag } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
    await prisma.exchangeRate.deleteMany({ where: { notes: { startsWith: tag } } });
  }
  await prisma.$disconnect();
});

const product = (name: string, currency: string) => prisma.product.create({ data: { name: `${tag} ${name}`, currency, baseCost: 0, unit: "Piece", status: "Active" } });
// A purchase routed through the declarer: supplier price, per-unit declaration fee and a line transport (in the purchase currency).
async function buy(p: { id: string; name: string }, currency: string, qty: number, cost: number, fee: number, transport: number) {
  const pu = await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: PDATE, currency, totalAmount: qty * cost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: cost, declarationFee: fee, transportCost: transport, lineTotal: qty * cost }] } } as never });
  if (transport) await prisma.transport.create({ data: { purchaseId: pu.id, lineAllocated: true, amount: transport, currency, date: PDATE } });
}
const landedOf = async (productId: string) => (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
// An approved dispatch exactly as createDeclarerDispatch + approveDeclarerDispatch leave it: lines snapshot the landed cost, the
// dispatch's transport is one lineAllocated Transport row in `transportCurrency`, and `exchangeRate` is what approval captured.
async function dispatch(lines: { p: { id: string }; qty: number; transport: number }[], transportCurrency: string | null, exchangeRate: number | null) {
  const snap = await Promise.all(lines.map(async (l) => ({ productId: l.p.id, quantity: l.qty, unitCost: (await landedOf(l.p.id)).landedCost, currency: (await landedOf(l.p.id)).landedCurrency, transportCost: l.transport })));
  const d = await prisma.declarerDispatch.create({ data: { declarerId, date: DDATE, status: "approved", locked: true, exchangeRate, notes: tag, lines: { create: snap } } });
  const total = lines.reduce((a, l) => a + l.transport, 0);
  if (transportCurrency && total > 0) await prisma.transport.create({ data: { dispatchId: d.id, lineAllocated: true, amount: total, currency: transportCurrency, date: DDATE } });
  return d.id;
}
async function incoming(productId: string) {
  const rate = (await getCurrentExchangeRate())?.rate ?? null;
  const products = await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true, name: true, baseCost: true, currency: true, openingQuantity: true } });
  return (await getCentralStockCostEvents(central!.id, products, rate)).filter((e) => e.productId === productId && e.quantity > 0 && (e.source ?? "").startsWith("declarer"));
}
async function centralRow(productId: string) { return ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!; }

describe("Central Stock incoming cost from a Declarer Dispatch (real database)", () => {
  test("A. no dispatch transport: the line enters at exactly the landed cost (supplier 2,000 + fee 50 + purchase transport 50 = 2,100 CDF)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("A", "CDF"); await buy(p, "CDF", 100, 2_000, 50, 5_000);
    assert.deepEqual([(await landedOf(p.id)).landedCost, (await landedOf(p.id)).landedCurrency], [2_100, "CDF"]);
    await dispatch([{ p, qty: 20, transport: 0 }], null, null);
    const [e] = await incoming(p.id);
    assert.deepEqual([e.cost!.native, e.transport], [2_100, undefined]);
    const r = await centralRow(p.id); assert.deepEqual([r.available, r.unitCost, r.stockValue, r.dispatchTransportUnitCost], [20, 2_100, 42_000, 0]);
  });
  test("B/D. transport in the same currency is added exactly once, per unit: 2,000 CDF over 20 units = +100 → 2,200; value 44,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("B", "CDF"); await buy(p, "CDF", 100, 2_000, 50, 5_000);
    await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    const [e] = await incoming(p.id);
    assert.deepEqual([e.cost!.native, e.transport!.native], [2_200, 100]);
    const r = await centralRow(p.id); assert.deepEqual([r.unitCost, r.stockValue, r.goodsUnitCost, r.dispatchTransportUnitCost], [2_200, 44_000, 2_100, 100]);
  });
  test("C. transport in a DIFFERENT currency uses the rate captured on the dispatch at approval — not the rate in force when the stock is read, and never 0", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("C", "USD"); await buy(p, "USD", 100, 20, 0.5, 50); // landed 21 USD
    assert.deepEqual([(await landedOf(p.id)).landedCost, (await landedOf(p.id)).landedCurrency], [21, "USD"]);
    // 2,000 CDF of transport on 20 USD-landed units, captured at 2,000 FC/$ → 1 USD total → +0.05/unit.
    await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", 2_000);
    const [e] = await incoming(p.id);
    assert.ok(near(e.cost!.native, 21.05) && near(e.transport!.native, 0.05), `${e.cost!.native} / ${e.transport!.native}`);
    assert.equal(e.transport!.native, convertOneWay(2_000, "CDF", 2_000)! / 20, "through the one canonical conversion helper");
    // Change the company rate afterwards: the captured dispatch is unaffected (historical), unlike the pre-existing read-time rule.
    const later = await prisma.exchangeRate.create({ data: { rate: 4_000, effectiveAt: new Date(Date.now() + 60_000), notes: `${tag} later rate` } });
    try {
      const [e2] = await incoming(p.id); assert.ok(near(e2.cost!.native, 21.05), `still ${e2.cost!.native} at the captured 2,000, not at 4,000`);
    } finally { await prisma.exchangeRate.delete({ where: { id: later.id } }); }
  });
  test("C2. the legacy rule is kept only for a dispatch approved before the rate was captured (exchangeRate NULL): current company rate, and 0 when none exists — which approval now prevents for new dispatches", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("C2", "USD"); await buy(p, "USD", 100, 20, 0.5, 50);
    await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    const current = (await getCurrentExchangeRate())?.rate ?? null;
    const [e] = await incoming(p.id);
    const expected = current ? convertOneWay(2_000, "CDF", current)! / 20 : 0;
    assert.ok(near(e.transport?.native ?? 0, expected), `legacy dispatch: transport share ${e.transport?.native ?? 0} vs ${expected} at current rate ${current}`);
  });
  test("E. several products on one dispatch: each line carries ITS OWN transport ÷ ITS OWN quantity (the existing per-line allocation), never a pooled average", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const a = await product("E-a", "CDF"), b = await product("E-b", "CDF");
    await buy(a, "CDF", 100, 1_500, 100, 10_000); await buy(b, "CDF", 100, 1_900, 100, 10_000); // landed 1,700 and 2,100
    await dispatch([{ p: a, qty: 100, transport: 10_000 }, { p: b, qty: 40, transport: 2_000 }], "CDF", null);
    const ra = await centralRow(a.id), rb = await centralRow(b.id);
    assert.deepEqual([ra.unitCost, ra.stockValue], [1_800, 180_000]); assert.deepEqual([rb.unitCost, rb.stockValue], [2_150, 86_000], "2,100 + 2,000 / 40 — not (12,000 / 140) spread evenly");
  });
  test("F. existing Central Stock: the correctly costed incoming lot joins the weighted average — 100 × 2,000 + 20 × 2,200 → 2,033.33, value 244,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("F", "CDF");
    // 100 units already in Central at 2,000 (a direct purchase, the canonical costed inflow), then the dispatch.
    await prisma.supplierPurchase.create({ data: { supplierId, date: new Date("2026-09-10T00:00:00.000Z"), currency: "CDF", totalAmount: 200_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 2_000, lineTotal: 200_000 }] } } as never });
    await buy(p, "CDF", 100, 2_000, 50, 5_000); // landed 2,100
    await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    const r = await centralRow(p.id);
    assert.equal(r.available, 120); assert.ok(near(r.unitCost, 244_000 / 120) && near(r.stockValue, 244_000), `${r.unitCost} / ${r.stockValue}`);
  });
  test("G. no double counting: the purchase transport is inside the landed snapshot (2,100 includes 50/unit of it) and is NOT added again; only the dispatch leg is added on top", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("G", "CDF"); await buy(p, "CDF", 100, 2_000, 50, 5_000);
    const landed = await landedOf(p.id); assert.deepEqual([landed.supplierPrice, landed.declarationFee, landed.transportCost, landed.landedCost], [2_000, 50, 50, 2_100]);
    await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    const r = await centralRow(p.id);
    assert.deepEqual([r.goodsUnitCost, r.dispatchTransportUnitCost, r.unitCost], [2_100, 100, 2_200], "2,000 + 50 + 50 (once) + 100 (once)");
  });
  test("H. a dispatch is one inflow however many times it is read: its transport cannot be added twice", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("H", "CDF"); await buy(p, "CDF", 100, 2_000, 50, 5_000);
    const id = await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    assert.equal((await incoming(p.id)).length, 1); assert.equal((await incoming(p.id)).length, 1);
    assert.equal(await prisma.transport.count({ where: { dispatchId: id, lineAllocated: true } }), 1, "one line-allocated Transport row per dispatch (syncLineTransport)");
    assert.equal((await centralRow(p.id)).stockValue, 44_000);
  });
  // Own fixture (2026-11-29): a dispatch recorded after rates were introduced legitimately HAS a captured rate, so this can never be judged from whatever the local database holds.
  test("I. historical records: a dispatch with no captured rate is never backfilled by reading it, and its line snapshot is not changed", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("I", "CDF"); await buy(p, "CDF", 100, 2_000, 50, 5_000);
    const id = await dispatch([{ p, qty: 20, transport: 2_000 }], "CDF", null);
    await prisma.declarerDispatch.update({ where: { id }, data: { exchangeRate: null } }); // the legacy shape
    const read = () => prisma.declarerDispatch.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { id: "asc" } } } });
    const before = await read();
    await centralRow(p.id); await incoming(p.id); await landedOf(p.id);
    assert.deepEqual(await read(), before, "no backfill, no re-pricing");
    assert.equal(before.exchangeRate, null);
  });
});

describe("approval captures the rate, refuses a silent omission, and keeps its lock (source)", () => {
  const actions = code("app/actions.ts"); const approve = fnBody(actions, "approveDeclarerDispatch");
  test("the rate is read on the server and written with the status flip, inside the DECLARER_STOCK lock, under the same compare-and-swap", () => {
    // 2026-11-04: the dispatch's OWN saved rate (captured when it was recorded) wins; only a legacy / rate-less pending dispatch reads the active Finance rate at approval.
    assert.match(approve, /const currentRate = validRate\(existing\.exchangeRate\) \?\? \(await getCurrentExchangeRate\(\)\)\?\.rate \?\? null;/);
    assert.match(approve, /withAdvisoryLock\(LOCK\.DECLARER_STOCK, existing\.declarerId, async \(tx\) => \{\s*const stockCheck = await checkDeclarerDispatchStock\(/, "J: the existing lock and stock check, unchanged");
    assert.match(approve, /updateMany\(\{ where: \{ id, status: "pending" \}, data: \{ status: "approved", locked: true, approvedAt: new Date\(\), approvedById: user\.id, exchangeRate: currentRate && currentRate > 0 \? currentRate : null \} \}\)/);
    assert.match(approve, /if \(claim\.count === 0\) throw new RejectedError\("This dispatch was already approved by someone else\."\);/, "H: a second approval loses the compare-and-swap and changes nothing");
    assert.doesNotMatch(approve, /input\.|Math\.abs|exchangeRate: existing/, "the client never supplies the rate; nothing is sign-tricked");
  });
  test("a dispatch that needs a conversion is refused when no company rate exists — never approved with a 0 transport share", () => {
    assert.match(approve, /const needsRate = existing\.lines\.some\(\(l\) => \(l\.transportCost > 0 && transportCurrency !== null && transportCurrency !== l\.currency\) \|\| l\.product\.currency !== l\.currency\);/);
    assert.match(approve, /if \(needsRate && !\(currentRate && currentRate > 0\)\) \{[\s\S]*?No company exchange rate is set, so this dispatch's/);
    assert.ok(approve.indexOf("needsRate &&") < approve.indexOf("withAdvisoryLock("), "refused before anything is written");
  });
  test("Central Stock reads the captured rate for the dispatch leg and the landed cost; the migration is additive", () => {
    const lib = code("lib/distribution.ts");
    assert.doesNotMatch(read("database/prisma/migrations/20261007150000_declarer_dispatch_exchange_rate/migration.sql"), /\bUPDATE\b|\bDELETE\b/i, "the rate column was added without touching a stored dispatch"); assert.match(lib, /const dispatchRate = l\.dispatch\.exchangeRate \?\? rate;/); assert.match(lib, /const sourceRate = l\.dispatch\.exchangeRate \?\? sourceRates\.get\(l\.dispatch\.declarerId\)\?\.get\(l\.productId\)\?\.\[l\.currency === "USD" \? "USD" : "CDF"\] \?\? null;\s+const historical = sourceRate \?\? undefined;/); // 2026-10-30: no captured rate → the source purchases\' recorded rates (lib/centralSourceRate.ts), never today\'s
    assert.match(lib, /costFrom\(unitWithTransport, l\.currency, productCurrency, historical\), dispatchShare \? costFrom\(dispatchShare, l\.currency, productCurrency, historical\) : undefined,\s*orGap\(costGap\(unitWithTransport, l\.currency, sourceRate\), transportGap\(l, l\.currency, transportCurrency, l\.dispatch\.exchangeRate \?\? sourceRate\)\)\);/); // 2026-10-29: + the rate-gap flag (presentation only — no cost changes)
    const sql = read("database/prisma/migrations/20261007150000_declarer_dispatch_exchange_rate/migration.sql");
    assert.match(sql, /ALTER TABLE "DeclarerDispatch" ADD COLUMN "exchangeRate" DOUBLE PRECISION;/);
    assert.doesNotMatch(sql.split("\n").filter((l) => !l.startsWith("--")).join("\n"), /UPDATE|DELETE|DROP|DEFAULT|NOT NULL/i);
    for (const f of ["lib/declarerStockCost.ts", "lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/metrics.ts"]) assert.doesNotMatch(code(f), /dispatch\.exchangeRate/, `${f}: untouched`);
  });
});
