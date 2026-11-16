// 2026-10-07 "Set New Price in the Product Transaction History" — the existing history reader
// (getProductTransactionHistoryPage, lib/distribution.ts) now also reads the product's committed
// StockPriceChange rows and shows each as a "Set New Price" event: previous → new unit price in the
// row's own stored currency, the units on hand it applied to, Central Stock or "Declarer — name",
// the business date, the reason and the user. A presentation change only: quantity 0, value null,
// so no total can pick it up; nothing is written, no second record, no second audit entry.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getProductTransactionHistoryPage, getWarehouseStockRowsForWarehouses, getCentralStockCostEvents } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import { recordStockPriceChange, STALE_PRICE_ERROR } from "../lib/stockPriceChange";
import { traceMovingAverageCost } from "../lib/stockCosting";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { unitMoney, fmt } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const tag = `[test] snph ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "", declarerId = "", userId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const tbl = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'StockPriceChange'`;
  if (!tbl[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  userId = (await prisma.user.findFirstOrThrow({ select: { id: true } })).id;
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: ids } } });
    await prisma.customerSale.deleteMany({ where: { notes: tag } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.declarer.deleteMany({ where: { id: declarerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
    await prisma.customer.deleteMany({ where: { name: { startsWith: tag } } });
  }
  await prisma.$disconnect();
});
const product = (name: string, currency = "CDF") => prisma.product.create({ data: { name: `${tag} ${name}`, currency, baseCost: 0, unit: "bags", status: "Active" } });
const buy = (p: { id: string; name: string }, qty: number, cost: number, date: Date, viaDeclarer = false) =>
  prisma.supplierPurchase.create({ data: { supplierId, ...(viaDeclarer ? { declarerId } : {}), date, currency: "CDF", totalAmount: qty * cost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost: cost, lineTotal: qty * cost }] } } as never });
const history = async (productId: string) => (await getProductTransactionHistoryPage(productId, 0, 100)).items;
const setPrice = (productId: string, unitCost: number, expectedUnitCost: number, declarer = false, notes = "") => recordStockPriceChange({ productId, declarerId: declarer ? declarerId : null, unitCost, expectedUnitCost, notes }, userId);
const centralUnit = async (productId: string) => ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!.unitCost;

describe("Set New Price in the product transaction history (real database)", () => {
  test("1–5/8: a Central Stock reprice is ONE history event — 'Set New Price', Central Stock, 2,500 FC → 1,800 FC, 200 on hand, the reason, the user, quantity 0 and no value", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("central"); await buy(p, 100, 2_000, D("2026-09-10")); await buy(p, 100, 3_000, D("2026-09-15"));
    const before = await history(p.id);
    const r = await setPrice(p.id, 1_800, await centralUnit(p.id), false, "market revaluation"); assert.ok(r.ok, JSON.stringify(r));
    const rows = (await history(p.id)).filter((x) => x.label === "Set New Price");
    assert.equal(rows.length, 1, "exactly one event for one price change");
    const row = rows[0];
    assert.equal(row.branchName, "Central Stock");
    assert.deepEqual(row.priceChange, { previousUnitCost: 2_500, unitCost: 1_800, currency: "CDF", quantity: 200, pool: "central" });
    assert.equal(row.reference, `${unitMoney(2_500, "CDF")} → ${unitMoney(1_800, "CDF")} · ${fmt(200)} on hand`);
    assert.deepEqual([row.quantity, row.value, row.currency, row.notes], [0, null, "CDF", "market revaluation"]);
    assert.equal(row.recordedByName, (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).name);
    assert.equal(row.date.getTime(), (await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } })).date.getTime(), "the event's own business date");
    // 11. every pre-existing row is still there, unchanged.
    const after = await history(p.id);
    assert.deepEqual(after.filter((x) => x.label !== "Set New Price").map((x) => [x.id, x.label, x.quantity, x.value]), before.map((x) => [x.id, x.label, x.quantity, x.value]));
    // 16. the Central Stock price trace shows the same event.
    const rate = (await getCurrentExchangeRate())?.rate ?? null;
    const products = await prisma.product.findMany({ where: { id: p.id }, select: { id: true, name: true, baseCost: true, currency: true, openingQuantity: true } });
    const step = traceMovingAverageCost(await getCentralStockCostEvents(central!.id, products, rate), p.id).steps.find((s) => s.source === "set new price")!;
    assert.deepEqual([step.availableQuantity, step.price.native], [200, 1_800]);
  });
  test("6/17: a Declarer Stock price record shows as 'Declarer — <name>', never as Central; the pool is in the row; the declarer's batch cost is unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("declarer"); await buy(p, 100, 2_100, D("2026-09-10"), true);
    const r = await setPrice(p.id, 2_500, 2_100, true); assert.ok(r.ok, JSON.stringify(r));
    const rows = (await history(p.id)).filter((x) => x.label === "Set New Price");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].branchName, `Declarer — ${tag} declarer`);
    assert.deepEqual(rows[0].priceChange, { previousUnitCost: 2_100, unitCost: 2_500, currency: "CDF", quantity: 100, pool: "declarer" });
    const dr = (await getDeclarerStockRows(declarerId)).find((x) => x.productId === p.id)!;
    assert.deepEqual([dr.unitCost, dr.priceSet?.unitCost], [2_100, 2_500], "FIFO (2026-11-16): the event is recorded and shown as a reference; the declarer's batch cost is still the purchase cost");
  });
  test("4/6: a USD pool's event shows USD — the stored currency, nothing converted, no rate applied to the prices", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("usd", "USD");
    await prisma.supplierPurchase.create({ data: { supplierId, date: D("2026-09-10"), currency: "USD", totalAmount: 1_000, exchangeRate: 2_000, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 50, unitCost: 20, lineTotal: 1_000 }] } } as never });
    assert.ok((await setPrice(p.id, 25, 20)).ok);
    const row = (await history(p.id)).find((x) => x.label === "Set New Price")!;
    assert.deepEqual([row.priceChange!.currency, row.priceChange!.previousUnitCost, row.priceChange!.unitCost, row.currency], ["USD", 20, 25, "USD"]);
    assert.equal(row.reference, `${unitMoney(20, "USD")} → ${unitMoney(25, "USD")} · ${fmt(50)} on hand`);
  });
  test("7: ordering — Purchase, Purchase, Set New Price, Purchase, Customer Sale come back newest first by business date, the reprice between the purchases it sits between", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("order"); await buy(p, 100, 2_000, D("2026-09-10")); await buy(p, 100, 3_000, D("2026-09-15"));
    assert.ok((await setPrice(p.id, 1_800, await centralUnit(p.id))).ok);
    const changeDate = (await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } })).date;
    await buy(p, 10, 1_000, new Date(changeDate.getTime() + 86_400_000));
    const customer = await prisma.customer.create({ data: { name: `${tag} customer` } });
    await prisma.customerSale.create({ data: { customerId: customer.id, date: new Date(changeDate.getTime() + 2 * 86_400_000), currency: "CDF", amountCdf: 9_000, notes: tag, stockAccounted: true, lines: { create: [{ productId: p.id, productName: p.name, quantity: 1, unitPrice: 9_000, lineTotal: 9_000 }] } } });
    const rows = await history(p.id);
    const idx = rows.findIndex((x) => x.label === "Set New Price");
    // `idx > 0` only held by luck: the "Opening Quantity" row carries the product's raw creation INSTANT, which is newer than the reprice's business date
    // except between 00:00 and 02:00 Africa/Lubumbashi (22:00–24:00 UTC), when the reprice's date (the new business day) is newer. The ordering invariants below
    // are the real contract and hold at every hour (found by the 2026-10-30 audit run at 00:14 CAT).
    assert.ok(idx >= 0, "the Set New Price event is in the history");
    // 2026-11-17 (Central ledger): the Opening Quantity is the starting figure, never a dated event — it always sits LAST so the running balance reads top-down.
    assert.equal(rows[rows.length - 1].id, "opening");
    const dated = rows.filter((r) => r.id !== "opening");
    for (let i = 0; i < dated.length - 1; i++) assert.ok(dated[i].date.getTime() >= dated[i + 1].date.getTime(), "newest first, the existing rule");
    assert.ok(rows.slice(0, idx).every((x) => x.date.getTime() >= changeDate.getTime()) && rows.slice(idx + 1).filter((x) => x.id !== "opening").every((x) => x.date.getTime() <= changeDate.getTime()));
  });
  test("9/12: a refused attempt (stale, no-op, invalid) leaves no event; one success is one event, however often the history is read; no audit entry is written by reading", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("refused"); await buy(p, 10, 1_000, D("2026-09-10"));
    assert.ok((await setPrice(p.id, 1_200, 1_000)).ok);
    const audits = await prisma.auditLog.count({ where: { entity: "StockPriceChange" } }).catch(() => -1);
    const stale = await setPrice(p.id, 1_300, 1_000); assert.ok(!stale.ok && stale.error === STALE_PRICE_ERROR);
    assert.ok(!(await setPrice(p.id, 1_200, 1_200)).ok); assert.ok(!(await setPrice(p.id, 0, 1_200)).ok); assert.ok(!(await setPrice(p.id, -1, 1_200)).ok);
    for (let i = 0; i < 3; i++) assert.equal((await history(p.id)).filter((x) => x.label === "Set New Price").length, 1, `read ${i + 1}`);
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: p.id } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { entity: "StockPriceChange" } }).catch(() => -1), audits, "reading the history audits nothing");
  });
  test("10: the event is not a movement and carries no value — quantity 0, value null — so Total Movements and every stock quantity are untouched; balances unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("totals"); await buy(p, 10, 1_000, D("2026-09-10"));
    const movementsBefore = await prisma.stockMovement.count({ where: { productId: p.id } });
    const qtyBefore = ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === p.id)!.available;
    assert.ok((await setPrice(p.id, 1_500, 1_000)).ok);
    const row = (await history(p.id)).find((x) => x.label === "Set New Price")!;
    assert.deepEqual([row.quantity, row.value], [0, null]);
    assert.equal(await prisma.stockMovement.count({ where: { productId: p.id } }), movementsBefore);
    assert.equal(((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === p.id)!.available, qtyBefore);
    assert.equal((await history(p.id)).reduce((a, x) => a + (x.value ?? 0), 0), (await history(p.id)).filter((x) => x.label !== "Set New Price").reduce((a, x) => a + (x.value ?? 0), 0), "summing the Value column never includes a price");
  });
});

describe("wiring (source) — presentation only", () => {
  test("the reader reads committed StockPriceChange rows, labels them 'Set New Price', distinguishes the pool, and writes nothing; the modal renders previous → new in the stored currency and 'N on hand'", () => {
    const dist = code("lib/distribution.ts");
    assert.match(dist, /prisma\.stockPriceChange\.findMany\(\{\s*where: \{ productId \}, take: SOURCE_CAP, orderBy: \[\{ date: "desc" \}, \{ createdAt: "desc" \}\]/);
    assert.match(dist, /label: "Set New Price",\s*branchName: c\.declarerId \? `Declarer — \$\{c\.declarer\?\.name \?\? "—"\}` : warehouseDisplayName\(/);
    assert.match(dist, /quantity: 0, value: null, currency: cur, exchangeRate: c\.exchangeRate,/);
    assert.doesNotMatch(dist.slice(dist.indexOf("export async function getProductTransactionHistoryPage")), /convertOneWay|Math\.abs|\.create\(|\.update\(/);
    const modal = code("components/products/ProductDetailModal.tsx");
    // 2026-11-17 ledger redesign: the units-on-hand now travel in Reference / Details (the row.reference text above), and the movement reads "Set New Price — Price Updated"; no Qty column remains.
    assert.match(modal, /ledgerDetails\(row\)/); assert.match(modal, /ledgerMovement\(row\)/); assert.doesNotMatch(modal, /h\("Qty"/);
    assert.match(code("lib/centralLedgerDisplay.ts"), /Set New Price — Price Updated/);
    assert.match(modal, /unitMoney\(row\.priceChange\.previousUnitCost, row\.priceChange\.currency as "CDF" \| "USD"\)\} → <b>\{unitMoney\(row\.priceChange\.unitCost, row\.priceChange\.currency as "CDF" \| "USD"\)\}<\/b>/);
    assert.doesNotMatch(read("app/actions.ts"), /audit\([^)]*"StockPriceChange"[\s\S]*audit\([^)]*"StockPriceChange"/, "still exactly one audit call for a price change");
    assert.equal(fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).filter((d) => /stock_price/i.test(d)).length, 1, "no new migration beyond the one that created the table");
  });
});
