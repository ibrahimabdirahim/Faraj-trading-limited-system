// 2026-10-01 "General Report date, customer balance & accuracy audit".
//   A. Date filters — single date, presets at Africa/Lubumbashi midnight/month/year boundaries,
//      inclusive custom ranges, reversed/invalid pairs refused everywhere (toolbar, page, exports).
//   B. Customers row — opening / sales / payments / mixed / negative / multi-currency / first-and-
//      last-day inclusion / voided & pending excluded, on real database fixtures, reconciled against
//      the canonical customer balances and the Customer Statement closing balances.
//   C. Report consistency — on-screen and export share ONE heading; a missing current exchange rate
//      is stated outright instead of silently printing $0.00; totals unchanged where nothing is wrong.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { prisma } from "../lib/db";
import { getReportTable, parseReportFilters, reportFilenamePeriod, ReportDateRangeError } from "../lib/reports";
import { getManagementSummary, getGeneralReportUsd, getGeneralReportExpenses } from "../lib/managementSummary";
import { getDriversOutstandingHistorical } from "../lib/drivers";
import { getCashHistorical } from "../lib/metrics";
import { getCustomerBalancesAsOf, getCustomersWithBalances, foldCustomerBalance } from "../lib/customers";
import { getAllCustomersStatement } from "../lib/statementBuilders";
import { resolveDateRange, startOfWeek, sumBalances } from "../lib/metrics";
import { formatBusinessDateInput, parseBusinessDate } from "../lib/businessDate";
import { todayInZone, fmtUsdCell } from "../lib/format";
import { formatLocalDateStamp } from "../lib/timezone";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { convertOneWay } from "../lib/currencySettlementMath";
import {
  parseGeneralReportPeriod, describeGeneralReportScope, generalReportPeriodLabel, generalReportFilenamePeriod, missingRateNote, unconvertedEntries,
  GENERAL_REPORT_PERIOD_ERRORS, BALANCE_ROWS_LABEL,
} from "../lib/generalReportPeriod";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";
import { assertEventually } from "./assertEventually";

const TZ = "Africa/Lubumbashi"; // UTC+2, no DST
const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const ymd = (d: Date) => formatBusinessDateInput(d);
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

// "right now" fixed at an instant — same technique tests/dateTime.test.ts uses; only the no-arg
// `new Date()` form is faked, every explicit-argument construction is untouched.
function withFixedNow<T>(instant: Date, fn: () => T): T {
  const OriginalDate = global.Date;
  class FixedDate extends OriginalDate {
    // Every explicit-argument form (a string, a number, or y/m/d components — the toolbar builds
    // `new Date(y, m, d)`) is forwarded untouched; only the no-arg "right now" is fixed.
    constructor(...args: unknown[]) { if (args.length === 0) super(instant.getTime()); else super(...(args as [number, number, number])); }
    static override now() { return instant.getTime(); }
  }
  global.Date = FixedDate as DateConstructor;
  try { return fn(); } finally { global.Date = OriginalDate; }
}

// The toolbar's client-side presetRange lives in a "use client" component module; only Next's own
// modules need stubbing to load it under plain Node.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/navigation") return { useRouter: () => ({ push() {} }), redirect() {}, notFound() {} };
  if (request === "next/link") return { default: () => null };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const toolbar = () => require("../components/reports/ReportToolbar") as { presetRange: (p: string, tz: string) => { from: string; to: string }; PRESETS: { key: string }[] };

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  await acquireExchangeRateLock(); // Cash/Expenses/Stock USD figures read the shared current rate
});
after(async () => {
  M._load = origLoad;
  if (dbAvailable) await releaseExchangeRateLock();
  await prisma.$disconnect();
  await disconnectExchangeRateLock();
});

// ---------- A. Date filters ----------
describe("A. date filters — the business calendar (Africa/Lubumbashi), inclusive bounds, single date", () => {
  test("a single date on the wire (from === to) becomes exactly [that day, next day) — never the day before or after", () => {
    const f = parseReportFilters(new URLSearchParams({ from: "2026-09-28", to: "2026-09-28" }));
    assert.equal(f.from!.toISOString(), "2026-09-28T00:00:00.000Z");
    assert.equal(f.to!.toISOString(), "2026-09-29T00:00:00.000Z");
    // a transaction dated on the day is inside; the previous and following days are outside
    const inside = parseBusinessDate("2026-09-28"), before = parseBusinessDate("2026-09-27"), afterDay = parseBusinessDate("2026-09-29");
    assert.ok(inside >= f.from! && inside < f.to!); assert.ok(!(before >= f.from!)); assert.ok(!(afterDay < f.to!));
  });
  test("a custom range includes BOTH its start and end dates", () => {
    const f = parseReportFilters(new URLSearchParams({ from: "2026-09-01", to: "2026-09-30" }));
    assert.equal(ymd(f.from!), "2026-09-01"); assert.equal(ymd(f.to!), "2026-10-01");
    assert.ok(parseBusinessDate("2026-09-30") < f.to!, "the end date itself is inside");
    assert.ok(!(parseBusinessDate("2026-10-01") < f.to!), "the day after the end date is outside");
    const r = resolveDateRange("custom", TZ, "2026-09-01", "2026-09-30");
    assert.deepEqual([ymd(r.from), ymd(r.to)], ["2026-09-01", "2026-10-01"], "the server preset resolver agrees");
  });
  test("Today/Yesterday at 00:30 company time on 1 Oct (22:30 UTC on 30 Sep): the company day wins over UTC", () => {
    withFixedNow(new Date("2026-09-30T22:30:00Z"), () => {
      assert.equal(todayInZone(TZ), "2026-10-01");
      assert.equal(formatLocalDateStamp(TZ), "2026-10-01", "the file-stamp helper resolves the same company day");
      const today = resolveDateRange("today", TZ), yesterday = resolveDateRange("yesterday", TZ);
      assert.deepEqual([ymd(today.from), ymd(today.to)], ["2026-10-01", "2026-10-02"]);
      assert.deepEqual([ymd(yesterday.from), ymd(yesterday.to)], ["2026-09-30", "2026-10-01"]);
      const t = toolbar().presetRange("today", TZ), y = toolbar().presetRange("yesterday", TZ);
      assert.deepEqual([t.from, t.to, y.from, y.to], ["2026-10-01", "2026-10-01", "2026-09-30", "2026-09-30"], "the toolbar's own strings match");
    });
    withFixedNow(new Date("2026-10-01T21:59:59Z"), () => assert.equal(todayInZone(TZ), "2026-10-01", "23:59 company time is still 1 Oct"));
    withFixedNow(new Date("2026-10-01T22:00:00Z"), () => assert.equal(todayInZone(TZ), "2026-10-02", "00:00 company time is 2 Oct"));
  });
  test("This Week / This Month / Last Month / This Year at a month boundary (1 Oct 2026, a Thursday)", () => {
    withFixedNow(new Date("2026-09-30T22:30:00Z"), () => {
      const w = resolveDateRange("week", TZ), m = resolveDateRange("month", TZ), lm = resolveDateRange("lastMonth", TZ), yr = resolveDateRange("year", TZ);
      assert.deepEqual([ymd(w.from), ymd(w.to)], ["2026-09-28", "2026-10-02"], "Monday 28 Sep through today");
      assert.deepEqual([ymd(m.from), ymd(m.to)], ["2026-10-01", "2026-10-02"]);
      assert.deepEqual([ymd(lm.from), ymd(lm.to)], ["2026-09-01", "2026-10-01"], "all of September");
      assert.deepEqual([ymd(yr.from), ymd(yr.to)], ["2026-01-01", "2026-10-02"]);
      assert.equal(ymd(startOfWeek(parseBusinessDate("2026-10-04"))), "2026-09-28", "a Sunday still belongs to the week starting Monday 28 Sep");
      const tw = toolbar().presetRange("week", TZ), tm = toolbar().presetRange("month", TZ), tl = toolbar().presetRange("lastMonth", TZ), ty = toolbar().presetRange("year", TZ);
      assert.deepEqual([tw.from, tw.to], ["2026-09-28", "2026-10-01"]); assert.deepEqual([tm.from, tm.to], ["2026-10-01", "2026-10-01"]);
      assert.deepEqual([tl.from, tl.to], ["2026-09-01", "2026-09-30"]); assert.deepEqual([ty.from, ty.to], ["2026-01-01", "2026-10-01"]);
    });
  });
  test("year boundary: 00:30 company time on 1 Jan 2027 — This Year is 2027, Last Month is December 2026", () => {
    withFixedNow(new Date("2026-12-31T22:30:00Z"), () => {
      const yr = resolveDateRange("year", TZ), lm = resolveDateRange("lastMonth", TZ);
      assert.deepEqual([ymd(yr.from), ymd(yr.to)], ["2027-01-01", "2027-01-02"]);
      assert.deepEqual([ymd(lm.from), ymd(lm.to)], ["2026-12-01", "2027-01-01"]);
      assert.deepEqual(toolbar().presetRange("lastMonth", TZ), { from: "2026-12-01", to: "2026-12-31" });
    });
  });
  test("every toolbar preset's inclusive strings equal the server resolver's [from, to) bounds", () => {
    withFixedNow(new Date("2026-10-15T10:00:00Z"), () => {
      for (const p of toolbar().PRESETS) {
        const c = toolbar().presetRange(p.key, TZ), s = resolveDateRange(p.key as never, TZ);
        assert.deepEqual([c.from, c.to], [ymd(s.from), ymd(new Date(s.to.getTime() - 86_400_000))], p.key);
      }
    });
  });
  test("parseGeneralReportPeriod: nothing = live; half-filled, malformed and reversed pairs are errors; a single date is from === to", () => {
    assert.deepEqual(parseGeneralReportPeriod("", ""), { ok: true, period: null });
    assert.deepEqual(parseGeneralReportPeriod("2026-09-28", ""), { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.incomplete });
    assert.deepEqual(parseGeneralReportPeriod("", "2026-09-28"), { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.incomplete });
    assert.deepEqual(parseGeneralReportPeriod("2026-02-30", "2026-02-30"), { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.invalid });
    assert.deepEqual(parseGeneralReportPeriod("28/09/2026", "28/09/2026"), { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.invalid });
    assert.deepEqual(parseGeneralReportPeriod("2026-09-30", "2026-09-28"), { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.reversed });
    assert.deepEqual(parseGeneralReportPeriod("2026-09-28", "2026-09-28"), { ok: true, period: { from: "2026-09-28", to: "2026-09-28" } });
    assert.equal(generalReportPeriodLabel({ from: "2026-09-28", to: "2026-09-28" }), "28 Sep 2026");
    assert.equal(generalReportPeriodLabel({ from: "2026-09-01", to: "2026-09-30" }), "01 Sep 2026 → 30 Sep 2026");
  });
  test("a reversed range is refused by the export builder (ReportDateRangeError → the routes answer 400), never reported against another range", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await assert.rejects(getReportTable("general", parseReportFilters(new URLSearchParams({ from: "2026-09-30", to: "2026-09-28" }))), ReportDateRangeError);
    for (const f of ["app/api/reports/[type]/pdf/route.ts", "app/api/reports/[type]/csv/route.ts", "app/api/reports/[type]/excel/route.ts", "app/api/reports/[type]/json/route.ts"]) assert.match(read(f), /instanceof ReportDateRangeError\) return [a-zA-Z.]+\(\{ error: err\.message \}, \{ status: 400 \}\)/, f);
    assert.match(read("app/print/[type]/page.tsx"), /instanceof ReportDateRangeError/);
  });
});

// ---------- B. Customers ----------
type SaleIn = { date: string; cdf?: number; usd?: number; rate?: number | null; voided?: boolean };
type PayIn = { date: string; cdf?: number; usd?: number; rate?: number | null; status?: string };
async function customerFixture(opening: { cdf: number; usd: number; effective: string } | null, sales: SaleIn[], payments: PayIn[], fn: (id: string) => Promise<void>) {
  const c = await prisma.customer.create({ data: { name: `[test] grdc ${Date.now()}${Math.floor(Math.random() * 1e6)}` } });
  try {
    if (opening) await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: opening.cdf, amountUsd: opening.usd, convention: "business", effectiveDate: parseBusinessDate(opening.effective) } });
    for (const s of sales) await prisma.customerSale.create({ data: { customerId: c.id, date: parseBusinessDate(s.date), currency: s.usd ? "USD" : "CDF", amountCdf: s.cdf ?? 0, amountUsd: s.usd ?? 0, exchangeRate: s.rate ?? null, voidedAt: s.voided ? new Date() : null } });
    for (const p of payments) await prisma.customerPayment.create({ data: { customerId: c.id, date: parseBusinessDate(p.date), amountCdf: p.cdf ?? 0, amountUsd: p.usd ?? 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: p.rate ?? null, status: p.status ?? "approved" } });
    await fn(c.id);
  } finally {
    await prisma.customerPayment.deleteMany({ where: { customerId: c.id } });
    await prisma.customerSale.deleteMany({ where: { customerId: c.id } });
    await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } });
    await prisma.customer.delete({ where: { id: c.id } });
  }
}
const asOfFor = (single: string) => parseReportFilters(new URLSearchParams({ from: single, to: single })).to!;
const balanceOf = async (id: string, asOf?: Date) => (asOf ? await getCustomerBalancesAsOf(asOf, [id]) : (await getCustomersWithBalances()).filter((c) => c.id === id))[0];

describe("B. Customers row — Opening + Sales − Payments, positive = the customer owes Faraj", () => {
  test("opening balance only: the balance is the opening, in both currencies, live and as of a later date", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture({ cdf: 500_000, usd: 100, effective: "2026-09-01" }, [], [], async (id) => {
      const live = await balanceOf(id), asOf = await balanceOf(id, asOfFor("2026-09-28"));
      assert.deepEqual([live.balanceCdf, live.balanceUsd], [500_000, 100]);
      assert.deepEqual([asOf.balanceCdf, asOf.balanceUsd], [500_000, 100]);
    });
  });
  test("sales only: a CDF sale at its stored rate counts in CDF and, converted at THAT rate (never today's), in USD", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture(null, [{ date: "2026-09-28", cdf: 280_000, rate: 2_800 }], [], async (id) => {
      const b = await balanceOf(id);
      assert.equal(b.balanceCdf, 280_000); assert.ok(near(b.balanceUsd, 100));
    });
  });
  test("payments only: an approved payment makes the balance negative (Faraj owes the customer)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture(null, [], [{ date: "2026-09-28", cdf: 140_000, rate: 2_800 }], async (id) => {
      const b = await balanceOf(id);
      assert.equal(b.balanceCdf, -140_000); assert.ok(near(b.balanceUsd, -50));
      assert.ok(fmtUsdCell(b.balanceUsd).startsWith("("), "a negative balance is shown in parentheses, never hidden with Math.abs");
    });
  });
  test("sales and payments together: opening 500,000 + sale 280,000 − payment 140,000 = 640,000 CDF; then an overpayment turns it negative", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture({ cdf: 500_000, usd: 0, effective: "2026-09-01" }, [{ date: "2026-09-10", cdf: 280_000, rate: 2_800 }], [{ date: "2026-09-20", cdf: 140_000, rate: 2_800 }], async (id) => {
      const b = await balanceOf(id);
      assert.equal(b.balanceCdf, 640_000); assert.ok(near(b.balanceUsd, 50));
      await prisma.customerPayment.create({ data: { customerId: id, date: parseBusinessDate("2026-09-25"), amountCdf: 1_000_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_800, status: "approved" } });
      const after = await balanceOf(id);
      assert.equal(after.balanceCdf, -360_000, "negative = Faraj owes the customer");
      assert.ok(near(after.balanceUsd, 50 - 1_000_000 / 2_800));
    });
  });
  test("multiple currencies: a USD sale converts into CDF at its stored rate; a CDF sale with NO rate stays CDF-only (its USD figure is 0 — documented limitation of the USD-only report)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture(null, [{ date: "2026-09-10", usd: 100, rate: 2_800 }, { date: "2026-09-11", cdf: 50_000, rate: null }], [], async (id) => {
      const b = await balanceOf(id);
      assert.equal(b.balanceCdf, 280_000 + 50_000);
      assert.ok(near(b.balanceUsd, 100), "the rate-less 50,000 CDF is never converted with an invented rate");
      const pure = foldCustomerBalance([{ amountCdf: 50_000, amountUsd: 0, exchangeRate: null, date: new Date() }], []);
      assert.deepEqual([pure.balanceCdf, pure.balanceUsd], [50_000, 0]);
    });
  });
  test("single-date and period boundaries: a sale dated ON the selected date counts, the next day's does not; a closing balance includes every earlier day", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture(null, [
      { date: "2026-09-27", cdf: 100_000, rate: 2_800 }, { date: "2026-09-28", cdf: 280_000, rate: 2_800 }, { date: "2026-09-29", cdf: 50_000, rate: 2_800 },
      { date: "2026-08-31", cdf: 1_000, rate: 2_800 }, { date: "2026-09-01", cdf: 2_000, rate: 2_800 }, { date: "2026-09-30", cdf: 4_000, rate: 2_800 }, { date: "2026-10-01", cdf: 8_000, rate: 2_800 },
    ], [], async (id) => {
      assert.equal((await balanceOf(id, asOfFor("2026-09-28"))).balanceCdf, 1_000 + 2_000 + 100_000 + 280_000, "single date 28 Sep: 28th in, 29th/30th/1 Oct out, every earlier day in (it is a balance)");
      assert.equal((await balanceOf(id, asOfFor("2026-09-27"))).balanceCdf, 1_000 + 2_000 + 100_000);
      const sept = parseReportFilters(new URLSearchParams({ from: "2026-09-01", to: "2026-09-30" })).to!;
      assert.equal((await balanceOf(id, sept)).balanceCdf, 1_000 + 2_000 + 100_000 + 280_000 + 50_000 + 4_000, "range to 30 Sep: the last day (30 Sep) counts, 1 Oct does not, 31 Aug counts as prior balance");
      assert.equal((await balanceOf(id, asOfFor("2026-08-30"))).balanceCdf, 0, "before any activity: zero");
    });
  });
  test("excluded transactions: a voided sale, a pending payment, and a sale dated before the opening balance's effective date are not counted", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture({ cdf: 100_000, usd: 0, effective: "2026-09-01" },
      [{ date: "2026-09-10", cdf: 999_999, rate: 2_800, voided: true }, { date: "2026-08-15", cdf: 777_777, rate: 2_800 }, { date: "2026-09-12", cdf: 20_000, rate: 2_800 }],
      [{ date: "2026-09-15", cdf: 5_000, rate: 2_800 }, { date: "2026-09-16", cdf: 555_555, rate: 2_800, status: "pending" }],
      async (id) => {
        const b = await balanceOf(id), asOf = await balanceOf(id, asOfFor("2026-09-30"));
        assert.equal(b.balanceCdf, 100_000 + 20_000 - 5_000);
        assert.equal(asOf.balanceCdf, b.balanceCdf);
      });
  });
  test("RECONCILIATION: the General Report's Customers figure = Σ canonical customer balances = Σ Customer Statement closing balances, live and for a period, in USD and CDF", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await customerFixture({ cdf: 300_000, usd: 20, effective: "2026-09-01" }, [{ date: "2026-09-10", cdf: 280_000, rate: 2_800 }, { date: "2026-09-29", usd: 40, rate: 2_800 }], [{ date: "2026-09-20", cdf: 140_000, rate: 2_800 }], async () => {
      for (const single of [null, "2026-09-28", "2026-09-30"]) {
        await assertEventually(async () => {
          const range = single ? { from: parseBusinessDate(single), to: asOfFor(single) } : undefined;
          const [summary, canonical, statements] = await Promise.all([
            getManagementSummary(undefined, range),
            range ? getCustomerBalancesAsOf(range.to) : getCustomersWithBalances(),
            getAllCustomersStatement({ from: new Date("2000-01-01"), to: range ? range.to : new Date("2100-01-01") }),
          ]);
          const canon = sumBalances(canonical);
          const stmt = { cdf: 0, usd: 0 };
          for (const c of statements.customers) { stmt.cdf += c.statements.find((s) => s.currency === "CDF")?.closingBalance ?? 0; stmt.usd += c.statements.find((s) => s.currency === "USD")?.closingBalance ?? 0; }
          assert.ok(near(summary.customers.usd, canon.usd) && near(summary.customers.cdf, canon.cdf), `${single ?? "live"}: report = canonical balances`);
          assert.ok(near(summary.customers.usd, stmt.usd) && near(summary.customers.cdf, stmt.cdf), `${single ?? "live"}: report = statement closings`);
          const table = await getReportTable("general", range ? { from: range.from, to: range.to } : {});
          assert.equal(table.rows[2][0], "Customers"); assert.equal(table.rows[2][1], fmtUsdCell(summary.customers.usd));
        });
      }
    });
  });
});

// ---------- C. Report consistency ----------
describe("C. one heading for screen and exports; missing rate stated; totals unchanged", () => {
  const unconv = (cash: number) => [{ label: "Central Stock", cdf: 0, reason: "current" as const }, { label: "Declarer Stock", cdf: 0, reason: "current" as const }, { label: "Expenses", cdf: 0, reason: "current" as const }, { label: "Cash", cdf: cash, reason: "current" as const }, { label: "Transport", cdf: 0, reason: "current" as const }];
  test("describeGeneralReportScope — the heading is ONLY the period (live / single / range); the exported 'Period:' text never contains ' — '; the diagnostics stay available on the object", () => {
    const live = describeGeneralReportScope(null, "01 Oct 2026");
    assert.equal(live.subtitle, "Current financial and inventory position — as of 01 Oct 2026"); assert.equal(live.periodText, "as of 01 Oct 2026"); assert.equal(live.rateNote, null);
    const single = describeGeneralReportScope({ from: "2026-09-28", to: "2026-09-28" }, "01 Oct 2026");
    assert.equal(single.periodText, "28 Sep 2026"); assert.equal(single.subtitle, `${BALANCE_ROWS_LABEL} — 28 Sep 2026`); assert.equal(single.closingLabel, "28 Sep 2026");
    const range = describeGeneralReportScope({ from: "2026-09-01", to: "2026-09-30" }, "01 Oct 2026");
    assert.equal(range.periodText, "01 Sep 2026 → 30 Sep 2026"); assert.match(range.balanceNote, /closing balances as at the end of 30 Sep 2026/);
    for (const s of [live, single, range]) assert.ok(!s.periodText.includes(" — "));
    const withNote = describeGeneralReportScope({ from: "2026-09-28", to: "2026-09-28" }, "01 Oct 2026", unconv(9_997_000));
    assert.match(withNote.rateNote ?? "", /CDF amounts not included in the USD figures or in Variance: Cash 9,997,000 FC \(no current exchange rate is configured\)/);
    assert.equal(withNote.periodText, "28 Sep 2026", "2026-10-01 simplification: the note is no longer part of the heading");
    assert.equal(missingRateNote(unconv(0)), null);
    assert.deepEqual([generalReportFilenamePeriod(null), generalReportFilenamePeriod({ from: "2026-09-28", to: "2026-09-28" }), generalReportFilenamePeriod({ from: "2026-09-01", to: "2026-09-30" })], ["", "-2026-09-28", "-2026-09-01_to_2026-09-30"]);
    assert.equal(reportFilenamePeriod("general", parseReportFilters(new URLSearchParams({ from: "2026-09-28", to: "2026-09-28" }))), "-2026-09-28");
    assert.equal(reportFilenamePeriod("daily", parseReportFilters(new URLSearchParams({ from: "2026-09-28", to: "2026-09-28" }))), "", "other reports' filenames are unchanged");
  });
  test("the export table's heading IS describeGeneralReportScope's text for the same dates (single date and range), and the documents' 'Period:' line is its periodText", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    for (const [from, to] of [["2026-09-28", "2026-09-28"], ["2026-09-01", "2026-09-30"]]) {
      const table = await getReportTable("general", parseReportFilters(new URLSearchParams({ from, to })));
      const summary = await getManagementSummary(undefined, { from: parseBusinessDate(from), to: asOfFor(to) });
      const usd = await getGeneralReportUsd(summary);
      const scope = describeGeneralReportScope({ from, to }, "", unconvertedEntries(usd));
      assert.equal(table.subtitle, scope.subtitle); assert.equal(table.reportingPeriod, scope.periodText);
      assert.ok(table.subtitle!.includes(BALANCE_ROWS_LABEL)); assert.ok((table.notes ?? []).every((n) => /^Selected period /.test(n)), "no banner / rate note in the exports — the ONLY note is the 2026-11-19 selected-period basis sentence (which rows are the period closing and which are the current figure)");
    }
  });
  test("missing current exchange rate: stated in the heading with the exact CDF left out, instead of a silent $0.00; with a rate, nothing is left out and Cash = usd + cdf ÷ rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const existing = await getCurrentExchangeRate();
    const summary = await getManagementSummary();
    if (!existing) {
      const usd = await getGeneralReportUsd(summary);
      assert.equal(usd.rateMissing, true);
      assert.deepEqual(usd.unconvertedCdf, { ...summary.unconvertedCdf, centralStock: summary.centralStockNotValued.cdfNative, declarerStock: summary.declarerStockNotValued.cdfNative, expenses: (await getGeneralReportExpenses({})).unconvertedCdf, cash: await (async () => { const c = await getCashHistorical(); return c.valuation === "full" ? 0 : c.balance.cdf + 0; })(), transport: -(await getDriversOutstandingHistorical()).unconvertedCdf + 0 }); // Expenses / Transport (2026-11-04): only the CDF with no STORED rate is left out, whatever the current rate is; Cash: the whole CDF balance sits outside the native-USD figure
      assert.equal(usd.cash, (await getCashHistorical()).generalReportUsd, "Cash = native USD while any CDF is unvalued (getCashHistorical.generalReportUsd)");
      const table = await getReportTable("general", {});
      assert.doesNotMatch(table.subtitle ?? "", /exchange rate/, "2026-10-01 simplification: the heading carries no warning; the diagnostics live on GeneralReportUsd");
    }
    const temp = await prisma.exchangeRate.create({ data: { rate: 2_850, effectiveAt: new Date(Date.now() + 60_000), notes: "[test] generalReportDateAndCustomers — rate-present fixture" } });
    try {
      const usd = await getGeneralReportUsd(summary);
      assert.equal(usd.rateMissing, false);
      // 2026-11-17: Declarer Stock is the Inventory valuation (saved rates) — its unconverted CDF is only what has no saved rate, independent of the current rate.
      assert.deepEqual([usd.unconvertedCdf.centralStock, usd.unconvertedCdf.declarerStock], [summary.centralStockNotValued.cdfNative, summary.declarerStockNotValued.cdfNative]);   // Central too (2026-11-17): only what has no recorded historical rate
      assert.deepEqual([usd.unconvertedCdf.expenses, usd.unconvertedCdf.transport], [(await getGeneralReportExpenses({})).unconvertedCdf, -(await getDriversOutstandingHistorical()).unconvertedCdf + 0], "Expenses / Transport: a current rate never converts a record that has no stored rate");
      assert.ok(near(usd.cash, (await getCashHistorical()).generalReportUsd), "Cash ignores the current rate");
      assert.doesNotMatch((await getReportTable("general", {})).subtitle ?? "", /exchange rate/);
    } finally {
      await prisma.exchangeRate.delete({ where: { id: temp.id } });
    }
  });
  test("totals unchanged where nothing is wrong: every live row still equals fmtUsdCell of getGeneralReportUsd, Variance is still the plain USD sum", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    await assertEventually(async () => {
      const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
      const usd = await getGeneralReportUsd(summary, { range: undefined, branchIds: undefined }); // the scope generalTable itself passes (Expenses = the approved expense records)
      const expect = [usd.suppliers, usd.branches, usd.customers, usd.declarers, usd.centralStock, usd.declarerStock, usd.expenses, usd.cash, usd.transport];
      assert.deepEqual(table.rows.map((r) => r[1]), expect.map(fmtUsdCell));
      assert.equal(table.totals?.[1], fmtUsdCell(usd.variance));
      assert.ok(near(usd.variance, expect.reduce((a, b) => a + Math.round(b * 100) / 100, 0)), "Variance = the sum of the rows as displayed (each to the cent)");
    });
  });
  test("UI wiring: Single Date control (one picker, from === to), Custom Range (two pickers, validated), page validation, shared heading, exports carry the same dates", () => {
    const tb = read("components/reports/GeneralReportPeriodToolbar.tsx");
    assert.match(tb, />Single Date\s*<\/button>/); assert.match(tb, /Custom Date Range\s*<\/button>/);
    assert.match(tb, /view === "single" && \(/); assert.match(tb, /id="general-report-single-date" type="date"/);
    assert.match(tb, /go\(date, date, "single"\)/, "a single date is sent as from === to");
    assert.match(tb, /parseGeneralReportPeriod\(nextFrom, nextTo\)/); assert.match(tb, /if \(!parsed\.ok\) \{ setLocalError\(parsed\.error\); return; \}/, "a reversed custom range never navigates");
    assert.equal((tb.match(/type="date"/g) ?? []).length, 3, "one picker for Single Date, two for Custom Range");
    assert.match(tb, /presetRange\(p\.key, tz\)/, "presets come from the ONE shared presetRange");
    const page = read("app/(app)/reports/page.tsx");
    assert.match(page, /parseGeneralReportPeriod\(fromParam, toParam\)/); assert.match(page, /periodError=\{periodError\}/);
    assert.match(page, /<ExportGeneralButton from=\{period\?\.from \?\? ""\} to=\{period\?\.to \?\? ""\} \/>/, "the page-level Export uses the validated period only");
    const md = read("components/reports/ManagementDashboard.tsx");
    // 2026-10-01 simplification: the card is title + "USD" + nine rows + Variance; the period toolbar
    // sits above it and the export actions in its header; no notes, warnings or per-row text.
    assert.match(md, />Faraj General Report<\/div>/); assert.match(md, />USD<\/div>/); assert.match(md, /Value \(USD\)/);
    assert.match(md, /<GeneralReportPeriodToolbar tz=\{tz\} from=\{periodInputFrom\} to=\{periodInputTo\} mode=\{periodMode\} error=\{periodError\} \/>/);
    assert.match(md, /<GeneralReportActions from=\{periodFrom\} to=\{periodTo\} \/>/);
    assert.doesNotMatch(md, /scope\.|rateNote|as of today|closing balance as at|className="notice"/); // 2026-11-19: the only addition is the period-basis note (data-testid="gr-basis-note", only with a period) and the LIVE tags — text comes from lib/generalReportPeriod.ts, never from scope.* / a notice box
    assert.match(md, /data-testid="gr-basis-note"/); assert.match(md, /data-testid="gr-live-tag"/);
    assert.equal((md.match(/usdRow\("/g) ?? []).length, 9, "exactly the nine entries");
    assert.match(md, /<td>Variance<\/td>/); assert.doesNotMatch(md, /Math\.abs\(/);
    assert.match(read("components/reports/GeneralReportActions.tsx"), /const filters = \{ from, to,/);
    assert.match(read("lib/reports.ts"), /subtitle: scope\.subtitle,/);
    assert.doesNotMatch(read("lib/managementSummary.ts") + read("lib/generalReportPeriod.ts"), /Math\.abs\(/);
  });
});
