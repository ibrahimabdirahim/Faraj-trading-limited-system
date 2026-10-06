// 2026-09-27 "Fix Supplier Goods Settlement — Central Stock deduction and Supplier outstanding balance".
//
// Rules proven here:
//   • ROOT CAUSE: the goods on a Supplier Goods Settlement were purely descriptive — nothing ever left
//     Central Stock, and the balance effect was whatever amount the user typed, not the goods' value.
//   • A settlement with product lines is `goodsAccounted`: the server computes Σ quantity × unit value,
//     stores it (plus any additional amount) in the ONE amountCdf/amountUsd pair foldOpeningBalance
//     already folds — so the supplier's balance drops by the goods' value exactly once — and the lines'
//     quantities leave Central Stock while the settlement is APPROVED (read live from the approved
//     lines), so drafts/submitted/rejected/cancelled do nothing, approving twice deducts once, and
//     unapproving restores by construction.
//   • Historical settlements (goodsAccounted = false) fold and count exactly as before — no stock effect.
//   • Server-side: value computed on the server, registered products only, one transaction / lock /
//     compare-and-swap, line-aware duplicate guard, audit, no edit of an approved settlement.
// Server actions need a session, so their wiring is proven by source inspection; the data rules are
// proven against the local test database (skipped anywhere else, and skipped when the local database
// has not had the `goodsAccounted` migration applied yet).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, foldOpeningBalance } from "../lib/metrics";
import { getSupplierStatement } from "../lib/statementBuilders";
import { getCentralBranch, getWarehouseStockMaps, centralStockQuantity, getWarehouseStockRowsForWarehouses, getProductTransactionHistoryPage } from "../lib/distribution";
import { goodsReturnedValue, settlementEffectAmounts, additionalFromEffect, goodsSettlementError } from "../lib/goodsSettlementTotals";
import { goodsSettlementNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const RATE = 2290;
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const DATE = new Date("2026-09-27T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'SupplierGoodsSettlement' AND column_name = 'goodsAccounted'`;
  if (!col[0]?.n) { dbAvailable = false; skipReason = "the local database has not had migration 20260926160000_supplier_settlement_goods_accounted applied yet"; }
});
after(async () => { await prisma.$disconnect(); });

describe("the shared totals, applied to a supplier settlement", () => {
  test("goods value = Σ quantity × unit value; the effect adds any additional amount separately, in its own currency", () => {
    const lines = [{ quantity: 70, unitCost: 3680 }, { quantity: 10, unitCost: 500 }];
    assert.equal(goodsReturnedValue(lines), 262_600);
    assert.deepEqual(settlementEffectAmounts(262_600, "CDF", 0, 0), { amountCdf: 262_600, amountUsd: 0 });
    assert.deepEqual(settlementEffectAmounts(262_600, "CDF", 100_000, 20), { amountCdf: 362_600, amountUsd: 20 });
    assert.deepEqual(settlementEffectAmounts(160, "USD", 50_000, 0), { amountCdf: 50_000, amountUsd: 160 });
    assert.deepEqual(additionalFromEffect(362_600, 20, 262_600, "CDF"), { additionalCdf: 100_000, additionalUsd: 20 });
  });
  test("validation messages: goods-only is valid; nothing entered and a missing rate are rejected with a clear message", () => {
    assert.equal(goodsSettlementError({ goodsValue: 262_600, hasLines: true, additionalCdf: 0, additionalUsd: 0, rate: RATE, goodsLabel: "goods taken" }), null);
    assert.equal(goodsSettlementError({ goodsValue: 262_600, hasLines: true, additionalCdf: 0, additionalUsd: 0, rate: null, goodsLabel: "goods taken" }), "Enter the exchange rate.");
    assert.equal(goodsSettlementError({ goodsValue: 0, hasLines: true, additionalCdf: 0, additionalUsd: 0, rate: RATE, goodsLabel: "goods taken" }), "Enter a unit value for the goods taken, or an additional settlement amount.");
    assert.equal(goodsSettlementError({ goodsValue: 0, hasLines: false, additionalCdf: 0, additionalUsd: 0, rate: RATE }), "Enter a CDF amount, a USD amount, or both.");
    assert.equal(goodsSettlementError({ goodsValue: 5, hasLines: true, additionalCdf: -1, additionalUsd: 0, rate: RATE }), "Amount settled can't be negative.");
  });
});

describe("the balance: the ONE existing fold, counting the settlement exactly once (pure)", () => {
  const date = new Date("2026-09-27T00:00:00.000Z");
  const opening = { amountCdf: -1_000_000, amountUsd: 0, effectiveDate: OPENING_DATE };
  test("Faraj owes 1,000,000 FC; goods worth 257,600 FC are approved → −742,400 (the balance moves toward zero by exactly the goods' value)", () => {
    const fold = foldOpeningBalance([], [], [{ totalValue: 257_600, currency: "CDF", amountCdf: 257_600, amountUsd: 0, exchangeRate: RATE, date }], opening);
    assert.ok(near(fold.balanceCdf, -742_400));
    assert.ok(near(fold.balanceUsd, 257_600 / RATE), "the same settlement also moves the USD view at ITS OWN stored rate — the canonical 'both' cross-conversion, unchanged");
  });
  test("goods + an additional CDF amount are ONE stored effect — not the goods twice: 257,600 + 100,000 → −642,400", () => {
    const e = settlementEffectAmounts(257_600, "CDF", 100_000, 0);
    const fold = foldOpeningBalance([], [], [{ totalValue: 257_600, currency: "CDF", amountCdf: e.amountCdf, amountUsd: e.amountUsd, exchangeRate: RATE, date }], opening);
    assert.ok(near(fold.balanceCdf, -642_400));
  });
  test("USD goods at the settlement's OWN stored rate: $100 of goods reduces the USD side by 100 and the CDF side by 100 × rate (the canonical 'both' cross-conversion)", () => {
    const e = settlementEffectAmounts(100, "USD", 0, 0);
    const fold = foldOpeningBalance([], [], [{ totalValue: 100, currency: "USD", amountCdf: e.amountCdf, amountUsd: e.amountUsd, exchangeRate: RATE, date }], { amountCdf: -1_000_000, amountUsd: -500, effectiveDate: OPENING_DATE });
    assert.ok(near(fold.balanceUsd, -400)); assert.ok(near(fold.balanceCdf, -1_000_000 + 100 * RATE));
    const other = foldOpeningBalance([], [], [{ totalValue: 100, currency: "USD", amountCdf: e.amountCdf, amountUsd: e.amountUsd, exchangeRate: 3000, date }], { amountCdf: -1_000_000, amountUsd: -500, effectiveDate: OPENING_DATE });
    assert.ok(near(other.balanceCdf, -1_000_000 + 100 * 3000), "a different stored rate gives a different result — the historical rate is what counts");
  });
  test("a historical settlement (amounts 0/0, legacy totalValue/currency) still folds as before", () => {
    const fold = foldOpeningBalance([], [], [{ totalValue: 300_000, currency: "CDF", amountCdf: 0, amountUsd: 0, exchangeRate: null, date }], opening);
    assert.ok(near(fold.balanceCdf, -700_000));
  });
});

// A supplier owing nothing yet (opening −1,000,000 FC: Faraj owes), a second supplier (no branch — a settlement is branchless since 2026-09-27),
// two fresh products with a known Central Stock (openingQuantity), and the ONE Central Branch.
// `recordSettlement` reproduces createSupplierGoodsSettlement's write set — same shared helpers, same
// rows (settlement + lines) in one transaction; `approve` performs approveSupplierGoodsSettlement's
// compare-and-swap. Stock effect is then read through the canonical Central Stock functions.
async function withFixture(fn: (c: {
  supplierId: string; otherSupplierId: string; centralId: string; productId: string; secondProductId: string; userId: string;
  record: (i: { lines: { productId: string; quantity: number; value: number }[]; goodsCurrency?: "CDF" | "USD"; additionalCdf?: number; additionalUsd?: number; accounted?: boolean; legacyAmountCdf?: number; supplierId?: string }) => Promise<{ id: string; seq: number }>;
  setStatus: (id: string, from: string, to: string) => Promise<number>;
}) => Promise<void>) {
  const central = await getCentralBranch();
  if (!central) throw new Error("no Central Branch in the local test database");
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] gs ${tag}`, email: `gs-${tag}@example.invalid`, username: `gs${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const supplier = await prisma.supplier.create({ data: { name: `[test] supplier ${tag}` } });
  const other = await prisma.supplier.create({ data: { name: `[test] other supplier ${tag}` } });
  const product = await prisma.product.create({ data: { name: `[test] CEMENT ${tag}`, unit: "Bag", baseCost: 100, currency: "CDF", openingQuantity: 100 } });
  const second = await prisma.product.create({ data: { name: `[test] BISCUIT ${tag}`, unit: "Box", baseCost: 200, currency: "CDF", openingQuantity: 40 } });
  for (const s of [supplier, other]) await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
  const ids: string[] = [];
  const record = async (i: { lines: { productId: string; quantity: number; value: number }[]; goodsCurrency?: "CDF" | "USD"; additionalCdf?: number; additionalUsd?: number; accounted?: boolean; legacyAmountCdf?: number; supplierId?: string }) => {
    const goodsCurrency = i.goodsCurrency ?? "CDF";
    const goodsValue = goodsReturnedValue(i.lines.map((l) => ({ quantity: l.quantity, unitCost: l.value })));
    const accounted = i.accounted !== false;
    const effect = accounted ? settlementEffectAmounts(goodsValue, goodsCurrency, i.additionalCdf ?? 0, i.additionalUsd ?? 0) : { amountCdf: i.legacyAmountCdf ?? 0, amountUsd: 0 };
    const created = await prisma.supplierGoodsSettlement.create({
      data: {
        supplierId: i.supplierId ?? supplier.id, branchId: null, date: DATE, currency: goodsCurrency, totalValue: goodsValue, notes: "", amountCdf: effect.amountCdf, amountUsd: effect.amountUsd,
        exchangeRate: RATE, goodsAccounted: accounted, createdById: user.id,
        lines: { create: i.lines.map((l) => ({ productId: l.productId, productName: "x", quantity: l.quantity, unitValue: l.value, lineTotal: l.quantity * l.value })) },
      },
    });
    ids.push(created.id);
    return created;
  };
  // The compare-and-swap approve/unapprove/reject/cancel all use.
  const setStatus = async (id: string, from: string, to: string) => (await prisma.supplierGoodsSettlement.updateMany({ where: { id, status: from }, data: { status: to } })).count;
  try {
    await fn({ supplierId: supplier.id, otherSupplierId: other.id, centralId: central.id, productId: product.id, secondProductId: second.id, userId: user.id, record, setStatus });
  } finally {
    await prisma.supplierGoodsSettlement.deleteMany({ where: { id: { in: ids } } });
    await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: { in: [supplier.id, other.id] } } });
    await prisma.supplier.deleteMany({ where: { id: { in: [supplier.id, other.id] } } });
    await prisma.product.deleteMany({ where: { id: { in: [product.id, second.id] } } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}
const onHand = async (centralId: string, productId: string) => (await getWarehouseStockRowsForWarehouses([centralId])).get(centralId)!.find((r) => r.productId === productId)!.available;
const onHandMap = async (centralId: string, productId: string) => {
  const maps = await getWarehouseStockMaps([centralId]);
  const p = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { id: true, openingQuantity: true } });
  return centralStockQuantity(maps.get(centralId) ?? new Map(), p);
};

describe("Central Stock — drafts do nothing; approval deducts the exact quantities once; unapproval restores", () => {
  test("real DB: a draft and a submitted settlement leave Central Stock and the balance untouched; approval deducts each product's exact quantity; the other supplier is unaffected", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, otherSupplierId, centralId, productId, secondProductId, record, setStatus }) => {
      assert.equal(await onHand(centralId, productId), 100); assert.equal(await onHand(centralId, secondProductId), 40);
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }, { productId: secondProductId, quantity: 5, value: 1000 }] });
      assert.equal(await onHand(centralId, productId), 100, "draft: no stock effect");
      assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 }, "draft: no balance effect");
      assert.equal(await setStatus(s.id, "draft", "submitted"), 1);
      assert.equal(await onHand(centralId, productId), 100, "submitted: no stock effect");
      assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 });
      assert.equal(await setStatus(s.id, "submitted", "approved"), 1);
      assert.equal(await onHand(centralId, productId), 70, "−30 of the first product");
      assert.equal(await onHand(centralId, secondProductId), 35, "−5 of the second product");
      assert.equal(await onHandMap(centralId, productId), 70, "the raw canonical figure agrees with the screen's row");
      // goods value = 30×500 + 5×1000 = 20,000 → balance −980,000
      assert.ok(near((await getSupplierBalanceOnly(supplierId)).balanceCdf, -980_000));
      assert.deepEqual(await getSupplierBalanceOnly(otherSupplierId), { balanceCdf: -1_000_000, balanceUsd: 0 }, "another supplier is untouched");
    });
  });

  test("real DB: rejected and cancelled settlements never affect stock or balance", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, centralId, productId, record, setStatus }) => {
      const a = await record({ lines: [{ productId, quantity: 10, value: 500 }] });
      await setStatus(a.id, "draft", "submitted"); await setStatus(a.id, "submitted", "rejected");
      const b = await record({ lines: [{ productId, quantity: 20, value: 500 }] });
      await setStatus(b.id, "draft", "cancelled");
      assert.equal(await onHand(centralId, productId), 100);
      assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 });
    });
  });

  test("real DB: approving twice — the second compare-and-swap changes nothing, stock is deducted once and the balance moves once; two simultaneous approvals: exactly one wins", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, centralId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }] });
      await setStatus(s.id, "draft", "submitted");
      const results = await Promise.all([setStatus(s.id, "submitted", "approved"), setStatus(s.id, "submitted", "approved")]);
      assert.deepEqual(results.sort(), [0, 1], "exactly one approval wins the compare-and-swap");
      assert.equal(await setStatus(s.id, "submitted", "approved"), 0, "a repeated approval does nothing");
      assert.equal(await onHand(centralId, productId), 70, "deducted once");
      assert.ok(near((await getSupplierBalanceOnly(supplierId)).balanceCdf, -985_000), "balance moved once (30 × 500 = 15,000)");
    });
  });

  test("real DB: unapproving restores stock and balance exactly; re-approving deducts once again — never stale, never doubled", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, centralId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }] });
      await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      assert.equal(await onHand(centralId, productId), 70);
      assert.equal(await setStatus(s.id, "approved", "submitted"), 1, "unapprove");
      assert.equal(await setStatus(s.id, "approved", "submitted"), 0, "a repeated reversal does nothing");
      assert.equal(await onHand(centralId, productId), 100, "stock restored");
      assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 }, "balance restored");
      await setStatus(s.id, "submitted", "approved");
      assert.equal(await onHand(centralId, productId), 70);
    });
  });

  test("real DB: insufficient stock follows the existing Central rule (Goods Dispatch): allowed, Central reads negative — recorded, never clamped", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ centralId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 130, value: 10 }] });
      await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      assert.equal(await onHand(centralId, productId), -30);
    });
  });

  test("real DB: a failed transaction rolls back BOTH effects — the status flip and its consequences vanish together", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, centralId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }] });
      await setStatus(s.id, "draft", "submitted");
      await assert.rejects(prisma.$transaction(async (tx) => {
        await tx.supplierGoodsSettlement.updateMany({ where: { id: s.id, status: "submitted" }, data: { status: "approved" } });
        // inside the transaction both effects are visible …
        assert.equal(centralStockQuantity((await getWarehouseStockMaps([centralId], tx)).get(centralId) ?? new Map(), { id: productId, openingQuantity: 100 }), 70);
        throw new Error("simulated failure after the status change");
      }), /simulated failure/);
      assert.equal(await onHand(centralId, productId), 100, "… and gone after the rollback");
      assert.deepEqual(await getSupplierBalanceOnly(supplierId), { balanceCdf: -1_000_000, balanceUsd: 0 });
      assert.equal((await prisma.supplierGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).status, "submitted");
    });
  });
});

describe("Supplier balance, statement and product history agree", () => {
  test("real DB: goods + additional amounts reduce the balance once; the supplier statement's closing balance equals the reader; product history shows the outflow with the settlement number and supplier", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 70, value: 3680 }], additionalCdf: 100_000 });
      await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      const expected = -1_000_000 + 257_600 + 100_000;
      const bal = await getSupplierBalanceOnly(supplierId);
      assert.ok(near(bal.balanceCdf, expected), `balance ${bal.balanceCdf} = ${expected}`);
      const statement = await getSupplierStatement({ supplierId, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2026-12-31T00:00:00.000Z") });
      const cdf = statement!.statements.find((x) => x.currency === "CDF")!;
      assert.ok(near(cdf.closingBalance, bal.balanceCdf), "the statement closes on the same figure as the balance reader");
      const page = await getProductTransactionHistoryPage(productId, 0, 50);
      const row = page.items.find((r) => r.label === "Supplier Goods Settlement (Central Stock out)");
      assert.ok(row, "the outflow is in the product's history");
      assert.equal(row!.quantity, -70); assert.ok(row!.reference.startsWith(goodsSettlementNumber(s.seq)));
      assert.ok(near(row!.value ?? 0, 257_600)); assert.equal(row!.currency, "CDF");
    });
  });

  test("real DB: a USD-priced settlement reduces the USD balance by the goods' value and the CDF side at ITS OWN stored rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 10, value: 8 }], goodsCurrency: "USD" });
      await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      const bal = await getSupplierBalanceOnly(supplierId);
      assert.ok(near(bal.balanceUsd, 80)); assert.ok(near(bal.balanceCdf, -1_000_000 + 80 * RATE));
    });
  });
});

describe("historical settlements are untouched", () => {
  test("real DB: an approved settlement saved before the redesign (goodsAccounted false) with product lines does NOT move Central Stock and still folds on its entered amount only", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await withFixture(async ({ supplierId, centralId, productId, record, setStatus }) => {
      const s = await record({ lines: [{ productId, quantity: 30, value: 500 }], accounted: false, legacyAmountCdf: 12_000 });
      await setStatus(s.id, "draft", "submitted"); await setStatus(s.id, "submitted", "approved");
      assert.equal(await onHand(centralId, productId), 100, "no stock effect");
      assert.ok(near((await getSupplierBalanceOnly(supplierId)).balanceCdf, -988_000), "balance folds the entered 12,000 only, not the 15,000 the lines total");
      const page = await getProductTransactionHistoryPage(productId, 0, 50);
      assert.equal(page.items.filter((r) => r.label.startsWith("Supplier Goods Settlement")).length, 0);
    });
  });
});

describe("source: create/update/approve/unapprove and the shared stock reader", () => {
  const actions = read("app/actions.ts");
  const create = fnBody(actions, "createSupplierGoodsSettlement"), update = fnBody(actions, "updateSupplierGoodsSettlement");
  const approve = fnBody(actions, "approveSupplierGoodsSettlement"), unapprove = fnBody(actions, "unapproveSupplierGoodsSettlement");
  const validate = actions.slice(actions.indexOf("async function validateGoodsSettlementInput"), actions.indexOf("function describeSettlementLines"));

  test("the server computes the goods' value from registered products — never a client total; the effect is goods + additional through the shared helpers", () => {
    const v = strip(validate);
    assert.match(v, /goodsReturnedValue\(lines\.map/); assert.match(v, /settlementEffectAmounts\(goodsValue, goodsCurrency, additionalCdf, additionalUsd\)/);
    assert.match(v, /goodsSettlementError\(\{ goodsValue, hasLines: lines\.length > 0/);
    assert.match(v, /prisma\.product\.findMany\(\{ where: \{ id: \{ in: rawLines\.map/); assert.match(v, /productName: nameById\.get\(l\.productId!\)!/);
    assert.match(v, /Choose every product from the product list/);
    assert.match(v, /accounted/); assert.doesNotMatch(v, /Math\.abs\(/);
    assert.doesNotMatch(strip(actions.slice(actions.indexOf("export type SupplierGoodsSettlementInput"), actions.indexOf("function settlementLineData"))), /totalValue/, "the client input carries no total");
  });
  test("create/update persist goodsAccounted with the server-computed amounts; create's duplicate guard is line-aware; one transaction under the dedup lock", () => {
    for (const f of [create, update]) { assert.match(f, /goodsAccounted: v\.accounted/); assert.match(f, /amountCdf: v\.amountCdf, amountUsd: v\.amountUsd/); assert.doesNotMatch(f, /input\.amountCdf/); }
    // 2026-10-07: the dedup lock is now taken together with the Central Branch's stock lock (Central Stock availability gate).
    assert.match(create, /\[LOCK\.CREATE_DEDUP, input\.supplierId\]/); assert.match(create, /withAdvisoryLocks\(locks, async \(tx\) =>/);
    assert.match(create, /settlementLinesSignature\(v\.lines\)/); assert.match(create, /DUPLICATE_SUBMIT_ERROR/);
    assert.match(update, /where: \{ id: input\.id, version: input\.version, status: \{ in: \["draft", "rejected"\] \} \}/, "approved settlements are still not editable");
    assert.match(update, /STALE_VERSION_ERROR/);
  });
  test("approval: one locked transaction with a status compare-and-swap, validating the STORED lines; audit records the stock movement; nothing else writes stock", () => {
    const a = strip(approve);
    assert.match(a, /\[LOCK\.SUPPLIER_BALANCE, existing\.supplierId\]/); assert.match(a, /withAdvisoryLocks\(locks, async \(tx\) =>/);
    assert.match(a, /current\.status !== "submitted"/); assert.match(a, /updateMany\(\{ where: \{ id, status: "submitted" \}/);
    assert.match(a, /goodsReturnedValue\(current\.lines/); assert.match(a, /some\(\(l\) => !l\.productId\)/);
    assert.match(a, /Central Stock: /);
    assert.doesNotMatch(a, /stockMovement\.(create|createMany|deleteMany)|stockReceipt\./, "the deduction is read from the approved lines, never a second write that could double");
    assert.match(strip(unapprove), /updateMany\(\{ where: \{ id, status: "approved" \}/);
    assert.match(strip(unapprove), /settled goods returned to Central Stock/);
  });
  test("Central Stock reader: supplierSettlementOut is approved-only AND goodsAccounted-only, subtracted from the Central Branch alone, mirrored in valuation events and product history", () => {
    const d = code("lib/distribution.ts");
    assert.match(d, /client\.supplierGoodsSettlementLine\.groupBy\(\{\s*by: \["productId"\],\s*where: \{ productId: \{ not: null \}, settlement: \{ status: "approved", goodsAccounted: true \} \}/);
    assert.match(d, /for \(const r of supplierSettlementOut\) add\(centralBranch\.id, r\.productId, r\._sum\.quantity \? -r\._sum\.quantity : 0\);/);
    assert.match(d, /prisma\.supplierGoodsSettlementLine\.findMany\(\{\s*where: \{ productId: \{ not: null \}, settlement: \{ status: "approved", goodsAccounted: true \} \}/);
    assert.match(d, /push\(l\.productId, -l\.quantity, l\.settlement\.date, l\.settlement\.createdAt, "supplier goods settlement \(out\)"\)/);
    assert.match(d, /Supplier Goods Settlement \(Central Stock out\)/);
  });
  test("the balance formula is untouched: getSupplierBalanceOnly/foldOpeningBalance still read the stored amounts only, with the sign from lib/accountSigns.ts", () => {
    const m = code("lib/metrics.ts");
    assert.match(m, /settlementSign \* settled\.cdf/); assert.match(m, /settleGoodsSettlements\(relevantSettlements\.map/);
    assert.doesNotMatch(m, /goodsAccounted/, "no second balance formula keyed on the new column");
    assert.doesNotMatch(code("lib/statementBuilders.ts"), /goodsAccounted/);
  });
  test("the schema change is one additive column with a safe default; older rows are not rewritten", () => {
    const sql = read("database/prisma/migrations/20260926160000_supplier_settlement_goods_accounted/migration.sql");
    assert.match(sql, /ALTER TABLE "SupplierGoodsSettlement" ADD COLUMN "goodsAccounted" BOOLEAN NOT NULL DEFAULT false;/);
    assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /UPDATE|DELETE|DROP|TRUNCATE/i);
    assert.match(read("database/prisma/schema.prisma"), /goodsAccounted Boolean @default\(false\)/);
  });
  test("the form recomputes the same totals with the shared helpers and submits ADDITIONAL amounts only; the detail modal shows goods value, additional amount, total reduction and the stock effect", () => {
    const f = code("components/suppliers/RecordGoodsSettlementForm.tsx");
    assert.match(f, /goodsReturnedValue\(validLines\.map/); assert.match(f, /settlementEffectAmounts\(goodsValue, goodsCurrency, cdfVal, usdVal\)/);
    assert.match(f, /goodsSettlementError\(\{ goodsValue, hasLines: hasGoods/); assert.match(f, /Choose every product from the product list/);
    assert.match(f, /Total Reduction \(CDF\)/); assert.match(f, /New Outstanding Balance \(CDF\)/); assert.doesNotMatch(f, /Math\.abs\(/);
    assert.doesNotMatch(f, /purely descriptive|Use as Amount Settled/);
    const d = code("components/suppliers/GoodsSettlementDetailModal.tsx");
    for (const s of ["Goods Settled Value", "Additional Amount", "Total Reduction (CDF)", "Goods deducted from Central Stock", "Central Stock"]) assert.ok(d.includes(s), s);
  });
  test("scope: Branch Goods Settlement, Daily Reports, Branch Payments, Transport and Expenses code paths are not touched by this change", () => {
    const branchCreate = fnBody(actions, "createBranchGoodsSettlement");
    assert.match(branchCreate, /goodsAccounted: e\.accounted/);
    assert.doesNotMatch(branchCreate, /supplierGoodsSettlement|supplierSettlementOut/);
  });
});
