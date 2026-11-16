// 2026-10-20 "Purchase-specific exchange rate → Declarer Stock", end to end through the REAL actions (real database,
// tagged fixtures, expected values calculated by hand). Stored rate direction = CDF per USD ("FC per $1").
//   CDF purchase → USD value = CDF ÷ that purchase's rate;  USD purchase → CDF value = USD × that purchase's rate.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer } from "../lib/declarers";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
let ok = false, why = "database not reachable"; const tag = `[test] prd ${Date.now()}${Math.floor(Math.random() * 1e6)}`; const PW = "Adm1n-pass-ok";
const ids = { admin: "", supplier: "", p1: "", p2: "", dec: "", purchases: [] as string[], rate: "" };
const near = (a: number | null | undefined, b: number, eps = 1e-6) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} vs ${b}`);
const group = async () => (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === ids.dec)!;
const input = (over: Record<string, unknown>) => ({ supplierId: ids.supplier, declarerId: ids.dec, date: "2026-09-01", invoiceNumber: "", totalAmount: 1, currency: "CDF", notes: tag, ...over }) as never;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { why = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  ok = true;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash(PW, 4), roleId: role.id, allBranches: true } }); ids.admin = admin.id;
  await prisma.session.create({ data: { token: `${tag}-${admin.id}`, userId: admin.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  ids.supplier = (await prisma.supplier.create({ data: { name: `${tag} s` } })).id;
  ids.p1 = (await prisma.product.create({ data: { name: `${tag} P1`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } })).id;
  ids.p2 = (await prisma.product.create({ data: { name: `${tag} P2`, baseCost: 1, currency: "CDF", unit: "Bag", status: "Active" } })).id;
  ids.dec = (await prisma.declarer.create({ data: { name: `${tag} declarer` } })).id;
  setSessionToken(`${tag}-${admin.id}`);
});
after(async () => {
  restoreNextStub();
  if (ok) {
    await prisma.exchangeRate.deleteMany({ where: { notes: tag } }); await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: { in: ids.purchases } } }); await prisma.supplierPurchase.deleteMany({ where: { id: { in: ids.purchases } } });
    await prisma.declarer.deleteMany({ where: { id: ids.dec } }); await prisma.product.deleteMany({ where: { id: { in: [ids.p1, ids.p2] } } }); await prisma.supplier.deleteMany({ where: { id: ids.supplier } });
    await prisma.auditLog.deleteMany({ where: { userId: ids.admin } }); await prisma.session.deleteMany({ where: { userId: ids.admin } }); await prisma.user.deleteMany({ where: { id: ids.admin } });
  }
  await prisma.$disconnect();
});

describe("Purchase → Declarer Stock (real actions)", () => {
  test("1: the rate typed on the purchase is saved on the purchase; a CDF purchase's USD value is CDF ÷ that rate (10 × 1,000 + fee 100 → 11,000 CDF ÷ 2,800)", async (t) => {
    if (!ok) return t.skip(why);
    const r = await A().createSupplierPurchase(input({ currency: "CDF", exchangeRate: 2_800, lines: [{ productId: ids.p1, productName: "P1", quantity: 10, unitCost: 1_000, declarationFee: 100 }] })) as { ok: boolean; id?: string };
    assert.equal(r.ok, true); ids.purchases.push(r.id!);
    const saved = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: r.id! } }); assert.equal(saved.exchangeRate, 2_800, "the snapshot is stored on the purchase itself");
    const row = (await group()).rows.find((x) => x.productId === ids.p1)!;
    near(row.stockValue, 11_000); near(row.valueAtPurchaseRates.USD, 11_000 / 2_800); assert.deepEqual(row.rateGap, []);
  });

  test("2: a USD purchase of another product: its CDF value is USD × that purchase's rate (5 × $20 = $100 × 2,900 = 290,000 CDF)", async (t) => {
    if (!ok) return t.skip(why);
    const r = await A().createSupplierPurchase(input({ currency: "USD", exchangeRate: 2_900, lines: [{ productId: ids.p2, productName: "P2", quantity: 5, unitCost: 20, declarationFee: 0 }] })) as { ok: boolean; id?: string };
    assert.equal(r.ok, true); ids.purchases.push(r.id!);
    const row = (await group()).rows.find((x) => x.productId === ids.p2)!;
    near(row.stockValue, 100); near(row.valueAtPurchaseRates.CDF, 290_000); near(row.valueAtPurchaseRates.USD, 100);
  });

  test("3: two purchases of the SAME product at DIFFERENT rates are valued independently, then aggregated (not one blended rate)", async (t) => {
    if (!ok) return t.skip(why);
    const r = await A().createSupplierPurchase(input({ date: "2026-09-05", currency: "CDF", exchangeRate: 3_000, lines: [{ productId: ids.p1, productName: "P1", quantity: 10, unitCost: 2_000, declarationFee: 0 }] })) as { ok: boolean; id?: string };
    assert.equal(r.ok, true); ids.purchases.push(r.id!);
    // pool: 10 × 1,100 (rate 2,800) + 10 × 2,000 (rate 3,000) = 31,000 CDF, 20 bags.  USD = 11,000/2,800 + 20,000/3,000 = 3.928571… + 6.666667… = 10.595238…
    const row = (await group()).rows.find((x) => x.productId === ids.p1)!;
    near(row.quantity, 20); near(row.stockValue, 31_000); near(row.valueAtPurchaseRates.USD, 11_000 / 2_800 + 20_000 / 3_000);
    assert.notEqual(Math.round(row.valueAtPurchaseRates.USD! * 1e6), Math.round((31_000 / 2_900) * 1e6), "NOT a single averaged rate");
  });

  test("4: changing the company rate, and entering a newer purchase, never rewrites an earlier purchase's rate or value", async (t) => {
    if (!ok) return t.skip(why);
    const before = (await group()).rows.find((x) => x.productId === ids.p1)!.valueAtPurchaseRates.USD;
    ids.rate = (await prisma.exchangeRate.create({ data: { rate: 9_999, effectiveAt: new Date("2099-01-01T00:00:00Z"), notes: tag } })).id;
    near((await group()).rows.find((x) => x.productId === ids.p1)!.valueAtPurchaseRates.USD, before!);
    assert.deepEqual((await prisma.supplierPurchase.findMany({ where: { id: { in: ids.purchases } }, orderBy: [{ date: "asc" }, { exchangeRate: "asc" }], select: { exchangeRate: true } })).map((p) => p.exchangeRate), [2_800, 2_900, 3_000]); // two fixture purchases share a date: the rate is the tie-break, so the order is deterministic
  });

  test("5: editing a purchase keeps its rate snapshot (versioned update) and the valuation follows", async (t) => {
    if (!ok) return t.skip(why);
    const first = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: ids.purchases[0] } });
    const r = await A().updateSupplierPurchase(input({ id: first.id, version: first.version, exchangeRate: 2_800, notes: tag, dueDate: "", attachment: "", goodsReceiptId: "", lines: [{ productId: ids.p1, productName: "P1", quantity: 10, unitCost: 1_000, declarationFee: 200 }] })) as { ok: boolean; error?: string };
    assert.equal(r.ok, true, r.error); assert.equal((await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: first.id } })).exchangeRate, 2_800);
    near((await group()).rows.find((x) => x.productId === ids.p1)!.valueAtPurchaseRates.USD, 12_000 / 2_800 + 20_000 / 3_000); // fee 200 → 10 × 1,200 = 12,000
  });

  test("6: a purchase saved WITHOUT a rate is reported explicitly (rateGap), never given a guessed rate; the declarer stays listed and its quantity includes the goods", async (t) => {
    if (!ok) return t.skip(why);
    const r = await A().createSupplierPurchase(input({ date: "2026-09-10", currency: "CDF", lines: [{ productId: ids.p1, productName: "P1", quantity: 4, unitCost: 500, declarationFee: 0 }] })) as { ok: boolean; id?: string };
    assert.equal(r.ok, true); ids.purchases.push(r.id!);
    assert.equal((await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: r.id! } })).exchangeRate, null, "no rate typed → none stored (not the company rate)");
    const g = await group(); const row = g.rows.find((x) => x.productId === ids.p1)!;
    assert.equal(row.quantity, 24); assert.equal(row.valueAtPurchaseRates.USD, null, "unavailable, never guessed"); assert.deepEqual(row.rateGap, ["purchase"]);
    assert.equal(g.rows.length, 2, "both products still listed");
  });
});
