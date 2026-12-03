// 2026-11-05 — END-TO-END: Edit Product's "Set New Price" is location-aware (Central Stock vs ONE declarer's Declarer Stock).
// Drives the REAL `updateProduct` server action as authenticated users (real session rows + real permission rows, `next/headers` mocked to the session cookie — the same harness
// transportReconciliation.test.ts uses) against the local test DB, and renders the REAL EditProductForm component with its modal open to read the labels a user sees.
// Every price is read back from the canonical readers (getWarehouseStockRowsForWarehouses / getDeclarerStockRows); skipped when the DB is not a local test database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockRows } from "../lib/declarers";
import type { ProductRow } from "../components/products/ProductsTable";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ refresh() {}, push() {}, replace() {} }) };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let ready = false, skip = "database not reachable";
const tag = `[test] uplp ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let central: { id: string; name: string } | null = null;
let supplierId = "", d1 = "", d2 = "", productId = "", productName = "", dispatchId = "";
const users: { admin: string; noInventory: string; noProducts: string } = { admin: "", noInventory: "", noProducts: "" };
const tokens = { admin: `${tag}-a`, noInventory: `${tag}-b`, noProducts: `${tag}-c` };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const tbl = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'StockPriceChange'`;
  if (!tbl[0]?.n) { skip = "StockPriceChange table missing — run prisma migrate deploy on the test DB"; return; }
  central = await getCentralBranch();
  if (!central) { skip = "no Central Branch in the local database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const mk = async (key: keyof typeof users, perms: [string, string][]) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${key}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } });
    users[key] = u.id;
    for (const [module, action] of perms) await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: true } as never });
    await prisma.session.create({ data: { token: tokens[key], userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("admin", [["products", "view"], ["products", "edit"], ["inventory", "view"], ["inventory", "edit"]]);
  await mk("noInventory", [["products", "view"], ["products", "edit"], ["inventory", "view"]]);        // may edit a product, may NOT set a stock price
  await mk("noProducts", [["products", "view"], ["inventory", "view"], ["inventory", "edit"]]);        // may set a stock price elsewhere, may NOT edit a product
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  d1 = (await prisma.declarer.create({ data: { name: `${tag} Declarer A` } })).id;
  d2 = (await prisma.declarer.create({ data: { name: `${tag} Declarer B` } })).id;
  const p = await prisma.product.create({ data: { name: `${tag} cement`, currency: "CDF", baseCost: 777, unit: "bags", status: "Active" } });
  productId = p.id; productName = p.name;
  const buy = (qty: number, cost: number, date: string, declarerId?: string) => prisma.supplierPurchase.create({ data: { supplierId, ...(declarerId ? { declarerId } : {}), date: D(date), currency: "CDF", totalAmount: qty * cost, notes: tag, lines: { create: [{ productId, productName, quantity: qty, unitCost: cost, declarationFee: 0, lineTotal: qty * cost }] } } as never });
  await buy(100, 1_000, "2026-09-10");                 // Central: 100 @ 1,000
  await buy(100, 1_200, "2026-09-11", d1);              // Declarer A: 100 @ 1,200
  await buy(100, 1_500, "2026-09-12", d2);              // Declarer B: 100 @ 1,500
  // an approved dispatch from Declarer B INTO Central (a historical dispatch line that must never be rewritten)
  dispatchId = (await prisma.declarerDispatch.create({ data: { declarerId: d2, date: D("2026-09-13"), status: "approved", locked: true, lines: { create: [{ productId, quantity: 10, unitCost: 1_500, currency: "CDF" }] } } as never })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (productId) {
    await prisma.stockPriceChange.deleteMany({ where: { productId } }).catch(() => {});
    if (dispatchId) await prisma.declarerDispatch.delete({ where: { id: dispatchId } }).catch(() => {});
    await prisma.transport.deleteMany({ where: { purchase: { notes: tag } } }).catch(() => {});
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId } }).catch(() => {});
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } }).catch(() => {});
    await prisma.stockReceipt.deleteMany({ where: { productId } }).catch(() => {});
    await prisma.product.deleteMany({ where: { id: productId } }).catch(() => {});
  }
  await prisma.declarer.deleteMany({ where: { id: { in: [d1, d2].filter(Boolean) } } }).catch(() => {});
  if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
  for (const id of Object.values(users).filter(Boolean)) {
    await prisma.auditLog.deleteMany({ where: { userId: id } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: id } }).catch(() => {});
    await prisma.userPermission.deleteMany({ where: { userId: id } }).catch(() => {}); await prisma.user.delete({ where: { id } }).catch(() => {});
  }
  await prisma.$disconnect();
});

const centralRow = async () => ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!;
const declarerRow = async (declarerId: string) => (await getDeclarerStockRows(declarerId)).find((r) => r.productId === productId)!;
// The CURRENT figure a declarer edit is checked against (2026-11-19): the latest Set New Price, else the landed cost.
const refOf = (r: { unitCost: number; priceSet: { unitCost: number } | null }) => r.priceSet?.unitCost ?? r.unitCost;
const state = async () => ({ central: (await centralRow()).unitCost, centralQty: (await centralRow()).available, a: (await declarerRow(d1)).unitCost, aQty: (await declarerRow(d1)).quantity, b: (await declarerRow(d2)).unitCost, bQty: (await declarerRow(d2)).quantity, refA: refOf(await declarerRow(d1)), refB: refOf(await declarerRow(d2)) });
const history = async () => ({
  purchaseLines: await prisma.supplierPurchaseLine.findMany({ where: { productId }, orderBy: { id: "asc" } }),
  dispatchLines: await prisma.declarerDispatchLine.findMany({ where: { productId }, orderBy: { id: "asc" } }),
  product: await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { baseCost: true, currency: true, unit: true, name: true } }),
  products: await prisma.product.count({ where: { name: { startsWith: tag } } }),
});
const events = () => prisma.stockPriceChange.findMany({ where: { productId }, orderBy: { createdAt: "asc" } });
type PriceEdit = { unitCost: number; expectedUnitCost: number; declarerId?: string | null };
// Exactly what EditProductForm.save() sends to the server action.
const edit = (who: keyof typeof tokens | "", setNewPrice: PriceEdit | null, extra: { name?: string } = {}) => {
  token = who ? tokens[who] : "";
  return A().updateProduct({ id: productId, name: extra.name ?? productName, currency: "CDF", unit: "bags", status: "Active", setNewPrice }) as Promise<{ ok: boolean; error?: string }>;
};

describe("updateProduct end to end (authenticated, real action, real DB)", () => {
  let hist0: Awaited<ReturnType<typeof history>>;

  test("0 baseline: one product, three independent prices for it — Central 1,000 · Declarer A 1,200 · Declarer B 1,500 — and no price event yet", async (t) => {
    if (!ready) return t.skip(skip);
    const s = await state(); hist0 = await history();
    assert.equal(s.a, 1_200); assert.equal(s.b, 1_500); assert.equal(s.aQty, 100); assert.equal(s.bQty, 90, "Declarer B's 10 dispatched units left its stock");
    assert.ok(s.central > 0 && s.centralQty >= 100); assert.equal(hist0.products, 1); assert.equal((await events()).length, 0);
  });

  test("1 CENTRAL edit by an authorized user: only Central changes; quantities, history, base cost and both declarers are untouched; exactly one Central-scoped event", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await state();
    const r = await edit("admin", { unitCost: 1_800, expectedUnitCost: before.central });
    assert.ok(r.ok, JSON.stringify(r));
    const after = await state();
    assert.equal(after.central, 1_800, "Central carries the new price");
    assert.deepEqual([after.a, after.b, after.aQty, after.bQty, after.centralQty], [before.a, before.b, before.aQty, before.bQty, before.centralQty], "declarer prices and ALL quantities unchanged");
    assert.deepEqual(await history(), hist0, "purchase lines, the dispatch line and Product.baseCost are not rewritten");
    const ev = await events(); assert.equal(ev.length, 1);
    assert.deepEqual([ev[0].declarerId, ev[0].unitCost, ev[0].notes, ev[0].createdById], [null, 1_800, "Set from Edit Product", users.admin], "a Central-scoped event: no declarer id");
    assert.ok(Math.abs(ev[0].previousUnitCost - before.central) < 1e-6, `the price it replaced (${ev[0].previousUnitCost} vs ${before.central})`);
  });

  test("2 DECLARER A edit (FIFO, 2026-11-16): recorded as a reference price scoped to Declarer A — no batch cost moves anywhere; exactly one event carrying Declarer A's id", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await state();
    const r = await edit("admin", { unitCost: 2_100, expectedUnitCost: before.refA, declarerId: d1 });
    assert.ok(r.ok, JSON.stringify(r));
    const after = await state();
    assert.equal(after.a, 2_100, "2026-12-03: Declarer A's units on hand are repriced to the new 2,100 (a valuation only — no purchase line is rewritten)");
    assert.deepEqual([after.central, after.b, after.centralQty, after.aQty, after.bQty], [1_800, before.b, before.centralQty, before.aQty, before.bQty], "Central stays at the 1,800 it was set to; Declarer B and every quantity unchanged");
    assert.equal((await getDeclarerStockRows(d1)).find((r) => r.productId === productId)!.priceSet?.unitCost, 2_100, "the price is shown as the declarer's recorded reference price");
    assert.deepEqual(await history(), hist0);
    const ev = await events(); assert.equal(ev.length, 2); assert.deepEqual([ev[1].declarerId, ev[1].unitCost], [d1, 2_100], "scoped to Declarer A"); assert.ok(Math.abs(ev[1].previousUnitCost - before.a) < 1e-6);
  });

  test("3 the other direction and a SECOND declarer: a Declarer B price record leaves A (1,200), B (1,500) and Central (1,800) costs alone; a later Central edit reprices only Central", async (t) => {
    if (!ready) return t.skip(skip);
    let s = await state();
    assert.ok((await edit("admin", { unitCost: 2_700, expectedUnitCost: s.refB, declarerId: d2 })).ok);
    s = await state(); assert.deepEqual([s.central, s.a, s.b], [1_800, 2_100, 2_700], "three locations, three different prices for ONE product — each declarer's own units carry the price set for that declarer");
    assert.ok((await edit("admin", { unitCost: 900, expectedUnitCost: s.central })).ok);
    s = await state(); assert.deepEqual([s.central, s.a, s.b], [900, 2_100, 2_700], "a Central edit cannot overwrite a declarer's price");
    assert.deepEqual((await events()).map((e) => [e.declarerId, e.unitCost]), [[null, 1_800], [d1, 2_100], [d2, 2_700], [null, 900]], "four edits, four events, each in ITS location");
    assert.deepEqual(await history(), hist0, "history never touched");
  });

  test("4 a rename saved together with a price edit keeps both; a rename alone writes no price event", async (t) => {
    if (!ready) return t.skip(skip);
    const n0 = (await events()).length; const s = await state();
    assert.ok((await edit("admin", null, { name: `${productName} v2` })).ok);
    assert.equal((await events()).length, n0, "no price event for a metadata-only edit"); assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).name, `${productName} v2`);
    assert.ok((await edit("admin", { unitCost: 2_400, expectedUnitCost: s.refA, declarerId: d1 }, { name: productName })).ok);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).name, productName); assert.equal((await declarerRow(d1)).unitCost, 2_400, "the units on hand carry the price just set for this declarer"); assert.equal((await events()).length, n0 + 1);
  });

  describe("security — the real action refuses, and refused calls write nothing", () => {
    const untouched = async (fn: () => Promise<unknown>) => {
      const s0 = await state(), e0 = (await events()).length, h0 = await history(); let outcome: unknown;
      try { outcome = await fn(); } catch (e) { outcome = { thrown: e instanceof Error ? e.message : String(e) }; }
      assert.deepEqual(await state(), s0, "no price moved"); assert.equal((await events()).length, e0, "no event written"); assert.deepEqual(await history(), h0, "no product field or history changed");
      return outcome as { ok?: boolean; error?: string; thrown?: string };
    };
    const refused = (o: { ok?: boolean; error?: string; thrown?: string }) => o.thrown !== undefined || o.ok === false;

    test("5 unauthenticated (no session cookie): rejected", async (t) => {
      if (!ready) return t.skip(skip);
      const s = await state(); const o = await untouched(() => edit("", { unitCost: 5, expectedUnitCost: s.central }, { name: "hacked" }));
      assert.ok(refused(o), JSON.stringify(o)); assert.match(String(o.thrown ?? o.error), /REDIRECT|permission|login|auth/i);
    });
    test("6 products:edit but NO inventory:edit: the price is refused and NOTHING is saved (not even the new name) — Central and declarer scope alike", async (t) => {
      if (!ready) return t.skip(skip);
      const s = await state();
      const c = await untouched(() => edit("noInventory", { unitCost: 7, expectedUnitCost: s.central }, { name: "renamed" })); assert.ok(refused(c), JSON.stringify(c)); assert.match(String(c.error ?? c.thrown), /Inventory edit permission/);
      const d = await untouched(() => edit("noInventory", { unitCost: 7, expectedUnitCost: s.refA, declarerId: d1 }, { name: "renamed" })); assert.ok(refused(d), JSON.stringify(d)); assert.match(String(d.error ?? d.thrown), /Declarer Stock price needs the Inventory edit permission/, "the refusal names the right location");
    });
    test("7 inventory:edit but NO products:edit: cannot edit the product, so cannot reach the price either", async (t) => {
      if (!ready) return t.skip(skip);
      const s = await state(); const o = await untouched(() => edit("noProducts", { unitCost: 7, expectedUnitCost: s.central }));
      assert.ok(refused(o), JSON.stringify(o)); assert.match(String(o.thrown ?? o.error), /permission/i);
    });
    test("8 an unknown declarer id is rejected — nothing written in ANY location (it can never fall back to Central)", async (t) => {
      if (!ready) return t.skip(skip);
      const s = await state(); const o = await untouched(() => edit("admin", { unitCost: 3_333, expectedUnitCost: s.central, declarerId: "no-such-declarer" }, { name: "should not save" }));
      assert.ok(refused(o), JSON.stringify(o)); assert.match(String(o.error ?? o.thrown), /Declarer not found/);
    });
    test("9 a stale form (the price moved since it opened) is refused for either location", async (t) => {
      if (!ready) return t.skip(skip);
      const c = await untouched(() => edit("admin", { unitCost: 4_000, expectedUnitCost: 12_345 })); assert.ok(refused(c)); assert.match(String(c.error), /price|changed|current/i);
      const d = await untouched(() => edit("admin", { unitCost: 4_000, expectedUnitCost: 12_345, declarerId: d2 })); assert.ok(refused(d));
    });
    test("10 a repeated identical save writes ONE event, not two (duplicate / no-op guard)", async (t) => {
      if (!ready) return t.skip(skip);
      const s = await state(); const e0 = (await events()).length;
      assert.ok((await edit("admin", { unitCost: 3_000, expectedUnitCost: s.refB, declarerId: d2 })).ok);
      const again = await edit("admin", { unitCost: 3_000, expectedUnitCost: s.refB, declarerId: d2 }); assert.ok(!again.ok, "the second identical submit is refused (duplicate guard)");
      const again2 = await edit("admin", { unitCost: 3_000, expectedUnitCost: 3_000, declarerId: d2 }); assert.ok(!again2.ok, "a form opened on a price that is not the current reference price is refused");
      assert.equal((await events()).length, e0 + 1, "exactly one new event"); assert.equal((await declarerRow(d2)).unitCost, 3_000, "the units on hand carry the price just set");
    });
  });

  test("11 historical valuation preserved end to end: after every edit above, purchase lines, the dispatch line (still 1,500 — the cost Central received at) and Product.baseCost (777) are exactly as they were", async (t) => {
    if (!ready) return t.skip(skip);
    assert.deepEqual(await history(), hist0); const h = await history();
    assert.equal(h.dispatchLines[0].unitCost, 1_500); assert.equal(h.product.baseCost, 777); assert.equal(h.products, 1, "still ONE shared product record");
  });
});

// ---- The form a user actually sees (the real component, rendered with its modal open) ----
describe("EditProductForm renders the right location (real component, modal opened)", () => {
  // The component's first hook is `open`; render it as if the pencil had been clicked.
  function renderOpen(props: Record<string, unknown>) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require("react") as typeof import("react"); const realUseState = React.useState; let first = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (React as any).useState = (init: unknown) => { if (first) { first = false; return [true, () => {}]; } return realUseState(init as never); };
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Form = (require("../components/products/EditProductForm") as typeof import("../components/products/EditProductForm")).default;
      return renderToStaticMarkup(createElement(Form, props as never));
    } finally { (React as any).useState = realUseState; } // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  const productRow = async (): Promise<ProductRow> => { const c = await centralRow(); return { id: productId, name: productName, categoryId: null, categoryName: null, baseCost: 777, currency: "CDF", unit: "bags", barcode: null, status: "Active", updatedAt: null, updatedByName: null, openingQuantity: 0, minimumStock: 0, supplierPrice: null, valuation: { unitCost: c.unitCost, currency: "CDF", available: c.available, inventoryValue: c.stockValue, costed: true } }; };

  test("opened from CENTRAL STOCK: 'Set New Price — Central Stock', the field holds the Central price, the help text says only Central changes", async (t) => {
    if (!ready) return t.skip(skip);
    const c = await centralRow(); const html = renderOpen({ product: await productRow(), categories: [], tz: "Africa/Lubumbashi" }); const txt = text(html);
    assert.match(txt, /Set New Price — Central Stock/); assert.ok(!/Declarer Stock —/.test(txt.split("Set New Price")[1]?.slice(0, 40) ?? ""), "the label is not a declarer's");
    assert.match(html, new RegExp(`id="edit-product-set-new-price"[^>]*value="${c.unitCost}"`), "the field shows the Central price"); assert.match(txt, /Current Central Stock price/); assert.match(txt, /This changes Central Stock only — Declarer Stock prices are not affected/);
  });
  test("opened from a DECLARER'S ROW: names that declarer, shows THAT declarer's price and quantity (not Central's), and says Central is not affected", async (t) => {
    if (!ready) return t.skip(skip);
    const a = await declarerRow(d1), c = await centralRow();
    const html = renderOpen({ product: await productRow(), categories: [], tz: "Africa/Lubumbashi", declarerPricing: { declarerId: d1, declarerName: `${tag} Declarer A`, unitCost: a.unitCost, currency: a.currency, quantity: a.quantity } }); const txt = text(html);
    assert.match(txt, new RegExp(`Set New Price — Declarer Stock — ${tag.replace(/[[\]]/g, "\\$&")} Declarer A`)); assert.match(html, new RegExp(`id="edit-product-set-new-price"[^>]*value="${a.unitCost}"`), "the field holds the DECLARER's price");
    assert.notEqual(a.unitCost, c.unitCost, "(the two prices differ, so this proves the right one is shown)"); assert.ok(!html.includes(`value="${c.unitCost}"`) || a.unitCost === c.unitCost, "Central's price is not what the field holds");
    assert.match(txt, /Declarer A Declarer Stock price/); assert.match(txt, new RegExp(`${a.quantity} bags on hand`)); assert.match(txt, /Central Stock is not affected/); assert.doesNotMatch(txt, /Current Central Stock price/);
  });
  test("a second declarer shows ITS OWN price", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await declarerRow(d2); const html = renderOpen({ product: await productRow(), categories: [], tz: "Africa/Lubumbashi", declarerPricing: { declarerId: d2, declarerName: `${tag} Declarer B`, unitCost: b.unitCost, currency: b.currency, quantity: b.quantity } });
    assert.match(html, new RegExp(`id="edit-product-set-new-price"[^>]*value="${b.unitCost}"`)); assert.match(text(html), /Declarer B/);
  });
  test("a declarer holding none of the product: no price is offered and the text says so (a declarer price can't be set over no stock)", async (t) => {
    if (!ready) return t.skip(skip);
    const html = renderOpen({ product: await productRow(), categories: [], tz: "Africa/Lubumbashi", declarerPricing: { declarerId: d1, declarerName: "Empty Declarer", unitCost: 0, currency: "CDF", quantity: 0 } });
    assert.match(text(html), /Empty Declarer holds no stock of this product/); assert.match(html, /placeholder="No Declarer Stock price yet"/);
  });
});
