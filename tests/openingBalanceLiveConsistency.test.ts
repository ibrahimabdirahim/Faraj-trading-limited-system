// 2026-10-01 "Final accounting consistency audit" — ONE opening-balance rule everywhere:
//   an opening balance counts only once its effective date is on or before the balance's own
//   business date — the end of TODAY for a live balance (businessDayEndNow), the period's end for
//   a report or statement (openingAmountsAsOf). Transactions dated before the effective date are
//   inside the opening and never counted on top of it, in every view.
// Covered: opening before / on the first day of / during / after a period; live balance before and
// after the effective date; all four entity types; the dashboard overview and the General Report
// read the same live loaders; Africa/Lubumbashi midnight, month-end and year-end boundaries.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getConfiguredTimezone, businessTodayInZone, businessDayEndNow } from "../lib/timezone";
import { isOpeningEffectiveBy } from "../lib/openingEligibility";
import { getSuppliersWithBalances, getSupplierBalancesAsOf, getSupplierBalanceOnly, getSupplierDetail, getBranchesWithGoodsBalances, getBranchGoodsBalanceOnly, getBranchGoodsDetail, getBranchBalanceSnapshotter, addDays, sumBalances } from "../lib/metrics";
import { getCustomersWithBalances, getCustomerBalancesAsOf, getCustomerBalanceOnly, getCustomerDetail } from "../lib/customers";
import { getDeclarersWithBalances, getDeclarerBalancesAsOf, getDeclarerBalanceOnly, getDeclarerDetail } from "../lib/declarers";
import { getSupplierStatement, getBranchStatement, getCustomerStatement, getDeclarerStatement } from "../lib/statementBuilders";
import { getManagementSummary } from "../lib/managementSummary";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { parseBusinessDate, formatBusinessDateInput } from "../lib/businessDate";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";
import { assertEventually } from "./assertEventually";

const TZ = "Africa/Lubumbashi";
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const ymd = (d: Date) => formatBusinessDateInput(d);
const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const tag = () => `[test] oblc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;

function withFixedNow<T>(instant: Date, fn: () => T): T {
  const OriginalDate = global.Date;
  class FixedDate extends OriginalDate {
    constructor(...args: unknown[]) { if (args.length === 0) super(instant.getTime()); else super(...(args as [number, number, number])); }
    static override now() { return instant.getTime(); }
  }
  global.Date = FixedDate as DateConstructor;
  try { return fn(); } finally { global.Date = OriginalDate; }
}

let dbAvailable = false;
let skipReason = "database not reachable";
let today: Date, tomorrow: Date, yesterday: Date, endOfToday: Date;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  await acquireExchangeRateLock();
  today = businessTodayInZone(await getConfiguredTimezone()); tomorrow = addDays(today, 1); yesterday = addDays(today, -1); endOfToday = await businessDayEndNow();
});
after(async () => { if (dbAvailable) await releaseExchangeRateLock(); await prisma.$disconnect(); await disconnectExchangeRateLock(); });

describe("the live bound and the boundaries (pure, Africa/Lubumbashi)", () => {
  test("businessDayEndNow is the day after today's business date, in the configured timezone", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    assert.equal(await getConfiguredTimezone(), TZ);
    assert.equal(endOfToday.getTime(), addDays(today, 1).getTime());
  });
  test("midnight: at 23:59 company time an opening effective tomorrow is not yet in force; one minute later (new business day) it is — month-end and year-end included", () => {
    const check = (instant: string, effective: string, expected: boolean) => withFixedNow(new Date(instant), () => {
      const end = addDays(businessTodayInZone(TZ), 1);
      assert.equal(isOpeningEffectiveBy({ effectiveDate: parseBusinessDate(effective) }, end), expected, `${instant} → effective ${effective}`);
    });
    check("2026-10-01T21:59:59Z", "2026-10-02", false); check("2026-10-01T22:00:00Z", "2026-10-02", true);   // ordinary midnight
    check("2026-09-30T21:59:59Z", "2026-10-01", false); check("2026-09-30T22:00:00Z", "2026-10-01", true);   // month-end
    check("2026-12-31T21:59:59Z", "2027-01-01", false); check("2026-12-31T22:00:00Z", "2027-01-01", true);   // year-end
    check("2026-10-01T22:00:00Z", "2026-10-01", true, );                                                      // effective yesterday stays in force
    withFixedNow(new Date("2026-10-01T22:00:00Z"), () => assert.equal(ymd(businessTodayInZone(TZ)), "2026-10-02"));
  });
  test("every live loader, balance-only helper, detail loader and balance-context action passes the opening through openingAmountsAsOf(…, businessDayEndNow)", () => {
    const m = read("lib/metrics.ts"), c = read("lib/customers.ts"), d = read("lib/declarers.ts"), a = read("app/actions.ts");
    assert.equal((m.match(/openingAmountsAsOf\([^)]*(liveEnd|await businessDayEndNow\(\))\)/g) ?? []).length, 7, "metrics: suppliers list, supplier balance-only, payment health, supplier detail, branches list, branch balance-only, branch detail");
    assert.equal((c.match(/openingAmountsAsOf\([^)]*(liveEnd|await businessDayEndNow\(\))\)/g) ?? []).length, 3);
    assert.equal((d.match(/openingAmountsAsOf\([^)]*(liveEnd|await businessDayEndNow\(\))\)/g) ?? []).length, 3);
    assert.equal((a.match(/openingAmountsAsOf\([^)]*await businessDayEndNow\(\)\)/g) ?? []).length, 7, "the seven before/after balance contexts");
    for (const f of [m, c, d, a]) assert.doesNotMatch(f, /Math\.abs\(\s*(balance|opening)/);
    // no live fold is left reading the raw opening row
    assert.doesNotMatch(m, /foldOpeningBalance\([^\n]*\bs\.openingBalance,\n/); assert.doesNotMatch(c, /foldCustomerBalance\([^\n]*, c\.openingBalance\)/); assert.doesNotMatch(d, /foldDeclarerBalance\([^\n]*, d\.openingBalance\)/);
  });
});

// ---------- fixtures: one entity of each type, opening effective `effective`, one transaction dated `txn` ----------
type Fx = { id: string; cleanup: () => Promise<void> };
async function supplierFx(effective: Date, txn: Date, amount = 300_000): Promise<Fx> {
  const s = await prisma.supplier.create({ data: { name: `${tag()} sup` } });
  await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -1_000_000, amountUsd: 0, effectiveDate: effective } });
  await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: txn, currency: "CDF", totalAmount: amount, exchangeRate: null } });
  return { id: s.id, cleanup: async () => { await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } }); await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: s.id } }); await prisma.supplier.delete({ where: { id: s.id } }); } };
}
async function branchFx(effective: Date, txn: Date, amount = 500_000): Promise<Fx> {
  const b = await prisma.branch.create({ data: { name: `${tag()} branch`, type: "branch" } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: 2_000_000, amountUsd: 0, convention: "business", effectiveDate: effective } });
  await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: txn, currency: "CDF", exchangeRate: null, status: "approved", totalValue: amount, lines: { create: [{ productName: "P", quantity: 1, unitPrice: amount, lineTotal: amount }] } } });
  return { id: b.id, cleanup: async () => { await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } }); await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } }); await prisma.branch.delete({ where: { id: b.id } }); } };
}
async function customerFx(effective: Date, txn: Date, amount = 50_000): Promise<Fx> {
  const c = await prisma.customer.create({ data: { name: `${tag()} cust` } });
  await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: 500_000, amountUsd: 0, convention: "business", effectiveDate: effective } });
  await prisma.customerSale.create({ data: { customerId: c.id, date: txn, currency: "CDF", amountCdf: amount, amountUsd: 0, exchangeRate: null } });
  return { id: c.id, cleanup: async () => { await prisma.customerSale.deleteMany({ where: { customerId: c.id } }); await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } }); await prisma.customer.delete({ where: { id: c.id } }); } };
}
async function declarerFx(effective: Date, txn: Date, fee = 1_000): Promise<Fx> {
  const sup = await prisma.supplier.create({ data: { name: `${tag()} dsup` } });
  const d = await prisma.declarer.create({ data: { name: `${tag()} decl` } });
  await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: 0, amountUsd: 50, effectiveDate: effective } });
  await prisma.supplierPurchase.create({ data: { supplierId: sup.id, declarerId: d.id, date: txn, currency: "CDF", totalAmount: 2_000, exchangeRate: null, lines: { create: [{ productName: "A", quantity: 2, unitCost: 1_000, lineTotal: 2_000, declarationFee: fee }] } } });
  return { id: d.id, cleanup: async () => { await prisma.supplierPurchase.deleteMany({ where: { supplierId: sup.id } }); await prisma.declarerOpeningBalance.deleteMany({ where: { declarerId: d.id } }); await prisma.declarer.delete({ where: { id: d.id } }); await prisma.supplier.delete({ where: { id: sup.id } }); } };
}
const OPEN = { supplier: -1_000_000, branch: 2_000_000, customer: 500_000, declarerUsd: 50 };
const TXN = { supplier: -300_000, branch: 500_000, customer: 50_000, declarer: -2_000 };

async function liveOf(kind: string, id: string): Promise<{ list: number; only: number; detail: number; unconv: number }> {
  if (kind === "supplier") { const l = (await getSuppliersWithBalances()).find((x) => x.id === id)!; return { list: l.balanceCdf, only: (await getSupplierBalanceOnly(id)).balanceCdf, detail: (await getSupplierDetail(id))!.balanceCdf, unconv: l.unconvertedCdf }; }
  if (kind === "branch") { const l = (await getBranchesWithGoodsBalances([id]))[0]; return { list: l.balanceCdf, only: (await getBranchGoodsBalanceOnly(id)).balanceCdf, detail: (await getBranchGoodsDetail(id))!.balanceCdf, unconv: l.unconvertedCdf }; }
  if (kind === "customer") { const l = (await getCustomersWithBalances()).find((x) => x.id === id)!; return { list: l.balanceCdf, only: (await getCustomerBalanceOnly(id))!.balanceCdf, detail: (await getCustomerDetail(id))!.balanceCdf, unconv: l.unconvertedCdf }; }
  const l = (await getDeclarersWithBalances()).find((x) => x.id === id)!; return { list: l.balanceUsd, only: (await getDeclarerBalanceOnly(id))!.balanceUsd, detail: (await getDeclarerDetail(id))!.balanceUsd, unconv: l.unconvertedUsd };
}
async function asOfOf(kind: string, id: string, asOf: Date): Promise<number> {
  if (kind === "supplier") return (await getSupplierBalancesAsOf(asOf, [id]))[0].balanceCdf;
  if (kind === "branch") return (await getBranchesWithGoodsBalances([id], { from: parseBusinessDate("2000-01-01"), to: asOf }))[0].balanceCdf;
  if (kind === "customer") return (await getCustomerBalancesAsOf(asOf, [id]))[0].balanceCdf;
  return (await getDeclarerBalancesAsOf(asOf, [id]))[0].balanceUsd;
}
async function statementOf(kind: string, id: string, from: Date, to: Date) {
  const cur = kind === "declarer" ? "USD" : "CDF";
  const r = kind === "supplier" ? await getSupplierStatement({ supplierId: id, from, to, currency: cur }) : kind === "branch" ? await getBranchStatement({ branchId: id, from, to, currency: cur }) : kind === "customer" ? await getCustomerStatement({ customerId: id, from, to, currency: cur }) : await getDeclarerStatement({ declarerId: id, from, to, currency: cur });
  return r!.statements.find((s) => s.currency === cur)!;
}
const FX: Record<string, (e: Date, t: Date) => Promise<Fx>> = { supplier: supplierFx, branch: branchFx, customer: customerFx, declarer: declarerFx };

describe("live balances follow the effective date (real database)", () => {
  for (const kind of ["supplier", "branch", "customer", "declarer"]) {
    const open = kind === "declarer" ? OPEN.declarerUsd : OPEN[kind as "supplier" | "branch" | "customer"];
    test(`${kind}: opening effective TOMORROW — live list/balance-only/detail/statement all 0 today (a transaction dated today is inside the opening); as of tomorrow it is the opening`, async (t) => {
      if (!dbAvailable) return t.skip(skipReason);
      const fx = await FX[kind](tomorrow, today);
      try {
        const live = await liveOf(kind, fx.id);
        assert.deepEqual(live, { list: 0, only: 0, detail: 0, unconv: 0 }, "nothing is in force yet, nowhere");
        assert.equal(await asOfOf(kind, fx.id, endOfToday), 0, "as of today = live");
        assert.equal(await asOfOf(kind, fx.id, addDays(tomorrow, 1)), open, "as of tomorrow: the opening is in force; today's transaction is inside it");
        const sToday = await statementOf(kind, fx.id, yesterday, endOfToday);
        assert.deepEqual([sToday.openingBalance, sToday.closingBalance, sToday.rows.length], [0, 0, 0]); assert.match(sToday.openingNote ?? "", /not yet in force/);
        const sTomorrow = await statementOf(kind, fx.id, yesterday, addDays(tomorrow, 1));
        assert.deepEqual([sTomorrow.openingBalance, sTomorrow.closingBalance], [open, open]); assert.match(sTomorrow.openingNote ?? "", /includes the opening balance effective/);
      } finally { await fx.cleanup(); }
    });
    test(`${kind}: opening effective TODAY — live includes it plus today's transaction; yesterday's as-of is 0; a period ending yesterday excludes it`, async (t) => {
      if (!dbAvailable) return t.skip(skipReason);
      const fx = await FX[kind](today, today);
      try {
        const txn = kind === "declarer" ? 0 : TXN[kind as "supplier" | "branch" | "customer"]; // the declarer fee is CDF; its USD figure is the opening only
        const live = await liveOf(kind, fx.id);
        assert.deepEqual([live.list, live.only, live.detail], [open + txn, open + txn, open + txn]);
        assert.equal(await asOfOf(kind, fx.id, today), 0, "as of yesterday's end: not yet in force");
        assert.equal(await asOfOf(kind, fx.id, endOfToday), open + txn);
        const sYesterday = await statementOf(kind, fx.id, addDays(yesterday, -5), today);
        assert.deepEqual([sYesterday.openingBalance, sYesterday.closingBalance], [0, 0]);
        const sToday = await statementOf(kind, fx.id, yesterday, endOfToday);
        assert.equal(sToday.closingBalance, open + txn); assert.match(sToday.openingNote ?? "", /includes the opening balance effective/);
      } finally { await fx.cleanup(); }
    });
    test(`${kind}: opening effective BEFORE a period (yesterday) — it is the statement's opening with no note; a transaction dated the day before it is never counted`, async (t) => {
      if (!dbAvailable) return t.skip(skipReason);
      const fx = await FX[kind](yesterday, addDays(yesterday, -1));
      try {
        const live = await liveOf(kind, fx.id);
        assert.deepEqual([live.list, live.only, live.detail], [open, open, open], "the pre-effective transaction is inside the opening");
        const s = await statementOf(kind, fx.id, today, endOfToday);
        assert.deepEqual([s.openingBalance, s.closingBalance, s.openingNote, s.rows.length], [open, open, undefined, 0]);
      } finally { await fx.cleanup(); }
    });
  }
  test("branch snapshotter agrees with the ranged balance at the same cutoffs", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const fx = await branchFx(tomorrow, today);
    try {
      const snap = (await getBranchBalanceSnapshotter([fx.id]))!;
      assert.equal(snap.balanceAsOf(fx.id, today).balanceCdf, 0); assert.equal(snap.balanceAsOf(fx.id, tomorrow).balanceCdf, OPEN.branch);
    } finally { await fx.cleanup(); }
  });
});

describe("dashboard, General Report and canonical live loaders are one figure", () => {
  test("getDashboardOverview and getManagementSummary equal Σ of the live loaders for all four entity types, with a future-dated opening present", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const fx = [await supplierFx(tomorrow, today), await branchFx(tomorrow, today), await customerFx(tomorrow, today), await declarerFx(tomorrow, today)];
    try {
      await assertEventually(async () => {
        const [dash, summary, sup, br, cu, de] = await Promise.all([getDashboardOverview(), getManagementSummary(), getSuppliersWithBalances(), getBranchesWithGoodsBalances(), getCustomersWithBalances(), getDeclarersWithBalances()]);
        const pairs: [string, { cdf: number; usd: number }, { cdf: number; usd: number }, { cdf: number; usd: number }][] = [
          ["suppliers", dash.suppliers, summary.suppliers, sumBalances(sup)], ["branches", dash.branches, summary.branches, sumBalances(br)],
          ["customers", dash.customers, summary.customers, sumBalances(cu)], ["declarers", dash.declarers, summary.declarers, sumBalances(de)],
        ];
        for (const [name, d, s, canon] of pairs) {
          assert.ok(near(d.cdf, canon.cdf) && near(d.usd, canon.usd), `${name}: dashboard = canonical`);
          assert.ok(near(s.cdf, canon.cdf) && near(s.usd, canon.usd), `${name}: General Report = canonical`);
        }
        assert.equal(sup.find((x) => x.id === fx[0].id)!.balanceCdf, 0); assert.equal(cu.find((x) => x.id === fx[2].id)!.balanceCdf, 0);
      });
    } finally { for (const f of fx) await f.cleanup(); }
  });
});
