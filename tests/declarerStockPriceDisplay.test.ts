// Declarer Stock "Set New Price": every saved price is the one every reader shows, for that product only, and history keeps its own figures.
// Real server actions, local test database, own fixtures. No audit entry is deleted.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getDeclarerStockRows, getDeclarerStockByDeclarer, getDeclarerProductStockDetail } from "../lib/declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getConfiguredTimezone, businessDateOfInstant } from "../lib/timezone";
import { declarerLandedCostIn, declarerReferencePrice, declarerReferencePriceIn, buildDeclarerStockExport } from "../lib/inventoryExport";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const A = () => require("../app/actions") as typeof import("../app/actions");
/* eslint-enable @typescript-eslint/no-require-imports */

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] dsp ${Date.now()}`; const PASSWORD = "pw-test-1234";
let ready = false, userId = "", madeCentral = "", madeRate = "", categoryId = "";
const made = { declarers: [] as string[], suppliers: [] as string[], products: [] as string[], branches: [] as string[], drivers: [] as string[], transports: [] as string[] };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  // The new columns must exist (the migration is applied by the tester): otherwise the whole file skips, never fails on a stale database.
  const col = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM information_schema.columns WHERE table_name = 'CompanyExpense' AND column_name = 'paidByBranchId'`;
  if (Number(col[0]?.n ?? 0) === 0) return;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const u = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } }); userId = u.id;
  await prisma.session.create({ data: { token: tag, userId, expiresAt: new Date(Date.now() + 3_600_000) } }); token = tag;
  if (!(await prisma.branch.findFirst({ where: { type: "warehouse" } }))) madeCentral = (await prisma.branch.create({ data: { name: `${tag} central`, type: "warehouse" } })).id;
  if (!(await prisma.exchangeRate.findFirst())) madeRate = (await prisma.exchangeRate.create({ data: { rate: 2_000, effectiveAt: D("2026-01-01") } })).id;
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    const decl = { declarerId: { in: made.declarers } }, sup = { supplierId: { in: made.suppliers } };
    const payments = [...await prisma.supplierPayment.findMany({ where: sup, select: { id: true } }), ...await prisma.declarerPayment.findMany({ where: decl, select: { id: true } }), ...await prisma.transportPayment.findMany({ where: { transportId: { in: made.transports } }, select: { id: true } }), ...await prisma.driverPayment.findMany({ where: { driverId: { in: made.drivers } }, select: { id: true } })];
    await prisma.companyExpense.deleteMany({ where: { OR: [{ sourceId: { in: payments.map((p) => p.id) } }, { categoryId }] } });
    await prisma.transportPayment.deleteMany({ where: { OR: [{ transportId: { in: made.transports } }, { transport: { dispatch: decl } }] } });
    await prisma.transport.deleteMany({ where: { OR: [{ id: { in: made.transports } }, { dispatch: decl }, { purchase: sup }] } });
    await prisma.driverPayment.deleteMany({ where: { driverId: { in: made.drivers } } });
    await prisma.declarerDispatch.deleteMany({ where: decl }); await prisma.declarerStockAdjustment.deleteMany({ where: decl }); await prisma.declarerPayment.deleteMany({ where: decl });
    await prisma.supplierPayment.deleteMany({ where: sup }); await prisma.supplierPurchase.deleteMany({ where: sup }); await prisma.declarerOpeningStock.deleteMany({ where: decl });
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: made.products } } });
    await prisma.declarer.deleteMany({ where: { id: { in: made.declarers } } }); await prisma.supplier.deleteMany({ where: { id: { in: made.suppliers } } });
    await prisma.driver.deleteMany({ where: { id: { in: made.drivers } } }); await prisma.product.deleteMany({ where: { id: { in: made.products } } });
    await prisma.expenseCategory.deleteMany({ where: { id: categoryId } });
    await prisma.branch.deleteMany({ where: { id: { in: [...made.branches, ...(madeCentral ? [madeCentral] : [])] } } });
    if (madeRate) await prisma.exchangeRate.delete({ where: { id: madeRate } }).catch(() => {});
    await prisma.session.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } }); // AuditLog.userId is SetNull: the history stays
  }
  await prisma.$disconnect();
});

type Res = { ok: boolean; error?: string; id: string };
const ok = async (p: Promise<unknown>) => { const r = (await p) as Res; assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const fails = async (p: Promise<unknown>, re: RegExp) => { const r = (await p) as Res; assert.equal(r.ok, false); assert.match(r.error ?? "", re); };
let n = 0; const name = (k: string) => `${tag} ${k} ${++n}`;
const supplier = async () => { const s = await prisma.supplier.create({ data: { name: name("sup") } }); made.suppliers.push(s.id); return s; };
const declarer = async () => { const d = await prisma.declarer.create({ data: { name: name("decl") } }); made.declarers.push(d.id); return d; };
const product = async () => { const p = await prisma.product.create({ data: { name: name("prod"), unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } }); made.products.push(p.id); return p; };
const branch = async () => { const b = await prisma.branch.create({ data: { name: name("branch"), type: "branch" } }); made.branches.push(b.id); return b; };
const driverFor = async () => { const d = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(d.id); return d; };
const obligation = async (amount = 100_000, currency = "CDF") => { const t = await prisma.transport.create({ data: { amount, currency, date: D("2026-03-01"), transporterName: name("carrier") } }); made.transports.push(t.id); return t; };
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);

const D1 = "2026-03-01";
const buy = async (declarerId: string, productId: string, unitCost: number, currency: "CDF" | "USD", rate: number | null, quantity = 10, date = D1) => {
  const s = await supplier();
  return prisma.supplierPurchase.create({ data: { supplierId: s.id, declarerId, date: D(date), invoiceNumber: name("inv"), currency, exchangeRate: rate, totalAmount: unitCost * quantity, lines: { create: [{ productId, productName: "p", quantity, unitCost, declarationFee: 0, transportCost: 0, lineTotal: unitCost * quantity }] } } as never });
};
const rowOf = async (declarerId: string, productId: string) => (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
// What the Set New Price button sends: the figure the row currently shows.
const setPrice = async (declarerId: string, productId: string, unitCost: number) => A().setStockPrice({ productId, declarerId, unitCost, expectedUnitCost: declarerReferencePrice(await rowOf(declarerId, productId)).unitCost }) as Promise<Res>;
const shows = async (declarerId: string, productId: string, price: number, currency: "CDF" | "USD", msg: string) => {
  const r = await rowOf(declarerId, productId);
  const ref = declarerReferencePrice(r); assert.equal(ref.currency, currency, msg); near(ref.unitCost, price, `${msg} · dialog price`);
  const money = (t: string) => Number(t.replace(/[^0-9.-]/g, ""));
  near(money(declarerLandedCostIn(r, currency).text), price, `${msg} · list price`);
  near(money(declarerReferencePriceIn(r, currency).text), price, `${msg} · export reference price`);
  const group = (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === declarerId)!;
  near(money(declarerLandedCostIn(group.rows.find((x) => x.productId === productId)!, currency).text), price, `${msg} · grouped listing`);
  const detail = (await getDeclarerProductStockDetail(declarerId, productId))!;
  near(money(declarerLandedCostIn(detail, currency).text), price, `${msg} · detail window`);
  assert.ok(buildDeclarerStockExport({ group, currency, generatedAt: "now", productId }).rows.some((row) => row.some((c) => money(String(c)) === price)), `${msg} · download`);
};
const skip = "not a local test database";
const today = async () => businessDateOfInstant(new Date(), await getConfiguredTimezone());
const centralRow = async (productId: string) => { const c = (await getCentralBranch())!; return (await getWarehouseStockRowsForWarehouses([c.id])).get(c.id)!.find((r) => r.productId === productId)!; };
const centralBuy = async (productId: string, unitCost: number, quantity = 10, date = D1) => {
  const s = await supplier();
  return prisma.supplierPurchase.create({ data: { supplierId: s.id, date: D(date), invoiceNumber: name("inv"), currency: "CDF", exchangeRate: 2_000, totalAmount: unitCost * quantity, lines: { create: [{ productId, productName: "p", quantity, unitCost, declarationFee: 0, transportCost: 0, lineTotal: unitCost * quantity }] } } as never });
};
const centralSet = async (productId: string, unitCost: number) => A().setStockPrice({ productId, declarerId: null, unitCost, expectedUnitCost: (await centralRow(productId)).unitCost }) as Promise<Res>;

describe("declarer stock price", () => {
  test("several products, changed repeatedly (including back to an earlier price): each shows its latest, no other moves, purchases keep their cost", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await declarer(), a = await product(), b = await product(), c = await product();
    await buy(d.id, a.id, 100, "CDF", 2_000); await buy(d.id, b.id, 250, "CDF", 2_000); await buy(d.id, c.id, 7, "USD", 2_000);
    await ok(setPrice(d.id, a.id, 130));
    await shows(d.id, a.id, 130, "CDF", "first change"); await shows(d.id, b.id, 250, "CDF", "B untouched"); await shows(d.id, c.id, 7, "USD", "C untouched");
    await ok(setPrice(d.id, b.id, 275)); await ok(setPrice(d.id, c.id, 9));
    await shows(d.id, b.id, 275, "CDF", "B"); await shows(d.id, c.id, 9, "USD", "C"); await shows(d.id, a.id, 130, "CDF", "A kept");
    await ok(setPrice(d.id, a.id, 150)); await shows(d.id, a.id, 150, "CDF", "A second change");
    await ok(setPrice(d.id, a.id, 130)); await shows(d.id, a.id, 130, "CDF", "A back to an earlier price");
    await fails(setPrice(d.id, a.id, 130), /already the current price/);
    const history = await prisma.stockPriceChange.findMany({ where: { declarerId: d.id, productId: a.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(history.map((h) => [h.previousUnitCost, h.unitCost]), [[100, 130], [130, 150], [150, 130]]);
    assert.deepEqual((await prisma.supplierPurchaseLine.findMany({ where: { productId: { in: [a.id, b.id, c.id] } } })).map((l) => l.unitCost).sort((x, y) => x - y), [7, 100, 250]);
  });

  test("a product bought in both currencies shows the new price, not a re-converted figure", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await declarer(), p = await product();
    await buy(d.id, p.id, 10, "USD", 2_000, 30); await buy(d.id, p.id, 16_000, "CDF", 2_000, 10);
    await prisma.supplierPurchase.updateMany({ where: { declarerId: d.id, currency: "CDF" }, data: { exchangeRate: 1_600 } });
    await ok(setPrice(d.id, p.id, 12));
    await shows(d.id, p.id, 12, "USD", "two currencies");
    near((await rowOf(d.id, p.id)).valueAtPurchaseRates.USD!, 480, "40 units at $12");
  });

  test("a price saved before the repricing rule can be applied by saving it again; nothing changes until the user does", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await declarer(), p = await product();
    await buy(d.id, p.id, 100, "CDF", 2_000);
    await prisma.stockPriceChange.create({ data: { productId: p.id, declarerId: d.id, unitCost: 140, previousUnitCost: 100, currency: "CDF", quantity: 10, date: D(D1), createdAt: D(D1), appliesToStock: false, createdById: userId } });
    let r = await rowOf(d.id, p.id);
    assert.equal(r.priceSet?.applied, false); near(r.unitCost, 100, "stock still at cost"); near(r.stockValue, 1_000, "value untouched");
    await ok(setPrice(d.id, p.id, 140));
    await shows(d.id, p.id, 140, "CDF", "applied");
    r = await rowOf(d.id, p.id); assert.equal(r.priceSet?.applied, true); near(r.stockValue, 1_400, "value follows");
    await fails(setPrice(d.id, p.id, 140), /already the current price/);
  });

  test("same day: a purchase recorded AFTER the price change keeps its own cost; one recorded before it takes the new price", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await declarer(), p = await product(), day = await today();
    await buy(d.id, p.id, 100, "CDF", 2_000, 10, day);
    await ok(setPrice(d.id, p.id, 130));
    await buy(d.id, p.id, 90, "CDF", 2_000, 10, day);
    const r = await rowOf(d.id, p.id);
    near(r.stockValue, 10 * 130 + 10 * 90, "10 repriced + 10 at the actual purchase price");
    assert.equal(r.priceSet, null, "the set price no longer covers all units on hand");
    const d2 = await declarer(), q = await product();
    await buy(d2.id, q.id, 100, "CDF", 2_000, 10, day); await buy(d2.id, q.id, 90, "CDF", 2_000, 10, day);
    await ok(setPrice(d2.id, q.id, 130));
    near((await rowOf(d2.id, q.id)).stockValue, 2_600, "both were on hand when the price was set");
  });

  test("Central Stock same day: a supplier purchase or goods received after the price change blends in at its own cost", async (t) => {
    if (!ready) return t.skip(skip);
    const day = await today(), central = (await getCentralBranch())!;
    const p = await product();
    await centralBuy(p.id, 100); await ok(centralSet(p.id, 130));
    await centralBuy(p.id, 90, 10, day);
    near((await centralRow(p.id)).unitCost, 110, "purchase after: (10×130 + 10×90) / 20");

    const q = await product();
    await centralBuy(q.id, 100, 10, day); await ok(centralSet(q.id, 130));
    const s = await supplier();
    await prisma.goodsReceipt.create({ data: {
      supplierId: s.id, branchId: central.id, date: D(day), status: "approved",
      receipts: { create: [{ branchId: central.id, productId: q.id, quantity: 10, date: D(day) }] },
      purchases: { create: [{ supplierId: s.id, date: D(day), invoiceNumber: name("inv"), currency: "CDF", exchangeRate: 2_000, totalAmount: 900, lines: { create: [{ productId: q.id, productName: "p", quantity: 10, unitCost: 90, lineTotal: 900 }] } }] },
    } as never });
    const row = await centralRow(q.id);
    near(row.available, 20, "quantity"); near(row.unitCost, 110, "goods received after: not repriced");
    assert.equal((await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { productId: q.id, unitCost: 90 } })).unitCost, 90);
  });

  test("Edit Product: unrelated edits keep the latest price, a stale form cannot revert it, Central products move independently", async (t) => {
    if (!ready) return t.skip(skip);
    const a = await product(), b = await product(), d = await declarer();
    await centralBuy(a.id, 100); await centralBuy(b.id, 200); await buy(d.id, a.id, 70, "CDF", 2_000);
    const edit = (extra: Record<string, unknown>) => A().updateProduct({ id: a.id, name: `${a.name} renamed`, currency: "CDF", unit: "bag", status: "Active", ...extra } as never);
    await ok(centralSet(a.id, 150));
    await ok(edit({ minimumStock: 5, setNewPrice: null }));
    near((await centralRow(a.id)).unitCost, 150, "unrelated edit");
    // A form opened when the price was 100, submitting a typed price after it became 150.
    await fails(edit({ setNewPrice: { unitCost: 120, expectedUnitCost: 100, declarerId: null } }), /changed since you opened/);
    near((await centralRow(a.id)).unitCost, 150, "stale form refused");
    await ok(edit({ setNewPrice: { unitCost: 100, expectedUnitCost: 150, declarerId: null } }));
    near((await centralRow(a.id)).unitCost, 100, "back to an earlier price");
    near((await centralRow(b.id)).unitCost, 200, "other product untouched");
    near((await rowOf(d.id, a.id)).unitCost, 70, "declarer stock untouched");
    assert.equal(await prisma.stockPriceChange.count({ where: { productId: a.id } }), 2);
  });

  // ---- Owner rules of 2026-12-07: back-dating, late approval, several changes a day ----
  const goodsReceived = async (productId: string, unitCost: number, date: string, status: "approved" | "pending" = "approved") => {
    const s = await supplier(), central = (await getCentralBranch())!;
    return prisma.goodsReceipt.create({ data: {
      supplierId: s.id, branchId: central.id, date: D(date), status,
      receipts: { create: [{ branchId: central.id, productId, quantity: 10, date: D(date) }] },
      purchases: { create: [{ supplierId: s.id, date: D(date), invoiceNumber: name("inv"), currency: "CDF", exchangeRate: 2_000, totalAmount: unitCost * 10, lines: { create: [{ productId, productName: "p", quantity: 10, unitCost, lineTotal: unitCost * 10 }] } }] },
    } as never });
  };
  const costs = async (productId: string) => (await prisma.supplierPurchaseLine.findMany({ where: { productId }, orderBy: { unitCost: "asc" } })).map((l) => l.unitCost);

  test("back-dated purchases entered after a price change keep their own cost (Declarer and Central), and a later change does cover them", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await declarer(), p = await product();
    await buy(d.id, p.id, 100, "CDF", 2_000); await ok(setPrice(d.id, p.id, 130));
    await buy(d.id, p.id, 90, "CDF", 2_000, 10, "2026-02-01");
    near((await rowOf(d.id, p.id)).stockValue, 1_300 + 900, "declarer: back-dated batch at its own cost");
    await ok(A().setStockPrice({ productId: p.id, declarerId: d.id, unitCost: 150, expectedUnitCost: declarerReferencePrice(await rowOf(d.id, p.id)).unitCost }));
    near((await rowOf(d.id, p.id)).stockValue, 3_000, "recorded before the second change: covered by it");

    const q = await product();
    await centralBuy(q.id, 100); await ok(centralSet(q.id, 130));
    await centralBuy(q.id, 90, 10, "2026-02-01");
    near((await centralRow(q.id)).unitCost, 110, "Central purchase back-dated");
    await goodsReceived(q.id, 80, "2026-02-02");
    near((await centralRow(q.id)).unitCost, 100, "Central goods received back-dated: (130 + 90 + 80) / 3");
    await ok(centralSet(q.id, 150));
    near((await centralRow(q.id)).unitCost, 150, "the later change covers all 30 units");
    assert.deepEqual(await costs(q.id), [80, 90, 100]);
  });

  test("several price changes on one day apply in the order made; stock recorded between them takes only the later ones", async (t) => {
    if (!ready) return t.skip(skip);
    const day = await today(), d = await declarer(), p = await product(), q = await product();
    await buy(d.id, p.id, 100, "CDF", 2_000, 10, day); await centralBuy(q.id, 100, 10, day);
    await ok(setPrice(d.id, p.id, 130)); await ok(centralSet(q.id, 130));
    await buy(d.id, p.id, 90, "CDF", 2_000, 10, day); await centralBuy(q.id, 90, 10, day);
    await ok(A().setStockPrice({ productId: p.id, declarerId: d.id, unitCost: 140, expectedUnitCost: declarerReferencePrice(await rowOf(d.id, p.id)).unitCost }));
    await ok(centralSet(q.id, 140));
    await ok(setPrice(d.id, p.id, 160)); await ok(centralSet(q.id, 160));
    near((await rowOf(d.id, p.id)).stockValue, 3_200, "declarer: the last change of the day");
    near((await centralRow(q.id)).unitCost, 160, "Central: the last change of the day");
    await buy(d.id, p.id, 70, "CDF", 2_000, 10, day); await centralBuy(q.id, 70, 10, day);
    near((await rowOf(d.id, p.id)).stockValue, 3_900, "declarer: later stock at its own cost");
    near((await centralRow(q.id)).unitCost, 130, "Central: (20 × 160 + 10 × 70) / 30");
    const history = await prisma.stockPriceChange.findMany({ where: { productId: p.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(history.map((h) => h.unitCost), [130, 140, 160]);
  });

  test("late approval: goods received recorded BEFORE a change are covered however late they are approved; recorded after, never", async (t) => {
    if (!ready) return t.skip(skip);
    const day = await today(), p = await product();
    await centralBuy(p.id, 100);
    const before = await goodsReceived(p.id, 80, day, "pending");
    await ok(centralSet(p.id, 130));
    const after = await goodsReceived(p.id, 70, day, "pending");
    await prisma.goodsReceipt.update({ where: { id: before.id }, data: { status: "approved", approvedAt: new Date() } });
    near((await centralRow(p.id)).unitCost, 130, "recorded before the change");
    await prisma.goodsReceipt.update({ where: { id: after.id }, data: { status: "approved", approvedAt: new Date() } });
    near((await centralRow(p.id)).unitCost, 110, "(20 × 130 + 10 × 70) / 30");
  });

  test("late approval: a Declarer Dispatch and a Branch Goods Dispatch recorded before a price change keep the earlier price", async (t) => {
    if (!ready) return t.skip(skip);
    const day = await today(), d = await declarer(), p = await product(), drv = await driverFor();
    await buy(d.id, p.id, 100, "CDF", 2_000);
    const dispatch = await ok(A().createDeclarerDispatch({ declarerId: d.id, driverId: drv.id, date: day, lines: [{ productId: p.id, quantity: 4 }] } as never));
    await ok(setPrice(d.id, p.id, 130));
    await ok(A().approveDeclarerDispatch(dispatch.id));
    assert.equal((await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: dispatch.id } })).unitCost, 100);
    near((await rowOf(d.id, p.id)).stockValue, 6 * 130, "the units left behind carry the new price");

    const q = await product(), b = await branch();
    await centralBuy(q.id, 200);
    const out = await ok(A().createBranchGoodsDispatch({ branchId: b.id, date: day, currency: "CDF", notes: "", lines: [{ productId: q.id, productName: q.name, quantity: 4, unitPrice: 250 }] } as never));
    await ok(A().submitBranchGoodsDispatch(out.id));
    await ok(centralSet(q.id, 300));
    await ok(A().approveBranchGoodsDispatch(out.id));
    const line = await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: out.id } });
    near(line.inventoryUnitCost!, 200, "price when the dispatch was recorded");
    near((await centralRow(q.id)).unitCost, 300, "Central keeps the new price");
    await prisma.stockMovement.deleteMany({ where: { dispatchId: out.id } }); await prisma.branchGoodsDispatch.delete({ where: { id: out.id } });
  });

  test("CDF and USD after back-dating: a USD price stays in USD, converted at its own saved rate; a CDF batch recorded later keeps its currency and rate", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await declarer(), p = await product();
    await buy(d.id, p.id, 10, "USD", 2_000); await ok(setPrice(d.id, p.id, 12));
    await buy(d.id, p.id, 16_000, "CDF", 1_600, 10, "2026-02-01");
    const r = await rowOf(d.id, p.id);
    near(r.valueAtPurchaseRates.USD!, 120 + 100, "10 × $12 + 10 × (16,000 / 1,600)");
    const change = await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id } });
    assert.equal(change.currency, "USD");
    near(r.valueAtPurchaseRates.CDF!, 120 * change.exchangeRate! + 160_000, "each part at its own saved rate");

    const usd = await prisma.product.create({ data: { name: name("prod"), unit: "bag", status: "Active", currency: "USD", baseCost: 0 } }); made.products.push(usd.id);
    const s = await supplier();
    const usdBuy = (unitCost: number, date: string) => prisma.supplierPurchase.create({ data: { supplierId: s.id, date: D(date), invoiceNumber: name("inv"), currency: "USD", exchangeRate: 2_000, totalAmount: unitCost * 10, lines: { create: [{ productId: usd.id, productName: "p", quantity: 10, unitCost, lineTotal: unitCost * 10 }] } } as never });
    await usdBuy(10, D1); await ok(centralSet(usd.id, 12)); await usdBuy(8, "2026-02-01");
    const row = await centralRow(usd.id);
    assert.equal(row.costCurrency, "USD"); near(row.unitCost, 10, "(12 + 8) / 2");
  });

  test("a back-dated Branch Goods Dispatch takes the price of its own date; one dated the day of the change and recorded after it takes the new price", async (t) => {
    if (!ready) return t.skip(skip);
    const day = await today(), q = await product(), b = await branch();
    await centralBuy(q.id, 200); await ok(centralSet(q.id, 300));
    const costOf = async (date: string) => {
      const out = await ok(A().createBranchGoodsDispatch({ branchId: b.id, date, currency: "CDF", notes: "", lines: [{ productId: q.id, productName: q.name, quantity: 2, unitPrice: 400 }] } as never));
      await ok(A().submitBranchGoodsDispatch(out.id)); await ok(A().approveBranchGoodsDispatch(out.id));
      const line = await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: out.id } });
      return { id: out.id, cost: line.inventoryUnitCost! };
    };
    const back = await costOf("2026-03-02"), same = await costOf(day);
    try {
      near(back.cost, 200, "dated before the price change");
      near(same.cost, 300, "dated the day of the change, recorded after it");
      near((await centralRow(q.id)).unitCost, 300, "Central keeps the new price");
      near((await centralRow(q.id)).available, 6, "both left stock");
    } finally {
      for (const id of [back.id, same.id]) { await prisma.stockMovement.deleteMany({ where: { dispatchId: id } }); await prisma.branchGoodsDispatch.delete({ where: { id } }); }
    }
  });
});
