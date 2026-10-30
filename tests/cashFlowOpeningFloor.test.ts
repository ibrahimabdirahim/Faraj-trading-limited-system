// 2026-10-30 — Cash Flow opening balance, with an Opening Cash Balance in effect. The company cash book STARTS at that balance's effective date (it already
// stands for everything before it), so:
//   • a period starting AFTER it opens with that balance + every eligible approved movement since it (the "Balance brought forward" row);
//   • a period starting BEFORE it is clamped to start at it — the earlier transactions are NOT added on top of the balance they are already inside, which is
//     what used to make such a report close on a figure that disagreed with Available Cash;
//   • a transaction on the start day is counted once, pending/rejected movements never, CDF and USD apart; opening + net movement = closing every time.
// Needs the singleton Opening Cash Balance: the test creates a [test] one only if the database has none (otherwise it skips — never touches a real one).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCashLedger } from "../lib/metrics";

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ok = false, why = "database not reachable"; const tag = `[test] cfo2 ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let openingId = "", catId = "", supplierId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
  if (await prisma.openingCashBalance.count()) { why = "an Opening Cash Balance already exists in this database — not touching it"; return; }
  openingId = (await prisma.openingCashBalance.create({ data: { amountCdf: 5_000, amountUsd: 0, effectiveDate: D("2026-08-10"), notes: tag } as never })).id;
  catId = (await prisma.expenseCategory.create({ data: { name: tag } })).id; supplierId = (await prisma.supplier.create({ data: { name: tag } })).id;
  const exp = (amount: number, date: string, o: { currency?: string; status?: string } = {}) => prisma.companyExpense.create({ data: { categoryId: catId, description: tag, amount, currency: o.currency ?? "CDF", status: o.status ?? "approved", date: D(date) } as never });
  await exp(111, "2026-08-01");                         // BEFORE the opening → superseded by it, never counted
  await exp(222, "2026-08-12");                         // after the opening
  await exp(4, "2026-08-14", { currency: "USD" });      // USD, its own balance
  await exp(333, "2026-08-20");
  await exp(999, "2026-08-13", { status: "submitted" }); await exp(999, "2026-08-18", { status: "rejected" }); // never
  const pay = (amountCdf: number, date: string, status: string) => prisma.supplierPayment.create({ data: { supplierId, date: D(date), amountCdf, amountUsd: 0, exchangeRate: 2_500, status, locked: status === "approved" } as never });
  await pay(700, "2026-08-16", "approved"); await pay(5_555, "2026-08-17", "pending");
  ok = true;
});
after(async () => {
  await prisma.supplierPayment.deleteMany({ where: { supplierId } }); await prisma.companyExpense.deleteMany({ where: { description: tag } });
  if (catId) await prisma.expenseCategory.deleteMany({ where: { id: catId } }); if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
  if (openingId) await prisma.openingCashBalance.deleteMany({ where: { id: openingId } });
  await prisma.$disconnect();
});

const END = D("2026-09-01");
const ledger = (from: string | undefined) => getCashLedger({ from: from ? D(from) : undefined, to: END });
type Rows = Awaited<ReturnType<typeof ledger>>;
const carry = (rows: Rows) => (rows[0]?.description === "Balance brought forward" ? { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd } : null);
const net = (rows: Rows) => rows.reduce((a, r) => ({ cdf: a.cdf + r.inCdf - r.outCdf, usd: a.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });
const last = (rows: Rows) => ({ cdf: rows.at(-1)?.balanceCdf ?? 0, usd: rows.at(-1)?.balanceUsd ?? 0 });
// 5,000 opening − 222 (12 Aug) − 700 supplier (16 Aug) − 333 (20 Aug) = 3,745 CDF ; −4 USD (14 Aug). Pending/rejected/pre-opening movements are in none of it.
const CLOSING = { cdf: 3_745, usd: -4 };

describe("Opening Cash Balance in effect (10 Aug): every start date closes on the same balance", () => {
  test("a start date BEFORE the opening is clamped to it — the 1 Aug expense is not added on top of the balance that already includes it", async (t) => {
    if (!ok) return t.skip(why);
    for (const from of ["2026-07-01", "2026-08-01", "2026-08-10"]) { // (a call with NO start at all is the unclamped full history — unchanged)
      const rows = await ledger(from);
      assert.equal(carry(rows), null, `${from ?? "no start"}: nothing precedes the opening`);
      assert.equal(rows.filter((r) => r.description === "Opening Cash Balance").length, 1, "the opening row appears exactly once");
      assert.ok(!rows.some((r) => r.outCdf === 111), "the pre-opening 111 is not counted");
      assert.deepEqual(last(rows), CLOSING, `${from ?? "no start"}: closing`);
      assert.deepEqual(net(rows), CLOSING, "opening row + movements = closing");
    }
  });
  test("a start date AFTER the opening brings the opening and every eligible movement since it forward; same-day transactions count once; no activity = just the carried balance", async (t) => {
    if (!ok) return t.skip(why);
    const cases: [string, { cdf: number; usd: number }][] = [
      ["2026-08-11", { cdf: 5_000, usd: 0 }],
      ["2026-08-12", { cdf: 5_000, usd: 0 }],     // the 12 Aug expense is ON the start day: in the period, not in the carry
      ["2026-08-13", { cdf: 4_778, usd: 0 }],     // the submitted 999 changes nothing
      ["2026-08-15", { cdf: 4_778, usd: -4 }],    // USD kept apart
      ["2026-08-17", { cdf: 4_078, usd: -4 }],    // after the approved 700; the pending 5,555 never counts
      ["2026-08-20", { cdf: 4_078, usd: -4 }],
      ["2026-08-21", CLOSING],                    // after the last movement
      ["2026-08-31", CLOSING],                    // a period with no activity at all
    ];
    for (const [from, open] of cases) {
      const rows = await ledger(from);
      assert.deepEqual(carry(rows), open, `${from}: opening`);
      assert.deepEqual(last(rows), CLOSING, `${from}: closing`);
      const n = net(rows); assert.deepEqual({ cdf: open.cdf + n.cdf, usd: open.usd + n.usd }, CLOSING, `${from}: opening + net movement = closing`);
    }
    assert.equal((await ledger("2026-08-31")).length, 1, "only the carried balance is shown");
  });
  test("a branch- or supplier-scoped book has no opening row and is never clamped", async (t) => {
    if (!ok) return t.skip(why);
    const scoped = await getCashLedger({ from: D("2026-08-01"), to: END, supplierId });
    assert.ok(!scoped.some((r) => r.description === "Opening Cash Balance"));
    assert.ok(scoped.some((r) => r.outCdf === 700), "the supplier's own approved payment is in its book");
  });
});
