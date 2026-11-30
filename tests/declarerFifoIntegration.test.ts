// 2026-11-16 — Declarer Stock FIFO cost layers, END TO END on the local test DB: real loader (loadDeclarerFifoInputs), real server actions (createDeclarerDispatch / approveDeclarerDispatch, real session + permissions),
// real screens' data (getDeclarerStockRows / ByDeclarer / AllDeclarerStockRows / product detail) and the real download builder. Every expected figure is computed here by hand from the layers, never read back from the code under test.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getDeclarerStockRows, getDeclarerStockByDeclarer, getAllDeclarerStockRows, getDeclarerProductStockDetail, getDeclarerStockOptions } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { buildDeclarerStockExport, declarerRowValueIn, declarerUnitCostLabel, declarerLandedCostIn, declarerPurchasePriceIn } from "../lib/inventoryExport";
import { replayFifo, fifoLineCost, previewFifoDraws } from "../lib/declarerFifo";
import { fmtDateInput } from "../lib/format";
import { money } from "../lib/format";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let ready = false, skip = "database not reachable";
const tag = `[test] fifo ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const yesterday = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0); return fmtDateInput(d); };
let userId = "", supplierId = "", driverId = "";
const created = { declarers: [] as string[], products: [] as string[], dispatches: [] as string[] };
let seq = 0;

const world = async () => {
  const declarer = (await prisma.declarer.create({ data: { name: `${tag} D${++seq}` } })).id; created.declarers.push(declarer);
  const mk = async (currency: "CDF" | "USD" = "CDF") => { const p = await prisma.product.create({ data: { name: `${tag} P${++seq}`, baseCost: 1, currency, unit: "pcs", status: "Active" } }); created.products.push(p.id); return p; };
  return { declarer, mk };
};
const buy = (declarerId: string, p: { id: string; name: string }, date: string, qty: number, unitCost: number, currency: "CDF" | "USD", rate: number | null, opts: { fee?: number; voided?: boolean } = {}) =>
  prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D(date), currency, exchangeRate: rate, totalAmount: qty * unitCost, notes: tag, voidedAt: opts.voided ? new Date() : null, voidReason: opts.voided ? "test" : "", lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost, declarationFee: opts.fee ?? 0, lineTotal: qty * unitCost }] } } as never });
const dispatchApproved = async (declarerId: string, productId: string, date: string, qty: number, snapshot: number, currency: "CDF" | "USD", status: "approved" | "pending" = "approved") => {
  const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status, locked: status === "approved", lines: { create: [{ productId, quantity: qty, unitCost: snapshot, currency }] } } as never }); created.dispatches.push(d.id); return d;
};
const row = async (declarerId: string, productId: string) => (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  userId = (await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } })).id;
  for (const [module, action] of [["inventory", "view"], ["inventory", "edit"], ["inventory", "approve"]] as const) await prisma.userPermission.create({ data: { userId, module, action, allowed: true } as never });
  token = `${tag}-tok`; await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  const pids = created.products;
  await prisma.stockPriceChange.deleteMany({ where: { productId: { in: pids } } }).catch(() => {});
  await prisma.declarerStockAdjustment.deleteMany({ where: { productId: { in: pids } } }).catch(() => {});
  await prisma.declarerOpeningStock.deleteMany({ where: { productId: { in: pids } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { dispatchId: { in: created.dispatches } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { OR: [{ id: { in: created.dispatches } }, { declarerId: { in: created.declarers } }] } }).catch(() => {});
  await prisma.stockMovement.deleteMany({ where: { productId: { in: pids } } }).catch(() => {});
  await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: pids } } }).catch(() => {});
  await prisma.supplierPurchase.deleteMany({ where: { notes: tag } }).catch(() => {});
  await prisma.product.deleteMany({ where: { id: { in: pids } } }).catch(() => {});
  await prisma.declarer.deleteMany({ where: { id: { in: created.declarers } } }).catch(() => {});
  if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
  if (driverId) await prisma.driver.deleteMany({ where: { id: driverId } }).catch(() => {});
  if (userId) { await prisma.auditLog.deleteMany({ where: { userId } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId } }).catch(() => {}); await prisma.userPermission.deleteMany({ where: { userId } }).catch(() => {}); await prisma.user.delete({ where: { id: userId } }).catch(() => {}); }
  await prisma.$disconnect();
});

describe("FIFO on real records — quantities, layers, costs", () => {
  test("1 one purchase, one dispatch: the remainder keeps the purchase cost; the purchase and dispatch records stay", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 100, 38.5, "USD", 2320); await dispatchApproved(w.declarer, p.id, "2026-10-01", 40, 38.5, "USD");
    const r = (await row(w.declarer, p.id))!;
    assert.deepEqual([r.quantity, r.unitCost, r.currency, r.stockValue, r.unitCostSource, r.layers.length], [60, 38.5, "USD", 2_310, "fifo-remaining-layers", 1]);
    assert.equal(await prisma.supplierPurchaseLine.count({ where: { productId: p.id } }), 1); assert.equal(await prisma.declarerDispatchLine.count({ where: { productId: p.id } }), 1);
  });

  test("2 + 3 the owner's example: 100 @ $38.50 then 100 @ $42.00, 100 dispatched → batch 1 is used up, 100 remain at $42.00", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 100, 38.5, "USD", 2300); await buy(w.declarer, p, "2026-10-01", 100, 42, "USD", 2300);
    assert.equal((await row(w.declarer, p.id))!.unitCost, 40.25, "before any dispatch: both layers → weighted equivalent");
    await dispatchApproved(w.declarer, p.id, "2026-10-05", 100, 38.5, "USD");
    const r = (await row(w.declarer, p.id))!;
    assert.deepEqual([r.quantity, r.unitCost, r.stockValue, r.layers.map((l) => [l.remaining, l.landedUnitCost])], [100, 42, 4_200, [[100, 42]]], "100 units at $42.00 — dispatched units no longer influence the cost");
    const detail = (await getDeclarerProductStockDetail(w.declarer, p.id))!;
    assert.deepEqual(detail.layers.map((l) => [l.originalQuantity, l.remaining]), [[100, 0], [100, 100]], "the history keeps the used-up layer");
    assert.deepEqual(detail.layerConsumptions.map((c) => [c.quantity, c.landedUnitCost]), [[100, 38.5]], "the dispatch took exactly batch 1 at its own cost");
  });

  test("4 + 5 partial consumption and several dispatches: oldest layer first, every layer keeps its own cost", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    for (const [d, c] of [["2026-09-01", 10], ["2026-10-01", 20], ["2026-11-01", 30]] as const) await buy(w.declarer, p, d, 100, c, "CDF", 2300);
    await dispatchApproved(w.declarer, p.id, "2026-11-02", 150, 1, "CDF"); await dispatchApproved(w.declarer, p.id, "2026-11-03", 30, 1, "CDF");
    const r = (await row(w.declarer, p.id))!;
    assert.deepEqual(r.layers.map((l) => [l.remaining, l.landedUnitCost]), [[20, 20], [100, 30]]);
    assert.deepEqual([r.quantity, r.stockValue], [120, 20 * 20 + 100 * 30]); assert.equal(r.unitCost, 3_400 / 120);
  });

  test("6 two declarers hold the same product: each keeps ITS OWN layers and cost; a dispatch from one never touches the other", async (t) => {
    if (!ready) return t.skip(skip);
    const a = await world(); const b = await world(); const p = await a.mk();
    await buy(a.declarer, p, "2026-09-01", 100, 10, "CDF", 2300); await buy(a.declarer, p, "2026-10-01", 100, 20, "CDF", 2300); await buy(b.declarer, p, "2026-09-15", 50, 99, "CDF", 2300);
    await dispatchApproved(a.declarer, p.id, "2026-11-01", 100, 10, "CDF");
    assert.deepEqual([(await row(a.declarer, p.id))!.unitCost, (await row(a.declarer, p.id))!.quantity], [20, 100]);
    assert.deepEqual([(await row(b.declarer, p.id))!.unitCost, (await row(b.declarer, p.id))!.quantity], [99, 50]);
  });

  test("7 + 8 mixed CDF and USD layers: neither is excluded; each keeps its OWN saved rate; after the USD layer is dispatched the CDF layer is valued at ITS 2,320 (= $38.50 a unit), never at the USD layer's 2,290 or today's rate", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 150, 26.5, "USD", 2290); await buy(w.declarer, p, "2026-10-01", 100, 89_320, "CDF", 2320);
    const mixed = (await row(w.declarer, p.id))!;
    assert.equal(mixed.mixedCurrency, true); assert.deepEqual(mixed.slices.map((s) => [s.currency, s.stockValue]).sort(), [["CDF", 8_932_000], ["USD", 3_975]]);
    assert.deepEqual(mixed.nativeByCurrency, { CDF: 8_932_000, USD: 3_975 }, "both currencies counted in full");
    assert.equal(declarerUnitCostLabel(mixed).text, "Mixed — $26.50 + 89,320 FC");
    const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === w.declarer)!;
    assert.deepEqual([group.valueIn.USD.complete, group.valueIn.USD.total], [true, 3_975 + 8_932_000 / 2320], "USD view: the USD layer exact + the CDF layer at ITS 2,320");
    assert.deepEqual([group.valueIn.CDF.complete, group.valueIn.CDF.total], [true, 8_932_000 + 3_975 * 2290], "CDF view: the CDF layer exact + the USD layer at ITS 2,290");
    assert.equal(group.totalValueByCurrency.get("USD"), 3_975); assert.equal(group.totalValueByCurrency.get("CDF"), 8_932_000, "per-currency totals keep BOTH");
    await dispatchApproved(w.declarer, p.id, "2026-10-05", 150, 26.5, "USD");
    const after = (await row(w.declarer, p.id))!;
    assert.deepEqual([after.mixedCurrency, after.quantity, after.unitCost, after.currency, after.stockValue], [false, 100, 89_320, "CDF", 8_932_000]);
    assert.equal(after.valueAtPurchaseRates.USD, 8_932_000 / 2320, "$3,850 — the purchase's own saved rate");
    assert.notEqual(after.valueAtPurchaseRates.USD, 8_932_000 / 2290); assert.notEqual(after.valueAtPurchaseRates.USD, 8_932_000 / 2350, "not today's company rate");
    assert.equal(after.valueAtPurchaseRates.USD! / 100, 38.5, "the $38.50 purchase shows $38.50 a unit once it is the stock that is left");
  });

  test("9 a layer with no saved rate cannot be converted: the other-currency value is unavailable (null) and the cause is named; the native value is exact", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 10, 1_000, "CDF", null);
    const r = (await row(w.declarer, p.id))!;
    assert.deepEqual([r.stockValue, r.valueAtPurchaseRates.CDF, r.valueAtPurchaseRates.USD, r.rateGap], [10_000, 10_000, null, ["purchase"]]);
  });

  test("10 Set New Price never rewrites inventory cost: a recorded declarer price changes no layer, no quantity, no value", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 100, 100, "CDF", 2300);
    const before = (await row(w.declarer, p.id))!;
    await prisma.stockPriceChange.create({ data: { productId: p.id, declarerId: w.declarer, unitCost: 999, currency: "CDF", exchangeRate: 2300, previousUnitCost: 100, quantity: 100, date: D("2026-10-01") } });
    const after = (await row(w.declarer, p.id))!;
    assert.deepEqual([after.unitCost, after.stockValue, after.quantity, after.layers.map((l) => l.landedUnitCost)], [before.unitCost, before.stockValue, before.quantity, [100]]);
    assert.equal(after.priceSet?.unitCost, 999, "still recorded and shown as a reference");
  });

  test("11 + 12 + 13 opening stock is the oldest layer; a positive adjustment is costed at the last purchase price (2026-11-28); a negative adjustment consumes by FIFO", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk("USD");
    await prisma.declarerOpeningStock.create({ data: { declarerId: w.declarer, productId: p.id, quantity: 50, unitCost: 8, currency: "USD", goodsValue: 400, exchangeRate: 2300, date: D("2026-01-01") } });
    await buy(w.declarer, p, "2026-09-01", 50, 12, "USD", 2300);
    await prisma.declarerStockAdjustment.create({ data: { declarerId: w.declarer, productId: p.id, quantity: 5, quantityBefore: 100, quantityAfter: 105, reason: "Physical count correction", notes: "", date: D("2026-10-01") } });
    let r = (await row(w.declarer, p.id))!;
    assert.deepEqual([r.quantity, r.unknownCostQuantity, r.stockValue], [105, 0, 50 * 8 + 50 * 12 + 5 * 12], "the 5 added units are valued at the last purchase ($12)");
    await prisma.declarerStockAdjustment.create({ data: { declarerId: w.declarer, productId: p.id, quantity: -60, quantityBefore: 105, quantityAfter: 45, reason: "Damaged goods", notes: "", date: D("2026-10-02") } });
    r = (await row(w.declarer, p.id))!;
    assert.deepEqual(r.layers.map((l) => [l.kind, l.remaining]), [["purchase", 40], ["adjustment", 5]], "−60 took the opening layer (50 @ $8) then 10 of the purchase — oldest first");
    assert.deepEqual([r.quantity, r.stockValue, r.unitCost], [45, 45 * 12, 12]);
  });

  test("13b an Opening Goods row saved with NO cost (0) is counted and flagged, never valued and never given a cost", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await prisma.declarerOpeningStock.create({ data: { declarerId: w.declarer, productId: p.id, quantity: 10, unitCost: 0, currency: "CDF", goodsValue: 0, exchangeRate: null, date: D("2026-01-01") } });
    const r = (await row(w.declarer, p.id))!; assert.deepEqual([r.quantity, r.unknownCostQuantity, r.stockValue, r.unitCostSource], [10, 10, 0, "no-purchase-history"]);
    await buy(w.declarer, p, "2026-09-01", 10, 50, "CDF", 2300);
    const r2 = (await row(w.declarer, p.id))!; assert.deepEqual([r2.quantity, r2.unknownCostQuantity, r2.stockValue], [20, 10, 500], "the 10 uncosted units are the OLDEST layer: the next dispatch takes them first at no cost — they are never silently priced");
  });

  test("14 a voided purchase never becomes a layer", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 100, 10, "CDF", 2300); await buy(w.declarer, p, "2026-09-02", 999, 1, "CDF", 2300, { voided: true });
    const r = (await row(w.declarer, p.id))!; assert.deepEqual([r.quantity, r.layers.length, r.stockValue], [100, 1, 1_000]);
  });

  test("15 a pending dispatch has no stock effect; reversing (deleting) an approved dispatch gives its units back to the layers they came from", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 100, 10, "CDF", 2300); await buy(w.declarer, p, "2026-10-01", 100, 20, "CDF", 2300);
    await dispatchApproved(w.declarer, p.id, "2026-11-01", 60, 1, "CDF", "pending");
    assert.deepEqual([(await row(w.declarer, p.id))!.quantity, (await row(w.declarer, p.id))!.unitCost], [200, 15], "pending: nothing consumed");
    const ap = await dispatchApproved(w.declarer, p.id, "2026-11-02", 100, 1, "CDF");
    assert.deepEqual((await row(w.declarer, p.id))!.layers.map((l) => l.remaining), [100]);
    await prisma.declarerDispatch.delete({ where: { id: ap.id } });
    assert.deepEqual((await row(w.declarer, p.id))!.layers.map((l) => l.remaining), [100, 100], "reversed: the oldest layer is whole again");
  });

  test("16 a fully consumed product has no row and no valuation, while every purchase and dispatch record is still in the database", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 10, 10, "CDF", 2300); await dispatchApproved(w.declarer, p.id, "2026-10-01", 10, 10, "CDF");
    assert.equal(await row(w.declarer, p.id), undefined); const detail = (await getDeclarerProductStockDetail(w.declarer, p.id))!;
    assert.deepEqual([detail.quantity, detail.stockValue, detail.layers.map((l) => l.remaining), detail.purchases.length, detail.dispatches.length], [0, 0, [0], 1, 1]);
  });

  test("17 negative stock is detected, never hidden: 10 dispatched against 3 purchased → −7, flagged, nothing invented", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 3, 10, "CDF", 2300); await dispatchApproved(w.declarer, p.id, "2026-10-01", 10, 10, "CDF");
    const r = (await row(w.declarer, p.id))!; assert.deepEqual([r.quantity, r.deficitQuantity, r.stockValue], [-7, 7, 0]);
    assert.equal((await getDeclarerStockByDeclarer()).find((g) => g.declarerId === w.declarer)!.rows[0].deficit, true);
  });
});

describe("one valuation everywhere — screens, downloads, General Report", () => {
  test("18 + 19 the View All table, the group total and the Download agree row by row and in total, including a mixed-currency row", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p1 = await w.mk(), p2 = await w.mk("USD");
    await buy(w.declarer, p1, "2026-09-01", 150, 26.5, "USD", 2290); await buy(w.declarer, p1, "2026-10-01", 100, 89_320, "CDF", 2320);
    await buy(w.declarer, p2, "2026-09-01", 50, 10, "USD", 2300); await buy(w.declarer, p2, "2026-10-01", 50, 30, "USD", 2300); await dispatchApproved(w.declarer, p2.id, "2026-10-05", 50, 10, "USD");
    const g = (await getDeclarerStockByDeclarer()).find((x) => x.declarerId === w.declarer)!;
    for (const cur of ["CDF", "USD"] as const) {
      const sum = g.rows.reduce((a, r) => a + (declarerRowValueIn(r, cur).value ?? NaN), 0);
      assert.ok(Math.abs(sum - g.valueIn[cur].total) < 1e-6, `${cur}: Σ row values ${sum} = group total ${g.valueIn[cur].total}`);
      const sheet = buildDeclarerStockExport({ group: g, currency: cur, generatedAt: "now" });
      assert.equal(sheet.totalValue, g.valueIn[cur].total, `${cur}: the download total is the screen total`);
      assert.equal(sheet.totalQuantity, g.totalQuantity);
      g.rows.forEach((r, i) => { assert.equal(sheet.rows[i][9], money(declarerRowValueIn(r, cur).value!, cur), `${cur}: row ${r.productName} value`); assert.ok(String(sheet.rows[i][7]).startsWith(declarerLandedCostIn(r, cur).text), "the landed unit-cost wording is the screen's (selected currency)"); assert.equal(sheet.rows[i][6], declarerPurchasePriceIn(r, cur).text, "the purchase-price wording is the screen's (selected currency)"); });
    }
    assert.equal(g.rows.find((r) => r.productId === p2.id)!.unitCost, 30, "the dispatched $10 batch no longer influences the USD product");
  });

  test("20 the General Report / dashboard Declarer Stock total moves by exactly the new rows' values (both currencies)", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await getAllDeclarerStockRows();
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 150, 26.5, "USD", 2290); await buy(w.declarer, p, "2026-10-01", 100, 89_320, "CDF", 2320); await dispatchApproved(w.declarer, p.id, "2026-10-05", 60, 26.5, "USD");
    const after = await getAllDeclarerStockRows(); const r = (await row(w.declarer, p.id))!;
    assert.ok(Math.abs(after.totalValueCdf - before.totalValueCdf - r.stockValueCdf) < 1e-3 && Math.abs(after.totalValueUsd - before.totalValueUsd - r.stockValueUsd) < 1e-3, "company-wide totals = before + this row, in both currencies");
    assert.ok(r.nativeByCurrency.USD === 90 * 26.5 && r.nativeByCurrency.CDF === 8_932_000, "90 USD units left + the whole CDF layer: nothing dropped");
  });
});

describe("dispatch costing — the cost of the units a dispatch actually takes", () => {
  const create = async (declarerId: string, lines: { productId: string; quantity: number }[]) => A().createDeclarerDispatch({ declarerId, driverId, date: yesterday(), reference: "t", notes: "", lines: lines.map((l) => ({ ...l, unitCost: 0, currency: "USD" })) }) as Promise<{ ok: boolean; error?: string; id?: string }>;
  const lineOf = async (id: string) => (await prisma.declarerDispatchLine.findMany({ where: { dispatchId: id } }));

  test("21 a dispatch spanning two layers saves the quantity-weighted cost of exactly those units; once approved, the stock consumes the same layers and the same value", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 100, 38.5, "USD", 2300); await buy(w.declarer, p, "2026-10-01", 100, 42, "USD", 2300);
    token = `${tag}-tok`;
    const r = await create(w.declarer, [{ productId: p.id, quantity: 120 }]); assert.ok(r.ok, r.error); created.dispatches.push(r.id!);
    const [line] = await lineOf(r.id!); const expected = (100 * 38.5 + 20 * 42) / 120;
    assert.ok(Math.abs(line.unitCost - expected) < 1e-9 && line.currency === "USD", `snapshot ${line.unitCost} vs ${expected}`);
    const ap = await A().approveDeclarerDispatch(r.id!) as { ok: boolean; error?: string }; assert.ok(ap.ok, ap.error);
    const rows = (await row(w.declarer, p.id))!; assert.deepEqual([rows.quantity, rows.unitCost, rows.stockValue], [80, 42, 3_360]);
    const detail = (await getDeclarerProductStockDetail(w.declarer, p.id))!;
    const consumedValue = detail.layerConsumptions.reduce((a, c) => a + c.quantity * c.landedUnitCost, 0);
    assert.ok(Math.abs(consumedValue - line.quantity * line.unitCost) < 1e-9, "the layers consumed are worth exactly what the dispatch line carries");
    assert.deepEqual(detail.layerConsumptions.map((c) => [c.quantity, c.landedUnitCost]), [[100, 38.5], [20, 42]]);
  });

  test("21b two lines of the SAME product in one dispatch are costed in order, each from what the earlier one left; a dispatch can never take more than the layers hold", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 100, 10, "USD", 2300); await buy(w.declarer, p, "2026-10-01", 100, 20, "USD", 2300);
    const r = await create(w.declarer, [{ productId: p.id, quantity: 60 }, { productId: p.id, quantity: 80 }]); assert.ok(r.ok, r.error); created.dispatches.push(r.id!);
    const lines = (await lineOf(r.id!)).sort((a, b) => a.quantity - b.quantity);
    assert.deepEqual(lines.map((l) => [l.quantity, l.unitCost]), [[60, 10], [80, (40 * 10 + 40 * 20) / 80]]);
    const over = await create(w.declarer, [{ productId: p.id, quantity: 201 }]); assert.equal(over.ok, false, "more than the layers hold is refused by the existing stock check");
  });

  test("21c stock bought in BOTH currencies: the line is costed in the currency holding most units, the other at ITS layers' saved rate — 150 USD @ $26.50 + 50 CDF @ 89,320 (rate 2,320 = $38.50) → $29.50 a unit", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 150, 26.5, "USD", 2290); await buy(w.declarer, p, "2026-10-01", 100, 89_320, "CDF", 2320);
    const r = await create(w.declarer, [{ productId: p.id, quantity: 200 }]); assert.ok(r.ok, r.error); created.dispatches.push(r.id!);
    const [line] = await lineOf(r.id!);
    assert.equal(line.currency, "USD"); assert.ok(Math.abs(line.unitCost - (150 * 26.5 + 50 * (89_320 / 2320)) / 200) < 1e-9, `got ${line.unitCost}`); assert.ok(Math.abs(line.unitCost - 29.5) < 1e-9);
  });

  test("22 historical dispatch snapshots are never rewritten, and Central Stock still values the goods at the snapshot it received — not at any declarer layer cost", async (t) => {
    if (!ready) return t.skip(skip);
    const central = await getCentralBranch(); if (!central) return t.skip("no Central Branch configured");
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 100, 2_000, "CDF", 2300);
    const d = await dispatchApproved(w.declarer, p.id, "2026-10-01", 10, 5_000, "CDF");          // a historical snapshot (5,000) that no layer explains
    const lineBefore = (await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: d.id } }));
    await row(w.declarer, p.id); await getDeclarerStockByDeclarer(); await getAllDeclarerStockRows(); await getDeclarerProductStockDetail(w.declarer, p.id);
    const lineAfter = (await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: d.id } }));
    assert.deepEqual([lineAfter.unitCost, lineAfter.currency, lineAfter.quantity, lineAfter.transportCost], [lineBefore.unitCost, lineBefore.currency, lineBefore.quantity, lineBefore.transportCost], "reading valuations writes nothing");
    const c = ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []).find((x) => x.productId === p.id)!;
    assert.deepEqual([c.available, c.unitCost], [10, 5_000], "Central Stock received the goods at the snapshot (5,000), untouched by FIFO");
    assert.equal((await row(w.declarer, p.id))!.unitCost, 2_000, "the declarer's remaining 90 are valued from their own layer");
  });
});

describe("Purchase Unit Price is the layer's price — never an average, never converted; the landed cost is separate", () => {
  test("SAVO SONA / JEFF shape: 100 @ 89,320 FC (+ 500 declaration fee per unit, + 1,000 line transport) → the layer shows 89,320 FC / FC / 100 originally; landed 89,830 is a SEPARATE figure; remaining = 100 − 30 dispatched − 5 adjusted = 65", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    const purchase = await prisma.supplierPurchase.create({ data: { supplierId, declarerId: w.declarer, date: D("2026-10-01"), currency: "CDF", exchangeRate: 2320, totalAmount: 100 * 89_320, invoiceNumber: "INV-SAVO-1", notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 89_320, declarationFee: 500, transportCost: 1_000, lineTotal: 100 * 89_320 }] } } as never, include: { lines: true } });
    await dispatchApproved(w.declarer, p.id, "2026-10-10", 30, 1, "CDF");
    await prisma.declarerStockAdjustment.create({ data: { declarerId: w.declarer, productId: p.id, quantity: -5, quantityBefore: 70, quantityAfter: 65, reason: "Damaged goods", notes: "", date: D("2026-10-11") } });
    const r = (await row(w.declarer, p.id))!; const layer = r.layers[0];
    assert.deepEqual([layer.unitCost, layer.currency, layer.exchangeRate, layer.originalQuantity, layer.remaining, layer.purchaseLineId, layer.purchaseId, layer.invoiceNumber], [89_320, "CDF", 2320, 100, 65, purchase.lines[0].id, purchase.id, "INV-SAVO-1"], "the PURCHASE price, currency, saved rate, original quantity and the purchase/line it came from — exactly as recorded");
    assert.deepEqual([layer.declarationFee, layer.transportCost, layer.landedUnitCost], [500, 10, 89_830], "declaration + transport are added in the LANDED cost only: 89,320 + 500 + 1,000 ÷ 100");
    assert.notEqual(layer.unitCost, layer.landedUnitCost, "the purchase price is never replaced by the landed cost");
    assert.equal(r.quantity, 65); assert.equal(declarerUnitCostLabel(r).purchase, "89,320 FC", "the screens' Purchase Unit Price"); assert.equal(declarerUnitCostLabel(r).text, "89,830 FC", "the screens' Landed Unit Cost");
    const detail = (await getDeclarerProductStockDetail(w.declarer, p.id))!; assert.equal(detail.layers[0].unitCost, 89_320); assert.equal(detail.purchases[0].unitCost, 89_320, "the detail's purchase history and its layer agree");
    const sheet = buildDeclarerStockExport({ group: (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === w.declarer)!, currency: "CDF", generatedAt: "now" });
    assert.deepEqual([sheet.rows[0][6], sheet.rows[0][7]], ["89,320 FC", "89,830 FC"], "the download carries both, separately");
  });

  test("EVERY non-voided declarer purchase line in the database becomes a layer carrying exactly its recorded unit price, currency, saved rate and fee (nothing averaged, converted or dropped)", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 150, 26.5, "USD", 2290, { fee: 1.25 }); await buy(w.declarer, p, "2026-10-01", 100, 89_320, "CDF", 2320);
    const lines = await prisma.supplierPurchaseLine.findMany({ where: { productId: { not: null }, purchase: { voidedAt: null, declarerId: { not: null } } }, select: { id: true, unitCost: true, declarationFee: true, quantity: true, purchase: { select: { currency: true, exchangeRate: true, declarerId: true } } } });
    const declarerIds = [...new Set(lines.map((l) => l.purchase.declarerId!))];
    const inputs = await (await import("../lib/declarers")).loadDeclarerFifoInputs(declarerIds);
    const inflowById = new Map([...inputs.values()].flatMap((v) => v.inflows).filter((i) => i.kind === "purchase").map((i) => [i.refs.purchaseLineId!, i]));
    let checked = 0;
    for (const l of lines) { const i = inflowById.get(l.id); assert.ok(i, `line ${l.id} became a layer`); assert.deepEqual([i!.unitCost, i!.declarationFee, i!.currency, i!.exchangeRate, i!.quantity], [l.unitCost, l.declarationFee, l.purchase.currency, l.purchase.exchangeRate, l.quantity]); checked++; }
    assert.ok(checked >= 2, `${checked} purchase lines checked`);
  });
});

describe("approval — concurrency, insufficient stock and cost re-derived from the layers actually consumed", () => {
  const create = async (declarerId: string, lines: { productId: string; quantity: number }[]) => A().createDeclarerDispatch({ declarerId, driverId, date: yesterday(), reference: "t", notes: "", lines: lines.map((l) => ({ ...l, unitCost: 0, currency: "USD" })) }) as Promise<{ ok: boolean; error?: string; id?: string }>;
  const approve = (id: string) => A().approveDeclarerDispatch(id) as Promise<{ ok: boolean; error?: string }>;
  const lineCost = async (id: string) => (await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: id } })).unitCost;
  const status = async (id: string) => (await prisma.declarerDispatch.findUniqueOrThrow({ where: { id } })).status;

  test("two PENDING dispatches that each fit alone but not together: the first approval succeeds, the second is refused with the numbers, nothing is consumed twice and its line is untouched", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-tok`; const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 100, 10, "USD", 2300);
    const x = await create(w.declarer, [{ productId: p.id, quantity: 80 }]), y = await create(w.declarer, [{ productId: p.id, quantity: 70 }]); // different quantities: identical ones are stopped earlier by the duplicate-submit guard
    assert.ok(x.ok && y.ok, `both are accepted while pending — a pending dispatch consumes nothing (${x.error ?? y.error ?? ""})`); created.dispatches.push(x.id!, y.id!);
    assert.ok((await approve(x.id!)).ok);
    const second = await approve(y.id!); assert.equal(second.ok, false); assert.match(second.error ?? "", /20|available|only|exceed|stock/i, second.error);
    assert.equal(await status(y.id!), "pending"); assert.equal(await lineCost(y.id!), 10, "the refused dispatch's saved cost is untouched");
    const r = (await row(w.declarer, p.id))!; assert.deepEqual([r.quantity, r.layers[0].remaining], [20, 20], "80 consumed once, never twice (the 70 would have been a second claim on the same 100)");
  });

  test("CONCURRENT approvals (both fired at the same instant, 3 rounds): exactly one wins, the other is refused, and the layer is consumed exactly once", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-tok`;
    for (let round = 0; round < 3; round++) {
      const w = await world(); const p = await w.mk("USD");
      await buy(w.declarer, p, "2026-09-01", 100, 10, "USD", 2300);
      const x = await create(w.declarer, [{ productId: p.id, quantity: 80 }]), y = await create(w.declarer, [{ productId: p.id, quantity: 70 }]); assert.ok(x.ok && y.ok, x.error ?? y.error); created.dispatches.push(x.id!, y.id!);
      const [a, b] = await Promise.all([approve(x.id!), approve(y.id!)]);
      assert.equal([a.ok, b.ok].filter(Boolean).length, 1, `round ${round}: exactly one approval wins — got ${JSON.stringify([a, b])}`);
      assert.deepEqual([await status(x.id!), await status(y.id!)].sort(), ["approved", "pending"]);
      const winnerQty = a.ok ? 80 : 70; const r = (await row(w.declarer, p.id))!;
      assert.deepEqual([r.quantity, r.layers[0].remaining], [100 - winnerQty, 100 - winnerQty], `round ${round}: the layer is consumed exactly once (by the winner's ${winnerQty})`);
    }
  });

  test("the cost saved on a pending dispatch is only a PREVIEW: at approval it is re-derived from the layers the dispatch really consumes (layers 100 @ $10 then 100 @ $20; X takes 100, Y takes 50 → Y is re-costed to $20)", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-tok`; const w = await world(); const p = await w.mk("USD");
    await buy(w.declarer, p, "2026-09-01", 100, 10, "USD", 2300); await buy(w.declarer, p, "2026-10-01", 100, 20, "USD", 2300);
    const x = await create(w.declarer, [{ productId: p.id, quantity: 100 }]); const y = await create(w.declarer, [{ productId: p.id, quantity: 50 }]); created.dispatches.push(x.id!, y.id!);
    assert.deepEqual([await lineCost(x.id!), await lineCost(y.id!)], [10, 10], "both previews drew the same oldest layer");
    assert.ok((await approve(x.id!)).ok); assert.ok((await approve(y.id!)).ok);
    assert.deepEqual([await lineCost(x.id!), await lineCost(y.id!)], [10, 20], "after approval each dispatch carries the cost of the units it actually took");
    const detail = (await getDeclarerProductStockDetail(w.declarer, p.id))!;
    const worth = (dispatchId: string) => detail.layerConsumptions.filter((c) => c.dispatchId === dispatchId).reduce((a, c) => a + c.quantity * c.landedUnitCost, 0);
    assert.equal(worth(x.id!), 100 * 10); assert.equal(worth(y.id!), 50 * 20, "snapshot × quantity equals the value of the layers consumed");
    assert.ok(await prisma.auditLog.findFirst({ where: { entity: "DeclarerDispatch", detail: { contains: "re-derived from the FIFO layers" } } }), "the re-costing is written to the audit log");
  });

  test("approving a dispatch never rewrites an already-approved (historical) dispatch's snapshot", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-tok`; const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 100, 2_000, "CDF", 2300);
    const h = await dispatchApproved(w.declarer, p.id, "2026-10-01", 10, 5_000, "CDF");                 // historical snapshot no layer explains
    const z = await create(w.declarer, [{ productId: p.id, quantity: 20 }]); created.dispatches.push(z.id!);
    const hBefore = await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: h.id } });
    assert.ok((await approve(z.id!)).ok);
    const hAfter = await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: h.id } });
    assert.deepEqual([hAfter.unitCost, hAfter.currency, hAfter.quantity], [hBefore.unitCost, hBefore.currency, hBefore.quantity]);
    assert.equal(await lineCost(z.id!), 2_000);
  });
});

describe("pure edges", () => {
  test("a dispatch line that mixes currencies with NO rate anywhere cannot be costed: refused with an instruction, never guessed", () => {
    const layers = [{ key: "a", remaining: 10, landedUnitCost: 5, currency: "USD", exchangeRate: null, costKnown: true }, { key: "b", remaining: 10, landedUnitCost: 5_000, currency: "CDF", exchangeRate: null, costKnown: true }];
    const c = fifoLineCost(previewFifoDraws(layers, [15])[0].draws, null);
    assert.equal(c.ok, false); assert.match((c as { error: string }).error, /exchange rate on the dispatch/);
    const withRate = fifoLineCost(previewFifoDraws(layers, [15])[0].draws, 2_500); assert.ok(withRate.ok);
  });
  test("replay is deterministic for equal dates: creation order then id decide", () => {
    const mk = (id: string, created: number) => ({ key: id, id, kind: "purchase" as const, date: D("2026-10-01"), createdAt: new Date(created), quantity: 10, costKnown: true, unitCost: 1, declarationFee: 0, transportCost: 0, currency: "CDF", exchangeRate: null, refs: {} });
    const r = replayFifo([mk("b", 2), mk("a", 1)], [{ key: "o", id: "o", kind: "dispatch", date: D("2026-10-02"), createdAt: new Date(3), quantity: 10, refs: {} }]);
    assert.deepEqual(r.layers.map((l) => [l.key, l.remaining]), [["a", 0], ["b", 10]]);
  });
  test("options expose the layers behind the next unit's cost for the dispatch form", async (t) => {
    if (!ready) return t.skip(skip);
    const w = await world(); const p = await w.mk();
    await buy(w.declarer, p, "2026-09-01", 100, 10, "CDF", 2300); await buy(w.declarer, p, "2026-10-01", 100, 20, "CDF", 2300);
    const o = (await getDeclarerStockOptions(w.declarer)).find((x) => x.productId === p.id)!;
    assert.deepEqual([o.available, o.landedCost, o.currency, o.layers.map((l) => [l.remaining, l.landedUnitCost])], [200, 10, "CDF", [[100, 10], [100, 20]]]);
  });
});
