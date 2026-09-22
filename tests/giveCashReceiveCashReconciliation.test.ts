// End-to-end reconciliation for the two new transaction types (2026-09-21):
//   Branch  "Give Cash"    — Faraj -> Branch   : branch outstanding UP,   Available Cash DOWN
//   Supplier "Receive Cash" — Supplier -> Faraj : supplier outstanding DOWN, Available Cash UP
//
// Each is ONE record (BranchCashGiven / SupplierPayment kind "receive_cash"); its balance effect and
// its cash effect are both DERIVED from that one record — there is no second cash-flow transaction —
// so nothing can be counted twice. Everything here runs through the real canonical functions
// (getAvailableCash, getCashLedger, the balance folds, the statement builders) against the real
// database. Balances are stored signed (negative = owes), so `owed(x) = 0 − x`.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getAvailableCash, getOverallCashCollected, getCashLedger, getBranchGoodsBalanceOnly, getSupplierBalanceOnly, getBranchesWithGoodsBalances, getSuppliersWithBalances } from "../lib/metrics";
import { deriveBranchPaymentFlowDirection } from "../lib/currencySettlementMath";
import { getBranchStatement, getSupplierStatement } from "../lib/statementReport";
import { getRecentActivityFeed } from "../lib/dashboardOverview";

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

// 2026-09-21: the Branch/Customer account IS the amount owed (positive = owes Faraj —
// lib/accountSigns.ts), so this is the identity; kept so each assertion still reads "owed(...)".
const owed = (balance: number) => balance;
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const RATE = 2850;
const cash = async () => getAvailableCash(await getOverallCashCollected());

type World = { branchA: string; branchB: string; supplierA: string; supplierB: string };
async function makeWorld(): Promise<World> {
  const tag = uniq();
  const [branchA, branchB] = await Promise.all(["A", "B"].map((n) => prisma.branch.create({ data: { name: `[test] recon-branch-${n} ${tag}`, type: "branch" } })));
  const [supplierA, supplierB] = await Promise.all(["A", "B"].map((n) => prisma.supplier.create({ data: { name: `[test] recon-supplier-${n} ${tag}` } })));
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branchA.id, amountCdf: -10_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branchB.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
  // Supplier accounts are SIGNED (Purchases −, Payment +, Receive Cash −, Goods Settlement +;
  // positive = the supplier owes Faraj). Supplier A owes Faraj 20,000,000 — the situation in which
  // Faraj receives cash from a supplier — so a 3,000,000 Receive Cash leaves 17,000,000.
  await prisma.supplierOpeningBalance.create({ data: { supplierId: supplierA.id, amountCdf: 20_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
  await prisma.supplierOpeningBalance.create({ data: { supplierId: supplierB.id, amountCdf: 2_000_000, amountUsd: 0, effectiveDate: OPENING_DATE } });
  return { branchA: branchA.id, branchB: branchB.id, supplierA: supplierA.id, supplierB: supplierB.id };
}
async function destroyWorld(w: World) {
  const branches = [w.branchA, w.branchB], suppliers = [w.supplierA, w.supplierB];
  await prisma.branchCashGiven.deleteMany({ where: { branchId: { in: branches } } });
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: branches } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: branches } } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: branches } } });
  await prisma.supplierPayment.deleteMany({ where: { supplierId: { in: suppliers } } });
  await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: suppliers } } });
  await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: { in: suppliers } } });
  await prisma.branch.deleteMany({ where: { id: { in: branches } } });
  await prisma.supplier.deleteMany({ where: { id: { in: suppliers } } });
}
const giveCash = (branchId: string, n: number, amountCdf: number, amountUsd = 0) => prisma.branchCashGiven.create({ data: { branchId, date: day(n), amountCdf, amountUsd, exchangeRate: RATE } });
const supplierRow = (supplierId: string, n: number, amountCdf: number, kind: "payment" | "receive_cash", amountUsd = 0) =>
  prisma.supplierPayment.create({ data: { supplierId, kind, date: day(n), amountCdf, amountUsd, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: RATE, status: "approved", locked: true } });

describe("§17 — full reconciliation through the canonical Available Cash", () => {
  test("Give Cash 2,000,000 + Receive Cash 3,000,000: branch 10M→12M, supplier 20M→17M, Available Cash +1,000,000 — and every view agrees", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await makeWorld();
    try {
      const cashBefore = await cash();
      const ledgerBefore = await getCashLedger({});

      await giveCash(w.branchA, 21, 2_000_000);
      const afterGive = await cash();
      assert.equal(afterGive.cdf - cashBefore.cdf, -2_000_000, "Give Cash: Available Cash −2,000,000");

      await supplierRow(w.supplierA, 21, 3_000_000, "receive_cash");
      const cashAfter = await cash();
      assert.equal(cashAfter.cdf - cashBefore.cdf, 1_000_000, "100,000,000 − 2,000,000 + 3,000,000 = 101,000,000 (i.e. +1,000,000 on whatever the start was)");
      assert.equal(cashAfter.usd - cashBefore.usd, 0, "CDF-only transactions never move USD cash — the cross-conversion is a BALANCE effect only");

      // Balances — single-entity readers, list/report readers, statements: all the same figure.
      assert.equal(owed((await getBranchGoodsBalanceOnly(w.branchA)).balanceCdf), 12_000_000);
      assert.equal((await getSupplierBalanceOnly(w.supplierA)).balanceCdf, 17_000_000, "Receive Cash = −: 20,000,000 − 3,000,000");
      assert.equal(owed((await getBranchesWithGoodsBalances([w.branchA]))[0].balanceCdf), 12_000_000, "Branch Accounts / Branch Settlement Report / dashboard source");
      assert.equal((await getSuppliersWithBalances()).find((s) => s.id === w.supplierA)!.balanceCdf, 17_000_000, "Supplier list / Outstanding Balance report / General Report source");
      assert.equal(owed((await getBranchGoodsBalanceOnly(w.branchB)).balanceCdf), 1_000_000, "other branch untouched");
      assert.equal((await getSupplierBalanceOnly(w.supplierB)).balanceCdf, 2_000_000, "other supplier untouched");
      const sStmt = (await getSupplierStatement({ supplierId: w.supplierA, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" }))!.statements[0];
      assert.equal(sStmt.closingBalance, 17_000_000, "Supplier Statement closes on the same figure");
      const bStmt = (await getBranchStatement({ branchId: w.branchA, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" }))!.statements[0];
      assert.equal(bStmt.rows.filter((r) => r.description === "Give Cash").length, 1, "Branch Statement: exactly one Give Cash row");

      // §14 — ONE cash movement each, never two.
      const ledger = await getCashLedger({});
      const added = ledger.length - ledgerBefore.length;
      assert.equal(added, 2, "exactly two new cash-flow rows for two transactions");
      const give = ledger.filter((r) => r.type === "Give Cash" && /recon-branch-A/.test(r.description));
      const recv = ledger.filter((r) => r.type === "Receive Cash" && /recon-supplier-A/.test(r.description));
      assert.deepEqual(give.map((r) => [r.inCdf, r.outCdf]), [[0, 2_000_000]], "ONE 2,000,000 outflow");
      assert.deepEqual(recv.map((r) => [r.inCdf, r.outCdf]), [[3_000_000, 0]], "ONE 3,000,000 inflow");
      // The ledger and Available Cash are the same universe: their movement is identical.
      const net = (rows: typeof ledger) => rows.reduce((a, r) => a + r.inCdf - r.outCdf, 0);
      assert.equal(net(ledger) - net(ledgerBefore), cashAfter.cdf - cashBefore.cdf, "Cash Flow report movement = Available Cash movement");
    } finally {
      await destroyWorld(w);
    }
  });

  test("§10 USD: $500 given and $200 received move USD cash by exactly those amounts", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await makeWorld();
    try {
      const before = await cash();
      await giveCash(w.branchA, 21, 0, 500);
      await supplierRow(w.supplierA, 21, 0, "receive_cash", 200);
      const after = await cash();
      assert.equal(after.usd - before.usd, -300);
      assert.equal(after.cdf - before.cdf, 0, "no invented converted cash");
      assert.equal(owed((await getBranchGoodsBalanceOnly(w.branchA)).balanceCdf), 10_000_000 + 500 * RATE, "the BALANCE does cross-convert, at the record's own rate");
    } finally {
      await destroyWorld(w);
    }
  });
});

describe("§18/§19 — combinations, and the existing transactions are not reversed", () => {
  test("Dispatch + Give Cash − Branch Payment, and Purchase − Receive Cash − Pay Supplier: balances and cash all reconcile", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await makeWorld();
    try {
      const before = await cash();
      await prisma.branchGoodsDispatch.create({ data: { branchId: w.branchA, date: day(18), currency: "CDF", totalValue: 4_000_000, status: "approved" } });
      const afterDispatch = await cash();
      assert.equal(afterDispatch.cdf, before.cdf, "Goods Dispatched moves no cash");
      await giveCash(w.branchA, 19, 1_000_000);
      await prisma.branchPayment.create({ data: { branchId: w.branchA, date: day(20), amountCdf: 2_500_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      assert.equal(owed((await getBranchGoodsBalanceOnly(w.branchA)).balanceCdf), 10_000_000 + 4_000_000 + 1_000_000 - 2_500_000);
      const afterBranch = await cash();
      assert.equal(afterBranch.cdf - before.cdf, -1_000_000 + 2_500_000, "Give Cash OUT, Branch Payment IN (unchanged)");

      await prisma.supplierPurchase.create({ data: { supplierId: w.supplierA, date: day(18), totalAmount: 6_000_000, currency: "CDF" } });
      await supplierRow(w.supplierA, 19, 3_000_000, "receive_cash");
      await supplierRow(w.supplierA, 20, 4_000_000, "payment");
      assert.equal((await getSupplierBalanceOnly(w.supplierA)).balanceCdf, 20_000_000 - 6_000_000 - 3_000_000 + 4_000_000, "Purchase −, Receive Cash −, Payment +");
      const afterSupplier = await cash();
      assert.equal(afterSupplier.cdf - afterBranch.cdf, 3_000_000 - 4_000_000, "Receive Cash IN, Pay Supplier OUT (unchanged), a purchase moves no cash");
    } finally {
      await destroyWorld(w);
    }
  });
});

describe("§9/§11 — Cash Flow filters and business dates", () => {
  test("date range, branch and supplier filters each keep only what belongs", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const w = await makeWorld();
    try {
      await giveCash(w.branchA, 20, 111_000);
      await giveCash(w.branchA, 21, 222_000);
      await giveCash(w.branchB, 21, 333_000);
      await supplierRow(w.supplierA, 21, 444_000, "receive_cash");
      await supplierRow(w.supplierB, 21, 555_000, "receive_cash");
      const mine = (rows: Awaited<ReturnType<typeof getCashLedger>>) => rows.filter((r) => /recon-(branch|supplier)-/.test(r.description)).map((r) => r.inCdf || r.outCdf).sort((a, b) => a - b);

      const on21 = await getCashLedger({ from: day(21), to: day(22) });
      assert.deepEqual(mine(on21), [222_000, 333_000, 444_000, 555_000], "21 Sep only — the 20 Sep Give Cash is excluded");
      assert.ok(on21.every((r) => r.type === "Opening Balance" || (r.date >= day(21) && r.date < day(22))), "stored business dates, compared as-is — no timezone shifting");

      assert.deepEqual(mine(await getCashLedger({ branchId: w.branchA })).filter((v) => [111_000, 222_000, 333_000].includes(v)), [111_000, 222_000], "Branch A: never Branch B's Give Cash");
      const supplierView = await getCashLedger({ supplierId: w.supplierA });
      assert.deepEqual(mine(supplierView), [444_000], "Supplier A: never Supplier B's Receive Cash, never any Give Cash");
    } finally {
      await destroyWorld(w);
    }
  });
});

describe("§5/§12/§13 — labels, audit feed and history", () => {
  test("the Cash Flow labels never call either one a Branch Payment / Pay Supplier", () => {
    const metrics = read("lib/metrics.ts");
    assert.match(metrics, /type: "Give Cash", description: `Cash Given to Branch — \$\{g\.branch\.name\}`/);
    assert.match(metrics, /type: "Receive Cash", description: `Cash from Supplier — \$\{p\.supplier\.name\}`/);
    assert.match(metrics, /inCdf: 0, outCdf: g\.amountCdf, inUsd: 0, outUsd: g\.amountUsd,/, "Give Cash = outflow");
    assert.match(metrics, /inCdf: p\.amountCdf, outCdf: 0, inUsd: p\.amountUsd, outUsd: 0,/, "Receive Cash = inflow");
  });

  test("the dashboard Recent Activity feed includes both audit entities under their own names (real database)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const rows = await Promise.all([
      prisma.auditLog.create({ data: { action: "create", entity: "BranchCashGiven", detail: `Give Cash GC-1: recon ${tag}` } }),
      prisma.auditLog.create({ data: { action: "create", entity: "SupplierReceiveCash", detail: `Receive Cash SP-1: recon ${tag}` } }),
    ]);
    try {
      const feed = await getRecentActivityFeed(50);
      assert.deepEqual(new Set(feed.filter((r) => r.detail.includes(tag)).map((r) => r.entity)), new Set(["BranchCashGiven", "SupplierReceiveCash"]));
      const panel = read("components/dashboard/RecentActivityPanel.tsx");
      assert.match(panel, /BranchCashGiven: "Give Cash", SupplierReceiveCash: "Receive Cash",/);
    } finally {
      await prisma.auditLog.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    }
  });

  test("global search lists them under their own module names", () => {
    const search = read("lib/search.ts");
    assert.match(search, /prisma\.branchCashGiven\.findMany\(\{\s+where: \{ \.\.\.branchWhere\(access\),/, "branch-scoped like Branch Payments");
    assert.match(search, /module: "Give Cash", id: g\.id,/);
    assert.match(search, /module: p\.kind === "receive_cash" \? "Receive Cash" : "Supplier Payments", id: p\.id,/);
  });
});

describe("§15/§16 — one canonical source, no second formula", () => {
  test("cash is computed in exactly two places (Available Cash + the ledger), and the dashboard / General Report only call them", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { if (!/node_modules|\.next/.test(rel)) walk(rel); continue; }
        if (!/\.(ts|tsx)$/.test(e.name)) continue;
        if (/branchCashGiven\.(findMany|aggregate)/.test(read(rel))) hits.push(rel);
      }
    };
    for (const d of ["lib", "app", "components"]) walk(d);
    // metrics = balances + cash; search and the payments page = display only. app/actions.ts holds
    // both the write/duplicate-guard path AND (2026-09-22 "Branch Payment vs Give Cash —
    // completely separate lists") getBranchCashGivenPage/getBranchCashGivenExportData — the
    // "Load more"/totals/export counterpart to the payments page's own initial display query, same
    // category as it (list + sum the raw stored amounts for presentation), never a second balance
    // or Available Cash formula — those still live exclusively in lib/metrics.ts. (The statement
    // reads it through the branch relation.)
    assert.deepEqual(hits.sort(), ["app/(app)/branches/accounts/payments/page.tsx", "app/actions.ts", "lib/metrics.ts", "lib/search.ts"].sort(), "no other module reads Give Cash on its own");
    const schema = read("database/prisma/schema.prisma");
    assert.doesNotMatch(schema, /model (GiveCashTransaction|CashFlowTransaction|CashMovement)\b/, "no parallel cash-flow record exists");
    assert.doesNotMatch(read("lib/reports.ts"), /branchCashGiven|getBranchCashGivenTotal/, "reports reach it only through getAvailableCash / getCashLedger / the balance sources");
  });
});
