// Regression tests for the 2026-09-21 "Unit Value not reliably the LAST purchase price" fix.
// Root cause: getLatestPurchasePriceByProduct ordered only by purchase.date, a day-granularity
// business date, so same-day purchases tied and the OLDEST could win.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchStockOptions, getLatestPurchasePriceByProduct, type BranchStockOption } from "../lib/distribution";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

const formSrc = fs.readFileSync(path.join(__dirname, "../components/branches/accounts/RecordBranchGoodsSettlementForm.tsx"), "utf8");
const SAME_DAY = new Date("2026-09-21T00:00:00.000Z");
const uniq = () => `${Date.now()}-${Math.random()}`;

type Fixture = { supplierId: string; branchId: string; productIds: string[] };
async function makeFixture(): Promise<Fixture> {
  const supplier = await prisma.supplier.create({ data: { name: `[test] lpp-supplier ${uniq()}` } });
  const branch = await prisma.branch.create({ data: { name: `[test] lpp-branch ${uniq()}`, type: "branch" } });
  return { supplierId: supplier.id, branchId: branch.id, productIds: [] };
}
async function makeProduct(f: Fixture, name: string, opts: { baseCost?: number; status?: string; exactName?: boolean } = {}) {
  const p = await prisma.product.create({ data: { name: opts.exactName ? name : `[test] ${name} ${uniq()}`, unit: "Unit", baseCost: opts.baseCost ?? 0, currency: "CDF", status: opts.status ?? "Active" } });
  f.productIds.push(p.id);
  return p;
}
// Sequential creates, so createdAt strictly increases in call order.
async function buy(f: Fixture, productId: string, unitCost: number, date: Date = SAME_DAY, currency = "CDF") {
  await prisma.supplierPurchase.create({
    data: { supplierId: f.supplierId, currency, totalAmount: unitCost, date, lines: { create: [{ productId, productName: "x", quantity: 1, unitCost, lineTotal: unitCost }] } },
  });
  await new Promise((r) => setTimeout(r, 5));
}
async function cleanup(f: Fixture) {
  await prisma.supplierPurchase.deleteMany({ where: { supplierId: f.supplierId } });
  await prisma.stockReceipt.deleteMany({ where: { branchId: f.branchId } });
  await prisma.product.deleteMany({ where: { id: { in: f.productIds } } });
  await prisma.supplier.delete({ where: { id: f.supplierId } });
  await prisma.branch.delete({ where: { id: f.branchId } });
}

// Mirrors the form's own state transitions. The source assertions in "form wiring" below pin the
// form to exactly these expressions, so the two can't silently drift apart.
type Line = { productId: string | null; quantity: string; unitCost: string };
const parseNum = (s: string) => Number(s) || 0;
// 2026-10-08 owner rule: the settlement's default unit value is the CURRENT Central Stock price
// (centralUnitCost — a direct purchase is a Central inflow, so single-purchase products carry that
// price and multi-purchase products the moving average); never the last purchase price any more.
const effectiveUnitCost = (opt?: BranchStockOption) => opt?.centralUnitCost ?? 0;
const selectProduct = (lines: Line[], i: number, productId: string, rows: BranchStockOption[]): Line[] =>
  lines.map((x, j) => (j === i ? { ...x, productId, unitCost: String(effectiveUnitCost(rows.find((r) => r.productId === productId))) } : x));
const updateLine = (lines: Line[], i: number, patch: Partial<Line>): Line[] => lines.map((x, j) => (j === i ? { ...x, ...patch } : x));
const rowTotal = (l: Line) => parseNum(l.quantity) * parseNum(l.unitCost);
const EMPTY: Line = { productId: null, quantity: "", unitCost: "" };

describe("latest purchase price is the chronologically LAST purchase for the exact product", () => {
  test("1: same-day purchases 10, 15, 12 -> 12 (the root-cause scenario)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const a = await makeProduct(f, "A", { baseCost: 1 });
      for (const c of [10, 15, 12]) await buy(f, a.id, c);
      assert.equal((await getLatestPurchasePriceByProduct()).get(a.id)?.unitCost, 12);
      const opt = (await getBranchStockOptions(f.branchId)).find((o) => o.productId === a.id);
      assert.equal(opt?.lastPurchasePrice, 12);
      assert.equal(selectProduct([{ ...EMPTY }], 0, a.id, await getBranchStockOptions(f.branchId))[0].unitCost, String((10 + 15 + 12) / 3), "the default is Central's moving average of the three units, not the last purchase");
    } finally {
      await cleanup(f);
    }
  });

  test("2: reverse sequence 20, 12 -> 12 (same day), and never the highest/first/average", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const b = await makeProduct(f, "B");
      await buy(f, b.id, 20);
      await buy(f, b.id, 12);
      assert.equal((await getLatestPurchasePriceByProduct()).get(b.id)?.unitCost, 12);
    } finally {
      await cleanup(f);
    }
  });

  test("2b: business date still outranks entry order — a back-dated purchase entered LAST does not win", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const p = await makeProduct(f, "backdated");
      await buy(f, p.id, 30, new Date("2026-09-20T00:00:00.000Z"));
      await buy(f, p.id, 99, new Date("2026-01-01T00:00:00.000Z"));
      assert.equal((await getLatestPurchasePriceByProduct()).get(p.id)?.unitCost, 30);
    } finally {
      await cleanup(f);
    }
  });

  test("2c: a voided purchase is never the latest, and the purchase's own currency is preserved", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const p = await makeProduct(f, "voided");
      await buy(f, p.id, 8, SAME_DAY, "USD");
      await buy(f, p.id, 50);
      const last = await prisma.supplierPurchase.findFirst({ where: { supplierId: f.supplierId }, orderBy: { createdAt: "desc" } });
      await prisma.supplierPurchase.update({ where: { id: last!.id }, data: { voidedAt: new Date() } });
      assert.deepEqual((await getLatestPurchasePriceByProduct()).get(p.id), { unitCost: 8, currency: "USD" });
    } finally {
      await cleanup(f);
    }
  });

  test("3 + 10: multiple products each get their OWN price; switching product replaces the price (no leak)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const [a, b, c] = [await makeProduct(f, "A"), await makeProduct(f, "B"), await makeProduct(f, "C")];
      // Interleaved on purpose, so nothing can pass by insertion/array position.
      await buy(f, a.id, 11); await buy(f, b.id, 33); await buy(f, c.id, 5);
      await buy(f, c.id, 7); await buy(f, a.id, 15); await buy(f, b.id, 40);
      const rows = await getBranchStockOptions(f.branchId);
      let lines: Line[] = [{ ...EMPTY }];
      lines = selectProduct(lines, 0, a.id, rows); assert.equal(lines[0].unitCost, String((11 + 15) / 2), "Central average of A's two units");
      lines = selectProduct(lines, 0, b.id, rows); assert.equal(lines[0].unitCost, String((33 + 40) / 2));
      lines = selectProduct(lines, 0, c.id, rows); assert.equal(lines[0].unitCost, String((5 + 7) / 2));
    } finally {
      await cleanup(f);
    }
  });

  test("12: similar names, different IDs — lookup is by Product ID, never by name", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const base = `[test] Cement 50kg ${uniq()}`;
      const a = await makeProduct(f, base, { exactName: true });
      const b = await makeProduct(f, `${base} `, { exactName: true });
      await buy(f, a.id, 21);
      await buy(f, b.id, 84);
      const rows = await getBranchStockOptions(f.branchId);
      assert.equal(rows.find((r) => r.productId === a.id)?.lastPurchasePrice, 21);
      assert.equal(rows.find((r) => r.productId === b.id)?.lastPurchasePrice, 84);
    } finally {
      await cleanup(f);
    }
  });
});

describe("picker completeness is preserved", () => {
  test("4 + 5 + 6: never-purchased (catalog fallback), zero-stock and inactive products all stay selectable", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const d = await makeProduct(f, "D-never-purchased", { baseCost: 640 });
      const e = await makeProduct(f, "E-zero-stock");
      const inactive = await makeProduct(f, "F-inactive", { status: "Inactive" });
      await buy(f, e.id, 9);
      const rows = await getBranchStockOptions(f.branchId);
      const optD = rows.find((r) => r.productId === d.id);
      assert.ok(optD && rows.some((r) => r.productId === e.id) && rows.some((r) => r.productId === inactive.id));
      assert.equal(optD.lastPurchasePrice, undefined);
      assert.equal(selectProduct([{ ...EMPTY }], 0, d.id, rows)[0].unitCost, "0", "never costed into Central -> no Central price, no catalog-cost guess (the form shows an empty field)");
      assert.equal(rows.find((r) => r.productId === e.id)?.available, 0);
    } finally {
      await cleanup(f);
    }
  });

  test("getBranchStockOptions still has no quantity filter", () => {
    const src = fs.readFileSync(path.join(__dirname, "../lib/distribution.ts"), "utf8");
    const fn = src.slice(src.indexOf("export async function getBranchStockOptions("));
    assert.doesNotMatch(fn.slice(0, fn.indexOf("\n}\n")), /\.filter\(/);
    assert.doesNotMatch(formSrc, /\(rows \?\? \[\]\)\.filter\(/);
  });
});

describe("editable Unit Value, totals and line independence", () => {
  test("7 + 8 + 9: default -> edit persists -> total follows the edited value -> other lines untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const [a, b] = [await makeProduct(f, "A"), await makeProduct(f, "B")];
      await buy(f, a.id, 15);
      await buy(f, b.id, 40);
      const rows = await getBranchStockOptions(f.branchId);
      let lines: Line[] = [{ ...EMPTY }, { ...EMPTY }];
      lines = selectProduct(lines, 0, a.id, rows);
      lines = selectProduct(lines, 1, b.id, rows);
      lines = updateLine(lines, 0, { quantity: "4" });
      assert.equal(lines[0].unitCost, "15", "changing Quantity never resets Unit Value");
      assert.equal(rowTotal(lines[0]), 60);
      lines = updateLine(lines, 0, { unitCost: "20" });
      assert.equal(lines[0].unitCost, "20");
      assert.equal(rowTotal(lines[0]), 80);
      assert.equal(lines[0].productId, a.id);
      assert.equal(lines[0].quantity, "4");
      assert.equal(lines[1].unitCost, "40", "editing line A never touches line B");
      lines = updateLine(lines, 0, { unitCost: "25" });
      assert.equal(lines[0].unitCost, "25");
    } finally {
      await cleanup(f);
    }
  });

  test("form wiring: the form uses exactly the expressions simulated above, and nothing re-applies the default", () => {
    assert.match(formSrc, /return opt\?\.centralUnitCost \?\? 0;/);
    assert.match(formSrc, /const opt = \(rows \?\? \[\]\)\.find\(\(r\) => r\.productId === v\.productId\);/);
    assert.match(formSrc, /unitCost: v\.productId \? defaultUnitValue\(opt, goodsCurrency, rateVal\) : ""/);
    assert.match(formSrc, /setLines\(\(p\) => p\.map\(\(x, j\) => \(j === i \? \{ \.\.\.x, \.\.\.patch \} : x\)\)\);/);
    assert.match(formSrc, /const rowTotal = parseNum\(l\.quantity\) \* parseNum\(l\.unitCost\);/);
    assert.match(formSrc, /goodsReturnedValue\(validLines\.map\(\(l\) => \(\{ quantity: parseNum\(l\.quantity\), unitCost: parseNum\(l\.unitCost\) \}\)\)\)/);
    // The Unit Value input is bound to the line's own state, editable, never locked.
    const input = formSrc.split("\n").find((line) => line.includes("value={l.unitCost}")) ?? "";
    assert.match(input, /onChange=\{\(e\) => \{ updateLine\(i, \{ unitCost: e\.target\.value \}\); setError\(null\); \}\}/);
    assert.doesNotMatch(input, /disabled|readOnly|readonly|pointerEvents/);
    // unitCost is written in exactly three places: initial state, product selection, the input.
    // No useEffect sets it, so a user's edit can never be overwritten by a re-render.
    const effects = formSrc.split("useEffect(").slice(1).map((s) => s.slice(0, s.indexOf("}, [")));
    assert.ok(effects.length >= 1);
    for (const body of effects) assert.doesNotMatch(body, /unitCost|setLines/);
  });
});

describe("stock validation is REMOVED for goods returns (2026-09-27)", () => {
  test("11: available 0 / qty 1 is no longer rejected anywhere — there is no stock gate, and a product with stock 0 reads as 0 (never fabricated)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f = await makeFixture();
    try {
      const zero = await makeProduct(f, "zero");
      const five = await makeProduct(f, "five");
      await prisma.stockReceipt.create({ data: { branchId: f.branchId, productId: five.id, quantity: 5, supplier: "x" } });
      const opts = await getBranchStockOptions(f.branchId);
      assert.equal(opts.find((o) => o.productId === zero.id)?.available, 0);
      assert.equal(opts.find((o) => o.productId === five.id)?.available, 5);
      const dist = await import("../lib/distribution");
      assert.equal((dist as Record<string, unknown>).checkBranchGoodsSettlementStock, undefined);
      assert.doesNotMatch(formSrc, /exceedingLine|qty > opt\.available/);
    } finally {
      await cleanup(f);
    }
  });
});
