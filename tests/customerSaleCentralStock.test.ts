// 2026-10-07 "Customer Sales deduct Central Stock".
//
// Root cause: a Customer Sale was deliberately outside inventory (CustomerSale's old "v1 scope
// boundary") — no Central Stock reader bucket, no availability gate, no stock lock, so selling goods
// never changed Central Stock. Fix: the sale is now the Central Stock → Customer OUT leg through the
// SAME canonical architecture the other stock-out workflows use — getWarehouseStockMaps'
// customerSaleOut bucket (quantity) and getCentralStockCostEvents' "customer sale (out)" event
// (moving-average valuation), read LIVE from the sale's own catalogue lines while `voidedAt` is null
// and `stockAccounted` is true; checkCentralStockAvailability runs inside createCustomerSale /
// updateCustomerSale under LOCK.WAREHOUSE_STOCK on the Central Branch. A sale has no draft/approval
// state (live on creation, reversed by void), so creation is the authoritative stock event.
// Server actions need a session, so their wiring is proven by source inspection; every data rule is
// proven on the local test database with tagged temporary rows, removed afterwards. Nothing
// historical is touched: a sale saved before `stockAccounted` existed (default false) never deducts.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockMaps, centralStockQuantity, checkCentralStockAvailability, getCentralStockAvailability, getWarehouseStockRowsForWarehouses, getCentralStockCostEvents } from "../lib/distribution";
import { getCustomersWithBalances, foldCustomerBalance } from "../lib/customers";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { withAdvisoryLocks, LOCK, RejectedError } from "../lib/txRetry";
import { centralStockLinesIssue } from "../lib/centralStockLineCheck";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const tag = `[test] cscs ${Date.now()}`;
const DATE = new Date("2026-10-01T00:00:00.000Z");
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

let dbAvailable = false, skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
let customerId = "", supplierId = "";
let baseline = "";
const snapshot = async () => JSON.stringify([
  await prisma.customerSale.findMany({ where: { NOT: { notes: tag } }, orderBy: { id: "asc" }, include: { lines: true } }),
  await prisma.stockMovement.count(), await prisma.transport.count(), await prisma.companyExpense.count(), await prisma.customerPayment.count(),
]);
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const col = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'CustomerSale' AND column_name = 'stockAccounted'`;
  if (!col[0]?.n) { dbAvailable = false; skipReason = "run: npx prisma migrate deploy --schema=database/prisma/schema.prisma (migration 20261007170000_customer_sale_stock_accounted)"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; return; }
  customerId = (await prisma.customer.create({ data: { name: `${tag} customer` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} supplier` } })).id;
  baseline = await snapshot();
});
after(async () => {
  if (dbAvailable) {
    const ids = (await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } })).map((p) => p.id);
    await prisma.customerSale.deleteMany({ where: { notes: tag } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierPurchase.deleteMany({ where: { notes: tag } });
    await prisma.stockReceipt.deleteMany({ where: { productId: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.supplier.deleteMany({ where: { id: supplierId } });
  }
  await prisma.$disconnect();
});

// A catalogue product holding `units` in Central Stock through the canonical direct-receipt bucket.
async function productWith(units: number, name: string) {
  const p = await prisma.product.create({ data: { name: `${tag} ${name}`, baseCost: 1_000, currency: "CDF", unit: "bags", status: "Active" } });
  if (units) await prisma.stockReceipt.create({ data: { branchId: central!.id, productId: p.id, quantity: units, date: new Date("2026-09-20T00:00:00.000Z") } });
  return p;
}
// A costed inflow: a direct supplier purchase at `unitCost` (the canonical Central Stock cost source).
async function bought(p: { id: string; name: string }, quantity: number, unitCost: number, date: string) {
  await prisma.supplierPurchase.create({ data: { supplierId, date: new Date(date), currency: "CDF", totalAmount: quantity * unitCost, notes: tag, lines: { create: [{ productId: p.id, productName: p.name, quantity, unitCost, lineTotal: quantity * unitCost }] } } as never });
}
async function onHand(productId: string) {
  const maps = await getWarehouseStockMaps([central!.id]);
  const p = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { id: true, openingQuantity: true } });
  return centralStockQuantity(maps.get(central!.id) ?? new Map(), p);
}
type Line = { productId: string | null; productName: string; quantity: number; unitPrice: number };
// Exactly what createCustomerSale does: the gate, then the write, inside the SAME transaction under
// CREATE_DEDUP + WAREHOUSE_STOCK (Central Branch, always last), with stockAccounted: true.
function recordSale(lines: Line[], opts: { stockAccounted?: boolean; currency?: string } = {}) {
  const amount = lines.reduce((a, l) => a + l.quantity * l.unitPrice, 0);
  return withAdvisoryLocks([[LOCK.CREATE_DEDUP, customerId], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
    const stock = await checkCentralStockAvailability(lines, { client: tx });
    if (!stock.ok) throw new RejectedError(stock.error);
    return tx.customerSale.create({ data: {
      customerId, date: DATE, currency: opts.currency ?? "CDF", amountCdf: opts.currency === "USD" ? 0 : amount, amountUsd: opts.currency === "USD" ? amount : 0, notes: tag, stockAccounted: opts.stockAccounted ?? true,
      lines: { create: lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.quantity * l.unitPrice })) },
    } });
  });
}
// Exactly what updateCustomerSale does for a stock-accounted sale: release its own lines, gate, rewrite.
function editSale(id: string, lines: Line[]) {
  return withAdvisoryLocks([[LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
    const own = await tx.customerSale.findUniqueOrThrow({ where: { id }, select: { lines: { select: { productId: true, quantity: true } } } });
    const stock = await checkCentralStockAvailability(lines, { client: tx, release: own.lines });
    if (!stock.ok) throw new RejectedError(stock.error);
    await tx.customerSale.update({ where: { id }, data: { amountCdf: lines.reduce((a, l) => a + l.quantity * l.unitPrice, 0), version: { increment: 1 } } });
    await tx.customerSaleLine.deleteMany({ where: { saleId: id } });
    await tx.customerSaleLine.createMany({ data: lines.map((l) => ({ saleId: id, productId: l.productId, productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.quantity * l.unitPrice })) });
  });
}
const L = (p: { id: string; name: string }, quantity: number, unitPrice = 9_000): Line => ({ productId: p.id, productName: p.name, quantity, unitPrice });
async function centralRow(productId: string) { return ((await getWarehouseStockRowsForWarehouses([central!.id])).get(central!.id) ?? []).find((r) => r.productId === productId)!; }

describe("Customer Sale → Central Stock (real database)", () => {
  test("1. Central Stock 100, sale of 10 → 90; the sale itself is recorded with 10", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t1");
    const sale = await recordSale([L(p, 10)]);
    assert.equal(await onHand(p.id), 90);
    assert.equal((await prisma.customerSaleLine.findFirst({ where: { saleId: sale.id } }))!.quantity, 10);
    assert.equal((await getCentralStockAvailability())[p.id], 90, "the form's availability figure is the same canonical number");
  });
  test("2. a sale beyond what Central Stock holds is refused with the exact figures; nothing is written and stock is unchanged", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t2");
    await assert.rejects(recordSale([L(p, 101)]), (e: Error) => e instanceof RejectedError && e.message === `Insufficient central stock. Available: 100 bags. Requested: 101 bags. (${p.name})`);
    assert.equal(await prisma.customerSale.count({ where: { notes: tag, lines: { some: { productId: p.id } } } }), 0);
    assert.equal(await onHand(p.id), 100);
    const zero = await productWith(0, "t2-zero");
    await assert.rejects(recordSale([L(zero, 1)]), /Insufficient central stock\. This product is not currently available in central stock\./);
    await assert.rejects(recordSale([{ productId: null, productName: "Not a catalogue product", quantity: 1, unitPrice: 1 }]), /not currently available in central stock/, "a free-text line has no Central Stock to sell from");
  });
  test("3. selling exactly what is available takes Central Stock to exactly zero; the next unit is refused", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(25, "t3");
    await recordSale([L(p, 25)]);
    assert.equal(await onHand(p.id), 0);
    await assert.rejects(recordSale([L(p, 1)]), /not currently available in central stock/);
  });
  test("4. CONCURRENCY: Central Stock 10, two simultaneous sales of 7 and 6 — exactly one is recorded, stock is never negative", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(10, "t4");
    const results = await Promise.allSettled([recordSale([L(p, 7)]), recordSale([L(p, 6)])]);
    const ok = results.filter((r) => r.status === "fulfilled").length, refused = results.filter((r) => r.status === "rejected");
    assert.equal(ok, 1, `exactly one passes (${JSON.stringify(results.map((r) => r.status))})`);
    assert.match(String((refused[0] as PromiseRejectedResult).reason?.message), /^Insufficient central stock\. Available: (3|4) bags\. Requested: (6|7) bags\./);
    const left = await onHand(p.id);
    assert.ok(left === 3 || left === 4, `3 (if the 7 won) or 4 (if the 6 won), never negative — got ${left}`);
  });
  test("5. no draft state exists for a sale: nothing deducts until the sale row exists, and a sale not yet stock-accounted (historical) deducts nothing", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t5");
    // The form's own pre-submit state writes nothing (proven in the source block below); here: the
    // mirror says 100 is available and stock is untouched by checking.
    assert.equal(centralStockLinesIssue([{ productId: p.id, productName: p.name, quantity: 40 }], await getCentralStockAvailability()), null);
    assert.equal(await onHand(p.id), 100);
    await recordSale([L(p, 40)], { stockAccounted: false }); // a row shaped like a pre-fix sale
    assert.equal(await onHand(p.id), 100, "a legacy (stockAccounted = false) sale never deducts");
  });
  test("6/7. one sale deducts exactly once however many times it is read, and a repeated identical submission is one sale — never a second deduction", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t6");
    await recordSale([L(p, 10)]);
    for (let i = 0; i < 3; i++) assert.equal(await onHand(p.id), 90, `read ${i + 1}: still 90`);
    assert.equal(await prisma.stockMovement.count({ where: { productId: p.id } }), 0, "nothing is written to stock — the deduction is the sale's own lines, read live");
    // createCustomerSale's duplicate-submission guard (same customer, date and amounts within the window) refuses the second write of a double-click.
    const actions = code("app/actions.ts"); const create = fnBody(actions, "createCustomerSale");
    assert.match(create, /const dup = await tx\.customerSale\.findFirst\(\{\s*where: \{ customerId: input\.customerId, date: parseBusinessDate\(input\.date\), amountCdf, amountUsd, createdAt: \{ gte: recentSubmitWindow\(\) \} \},\s*\}\);\s*if \(dup\) throw new RejectedError\(DUPLICATE_SUBMIT_ERROR\);/);
  });
  test("8. editing a sale before anything else happens: only the final saved quantity counts (10 → 15 leaves 85, 15 → 5 leaves 95); an edit beyond stock + its own units is refused", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t8");
    const sale = await recordSale([L(p, 10)]);
    await editSale(sale.id, [L(p, 15)]); assert.equal(await onHand(p.id), 85);
    await editSale(sale.id, [L(p, 5)]); assert.equal(await onHand(p.id), 95);
    await assert.rejects(editSale(sale.id, [L(p, 101)]), /Insufficient central stock\. Available: 100 bags\. Requested: 101 bags\./, "its own 5 are released before the check (95 + 5 = 100), nothing else");
    assert.equal(await onHand(p.id), 95);
  });
  test("9. voiding a sale releases its units by the same switch that reverses its receivable effect — no second movement; deleting the voided row changes nothing further", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t9");
    const sale = await recordSale([L(p, 30)]);
    assert.equal(await onHand(p.id), 70);
    await prisma.customerSale.update({ where: { id: sale.id }, data: { voidedAt: new Date(), voidReason: "test" } }); // what voidCustomerSale writes
    assert.equal(await onHand(p.id), 100);
    assert.equal(await prisma.stockMovement.count({ where: { productId: p.id } }), 0, "no compensating movement was created");
    await prisma.customerSale.delete({ where: { id: sale.id } }); // deleteCustomerSale, allowed only once voided
    assert.equal(await onHand(p.id), 100);
  });
  test("10. several products on one sale: each is deducted by its own quantity (100/50/20 − 10/5/20 → 90/45/0)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const a = await productWith(100, "t10-a"), b = await productWith(50, "t10-b"), c = await productWith(20, "t10-c");
    await recordSale([L(a, 10), L(b, 5), L(c, 20)]);
    assert.deepEqual([await onHand(a.id), await onHand(b.id), await onHand(c.id)], [90, 45, 0]);
    await assert.rejects(recordSale([L(a, 1), L(b, 46)]), /Available: 45 bags\. Requested: 46 bags/, "one short line refuses the whole sale");
    assert.deepEqual([await onHand(a.id), await onHand(b.id)], [90, 45]);
  });
  test("11. the customer's balance is the sale's selling amount and is independent of stock: it is identical whether or not the sale is stock-accounted, and the fold reads no stock figure", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(100, "t11");
    const before = (await getCustomersWithBalances()).find((c) => c.id === customerId)!;
    const sale = await recordSale([L(p, 10, 9_000)]); // 90,000 FC receivable
    const after = (await getCustomersWithBalances()).find((c) => c.id === customerId)!;
    assert.equal(after.balanceCdf - before.balanceCdf, 90_000); assert.equal(after.balanceUsd - before.balanceUsd, 0);
    await prisma.customerSale.update({ where: { id: sale.id }, data: { stockAccounted: false } });
    const flipped = (await getCustomersWithBalances()).find((c) => c.id === customerId)!;
    assert.deepEqual([flipped.balanceCdf, flipped.balanceUsd], [after.balanceCdf, after.balanceUsd], "stock accounting changes nothing in the receivable");
    assert.equal(await onHand(p.id), 100, "...while the stock side follows the flag");
    await prisma.customerSale.update({ where: { id: sale.id }, data: { stockAccounted: true } });
    assert.equal(foldCustomerBalance([{ amountCdf: 90_000, amountUsd: 0, exchangeRate: null, date: DATE }], [], null).balanceCdf, 90_000);
    assert.doesNotMatch(code("lib/customers.ts"), /getWarehouseStockMaps|centralStockQuantity|checkCentralStockAvailability|stockAccounted/, "the balance reader knows nothing about stock");
  });
  test("12. Central Stock VALUE: goods sold leave at the running moving-average carrying cost (100 @ 2,000 + 100 @ 3,000 → 2,500; sell 50 at 9,000 → 150 left worth 375,000) — the selling price never enters", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(0, "t12");
    await bought(p, 100, 2_000, "2026-09-10T00:00:00.000Z"); await bought(p, 100, 3_000, "2026-09-15T00:00:00.000Z");
    const beforeRow = await centralRow(p.id); assert.deepEqual([beforeRow.available, beforeRow.unitCost, beforeRow.stockValue], [200, 2_500, 500_000]);
    await recordSale([L(p, 50, 9_000)]);
    const r = await centralRow(p.id);
    assert.deepEqual([r.available, r.unitCost, r.stockValue, r.costCurrency], [150, 2_500, 375_000, "CDF"]);
    const rate = (await getCurrentExchangeRate())?.rate ?? null;
    const events = (await getCentralStockCostEvents(central!.id, await prisma.product.findMany({ where: { id: p.id }, select: { id: true, name: true, baseCost: true, currency: true, openingQuantity: true } }), rate)).filter((e) => e.productId === p.id);
    const out = events.find((e) => e.source === "customer sale (out)")!;
    assert.deepEqual([out.quantity, out.cost], [-50, undefined], "an outflow event carries no cost of its own — valuation stays the moving average");
    assert.ok(!JSON.stringify(events).includes("9000"), "9,000 (the selling price) appears nowhere in the valuation trace");
  });
  test("13. historical data: every pre-existing sale is untouched and (stockAccounted = false by migration default) deducts nothing; no stock, transport, expense or payment row was created", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    assert.equal(await snapshot(), baseline);
    // "Historical" = recorded before the migration was applied to THIS database: none of those may
    // be stock-accounted (the column's default is the only thing that ever set them). Sales recorded
    // after it through createCustomerSale are legitimately true and are not historical.
    const applied = await prisma.$queryRaw<{ finished_at: Date | null }[]>`SELECT finished_at FROM _prisma_migrations WHERE migration_name = '20261007170000_customer_sale_stock_accounted'`;
    const appliedAt = applied[0]?.finished_at ?? null;
    assert.ok(appliedAt, "the migration is recorded as applied");
    const backfilled = await prisma.customerSale.count({ where: { NOT: { notes: tag }, stockAccounted: true, createdAt: { lt: appliedAt! } } });
    assert.equal(backfilled, 0, "no sale recorded before the migration was flagged as stock-accounted — nothing was backfilled");
    const historic = await prisma.customerSale.findMany({ where: { NOT: { notes: tag }, voidedAt: null, stockAccounted: false }, select: { id: true, lines: { where: { productId: { not: null } }, select: { productId: true, quantity: true } } } });
    const withGoods = historic.filter((s) => s.lines.length > 0);
    t.diagnostic(`${historic.length} live financial-only (historical) sales, ${withGoods.length} with catalogue product lines that have NO stock deduction (reported, not backfilled)`);
  });
});

describe("wiring (source) — the canonical architecture, reused, nothing parallel", () => {
  const actions = code("app/actions.ts"); const dist = code("lib/distribution.ts");
  test("quantity: getWarehouseStockMaps subtracts live, stock-accounted, non-voided sale lines from the Central Branch only — the same shape as supplierSettlementOut", () => {
    assert.match(dist, /client\.customerSaleLine\.groupBy\(\{\s*by: \["productId"\],\s*where: \{ productId: \{ not: null \}, sale: \{ voidedAt: null, stockAccounted: true \} \},\s*_sum: \{ quantity: true \},\s*\}\)/);
    assert.match(dist, /for \(const r of customerSaleOut\) add\(centralBranch\.id, r\.productId, r\._sum\.quantity \? -r\._sum\.quantity : 0\);/);
    assert.match(dist, /if \(centralBranch && warehouseBranchIds\.includes\(centralBranch\.id\)\) \{[\s\S]*for \(const r of customerSaleOut\)/, "inside the Central-Branch-only block");
  });
  test("valuation: getCentralStockCostEvents walks the same lines as a costless outflow through the one moving average — no customer-specific calculator, no base cost, no selling price", () => {
    assert.match(dist, /prisma\.customerSaleLine\.findMany\(\{\s*where: \{ productId: \{ not: null \}, sale: \{ voidedAt: null, stockAccounted: true \} \},\s*select: \{ productId: true, quantity: true, sale: \{ select: \{ date: true, createdAt: true \} \} \},\s*\}\)/);
    assert.match(dist, /for \(const l of customerSaleLines\) push\(l\.productId, -l\.quantity, l\.sale\.date, l\.sale\.createdAt, "customer sale \(out\)"\);/);
    for (const m of dist.match(/customerSaleLine\.(groupBy|findMany)\(\{[\s\S]*?\}\)/g) ?? []) assert.doesNotMatch(m, /unitPrice|lineTotal|amountCdf|amountUsd/, "selling-price fields are never read for stock");
    // 2026-11-17: + the read-only product history ledger (getProductTransactionHistoryPage), which reads only id/quantity/sale date, never a price field.
    assert.equal((dist.match(/customerSaleLine\./g) ?? []).length, 3, "the two canonical readers (quantity + valuation) and the read-only history ledger read sale lines");
    assert.equal(fs.existsSync(path.join(__dirname, "../lib/customerStock.ts")), false, "no second stock module");
  });
  test("createCustomerSale: the ONE gate inside the write transaction under CREATE_DEDUP + WAREHOUSE_STOCK (Central Branch last), stockAccounted: true, domain errors surfaced", () => {
    const b = fnBody(actions, "createCustomerSale");
    assert.match(b, /withAdvisoryLocks\(\[\[LOCK\.CREATE_DEDUP, input\.customerId\], \[LOCK\.WAREHOUSE_STOCK, central\.id\]\], async \(tx\) => \{\s*const stock = await checkCentralStockAvailability\(lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(stock\.error\);/);
    assert.match(b, /createdById: user\.id, stockAccounted: true,/);
    assert.match(b, /if \(err instanceof RejectedError[^)]*\) return \{ ok: false, error: err\.message \};/);
    assert.doesNotMatch(b, /stockMovement|Math\.abs/, "no movement row is written; nothing clamped");
  });
  test("updateCustomerSale: a stock-accounted sale is re-gated with its OWN lines released, under WAREHOUSE_STOCK; a historical sale stays a financial record (no lock, no gate, never retro-deducted)", () => {
    const b = fnBody(actions, "updateCustomerSale");
    assert.match(b, /select: \{ voidedAt: true, stockAccounted: true, branchId: true, lines: \{ select: \{ productId: true, quantity: true \} \} \}/);
    assert.match(b, /if \(voidCheck\.stockAccounted\) \{\s*const stock = await checkCentralStockAvailability\(lines, \{ client: tx, release: voidCheck\.lines \}\);\s*if \(!stock\.ok\) throw new RejectedError\(stock\.error\);\s*\}/);
    assert.match(b, /sale = central \? await withAdvisoryLock\(LOCK\.WAREHOUSE_STOCK, central\.id, runUpdate\) : await prisma\.\$transaction\(runUpdate\);/);
    const written = b.slice(b.indexOf("updateMany({"), b.indexOf("if (claim.count === 0)"));
    assert.doesNotMatch(written, /stockAccounted/, "an edit never flips a historical sale into stock accounting (the flag is not in the written data)");
    assert.match(b, /where: \{ id: input\.id, version: input\.version, voidedAt: null \}/, "optimistic version check unchanged");
  });
  test("void / delete write nothing to stock; the approval/void lifecycle of every other workflow is untouched", () => {
    for (const fn of ["voidCustomerSale", "deleteCustomerSale"]) assert.doesNotMatch(fnBody(actions, fn), /stockMovement|checkCentralStockAvailability|stockAccounted/, fn);
    for (const fn of ["approveBranchGoodsDispatch", "approveSupplierGoodsSettlement", "approveDeclarerDispatch", "createBranchGoodsDispatch", "createSupplierGoodsSettlement"]) assert.doesNotMatch(fnBody(actions, fn), /customerSale/, fn);
    assert.doesNotMatch(code("lib/customers.ts") + code("lib/metrics.ts") + code("lib/expenses.ts"), /customerSaleOut|stockAccounted|checkCentralStockAvailability/, "no balance reader was touched");
  });
  test("the form: fetches the canonical availability, shows 'Available: N' / the exact shortfall under each product through the shared mirror, blocks validation and disables submit; editing a stock-accounted sale adds back only its own lines", () => {
    const form = code("components/customers/RecordSaleForm.tsx"), lines = code("components/customers/SaleProductLines.tsx");
    assert.match(form, /getCentralStockAvailabilityAction\(\)\.then\(/);
    assert.match(form, /const stockGated = !editing \|\| sale\.stockAccounted === true;/);
    assert.match(form, /if \(editing\) for \(const l of sale\.lines\) if \(l\.productId && l\.quantity > 0\) own\[l\.productId\] = \(own\[l\.productId\] \?\? 0\) \+ l\.quantity;/);
    assert.match(form, /const stockIssue = stockGated \? centralStockLinesIssue\(stockLines, central\) : null;/);
    assert.match(form, /return stockIssue;\s*\}/, "validateLines ends on the stock verdict");
    assert.match(form, /disabled=\{saving \|\| \(cdfVal <= 0 && usdVal <= 0\) \|\| !!stockIssue\}/);
    assert.match(form, /centralStock=\{stockGated \? central : undefined\}/);
    assert.match(lines, /import \{ centralStockLineIssue, availableText \} from "@\/lib\/centralStockLineCheck";/);
    assert.match(lines, /<div className="central-stock-hint is-short" role="alert">\{issue\}<\/div>/);
    assert.match(lines, /<div className="central-stock-hint">\{availableText\(centralStock\?\.\[l\.productId\], unit\)\}<\/div>/);
    assert.doesNotMatch(form + lines, /createCustomerSale\([^)]*\)[\s\S]*useEffect/, "nothing is saved before the user submits");
    const action = fnBody(actions, "getCentralStockAvailabilityAction");
    assert.match(action, /hasPermission\(user\.id, "customers", "create"\)/, "a sales user may read the courtesy figure");
  });
  test("schema + migration: additive column with a false default — historical sales are never backfilled", () => {
    assert.match(read("database/prisma/schema.prisma"), /stockAccounted Boolean @default\(false\)\n\n  lines    CustomerSaleLine\[\]/);
    assert.equal(read("database/prisma/migrations/20261007170000_customer_sale_stock_accounted/migration.sql").trim().split("\n").filter((l) => !l.startsWith("--")).join("\n"), 'ALTER TABLE "CustomerSale" ADD COLUMN "stockAccounted" BOOLEAN NOT NULL DEFAULT false;');
  });
});
