// Regression tests for the 2026-09-19 "Declarer Dispatch — price missing" ticket.
//
// Audit finding: DeclarerDispatchLine.unitCost/currency ARE stored (a landed-cost snapshot taken
// at dispatch time, never recalculated — see that column's own schema comment) and were ALREADY
// shown correctly in every Declarer Dispatch-specific UI surface (DeclarerDispatchTable,
// DeclarerDispatchDetailModal, DeclarerDispatchForm, the print page, DeclarerStockDetailModal's
// dispatch-history table). The genuine gap was `buildDeclarerStatement` (lib/statementReport.ts)
// — its own `DECLARER_INCLUDE` never fetched `dispatches` at all, so a Declarer's Statement/
// Settlement report showed Declaration-fee purchases and Payments but NEVER a Dispatch line,
// hence no price for it there. Fixed by including approved dispatches and folding each line into
// a zero-delta, zero-balance-impact informational statement row (real quantity/unit price/
// currency; a Dispatch moves goods already paid for out of Declarer Stock into Central Stock —
// it creates no new charge and settles nothing, so it must never move the running balance).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getDeclarerStatement } from "../lib/statementReport";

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
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  if (dbAvailable) { await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: bought } } }); await prisma.supplier.deleteMany({ where: { id: { in: bought } } }); }
  await prisma.$disconnect();
});

async function makeDeclarer() {
  return prisma.declarer.create({ data: { name: `[test] declarerDispatchPrice ${Date.now()}-${Math.random()}` } });
}
const bought: string[] = [];
async function buyFor(declarerId: string, productId: string, quantity: number, declarationFee: number, currency: "CDF" | "USD") {
  const supplier = await prisma.supplier.create({ data: { name: `[test] declPrice sup ${Date.now()}-${Math.random()}` } }); bought.push(supplier.id);
  await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, declarerId, date: new Date("2026-02-02"), currency, totalAmount: quantity, exchangeRate: null, lines: { create: [{ productId, productName: "x", quantity, unitCost: 1, lineTotal: quantity, declarationFee }] } } });
}
async function makeProduct(name: string) {
  return prisma.product.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, currency: "CDF", baseCost: 0 } });
}

describe("Declarer Statement — Approved Dispatch lines carry their real quantity/unit price/currency, with zero balance effect", () => {
  test("Test 1: the purchase is the statement row (real quantity and saved declaration total); the approved dispatch of it has no row and no effect", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer();
    const product = await makeProduct("widget");
    try {
      // bought BEFORE the dispatch is recorded: since 2026-11-30 a purchase entered after an approval never reaches its charge
      await buyFor(declarer.id, product.id, 10, 2.5, "USD");
      const dispatch = await prisma.declarerDispatch.create({
        data: {
          declarerId: declarer.id, date: new Date("2026-02-15"), status: "approved",
          lines: { create: [{ productId: product.id, quantity: 10, unitCost: 25.5, currency: "USD" }] },
        },
      });
      const statement = await getDeclarerStatement({ declarerId: declarer.id, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "USD" });
      assert.ok(statement, "statement must be returned");
      const usd = statement!.statements.find((s) => s.currency === "USD")!;
      assert.ok(usd, "a USD statement must exist since the dispatch line is priced in USD");
      assert.ok(!usd.rows.some((r) => /Goods Dispatched/.test(r.description)), "a dispatch has no row on the Declarer Statement");
      const row = usd.rows.find((r) => r.description.startsWith("Purchase —"));
      assert.ok(row, "the purchase appears as its own row");
      assert.equal(row!.quantity, 10, "quantity must be the real stored quantity");
      assert.equal(row!.unitValue, 25, "the Declaration Value is the purchase line's saved Declarer Total (10 × 2.5) — never the purchase cost");
      assert.equal(row!.debit, 25, "quantity × declaration value is charged by the purchase");
      assert.equal(usd.closingBalance, -25);
      assert.equal(row!.credit, 0);
      void dispatch;
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: bought } } });
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });

  test("Test 2: a dispatch of goods with NO recorded declaration value is never charged and no longer listed — closing equals the opening balance", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer();
    const product = await makeProduct("gadget");
    try {
      await prisma.declarerOpeningBalance.create({ data: { declarerId: declarer.id, amountCdf: -500_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
      await prisma.declarerDispatch.create({
        data: {
          declarerId: declarer.id, date: new Date("2026-02-15"), status: "approved",
          lines: { create: [{ productId: product.id, quantity: 5, unitCost: 1000, currency: "CDF" }] },
        },
      });
      const statement = await getDeclarerStatement({ declarerId: declarer.id, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(cdf.openingBalance, -500_000);
      assert.equal(cdf.closingBalance, -500_000, "no declaration value → no charge");
      assert.equal(cdf.rows.find((r) => r.description.includes("gadget")), undefined, "a dispatch that established no charge is an inventory movement only: no Declarer Statement row (2026-12-03)");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: bought } } });
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.declarerOpeningBalance.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });

  test("Test 3: a pending (not yet approved) dispatch must NOT appear on the statement", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer();
    const product = await makeProduct("pendingitem");
    try {
      await prisma.declarerDispatch.create({
        data: {
          declarerId: declarer.id, date: new Date("2026-02-15"), status: "pending",
          lines: { create: [{ productId: product.id, quantity: 3, unitCost: 500, currency: "CDF" }] },
        },
      });
      const statement = await getDeclarerStatement({ declarerId: declarer.id, from: new Date("2026-02-01"), to: new Date("2026-03-01"), currency: "CDF" });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.ok(!cdf.rows.some((r) => r.description.includes("pendingitem")), "a pending dispatch has not actually happened yet and must not appear on the statement");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: bought } } });
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });

  test("Test 4: purchase lines in different currencies land in their own correct currency statement; the dispatch of both adds no row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const declarer = await makeDeclarer();
    const productCdf = await makeProduct("cdfitem");
    const productUsd = await makeProduct("usditem");
    try {
      // bought BEFORE the dispatch is recorded: since 2026-11-30 a purchase entered after an approval never reaches its charge
      await buyFor(declarer.id, productCdf.id, 2, 40_000, "CDF"); await buyFor(declarer.id, productUsd.id, 100, 7, "USD");
      await prisma.declarerDispatch.create({
        data: {
          declarerId: declarer.id, date: new Date("2026-02-15"), status: "approved",
          lines: { create: [
            { productId: productCdf.id, quantity: 2, unitCost: 40_000, currency: "CDF" },
            { productId: productUsd.id, quantity: 4, unitCost: 12, currency: "USD" },
          ] },
        },
      });
      const statement = await getDeclarerStatement({ declarerId: declarer.id, from: new Date("2026-02-01"), to: new Date("2026-03-01") });
      const cdf = statement!.statements.find((s) => s.currency === "CDF");
      const usd = statement!.statements.find((s) => s.currency === "USD");
      const cdfRow = cdf?.rows.find((r) => r.description.startsWith("Purchase —"));
      const usdRow = usd?.rows.find((r) => r.description.startsWith("Purchase —"));
      assert.ok(![...(cdf?.rows ?? []), ...(usd?.rows ?? [])].some((r) => /Goods Dispatched|Goods Received/.test(r.description)), "no dispatch or goods-received row");
      assert.ok(cdfRow, "the CDF-priced line must appear in the CDF statement");
      assert.ok(usdRow, "the USD-priced line must appear in the USD statement");
      assert.equal(cdfRow!.unitValue, 80_000, "2 × 40,000 saved Declarer Total");
      assert.equal(usdRow!.unitValue, 700, "100 × $7 saved Declarer Total — the declaration value, not the dispatch line's cost");
      assert.equal(cdf!.rows.filter((r) => r.description.startsWith("Purchase")).length, 1, "only the CDF purchase is in the CDF statement (the USD one has no saved rate, so no equivalent either)");
      assert.equal(usd!.rows.filter((r) => r.description.startsWith("Purchase")).length, 1, "only the USD purchase is in the USD statement");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: bought } } });
      await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
      await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
      await prisma.product.delete({ where: { id: productCdf.id } });
      await prisma.product.delete({ where: { id: productUsd.id } });
      await prisma.declarer.delete({ where: { id: declarer.id } });
    }
  });
});

describe("Source inspection — every other Declarer Dispatch surface still renders unit price/value (regression guard)", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

  test("DeclarerDispatchTable.tsx computes and shows a Goods Value from unitCost", () => {
    const src = read("components/suppliers/DeclarerDispatchTable.tsx");
    assert.match(src, /unitCost/, "the dispatch row type/goods-value calc must still carry unitCost");
  });

  test("DeclarerDispatchDetailModal.tsx has explicit Unit Cost / Value columns", () => {
    const src = read("components/suppliers/DeclarerDispatchDetailModal.tsx");
    assert.match(src, /Unit Cost/i);
    assert.match(src, /l\.unitCost/);
  });

  test("app/print/declarer-dispatch/[id]/page.tsx prints Unit Cost and Value columns", () => {
    const src = read("app/print/declarer-dispatch/[id]/page.tsx");
    assert.match(src, /Unit Cost/i);
  });

  test("components/inventory/DeclarerStockDetailModal.tsx's dispatch history shows Unit Cost", () => {
    const src = read("components/inventory/DeclarerStockDetailModal.tsx");
    assert.match(src, /Unit Cost/i);
    assert.match(src, /unitCost/);
  });

  test("lib/statementReport.ts's DECLARER_INCLUDE now fetches dispatches (the actual fix)", () => {
    const src = read("lib/statementBuilders.ts"); // the implementation behind lib/statementReport.ts
    assert.match(src, /dispatches:\s*\{\s*where:\s*\{\s*status:\s*"approved"\s*\}/, "DECLARER_INCLUDE must fetch approved dispatches");
  });
});
