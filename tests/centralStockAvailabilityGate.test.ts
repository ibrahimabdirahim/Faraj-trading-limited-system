// 2026-10-07 "Central Stock availability restrictions for Goods Dispatch and Goods Settlement".
//
// Rules proven here:
//   • A Branch Goods Dispatch (Central → branch) or Supplier Goods Settlement (Central → supplier)
//     is refused when a product is not in Central Stock (≤ 0 on hand, or not a catalogue product)
//     or when the requested quantity exceeds what Central Stock holds — with the exact figures.
//     Only 0 < requested ≤ available passes. Central Stock can never go negative through either.
//   • ONE gate, checkCentralStockAvailability (lib/distribution.ts), over the ONE canonical Central
//     Stock figure (getWarehouseStockMaps + Product.openingQuantity = centralStockQuantity) — the
//     same number the Central Stock screen shows. No second formula, no stored quantity.
//   • The gate runs inside the SAME advisory-locked transaction that writes (create / edit) or
//     flips the status (approve — where stock is actually consumed), under LOCK.WAREHOUSE_STOCK on
//     the Central Branch, so two concurrent requests for the same units cannot both pass.
//   • The forms mirror the rule (lib/centralStockLineCheck.ts) for "Available: N" and an exact
//     shortfall message, and disable submit — a courtesy; the server is the protection.
// Server actions need a session, so their wiring is proven by source inspection; the data rules are
// proven against the local test database (skipped anywhere else). Temporary rows are tagged and
// removed afterwards; nothing historical is touched.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getCentralBranch, getWarehouseStockMaps, centralStockQuantity, checkCentralStockAvailability, getCentralStockAvailability, CENTRAL_STOCK_UNAVAILABLE } from "../lib/distribution";
import { centralStockLineIssue, centralStockLinesIssue, availableText, CENTRAL_STOCK_NOT_AVAILABLE_TEXT } from "../lib/centralStockLineCheck";
import { withAdvisoryLocks, LOCK, RejectedError } from "../lib/txRetry";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const strip = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
const code = (p: string) => strip(read(p));
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };
const tag = `[test] csg ${Date.now()}`;
const DATE = new Date("2026-10-01T00:00:00.000Z");

let dbAvailable = false;
let skipReason = "database not reachable";
let central: { id: string; name: string } | null = null;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  central = await getCentralBranch();
  if (!central) { dbAvailable = false; skipReason = "no Central Branch in the local database"; }
});
after(async () => {
  if (dbAvailable) {
    const products = await prisma.product.findMany({ where: { name: { startsWith: tag } }, select: { id: true } });
    const ids = products.map((p) => p.id);
    await prisma.stockMovement.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsDispatchLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { notes: tag } });
    await prisma.supplierGoodsSettlementLine.deleteMany({ where: { productId: { in: ids } } });
    await prisma.supplierGoodsSettlement.deleteMany({ where: { notes: tag } });
    await prisma.stockReceipt.deleteMany({ where: { productId: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
    await prisma.branch.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.supplier.deleteMany({ where: { name: { startsWith: tag } } });
  }
  await prisma.$disconnect();
});

// A catalogue product holding exactly `units` in Central Stock — through the canonical "direct
// StockReceipt" bucket getWarehouseStockMaps already counts (the same rows a Daily Report's own
// receipt lines create), never a stored quantity.
async function productWith(units: number, name: string) {
  const p = await prisma.product.create({ data: { name: `${tag} ${name}`, baseCost: 1000, currency: "CDF", unit: "bags", status: "Active" } });
  if (units !== 0) await prisma.stockReceipt.create({ data: { branchId: central!.id, productId: p.id, quantity: units, date: DATE } });
  return p;
}
async function onHand(productId: string) {
  const maps = await getWarehouseStockMaps([central!.id]);
  const p = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { id: true, openingQuantity: true } });
  return centralStockQuantity(maps.get(central!.id) ?? new Map(), p);
}

// The seven cases the owner listed, run through the ONE gate with the line shape each workflow
// hands it (a dispatch line / a settlement line — same productId + quantity).
async function sevenCases(shape: (productId: string | null, quantity: number, name: string) => { productId?: string | null; productName?: string; quantity: number }) {
  const hundred = await productWith(100, `hundred ${shape.name}`), zero = await productWith(0, `zero ${shape.name}`);
  const r = (productId: string | null, quantity: number, name = "x") => checkCentralStockAvailability([shape(productId, quantity, name)]);
  assert.deepEqual((await r(hundred.id, 50)).ok, true, "A. 100 units, request 50 → succeeds");
  assert.deepEqual((await r(hundred.id, 100)).ok, true, "B. 100 units, request 100 → succeeds (exactly all of it)");
  const c = await r(hundred.id, 101);
  assert.ok(!c.ok && c.error === `Insufficient central stock. Available: 100 bags. Requested: 101 bags. (${hundred.name})`, `C. 101 of 100 → rejected with the exact figures: ${JSON.stringify(c)}`);
  const d = await r(zero.id, 1);
  assert.ok(!d.ok && d.error === `${CENTRAL_STOCK_UNAVAILABLE} (${zero.name})`, `D. 0 units, request 1 → rejected: ${JSON.stringify(d)}`);
  const e = await r(null, 1, "Not a product");
  assert.ok(!e.ok && e.error === `${CENTRAL_STOCK_UNAVAILABLE} (Not a product)`, `E. not a Central Stock product → rejected: ${JSON.stringify(e)}`);
  const e2 = await r("no-such-product-id", 1);
  assert.ok(!e2.ok && e2.error.startsWith(CENTRAL_STOCK_UNAVAILABLE), `E. unknown product id → rejected: ${JSON.stringify(e2)}`);
  const f = await r(hundred.id, 0);
  assert.ok(!f.ok && /greater than zero/.test(f.error), `F. quantity 0 → rejected: ${JSON.stringify(f)}`);
  const g = await r(hundred.id, -5);
  assert.ok(!g.ok && /greater than zero/.test(g.error), `G. negative quantity → rejected: ${JSON.stringify(g)}`);
  // Two lines of the same product are ONE request against ONE available figure.
  const split = await checkCentralStockAvailability([shape(hundred.id, 60, "a"), shape(hundred.id, 50, "b")]);
  assert.ok(!split.ok && split.error.includes("Requested: 110"), "60 + 50 of 100 → rejected as 110");
  assert.equal((await checkCentralStockAvailability([shape(hundred.id, 60, "a"), shape(hundred.id, 40, "b")])).ok, true, "60 + 40 of 100 → fits");
  assert.equal(await onHand(hundred.id), 100, "checking never moves stock");
}

describe("1. the gate — Goods Dispatch line shape (real database)", () => {
  test("A–G: 50 and 100 of 100 pass; 101 of 100, 1 of 0, a non-product, 0 and a negative quantity are refused", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await sevenCases(function dispatch(productId, quantity, name) { return { productId, productName: name, quantity }; });
  });
});

describe("2. the gate — Goods Settlement line shape (real database)", () => {
  test("A–G: the same seven verdicts for a supplier settlement's lines", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await sevenCases(function settlement(productId, quantity, name) { return { productId, productName: name, quantity, value: 500 } as { productId: string | null; productName: string; quantity: number }; });
  });
});

describe("3. approval is where Central Stock is consumed — the gate under the Central Branch's lock keeps it from going negative (real database)", () => {
  test("dispatch 6 of 10 approved → 4 left; a settlement of 5 is then refused; Central Stock never below zero", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(10, "ten");
    const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
    const supplier = await prisma.supplier.create({ data: { name: `${tag} supplier` } });
    // A draft dispatch of 6, exactly as createBranchGoodsDispatch writes it (lines + its stock-out rows, uncounted until approved).
    const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, warehouseId: central!.id, date: DATE, currency: "CDF", totalValue: 6000, notes: tag, status: "submitted", lines: { create: [{ productId: p.id, productName: p.name, quantity: 6, unitPrice: 1000, lineTotal: 6000 }] } } });
    await prisma.stockMovement.create({ data: { dispatchId: d.id, branchId: central!.id, productId: p.id, type: "dispatch", quantity: -6, fromName: central!.name, toName: branch.name, date: DATE } });
    assert.equal(await onHand(p.id), 10, "a submitted dispatch has not consumed anything yet");
    // approveBranchGoodsDispatch's locked block: gate, then compare-and-swap.
    const approveDispatch = (id: string) => withAdvisoryLocks([[LOCK.BRANCH_GOODS_BALANCE, branch.id], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
      const current = await tx.branchGoodsDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const stock = await checkCentralStockAvailability(current.lines, { client: tx });
      if (!stock.ok) throw new RejectedError(stock.error);
      await tx.branchGoodsDispatch.updateMany({ where: { id, status: "submitted" }, data: { status: "approved" } });
    });
    await approveDispatch(d.id);
    assert.equal(await onHand(p.id), 4, "ALLOWED: 10 − 6 = 4 in Central Stock");
    // A settlement of 5 against the remaining 4 — approveSupplierGoodsSettlement's locked block.
    const s = await prisma.supplierGoodsSettlement.create({ data: { supplierId: supplier.id, date: DATE, currency: "CDF", totalValue: 2500, amountCdf: 2500, amountUsd: 0, exchangeRate: 2290, goodsAccounted: true, notes: tag, status: "submitted", lines: { create: [{ productId: p.id, productName: p.name, quantity: 5, unitValue: 500, lineTotal: 2500 }] } } });
    const approveSettlement = (id: string) => withAdvisoryLocks([[LOCK.SUPPLIER_BALANCE, supplier.id], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
      const current = await tx.supplierGoodsSettlement.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const stock = await checkCentralStockAvailability(current.lines, { client: tx });
      if (!stock.ok) throw new RejectedError(stock.error);
      await tx.supplierGoodsSettlement.updateMany({ where: { id, status: "submitted" }, data: { status: "approved" } });
    });
    await assert.rejects(approveSettlement(s.id), (err: unknown) => err instanceof RejectedError && err.message === `Insufficient central stock. Available: 4 bags. Requested: 5 bags. (${p.name})`, "BLOCKED with the exact figures");
    assert.equal((await prisma.supplierGoodsSettlement.findUniqueOrThrow({ where: { id: s.id } })).status, "submitted", "no settlement approved, no stock mutation");
    assert.equal(await onHand(p.id), 4, "Central Stock untouched by the refused settlement");
    // 4 of 4 is allowed (exactly zero after), then nothing more.
    await prisma.supplierGoodsSettlementLine.updateMany({ where: { settlementId: s.id }, data: { quantity: 4, lineTotal: 2000 } });
    await prisma.supplierGoodsSettlement.update({ where: { id: s.id }, data: { totalValue: 2000, amountCdf: 2000 } });
    await approveSettlement(s.id);
    assert.equal(await onHand(p.id), 0, "4 − 4 = 0, never negative");
    assert.ok(!(await checkCentralStockAvailability([{ productId: p.id, productName: p.name, quantity: 1 }])).ok, "and 1 of 0 is refused");
  });
  test("CONCURRENCY: Central Stock 10, two simultaneous approvals of 7 and 6 — exactly one succeeds, the other is refused, final stock is never negative", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(10, "race");
    const branch = await prisma.branch.create({ data: { name: `${tag} race branch`, type: "branch" } });
    const mk = async (qty: number) => {
      const d = await prisma.branchGoodsDispatch.create({ data: { branchId: branch.id, warehouseId: central!.id, date: DATE, currency: "CDF", totalValue: qty * 1000, notes: tag, status: "submitted", lines: { create: [{ productId: p.id, productName: p.name, quantity: qty, unitPrice: 1000, lineTotal: qty * 1000 }] } } });
      await prisma.stockMovement.create({ data: { dispatchId: d.id, branchId: central!.id, productId: p.id, type: "dispatch", quantity: -qty, fromName: central!.name, toName: branch.name, date: DATE } });
      return d.id;
    };
    const [a, b] = [await mk(7), await mk(6)];
    const approve = (id: string) => withAdvisoryLocks([[LOCK.BRANCH_GOODS_BALANCE, branch.id], [LOCK.WAREHOUSE_STOCK, central!.id]], async (tx) => {
      const current = await tx.branchGoodsDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const stock = await checkCentralStockAvailability(current.lines, { client: tx });
      if (!stock.ok) throw new RejectedError(stock.error);
      const claim = await tx.branchGoodsDispatch.updateMany({ where: { id, status: "submitted" }, data: { status: "approved" } });
      if (claim.count === 0) throw new RejectedError("already processed");
    });
    const results = await Promise.allSettled([approve(a), approve(b)]);
    const ok = results.filter((r) => r.status === "fulfilled").length, refused = results.filter((r) => r.status === "rejected");
    assert.equal(ok, 1, `exactly one of the two concurrent approvals passes (${JSON.stringify(results.map((r) => r.status))})`);
    assert.equal(refused.length, 1); assert.match(String((refused[0] as PromiseRejectedResult).reason?.message), /^Insufficient central stock\. Available: (3|4) bags\. Requested: (6|7) bags\./);
    const left = await onHand(p.id);
    assert.ok(left === 3 || left === 4, `remaining stock is 3 (if the 7 won) or 4 (if the 6 won), never negative — got ${left}`);
    assert.equal((await prisma.branchGoodsDispatch.count({ where: { id: { in: [a, b] }, status: "approved" } })), 1);
  });
  test("the form's availability figure is the same canonical number the gate enforces", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const p = await productWith(25, "form");
    assert.equal((await getCentralStockAvailability())[p.id], 25);
    assert.equal(await onHand(p.id), 25);
  });
});

describe("4. the forms' mirror of the rule (pure)", () => {
  const avail = { gari: 25, empty: 0 };
  test("Available: 25 · 30 of 25 → the exact shortfall · a product not in Central Stock · a free-text line · blank rows are never an error", () => {
    assert.equal(availableText(25, "bags"), "Available: 25 bags"); assert.equal(availableText(undefined), "Available: …");
    const ok = [{ productId: "gari", productName: "Gari", quantity: 10 }];
    assert.equal(centralStockLineIssue(ok[0], ok, avail, "bags"), null);
    const over = [{ productId: "gari", productName: "Gari", quantity: 30 }];
    assert.equal(centralStockLineIssue(over[0], over, avail, "bags"), "Insufficient central stock. Available: 25 bags. Requested: 30 bags.");
    const two = [{ productId: "gari", productName: "Gari", quantity: 20 }, { productId: "gari", productName: "Gari", quantity: 10 }];
    assert.equal(centralStockLinesIssue(two, avail), "Insufficient central stock. Available: 25. Requested: 30.", "same product on two lines is one request");
    assert.equal(centralStockLineIssue({ productId: "empty", productName: "Empty", quantity: 1 }, [], avail), CENTRAL_STOCK_NOT_AVAILABLE_TEXT);
    assert.equal(centralStockLineIssue({ productId: "unknown", productName: "New", quantity: 1 }, [], avail), CENTRAL_STOCK_NOT_AVAILABLE_TEXT, "a product with no Central Stock record");
    assert.equal(centralStockLineIssue({ productId: null, productName: "Typed name", quantity: 1 }, [], avail), CENTRAL_STOCK_NOT_AVAILABLE_TEXT, "free text is not a Central Stock product");
    assert.equal(centralStockLineIssue({ productId: null, productName: "", quantity: 0 }, [], avail), null, "a blank trailing row");
    assert.equal(centralStockLineIssue(over[0], over, null), null, "no verdict while the figures are still loading — the server decides");
  });
});

describe("5. wiring (source) — every write of both workflows runs the gate inside its stock-locked transaction; the forms show and enforce it; nothing else changed", () => {
  const actions = code("app/actions.ts");
  test("Goods Dispatch: create (CREATE_DEDUP + WAREHOUSE_STOCK), update (WAREHOUSE_STOCK) and approve (BRANCH_GOODS_BALANCE + WAREHOUSE_STOCK) each call checkCentralStockAvailability with the transaction client before writing", () => {
    const create = fnBody(actions, "createBranchGoodsDispatch"), update = fnBody(actions, "updateBranchGoodsDispatch"), approve = fnBody(actions, "approveBranchGoodsDispatch");
    assert.match(create, /withAdvisoryLocks\(\[\[LOCK\.CREATE_DEDUP, input\.branchId\], \[LOCK\.WAREHOUSE_STOCK, v\.warehouse\.id\]\], async \(tx\) => \{\s*if \(!isBranchManagerRole\(user\.roleRef\?\.key\)\) \{\s*const stock = await checkCentralStockAvailability\(v\.lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(stock\.error\);\s*\}/); // 2026-10-23: a Branch Manager is not gated at creation/update — approval is the decisive gate
    assert.match(update, /withAdvisoryLock\(LOCK\.WAREHOUSE_STOCK, v\.warehouse\.id, async \(tx\) => \{\s*if \(!isBranchManagerRole\(user\.roleRef\?\.key\)\) \{\s*const stock = await checkCentralStockAvailability\(v\.lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(stock\.error\);\s*\}/);
    assert.match(approve, /withAdvisoryLocks\(\[\[LOCK\.BRANCH_GOODS_BALANCE, existing\.branchId\], \[LOCK\.WAREHOUSE_STOCK, central\.id\]\], async \(tx\) => \{/);
    // 2026-10-07: between the gate and the balance read, the Central carrying cost is snapshotted onto the lines (Branch Stock valuation) — same transaction, same lock.
    assert.match(approve, /const stock = await checkCentralStockAvailability\(current\.lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(`Cannot approve this dispatch — \$\{stock\.error\} Verify the product and Central Stock records before trying again\.`\);[\s\S]*?const carrying = await getCentralCarryingUnitCosts\([\s\S]*?balanceBefore = await getBranchGoodsBalanceOnly/, "the gate runs before the snapshot and the compare-and-swap, in the same transaction");
    assert.ok(approve.indexOf("checkCentralStockAvailability") < approve.indexOf("tx.branchGoodsDispatch.updateMany("), "approve: refused before the status flips");
    assert.ok(create.indexOf("checkCentralStockAvailability") < create.indexOf("tx.branchGoodsDispatch.create("), "create: refused before any row is written");
    assert.ok(update.indexOf("checkCentralStockAvailability") < update.indexOf("tx.branchGoodsDispatch.updateMany("), "update: refused before any row is written");
  });
  test("Goods Settlement: create (CREATE_DEDUP + WAREHOUSE_STOCK), update (WAREHOUSE_STOCK) and approve (SUPPLIER_BALANCE + WAREHOUSE_STOCK) run the same gate — only when the settlement carries goods", () => {
    const create = fnBody(actions, "createSupplierGoodsSettlement"), update = fnBody(actions, "updateSupplierGoodsSettlement"), approve = fnBody(actions, "approveSupplierGoodsSettlement");
    for (const [name, body] of [["create", create], ["update", update]] as const) {
      assert.match(body, /LOCK\.WAREHOUSE_STOCK, central\.id/, `${name}: the Central Branch's stock lock`);
      assert.match(body, /if \(v\.accounted\) \{\s*const stock = await checkCentralStockAvailability\(v\.lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(stock\.error\);/, `${name}: the gate, inside the transaction`);
    }
    assert.match(create, /withAdvisoryLocks\(locks, async \(tx\) => \{\s*if \(v\.accounted\) \{\s*const stock = await checkCentralStockAvailability/);
    assert.ok(create.indexOf("checkCentralStockAvailability") < create.indexOf("tx.supplierGoodsSettlement.create("), "create: refused before any row is written");
    assert.match(update, /central \? await withAdvisoryLock\(LOCK\.WAREHOUSE_STOCK, central\.id, runUpdate\) : await prisma\.\$transaction\(runUpdate\)/);
    assert.match(approve, /const locks: \[number, string\]\[\] = \[\[LOCK\.SUPPLIER_BALANCE, existing\.supplierId\], \.\.\.\(central \? \[\[LOCK\.WAREHOUSE_STOCK, central\.id\] as \[number, string\]\] : \[\]\)\];/);
    assert.match(approve, /const stock = await checkCentralStockAvailability\(current\.lines, \{ client: tx \}\);\s*if \(!stock\.ok\) throw new RejectedError\(stock\.error\);\s*stockBefore = await centralOnHandByProductName/);
  });
  test("the gate reads the canonical figure and nothing else; RejectedError messages reach the user as the action's error, never a raw database error", () => {
    const lib = code("lib/distribution.ts"); const gate = lib.slice(lib.indexOf("export async function checkCentralStockAvailability("), lib.indexOf("export async function getCentralStockAvailability("));
    assert.match(gate, /getWarehouseStockMaps\(\[central\.id\], client\)/); // `release` (2026-10-07, Customer Sales): only the record's OWN already-deducted lines are ever added back, for an edit.
    assert.match(gate, /const onHand = centralStockQuantity\(map, product\) \+ \(releaseByProduct\.get\(productId\) \?\? 0\);/);
    assert.match(gate, /for \(const l of opts\.release \?\? \[\]\) if \(l\.productId && l\.quantity > 0\) releaseByProduct\.set/);
    assert.doesNotMatch(gate, /Math\.abs|Math\.max\(0/, "nothing clamped or hidden");
    assert.match(gate, /if \(onHand <= 1e-9\) return \{ ok: false, error: `\$\{CENTRAL_STOCK_UNAVAILABLE\} \(\$\{product\.name\}\)` \};/);
    assert.match(gate, /Insufficient central stock\. Available: \$\{qty\(onHand\)\}/);
    for (const fn of ["approveBranchGoodsDispatch", "approveSupplierGoodsSettlement", "createBranchGoodsDispatch", "createSupplierGoodsSettlement"]) assert.match(fnBody(actions, fn), /if \(err instanceof RejectedError[^)]*\) return \{ ok: false, error: err\.message \};/, `${fn}: domain error surfaced as the action's error`);
    const shared = code("lib/expenses.ts") + code("lib/metrics.ts") + code("lib/customers.ts");
    assert.doesNotMatch(shared, /checkCentralStockAvailability|getCentralStockAvailability/, "no balance reader was touched");
  });
  test("both forms fetch the canonical availability, show 'Available: N' or the exact shortfall under the product, block in validation and disable submit", () => {
    for (const f of ["components/branches/accounts/RecordBranchDispatchForm.tsx", "components/suppliers/RecordGoodsSettlementForm.tsx"]) {
      const src = code(f);
      assert.match(src, /getCentralStockAvailabilityAction\(\)\.then\(\(m\) => \{ if \(!cancelled\) setCentral\(m\); \}\)/, `${f}: fetches the canonical figure`);
      const isDispatch = f.includes("RecordBranchDispatchForm"); // 2026-10-23: the Branch Manager (lockPrices) dispatch form shows the figure but does not block on it — approval does
      assert.match(src, isDispatch ? /return blockOnCentralStock \? centralStockLinesIssue\(stockLines, central\) : null;\s*\}/ : /return centralStockLinesIssue\(stockLines, central\);\s*\}/, `${f}: the rule inside validateLines`);
      assert.match(src, isDispatch ? /const issue = centralStockLineIssue\(stockLines\[i\], stockLines, central, unit\);\s*if \(issue && blockOnCentralStock\) return <div className="central-stock-hint is-short" role="alert">\{issue\}<\/div>;[\s\S]*?if \(l\.productId\) return <div className="central-stock-hint">\{availableText\(central\?\.\[l\.productId\], unit\)\}<\/div>;/ : /const issue = centralStockLineIssue\(stockLines\[i\], stockLines, central, unit\);\s*if \(issue\) return <div className="central-stock-hint is-short" role="alert">\{issue\}<\/div>;\s*if \(l\.productId\) return <div className="central-stock-hint">\{availableText\(central\?\.\[l\.productId\], unit\)\}<\/div>;/, `${f}: per-line hint`);
      assert.match(src, /disabled=\{saving \|\| !!stockIssue\} onClick=\{save\}/, `${f}: submit disabled on a shortfall`);
    }
    assert.match(code("app/globals.css"), /\.central-stock-hint\.is-short\{color:var\(--crit\);font-weight:600\}/);
  });
});
