// Explicit regression for the production-relevant period 10–30 Oct 2026 with an Opening Cash Balance whose effective date is 22 Oct 2026.
// The stored amount is the actual cash on its effective date (already includes everything earlier), so:
//   opening(10 Oct) = stored − net(eligible transactions dated 10 Oct … 21 Oct)         (rolled BACK; 22 Oct itself is on/after the effective date)
//   closing(30 Oct) = opening + credits − debits = stored + net(eligible transactions 22 Oct … 30 Oct)  (= Available Cash's basis)
// Every expected figure comes from the independent fixture oracle below — no production figure is hard-coded. Local test database only; the [test] Opening Cash
// Balance is created only when none exists (otherwise the suite skips — a real one is never touched), and every row it creates is removed afterwards.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCashLedger } from "../lib/metrics";
import { getReportTable, parseReportFilters } from "../lib/reports";
import { fmtDate, fmtDateInput } from "../lib/format";
import { noTestDatabase } from "./testDb";

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const LABEL = "Opening Balance (Balance Brought Forward)";
let ok = false, why = "database not reachable"; const tag = `[test] oct26 ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let clean = false;
let openingId = "", catId = "", supplierId = "";
const STORED = { cdf: 1_000_000, usd: 5_000 }, EFF = "2026-10-22";
// Eligible (approved) movements, signed: credits +, debits −. Pending / rejected / submitted rows are created too but are NOT in this oracle.
const FIX: { date: string; cdf: number; usd: number }[] = [
  { date: "2026-10-09", cdf: -1_000, usd: 0 },      // immediately BEFORE From → before the period, and before the effective date: inside the stored balance
  { date: "2026-10-10", cdf: -2_000, usd: 0 },      // ON From → in the period, once
  { date: "2026-10-15", cdf: 0, usd: -50 },         // USD debit, before the effective date
  { date: "2026-10-18", cdf: 40_000, usd: 0 },      // CDF credit (cash received from a supplier), before the effective date
  { date: "2026-10-21", cdf: -3_000, usd: 0 },      // day before the effective date
  { date: "2026-10-22", cdf: -4_000, usd: 0 },      // ON the effective date → counted (the stored balance is the START of that day)
  { date: "2026-10-22", cdf: 0, usd: -70 },
  { date: "2026-10-25", cdf: 0, usd: 300 },         // USD credit
  { date: "2026-10-30", cdf: -5_000, usd: 0 },      // ON To → in the period, once
  { date: "2026-10-31", cdf: -6_000, usd: 0 },      // immediately AFTER To → excluded
];
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
  if (await prisma.openingCashBalance.count()) { why = "an Opening Cash Balance already exists in this database — not touching it"; return; }
  openingId = (await prisma.openingCashBalance.create({ data: { amountCdf: STORED.cdf, amountUsd: STORED.usd, effectiveDate: D(EFF), notes: tag } as never })).id;
  catId = (await prisma.expenseCategory.create({ data: { name: tag } })).id; supplierId = (await prisma.supplier.create({ data: { name: tag } })).id;
  const exp = (amount: number, date: string, currency: string, status = "approved") => prisma.companyExpense.create({ data: { categoryId: catId, description: tag, amount, currency, status, date: D(date) } as never });
  const pay = (amountCdf: number, date: string, status = "approved", kind?: string) => prisma.supplierPayment.create({ data: { supplierId, date: D(date), amountCdf, amountUsd: 0, exchangeRate: 2_500, status, locked: status === "approved", ...(kind ? { kind } : {}) } as never });
  await exp(1_000, "2026-10-09", "CDF"); await exp(2_000, "2026-10-10", "CDF"); await exp(50, "2026-10-15", "USD");
  const { SUPPLIER_RECEIVE_CASH } = await import("../lib/accountSigns");
  await pay(40_000, "2026-10-18", "approved", SUPPLIER_RECEIVE_CASH);
  await exp(3_000, "2026-10-21", "CDF"); await exp(4_000, "2026-10-22", "CDF"); await exp(70, "2026-10-22", "USD");
  await prisma.supplierPayment.create({ data: { supplierId, date: D("2026-10-25"), amountCdf: 0, amountUsd: 300, exchangeRate: 2_500, status: "approved", locked: true, kind: SUPPLIER_RECEIVE_CASH } as never });
  await exp(5_000, "2026-10-30", "CDF"); await exp(6_000, "2026-10-31", "CDF");
  // never eligible
  await exp(9_999, "2026-10-12", "CDF", "submitted"); await exp(9_998, "2026-10-14", "CDF", "rejected"); await exp(99, "2026-10-16", "USD", "submitted");
  await pay(77_777, "2026-10-20", "pending"); await pay(88_888, "2026-10-27", "rejected");
  // The local test database can hold unrelated (dev-copy) cash rows. The stored balance is fixed on 22 Oct, so only rows dated 1 Oct onward can matter; they are
  // folded into the oracle as extra signed movements (taken from the ledger rows themselves, since their sources are outside this fixture) and the fixed
  // "spelled-out" literals are only asserted when there are none. The fixture rows above stay the independent check.
  // (rows-only call: a Branch Payment already covered by an approved Daily Report is counted once, never twice, on both sides of the effective date)
  const foreign = (await getCashLedger({ from: D("2026-10-01"), to: D("2026-11-01"), backCalc: true })).filter((r) => !r.description.includes(tag));
  for (const r of foreign) FIX.push({ date: fmtDateInput(r.date), cdf: r.inCdf - r.outCdf, usd: r.inUsd - r.outUsd });
  FIX.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  clean = foreign.length === 0;
  ok = true;
});
after(async () => {
  if (await noTestDatabase()) return;
  await prisma.supplierPayment.deleteMany({ where: { supplierId } }); await prisma.companyExpense.deleteMany({ where: { description: tag } });
  if (catId) await prisma.expenseCategory.deleteMany({ where: { id: catId } }); if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
  if (openingId) await prisma.openingCashBalance.deleteMany({ where: { id: openingId } });
  await prisma.$disconnect();
});

const net = (f: (d: string) => boolean) => FIX.filter((x) => f(x.date)).reduce((a, x) => ({ cdf: a.cdf + x.cdf, usd: a.usd + x.usd }), { cdf: 0, usd: 0 });
const credits = (f: (d: string) => boolean) => FIX.filter((x) => f(x.date)).reduce((a, x) => ({ cdf: a.cdf + Math.max(x.cdf, 0), usd: a.usd + Math.max(x.usd, 0) }), { cdf: 0, usd: 0 });
const debits = (f: (d: string) => boolean) => FIX.filter((x) => f(x.date)).reduce((a, x) => ({ cdf: a.cdf + Math.max(-x.cdf, 0), usd: a.usd + Math.max(-x.usd, 0) }), { cdf: 0, usd: 0 });
const inPeriod = (d: string) => d >= "2026-10-10" && d <= "2026-10-30";
const FROM = D("2026-10-10"), TO_EXCL = D("2026-10-31");

describe("Cash Flow 10–30 Oct 2026, Opening Cash Balance effective 22 Oct 2026", () => {
  test("opening row: label, date = selected From, value = stored balance rolled back over 10–21 Oct; exactly one; stored opening never a movement", async (t) => {
    if (!ok) return t.skip(why);
    const rows = await getCashLedger({ from: FROM, to: TO_EXCL });
    assert.equal(rows[0].description, LABEL);
    assert.equal(rows[0].date.getTime(), FROM.getTime(), "dated 10 Oct 2026, not 22 Oct");
    assert.equal(rows.filter((r) => r.description === LABEL).length, 1);
    assert.ok(!rows.some((r) => r.description === "Opening Cash Balance"));
    const back = net((d) => d >= "2026-10-10" && d < EFF); // 10 … 21 Oct
    assert.deepEqual({ cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd }, { cdf: STORED.cdf - back.cdf, usd: STORED.usd - back.usd });
    if (clean) assert.deepEqual({ cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd }, { cdf: 1_000_000 + 2_000 - 40_000 + 3_000, usd: 5_000 + 50 }, "(spelled out: 10–21 Oct net was −2,000 + 40,000 − 3,000 CDF and −50 USD)");
  });
  test("every approved movement 10–30 Oct appears exactly once (21 Oct and 22 Oct included, 9 Oct and 31 Oct excluded); pending / rejected / submitted never", async (t) => {
    if (!ok) return t.skip(why);
    const rows = (await getCashLedger({ from: FROM, to: TO_EXCL })).slice(1);
    assert.equal(rows.length, FIX.filter((x) => inPeriod(x.date)).length, "one row per eligible movement");
    assert.deepEqual(rows.map((r) => fmtDateInput(r.date)), FIX.filter((x) => inPeriod(x.date)).map((x) => x.date));
    assert.ok(!rows.filter((r) => r.description.includes(tag)).some((r) => [9_999, 9_998, 99, 77_777, 88_888, 1_000, 6_000].includes(r.outCdf + r.outUsd + r.inCdf + r.inUsd)), "no pending/rejected/submitted, nothing outside the range");
    assert.equal(rows.filter((r) => r.outCdf === 4_000).length, 1, "the 22 Oct movement is counted once");
  });
  test("USD and CDF reconcile independently: closing = opening + credits − debits = stored + net since 22 Oct (the Available Cash basis)", async (t) => {
    if (!ok) return t.skip(why);
    const rows = await getCashLedger({ from: FROM, to: TO_EXCL });
    const open = { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd }, last = { cdf: rows.at(-1)!.balanceCdf, usd: rows.at(-1)!.balanceUsd };
    const cr = credits(inPeriod), dr = debits(inPeriod);
    assert.deepEqual(last, { cdf: open.cdf + cr.cdf - dr.cdf, usd: open.usd + cr.usd - dr.usd });
    const since = net((d) => d >= EFF && d <= "2026-10-30");
    assert.deepEqual(last, { cdf: STORED.cdf + since.cdf, usd: STORED.usd + since.usd });
    if (clean) assert.deepEqual(last, { cdf: 1_000_000 - 4_000 - 5_000, usd: 5_000 - 70 + 300 }, "(spelled out)");
    // running balance walks row by row
    let c = open.cdf, u = open.usd; for (const r of rows.slice(1)) { c += r.inCdf - r.outCdf; u += r.inUsd - r.outUsd; assert.deepEqual({ cdf: r.balanceCdf, usd: r.balanceUsd }, { cdf: c, usd: u }); }
  });
  test("table, summary totals and every export source (print/PDF/Excel/CSV all call getReportTable) agree with the ledger", async (t) => {
    if (!ok) return t.skip(why);
    const ledger = await getCashLedger({ from: FROM, to: TO_EXCL });
    const table = await getReportTable("cash", parseReportFilters(new URLSearchParams({ from: "2026-10-10", to: "2026-10-30" })));
    assert.equal(table.rows.length, ledger.length);
    assert.equal(table.rows[0][1], LABEL); assert.equal(table.rows[0][0], fmtDate(FROM), "table's first row dated 10 Oct 2026");
    ledger.forEach((l, i) => assert.deepEqual(table.rows[i].slice(2), [l.inUsd, l.inCdf, l.outUsd, l.outCdf, l.balanceUsd, l.balanceCdf]));
    const cr = credits(inPeriod), dr = debits(inPeriod), last = ledger.at(-1)!;
    // totals row: [label, "", Debit USD(=cash in), Debit CDF, Credit USD(=cash out), Credit CDF, closing USD, closing CDF]
    assert.deepEqual(table.totals!.slice(2), [cr.usd, cr.cdf, dr.usd, dr.cdf, last.balanceUsd, last.balanceCdf]);
    assert.match(table.subtitle, /not Available Cash/, "labelled as a custom period");
  });
  test("changing From recalculates the opening; same-day, post-effective-date and empty periods keep the one opening row", async (t) => {
    if (!ok) return t.skip(why);
    const open = async (from: string, toExcl: string) => { const r = await getCashLedger({ from: D(from), to: D(toExcl) }); assert.equal(r[0].description, LABEL); assert.equal(r[0].date.getTime(), D(from).getTime()); return r; };
    const o = async (from: string, toExcl: string) => { const r = await open(from, toExcl); return { cdf: r[0].balanceCdf, usd: r[0].balanceUsd, closeCdf: r.at(-1)!.balanceCdf, closeUsd: r.at(-1)!.balanceUsd, n: r.length - 1 }; };
    const expectOpen = (from: string) => from <= EFF ? { cdf: STORED.cdf - net((d) => d >= from && d < EFF).cdf, usd: STORED.usd - net((d) => d >= from && d < EFF).usd } : { cdf: STORED.cdf + net((d) => d >= EFF && d < from).cdf, usd: STORED.usd + net((d) => d >= EFF && d < from).usd };
    for (const from of ["2026-10-01", "2026-10-09", "2026-10-10", "2026-10-11", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-30"]) {
      const r = await o(from, "2026-10-31"); const e = expectOpen(from);
      assert.deepEqual({ cdf: r.cdf, usd: r.usd }, e, `from ${from}`);
      const cl = net((d) => d >= EFF && d <= "2026-10-30");
      assert.deepEqual({ cdf: r.closeCdf, usd: r.closeUsd }, { cdf: STORED.cdf + cl.cdf, usd: STORED.usd + cl.usd }, `from ${from}: same closing`);
    }
    assert.equal((await o("2026-10-10", "2026-10-11")).n, 1, "same-day period: just the 10 Oct movement");
    assert.equal((await o("2026-10-11", "2026-10-12")).n, 0, "empty period still opens with the brought-forward row");
  });
});
