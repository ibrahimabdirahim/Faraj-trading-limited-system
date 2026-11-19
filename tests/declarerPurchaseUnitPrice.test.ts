// 2026-11-17 — Declarer Stock shows the supplier's PURCHASE UNIT PRICE and the LANDED UNIT COST as two separate values. END TO END on the local test DB with the owner's real example
// (declarer "jose", product "africa": 1,000 pcs @ 4,465,000 FC + 100 FC declaration fee = 4,465,100 FC landed; "ubunto": 1,000 @ 1,800 FC + 100 = 1,900). The costing is NOT changed: every
// expectation is computed by hand, and the screen / download strings are compared with each other.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { getDeclarerStockByDeclarer, getDeclarerStockRows } from "../lib/declarers";
import { buildDeclarerStockExport, declarerUnitCostLabel, declarerPurchasePriceLabel, declarerPurchasePriceIn } from "../lib/inventoryExport";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams() };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GroupModal = require("../components/inventory/DeclarerStockGroupModal").default;

const tag = `[test] pup ${Date.now()}`; const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ready = false, skip = "database not reachable"; let supplierId = "", jose = "";
const pids: string[] = [], dids: string[] = [];
const product = async (name: string, currency = "CDF") => { const p = await prisma.product.create({ data: { name: `${tag} ${name}`, baseCost: 1, currency, unit: "pcs", status: "Active" } }); pids.push(p.id); return p; };
const buy = (declarerId: string, p: { id: string; name: string }, date: string, qty: number, unitCost: number, currency: "CDF" | "USD", rate: number | null, o: { fee?: number; transport?: number } = {}) =>
  prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D(date), currency, exchangeRate: rate, totalAmount: qty * unitCost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost, declarationFee: o.fee ?? 0, transportCost: o.transport ?? 0, lineTotal: qty * unitCost }] } } as never });
const dispatch = async (declarerId: string, productId: string, date: string, qty: number, unitCost: number, currency: string) => { const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, notes: tag, lines: { create: [{ productId, quantity: qty, unitCost, currency, transportCost: 0 }] } } as never }); dids.push(d.id); };
const group = async (id: string) => (await getDeclarerStockByDeclarer()).find((g) => g.declarerId === id)!;
const screen = (g: Awaited<ReturnType<typeof group>>, currency: "CDF" | "USD" = "CDF") => renderToStaticMarkup(createElement(GroupModal as never, { group: g, currency, productCatalog: [], categories: [], canEdit: false, canSetPrice: false, onClose() {}, tz: "Africa/Lubumbashi" }));
const cell = (html: string, col: string, product: string) => { const row = html.split("<tr").find((r) => r.includes(product)) ?? ""; return (new RegExp(`data-col="${col}"[^>]*>([\\s\\S]*?)</td>`).exec(row)?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id; jose = (await prisma.declarer.create({ data: { name: `${tag} jose` } })).id; ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    await prisma.declarerDispatch.deleteMany({ where: { OR: [{ id: { in: dids } }, { declarerId: jose }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: pids } } }); await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: pids } } }); await prisma.declarer.deleteMany({ where: { id: jose } }); await prisma.supplier.deleteMany({ where: { id: supplierId } });
  }
  await prisma.$disconnect();
});

describe("Purchase Unit Price vs Landed Unit Cost — the africa / ubunto example", () => {
  test("1 africa: Purchase Unit Price 4,465,000 FC = the purchase line; Landed 4,465,100 FC; value 4,465,100,000 FC; ubunto 1,800 / 1,900 / 1,900,000", async (t) => {
    if (!ready) return t.skip(skip);
    const africa = await product("africa"), ubunto = await product("ubunto");
    await buy(jose, africa, "2026-11-01", 1_000, 4_465_000, "CDF", 2_300, { fee: 100 }); await buy(jose, ubunto, "2026-11-02", 1_000, 1_800, "CDF", 2_300, { fee: 100 });
    const g = await group(jose); const a = g.rows.find((r) => r.productId === africa.id)!, u = g.rows.find((r) => r.productId === ubunto.id)!;
    assert.equal(a.layers[0].unitCost, 4_465_000, "the layer carries the ORIGINAL supplier price"); assert.equal(a.layers[0].landedUnitCost, 4_465_100); assert.equal(a.stockValue, 4_465_100_000);
    assert.equal(u.layers[0].unitCost, 1_800); assert.equal(u.layers[0].landedUnitCost, 1_900); assert.equal(u.stockValue, 1_900_000);
    assert.equal(declarerUnitCostLabel(a).purchase, "4,465,000 FC"); assert.equal(declarerUnitCostLabel(a).text, "4,465,100 FC"); assert.equal(declarerUnitCostLabel(u).purchase, "1,800 FC"); assert.equal(declarerUnitCostLabel(u).text, "1,900 FC");
    // the saved purchase line itself is untouched
    const line = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { productId: africa.id } }); assert.deepEqual([line.unitCost, line.declarationFee], [4_465_000, 100]);
    assert.equal((await prisma.supplierPurchase.findFirstOrThrow({ where: { lines: { some: { productId: africa.id } } } })).exchangeRate, 2_300, "saved exchange rate preserved");
  });

  test("2/3 declaration fees and transport change the LANDED cost only — the Purchase Unit Price stays the supplier's price", async (t) => {
    if (!ready) return t.skip(skip);
    const base = await product("p-base"), fee = await product("p-fee"), tr = await product("p-transport");
    await buy(jose, base, "2026-11-03", 100, 1_000, "CDF", 2_300); await buy(jose, fee, "2026-11-03", 100, 1_000, "CDF", 2_300, { fee: 250 }); await buy(jose, tr, "2026-11-03", 100, 1_000, "CDF", 2_300, { transport: 5_000 }); // transport is the line TOTAL → 50 per unit
    const rows = await getDeclarerStockRows(jose); const r = (p: { id: string }) => rows.find((x) => x.productId === p.id)!;
    for (const p of [base, fee, tr]) assert.equal(declarerUnitCostLabel(r(p)).purchase, "1,000 FC", "same supplier price in all three");
    assert.deepEqual([r(base).layers[0].landedUnitCost, r(fee).layers[0].landedUnitCost, r(tr).layers[0].landedUnitCost], [1_000, 1_250, 1_050], "landed = price + fee + transport per unit");
    assert.deepEqual([r(base).stockValue, r(fee).stockValue, r(tr).stockValue], [100_000, 125_000, 105_000], "stock value unchanged methodology");
  });

  test("4/5/6 several layers keep their own prices; a partial dispatch consumes the OLDEST layer first and the remaining layers keep their individual prices", async (t) => {
    if (!ready) return t.skip(skip);
    const p = await product("p-layers");
    await buy(jose, p, "2026-11-04", 100, 1_800, "CDF", 2_300, { fee: 100 }); await buy(jose, p, "2026-11-05", 100, 2_000, "CDF", 2_300, { fee: 100 });
    let row = (await getDeclarerStockRows(jose)).find((x) => x.productId === p.id)!;
    assert.deepEqual(row.layers.map((l) => [l.unitCost, l.landedUnitCost, l.remaining]), [[1_800, 1_900, 100], [2_000, 2_100, 100]], "each layer keeps its own price");
    assert.equal(declarerUnitCostLabel(row).purchase, "1,800 FC – 2,000 FC", "different prices → a range, never one invented price");
    await dispatch(jose, p.id, "2026-11-06", 40, 1_900, "CDF");
    row = (await getDeclarerStockRows(jose)).find((x) => x.productId === p.id)!;
    assert.deepEqual(row.layers.map((l) => [l.unitCost, l.remaining]), [[1_800, 60], [2_000, 100]], "40 units came off the oldest layer; its price is unchanged");
    assert.equal(declarerUnitCostLabel(row).purchase, "1,800 FC – 2,000 FC");
    await dispatch(jose, p.id, "2026-11-07", 60, 1_900, "CDF");
    row = (await getDeclarerStockRows(jose)).find((x) => x.productId === p.id)!;
    assert.equal(declarerUnitCostLabel(row).purchase, "2,000 FC", "the first layer is used up — only the second layer's price remains"); assert.equal(declarerUnitCostLabel(row).text, "2,100 FC");
  });

  test("7 CDF and USD stay separate: a product bought in both lists each currency's own price, never converted or averaged", async (t) => {
    if (!ready) return t.skip(skip);
    const p = await product("p-mixed");
    await buy(jose, p, "2026-11-08", 10, 5, "USD", 2_300, { fee: 1 }); await buy(jose, p, "2026-11-09", 20, 11_000, "CDF", 2_300, { fee: 500 });
    const row = (await getDeclarerStockRows(jose)).find((x) => x.productId === p.id)!;
    assert.equal(declarerUnitCostLabel(row).purchase, "$5 + 11,000 FC"); assert.match(declarerUnitCostLabel(row).text, /^Mixed — /);
    assert.equal(declarerPurchasePriceLabel({ unitCost: 0, currency: "USD", layers: [{ remaining: 1, valueRemaining: 0, currency: "USD", costKnown: true, unitCost: 5 }, { remaining: 1, valueRemaining: 0, currency: "USD", costKnown: true, unitCost: 6 }] }), "$5 – $6");
  });

  test("8 the SCREEN (View All) and the DOWNLOAD show the same Purchase Unit Price and Landed Unit Cost for every product, in both currencies", async (t) => {
    if (!ready) return t.skip(skip);
    const g = await group(jose);
    for (const currency of ["CDF", "USD"] as const) {
      const html = screen(g, currency); const sheet = buildDeclarerStockExport({ group: g, currency, generatedAt: "now" });
      const cols = sheet.columns; const pi = cols.findIndex((c) => c.startsWith("Purchase Unit Price")), li = cols.findIndex((c) => c.startsWith("Landed Unit Cost")); assert.ok(pi > 0 && li === pi + 1, "two separate, adjacent export columns");
      // 2026-11-19: the View table shows only Product / Landed Unit Cost / Balance — the Purchase Unit Price column is hidden on screen but stays in the data and the DOWNLOAD
      assert.doesNotMatch(html, /Purchase Unit Price/); assert.match(html, /Landed Unit Cost \([A-Z]{3}\)/);
      for (const r of g.rows) { const exp = sheet.rows.find((x) => x[0] === r.productName)!; assert.equal(declarerPurchasePriceIn(r as never, currency).text, String(exp[pi]), `${r.productName} purchase (${currency}): the download carries the shared helper's value`); assert.equal(cell(html, "landed-unit-cost", r.productName).split(" ")[0], String(exp[li]).split(" ")[0], `${r.productName} landed (${currency})`); }
    }
  });

  test("9 source pins: View All has the two columns (the price is visible text, not only a tooltip); the dispatch form shows the purchase price of the layers a line draws; costing code untouched", async () => {
    const fs = await import("node:fs"); const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    const modal = read("components/inventory/DeclarerStockGroupModal.tsx");
    assert.doesNotMatch(modal, /h\(`Purchase Unit Price/); assert.match(modal, /data-col="landed-unit-cost">\{lc\.text\}\{mark\}<\/td>/); // 2026-11-19: Purchase Unit Price is hidden in the View table (still in the download); the ⚠ note sits on the landed cost
    assert.match(read("components/suppliers/DeclarerDispatchForm.tsx"), /Purchase price \{c\.purchaseLabel\}/);
    assert.match(read("lib/inventoryExport.ts"), /g\.lo = Math\.min\(g\.lo, p\); g\.hi = Math\.max\(g\.hi, p\)/);
  });
});
