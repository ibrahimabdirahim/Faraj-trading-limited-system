// 2026-10-07 "Branch Stock valuation — inventory value moves with the goods".
//
// Rules proven here:
//   • At approval of a Branch Goods Dispatch, the Central Stock carrying unit cost of each product
//     (the one canonical moving-average reader, getWarehouseStockRowsForWarehouses) is snapshotted
//     onto the dispatch line (BranchGoodsDispatchLine.inventoryUnitCost / inventoryCostCurrency).
//   • Branch Stock values its units at those snapshots (lib/branchStockValuation.ts) — never
//     Product.baseCost, never the dispatch's transfer price — so Central's decrease equals the
//     branch's increase and total inventory value is unchanged by a transfer.
//   • Cost layers are a quantity-weighted average of the captured snapshots; a later Central price
//     never rewrites an earlier snapshot; each product uses its own cost; currencies are preserved.
//   • Lines without a snapshot (every row approved before the column existed) are reported as
//     uncosted, never valued at an invented figure.
//   • The Central Stock availability gate, the lock and the concurrency protection are unchanged.
//   • Nothing else moves: Branch Balance, base costs, cash, ledgers, supplier/customer balances.
// Server actions need a session, so the approval's wiring is proven by source inspection and its
// locked block is reproduced here line for line. Temporary rows are tagged and removed afterwards.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getBranchStockRowsForBranches, getCentralCarryingUnitCosts, checkCentralStockAvailability, getBranchStockOptions } from "../lib/distribution";
import { branchStockValuation } from "../lib/branchStockValuation";
import { getBranchGoodsBalanceOnly, getAvailableCash, getCashLedger, getSuppliersWithBalances } from "../lib/metrics";
import { getCustomersWithBalances } from "../lib/customers";
import { withAdvisoryLocks, LOCK, RejectedError } from "../lib/txRetry";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const tag = `[test] bscv ${Date.now()}`;
const DATE = new Date("2026-10-01T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let supplierId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'BranchGoodsDispatchLine' AND column_name = 'inventoryUnitCost'`;
  if (!col[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma (migration 20261007120000_branch_dispatch_inventory_unit_cost)"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
});
after(async () => {
  if (dbAvailable) {
    const products = await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } });
    const ids = products.map((p) => p.id);
    await prisma.stockMovement.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsDispatchLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { notes: tag } });
    await prisma.stockReceipt.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.branch.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.supplier.deleteMany({ where: { name: { startsWith: tag } } });
  }
  await prisma.$disconnect();
});

// Central Stock with a real carrying cost: a direct supplier purchase (the canonical costed inflow),
// so Central's moving average is the purchase price — never the base cost.
async function product(name: string, baseCost: number, currency = "CDF") {
  return prisma.product.create({ data: { name: `${tag} ${name}`, baseCost, currency, unit: "Piece", status: "Active" } });
}
async function buy(p: { id: string; name: string }, qty: number, unitCost: number, currency = "CDF", date = DATE) {
  return prisma.supplierPurchase.create({ data: { supplierId, date, currency, totalAmount: qty * unitCost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitCost, lineTotal: qty * unitCost }] } } as never });
}
async function centralRow(productId: string) {
  const rows = (await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? [];
  return rows.find((r) => r.productId === productId)!;
}
async function branchRow(branchId: string, productId: string) {
  return ((await getBranchStockRowsForBranches([branchId])).get(branchId) ?? []).find((r) => r.productId === productId)!;
}
// A submitted dispatch exactly as createBranchGoodsDispatch writes it (lines + uncounted stock-out rows).
async function submittedDispatch(branchId: string, branchName: string, lines: { p: { id: string; name: string }; qty: number; price: number }[], date = DATE) {
  const d = await prisma.branchGoodsDispatch.create({ data: { branchId, warehouseId: central!.id, date, currency: "CDF", totalValue: lines.reduce((a, l) => a + l.qty * l.price, 0), notes: tag, status: "submitted", lines: { create: lines.map((l) => ({ productId: l.p.id, productName: l.p.name, quantity: l.qty, unitPrice: l.price, lineTotal: l.qty * l.price })) } } });
  await prisma.stockMovement.createMany({ data: lines.map((l) => ({ dispatchId: d.id, branchId: central!.id, productId: l.p.id, type: "dispatch", quantity: -l.qty, fromName: central!.name, toName: branchName, date })) });
  return d.id;
}
// approveBranchGoodsDispatch's locked block, line for line: gate → carrying-cost snapshot → compare-and-swap.
const approve = (id: string, branchId: string) => withAdvisoryLocks([[LOCK.BRANCH_GOODS_BALANCE, branchId], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
  const current = await tx.branchGoodsDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  if (current.status !== "submitted") throw new RejectedError("Only submitted dispatches can be approved.");
  const stock = await checkCentralStockAvailability(current.lines, { client: tx });
  if (!stock.ok) throw new RejectedError(stock.error);
  const carrying = await getCentralCarryingUnitCosts(current.lines.flatMap((l) => (l.productId ? [l.productId] : [])));
  for (const l of current.lines) {
    const c = l.productId ? carrying.get(l.productId) : undefined;
    if (!c) throw new RejectedError("Central Stock carrying cost could not be determined for every product — nothing was approved.");
    await tx.branchGoodsDispatchLine.update({ where: { id: l.id }, data: { inventoryUnitCost: c.unitCost, inventoryCostCurrency: c.currency } });
  }
  const claim = await tx.branchGoodsDispatch.updateMany({ where: { id, status: "submitted" }, data: { status: "approved" } });
  if (claim.count === 0) throw new RejectedError("already processed");
});

describe("1. the owner's fixture: 100 units at 2,100 FC in Central, 10 dispatched at a 2,500 FC transfer price (real database)", () => {
  test("A–F: the branch carries 10 × 2,100 = 21,000 — not base cost, not the transfer price; Central drops by exactly 21,000; total inventory value is unchanged; the branch owes 25,000", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("TEST-AFRICA", 0);                          // base cost 0 — the real-world case that lost 21,000 FC
    await buy(p, 100, 2_100);
    const branch = await prisma.branch.create({ data: { name: `${tag} Test Branch`, type: "branch" } });
    const before = await centralRow(p.id);
    assert.deepEqual([before.available, before.unitCost, before.stockValue], [100, 2_100, 210_000], "Central: 100 × 2,100");
    const balanceBefore = await getBranchGoodsBalanceOnly(branch.id);
    const id = await submittedDispatch(branch.id, branch.name, [{ p, qty: 10, price: 2_500 }]);
    assert.equal((await branchRow(branch.id, p.id)).stockValue, 0, "nothing arrives before approval");
    await approve(id, branch.id);
    const line = await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: id } });
    assert.deepEqual([line.inventoryUnitCost, line.inventoryCostCurrency, line.unitPrice, line.lineTotal], [2_100, "CDF", 2_500, 25_000], "A/C: snapshot = Central carrying cost; the transfer price is untouched and separate");
    const after = await centralRow(p.id), b = await branchRow(branch.id, p.id);
    assert.deepEqual([after.available, after.unitCost, after.stockValue], [90, 2_100, 189_000], "D: Central 90 × 2,100 = 189,000 — down by exactly 21,000");
    assert.deepEqual([b.quantity, b.unitCost, b.costCurrency, b.stockValue, b.costedQuantity, b.uncostedQuantity], [10, 2_100, "CDF", 21_000, 10, 0], "E: Branch 10 × 2,100 = 21,000");
    assert.equal(b.baseCost, 0, "B: base cost (0) is carried under its own name and is NOT the valuation");
    assert.equal(before.stockValue, after.stockValue + b.stockValue, "F: 210,000 = 189,000 + 21,000 — nothing disappeared, nothing doubled");
    const balanceAfter = await getBranchGoodsBalanceOnly(branch.id);
    assert.equal(balanceAfter.balanceCdf - balanceBefore.balanceCdf, 25_000, "P: Branch Balance moves by the transfer value (10 × 2,500), exactly as before — not by the carrying value");
  });
});

describe("2. cost layers, later price changes, several products, currencies (real database)", () => {
  test("H/I: 10 @ 2,100 + 10 @ 2,300 → average 2,200; dispatch 5 → branch 11,000, Central 15 × 2,200 = 33,000; a later purchase re-prices Central but not the earlier snapshot; the branch averages its two layers", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("LAYERS", 999);
    await buy(p, 10, 2_100, "CDF", new Date("2026-09-01T00:00:00.000Z")); await buy(p, 10, 2_300, "CDF", new Date("2026-09-02T00:00:00.000Z"));
    const branch = await prisma.branch.create({ data: { name: `${tag} Layers Branch`, type: "branch" } });
    assert.deepEqual([(await centralRow(p.id)).available, (await centralRow(p.id)).unitCost, (await centralRow(p.id)).stockValue], [20, 2_200, 44_000]);
    const d1 = await submittedDispatch(branch.id, branch.name, [{ p, qty: 5, price: 3_000 }]); await approve(d1, branch.id);
    let c = await centralRow(p.id), b = await branchRow(branch.id, p.id);
    assert.deepEqual([c.available, c.stockValue, b.quantity, b.unitCost, b.stockValue], [15, 33_000, 5, 2_200, 11_000]); assert.equal(c.stockValue + b.stockValue, 44_000, "total 44,000 preserved");
    // Central's average changes after a new purchase; the first snapshot stays 2,200.
    await buy(p, 15, 3_000, "CDF", new Date("2026-10-02T00:00:00.000Z")); // dated AFTER the dispatch, so Central re-prices on what is actually left
    c = await centralRow(p.id); assert.equal(c.available, 30); assert.ok(near(c.unitCost, (33_000 + 45_000) / 30), `Central re-priced to ${c.unitCost}`);
    // Dated after that purchase: Central's moving average walks in business-date order, and the snapshot is the
    // price at approval — they agree whenever the dispatch is dated on/after Central's latest inflow (see the
    // reconciliation note in approveBranchGoodsDispatch).
    const d2 = await submittedDispatch(branch.id, branch.name, [{ p, qty: 5, price: 3_000 }], new Date("2026-10-03T00:00:00.000Z")); await approve(d2, branch.id);
    const snaps = (await prisma.branchGoodsDispatchLine.findMany({ where: { dispatchId: { in: [d1, d2] } }, orderBy: { inventoryUnitCost: "asc" } })).map((l) => l.inventoryUnitCost);
    assert.ok(near(snaps[0]!, 2_200) && near(snaps[1]!, 2_600), `each dispatch keeps the carrying cost at ITS approval: ${snaps}`);
    b = await branchRow(branch.id, p.id); c = await centralRow(p.id);
    assert.equal(b.quantity, 10); assert.ok(near(b.unitCost, (5 * 2_200 + 5 * 2_600) / 10) && near(b.stockValue, 24_000), `weighted layers: ${b.unitCost} / ${b.stockValue}`);
    assert.ok(near(c.stockValue + b.stockValue, 44_000 + 45_000), "total value = everything ever bought, still");
  });
  test("G: three products with different carrying costs each arrive at their own cost — never one global base cost", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const a = await product("A", 1), bb = await product("B", 1), cc = await product("C", 1);
    await buy(a, 50, 2_100); await buy(bb, 50, 1_700); await buy(cc, 50, 3_500);
    const branch = await prisma.branch.create({ data: { name: `${tag} Three Branch`, type: "branch" } });
    const id = await submittedDispatch(branch.id, branch.name, [{ p: a, qty: 10, price: 5 }, { p: bb, qty: 20, price: 5 }, { p: cc, qty: 5, price: 5 }]);
    await approve(id, branch.id);
    const rows = (await getBranchStockRowsForBranches([branch.id])).get(branch.id) ?? [];
    const pick = (id: string) => rows.find((r) => r.productId === id)!;
    assert.deepEqual([pick(a.id).unitCost, pick(a.id).stockValue, pick(bb.id).unitCost, pick(bb.id).stockValue, pick(cc.id).unitCost, pick(cc.id).stockValue], [2_100, 21_000, 1_700, 34_000, 3_500, 17_500]);
    for (const [p, left] of [[a, 40], [bb, 30], [cc, 45]] as const) { const r = await centralRow(p.id); assert.equal(r.available, left); }
    assert.deepEqual((await getBranchStockOptions(branch.id)).filter((o) => [a.id, bb.id, cc.id].includes(o.productId)).map((o) => o.unitCost), [1, 1, 1], "the Branch Goods Settlement default still reads the base cost — settlement pricing unchanged");
  });
  test("USD Central Stock: the snapshot keeps Central's carrying currency ($25), whatever the dispatch's own transaction currency", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("USD-GOODS", 0, "USD");
    await buy(p, 40, 25, "USD");
    const branch = await prisma.branch.create({ data: { name: `${tag} USD Branch`, type: "branch" } });
    const id = await submittedDispatch(branch.id, branch.name, [{ p, qty: 8, price: 70_000 }]); // a CDF-priced transfer of USD-costed goods
    await prisma.branchGoodsDispatch.update({ where: { id }, data: { currency: "CDF" } });
    await approve(id, branch.id);
    const line = await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: id } });
    assert.deepEqual([line.inventoryUnitCost, line.inventoryCostCurrency], [25, "USD"], "no conversion into the transaction currency");
    const b = await branchRow(branch.id, p.id), c = await centralRow(p.id);
    assert.deepEqual([b.unitCost, b.costCurrency, b.stockValue, b.stockValueUsd, c.available, c.stockValue], [25, "USD", 200, 200, 32, 800]);
  });
});

describe("3. historical rows, the gate and concurrency (real database)", () => {
  test("a dispatch line approved with no snapshot (NULL) is reported as uncosted — no crash, no base-cost substitute, no invented value; a later costed dispatch is valued on its own", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("HIST", 777);
    await buy(p, 30, 2_000);
    const branch = await prisma.branch.create({ data: { name: `${tag} Hist Branch`, type: "branch" } });
    // A historical-like line: approved directly, inventoryUnitCost left NULL (exactly what every pre-existing row holds).
    const h = await submittedDispatch(branch.id, branch.name, [{ p, qty: 10, price: 9 }]);
    await prisma.branchGoodsDispatch.update({ where: { id: h }, data: { status: "approved" } });
    let b = await branchRow(branch.id, p.id);
    assert.deepEqual([b.quantity, b.costedQuantity, b.uncostedQuantity, b.unitCost, b.stockValue, b.baseCost], [10, 0, 10, 0, 0, 777], "Historical branch dispatch cost unavailable: counted, not valued, never 777");
    const n = await submittedDispatch(branch.id, branch.name, [{ p, qty: 5, price: 9 }]); await approve(n, branch.id);
    b = await branchRow(branch.id, p.id);
    assert.deepEqual([b.quantity, b.costedQuantity, b.uncostedQuantity, b.unitCost, b.stockValue], [15, 5, 10, 2_000, 10_000], "only the costed units carry value");
    assert.equal((await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: h } })).inventoryUnitCost, null, "L: the historical line was not backfilled");
  });
  test("J/K: the availability gate still refuses an over-dispatch, and two concurrent approvals of 7 and 6 against 10 units let exactly one through — the winner's snapshot is Central's cost at that moment", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await product("RACE", 0);
    await buy(p, 10, 2_100);
    const branch = await prisma.branch.create({ data: { name: `${tag} Race Branch`, type: "branch" } });
    const over = await submittedDispatch(branch.id, branch.name, [{ p, qty: 11, price: 1 }]);
    await assert.rejects(approve(over, branch.id), (e: unknown) => e instanceof RejectedError && /^Insufficient central stock\. Available: 10 Piece\. Requested: 11 Piece\./.test(e.message));
    assert.equal((await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: over } })).inventoryUnitCost, null, "a refused dispatch gets no snapshot");
    const [a, b] = [await submittedDispatch(branch.id, branch.name, [{ p, qty: 7, price: 1 }]), await submittedDispatch(branch.id, branch.name, [{ p, qty: 6, price: 1 }])];
    const results = await Promise.allSettled([approve(a, branch.id), approve(b, branch.id)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, JSON.stringify(results.map((r) => r.status)));
    const c = await centralRow(p.id), br = await branchRow(branch.id, p.id);
    assert.ok(c.available === 3 || c.available === 4); assert.equal(br.quantity + c.available, 10); assert.equal(br.unitCost, 2_100); assert.equal(c.stockValue + br.stockValue, 21_000, "value preserved under contention");
  });
});

describe("4. nothing else moved (real database) — balances, cash, ledger, base costs, historical rows", () => {
  test("M–S: after every transfer above, Available Cash, the Cash Ledger, supplier and customer balances, every product's base cost and every pre-existing dispatch line are byte-for-byte what they were", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    // The fixtures above are the only writes; everything outside them must be untouched. Compare against a
    // fresh read now and a second read after one more full transfer.
    const snap = async () => JSON.stringify([
      await getAvailableCash(), (await getCashLedger({})).length, (await getSuppliersWithBalances()).filter((x) => !x.name.startsWith(tag)), await getCustomersWithBalances(),
      await prisma.product.findMany({ where: { NOT: { name: { startsWith: tag } } }, orderBy: { id: "asc" }, select: { id: true, baseCost: true, currency: true } }),
      await prisma.branchGoodsDispatchLine.findMany({ where: { dispatch: { NOT: { notes: tag } } }, orderBy: { id: "asc" } }),
    ]);
    // L is scoped to THIS test's operation (2026-10-17): "the transfer below gives no PRE-EXISTING line a snapshot" —
    // compared as the set of non-fixture lines carrying a snapshot before vs after, never as "the whole database
    // holds zero snapshots": any dispatch legitimately approved since the 2026-10-07 snapshot logic (real business
    // data in the shared test database) carries one by design and must not fail this test.
    const snapshotIds = async () => (await prisma.branchGoodsDispatchLine.findMany({ where: { inventoryUnitCost: { not: null }, dispatch: { NOT: { notes: tag } } }, select: { id: true }, orderBy: { id: "asc" } })).map((l) => l.id);
    const before = await snap(); const snapshotsBefore = await snapshotIds();
    const p = await product("NOTHING-ELSE", 5); await buy(p, 10, 1_000);
    const branch = await prisma.branch.create({ data: { name: `${tag} Quiet Branch`, type: "branch" } });
    const own = await submittedDispatch(branch.id, branch.name, [{ p, qty: 4, price: 1_500 }]);
    await approve(own, branch.id);
    assert.equal(await snap(), before);
    assert.deepEqual(await snapshotIds(), snapshotsBefore, "L: no pre-existing line was given a snapshot by this transfer");
    assert.equal((await prisma.branchGoodsDispatchLine.findFirstOrThrow({ where: { dispatchId: own } })).inventoryUnitCost, 1_000, "the transfer's OWN line got its snapshot (Central's carrying cost)");
  });
});

describe("5. the pure valuation and the wiring (source)", () => {
  test("branchStockValuation: weighted layers, uncosted units reported, outflows leave uncosted units first, minority currency never blended", () => {
    const v = branchStockValuation([{ quantity: 10, unitCost: 2_100, currency: "CDF" }, { quantity: 5, unitCost: 2_300, currency: "CDF" }], 0, 0, "CDF");
    assert.deepEqual([v.costedQuantity, v.uncostedQuantity], [15, 0]); assert.ok(near(v.value, 32_500) && near(v.unitCost, 32_500 / 15), `${v.value} / ${v.unitCost}`);
    const u = branchStockValuation([{ quantity: 10, unitCost: null, currency: null }, { quantity: 5, unitCost: 2_000, currency: "CDF" }], 3, 4, "CDF");
    assert.deepEqual([u.costedQuantity, u.uncostedQuantity, u.unitCost, u.value], [5, 9, 2_000, 10_000], "4 out of 13 uncosted units leave first");
    const w = branchStockValuation([{ quantity: 5, unitCost: 2_000, currency: "CDF" }], 0, 7, "CDF");
    assert.deepEqual([w.costedQuantity, w.uncostedQuantity, w.value], [-2, 0, -4_000], "an over-return is a deficit, shown as one — never clamped or Math.abs()'d");
    const m = branchStockValuation([{ quantity: 10, unitCost: 2_000, currency: "CDF" }, { quantity: 2, unitCost: 1, currency: "USD" }], 0, 0, "CDF");
    assert.deepEqual([m.currency, m.unitCost, m.costedQuantity, m.uncostedQuantity], ["CDF", 2_000, 10, 2], "the minority-currency units are reported, not converted");
    assert.deepEqual(branchStockValuation([], 0, 0, "USD"), { unitCost: 0, currency: "USD", costedQuantity: 0, uncostedQuantity: 0, value: 0 });
  });
  test("approval snapshots inside the locked transaction, after the gate and before the status flip; the reader never reads baseCost for value; the settlement default still does; the migration is additive", () => {
    const actions = code("app/actions.ts"); const approveSrc = fnBody(actions, "approveBranchGoodsDispatch");
    assert.match(approveSrc, /withAdvisoryLocks\(\[\[LOCK\.BRANCH_GOODS_BALANCE, existing\.branchId\], \[LOCK\.WAREHOUSE_STOCK, central\.id\]\]/);
    assert.match(approveSrc, /const stock = await checkCentralStockAvailability\(current\.lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(`Cannot approve this dispatch — \$\{stock\.error\} Verify the product and Central Stock records before trying again\.`\);\s*const carrying = await getCentralCarryingUnitCosts\(current\.lines\.flatMap/, "gate first, then the carrying cost");
    assert.match(approveSrc, /await tx\.branchGoodsDispatchLine\.update\(\{ where: \{ id: l\.id \}, data: \{ inventoryUnitCost: c\.unitCost, inventoryCostCurrency: c\.currency \} \}\);/);
    assert.ok(approveSrc.indexOf("inventoryUnitCost: c.unitCost") < approveSrc.indexOf('data: { status: "approved"'), "snapshot before the compare-and-swap");
    assert.doesNotMatch(approveSrc, /unitPrice|baseCost/, "neither the transfer price nor the base cost is read for the snapshot");
    const lib = code("lib/distribution.ts");
    assert.match(lib, /for \(const r of rows\) if \(wanted\.has\(r\.productId\)\) out\.set\(r\.productId, \{ unitCost: r\.unitCost, currency: r\.costCurrency \}\);/, "the carrying cost is the canonical Central Stock reader's own unitCost — no second formula");
    const reader = lib.slice(lib.indexOf("export async function getBranchStockRowsForBranches("), lib.indexOf("export async function getBranchStockRows("));
    assert.match(reader, /const valuation = branchStockValuation\(v\?\.inflows \?\? \[\], v\?\.uncostedIn \?\? 0, v\?\.out \?\? 0, p\.currency\);/);
    assert.match(reader, /unitCost: valuation\.unitCost, costCurrency: valuation\.currency, stockValue: nativeValue,/);
    assert.doesNotMatch(reader, /calculateLineTotal\(quantity, p\.baseCost\)/, "quantity × baseCost is gone");
    assert.match(reader, /baseCost: p\.baseCost, baseCostCurrency: p\.currency,/, "…carried under its own name only");
    assert.match(lib, /available: r\.quantity, unitCost: r\.baseCost, currency: r\.baseCostCurrency,/, "getBranchStockOptions (settlement default) unchanged in meaning");
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts", "lib/declarerStockCost.ts", "lib/declarers.ts", "lib/metrics.ts"]) assert.doesNotMatch(code(f), /branchStockValuation|inventoryUnitCost/, `${f}: untouched`);
    const sql = read("database/prisma/migrations/20261007120000_branch_dispatch_inventory_unit_cost/migration.sql");
    assert.match(sql, /ALTER TABLE "BranchGoodsDispatchLine" ADD COLUMN "inventoryUnitCost" DOUBLE PRECISION;/); assert.match(sql, /ADD COLUMN "inventoryCostCurrency" TEXT;/);
    assert.doesNotMatch(sql.split("\n").filter((l) => !l.startsWith("--")).join("\n"), /UPDATE|DELETE|DROP|DEFAULT|NOT NULL/i, "additive, nullable, no backfill");
    assert.match(read("database/prisma/schema.prisma"), /inventoryUnitCost\s+Float\?\s*\n\s*inventoryCostCurrency String\?/);
    const table = code("components/inventory/BranchStockTable.tsx");
    assert.match(table, /Historical branch dispatch cost unavailable for/); assert.match(table, /r\.costedQuantity > 0 \? unitMoney\(r\.unitCost, r\.costCurrency as "CDF" \| "USD"\) : "—"/);
  });
});
