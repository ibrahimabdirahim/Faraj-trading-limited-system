// 2026-10-30 — Cash Flow opening balance with an Opening Cash Balance in effect. The stored amount is the company's ACTUAL cash on its effective date (schema:
// "we started with this much cash on this date"; Available Cash counts only from that date), so it already includes everything earlier:
//   • From AFTER the effective date → opening = stored + eligible movements in [effective, From)            (forward);
//   • From ON the effective date    → opening = exactly the stored amount, no second "Opening Cash Balance" row;
//   • From BEFORE it                → the period keeps its own start; opening = stored − net(eligible movements in [From, effective)) (rolled BACK), so the
//     earlier transactions are in the period once and are never added on top of the balance that already contains them; closing = Available Cash's basis.
// The expected figures below come from an independent oracle over the fixture list, not from the ledger. Needs the singleton Opening Cash Balance: a [test] one is
// created only if the database has none (otherwise the suite skips — a real one is never touched).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCashLedger } from "../lib/metrics";
import { noTestDatabase } from "./testDb";

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
let ok = false, why = "database not reachable"; const tag = `[test] cfo2 ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let openingId = "", catId = "", supplierId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
  if (await prisma.openingCashBalance.count()) { why = "an Opening Cash Balance already exists in this database — not touching it"; return; }
  openingId = (await prisma.openingCashBalance.create({ data: { amountCdf: 5_000, amountUsd: 100, effectiveDate: D("2026-08-10"), notes: tag } as never })).id;
  catId = (await prisma.expenseCategory.create({ data: { name: tag } })).id; supplierId = (await prisma.supplier.create({ data: { name: tag } })).id;
  const exp = (amount: number, date: string, o: { currency?: string; status?: string } = {}) => prisma.companyExpense.create({ data: { categoryId: catId, description: tag, amount, currency: o.currency ?? "CDF", status: o.status ?? "approved", date: D(date) } as never });
  await exp(111, "2026-08-01");                         // BEFORE the opening → superseded by it, never counted
  await exp(222, "2026-08-12");                         // after the opening
  await exp(4, "2026-08-14", { currency: "USD" });      // USD, its own balance
  await exp(7, "2026-08-03", { currency: "USD" });      // USD BEFORE the opening
  await exp(333, "2026-08-20");
  await exp(999, "2026-08-13", { status: "submitted" }); await exp(999, "2026-08-18", { status: "rejected" }); // never
  const pay = (amountCdf: number, date: string, status: string) => prisma.supplierPayment.create({ data: { supplierId, date: D(date), amountCdf, amountUsd: 0, exchangeRate: 2_500, status, locked: status === "approved" } as never });
  await pay(700, "2026-08-16", "approved"); await pay(5_555, "2026-08-17", "pending");
  ok = true;
});
after(async () => {
  if (await noTestDatabase()) return;
  await prisma.supplierPayment.deleteMany({ where: { supplierId } }); await prisma.companyExpense.deleteMany({ where: { description: tag } });
  if (catId) await prisma.expenseCategory.deleteMany({ where: { id: catId } }); if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
  if (openingId) await prisma.openingCashBalance.deleteMany({ where: { id: openingId } });
  await prisma.$disconnect();
});

const END = D("2026-09-01");
type Rows = Awaited<ReturnType<typeof getCashLedger>>;
const LABEL = "Opening Balance (Balance Brought Forward)";
const carry = (rows: Rows) => (rows[0]?.description === LABEL ? { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd } : null);
const last = (rows: Rows) => ({ cdf: rows.at(-1)?.balanceCdf ?? 0, usd: rows.at(-1)?.balanceUsd ?? 0 });
const move = (rows: Rows) => rows.reduce((a, r) => ({ cdf: a.cdf + r.inCdf - r.outCdf, usd: a.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });
// ---- independent oracle: every ELIGIBLE (approved) movement of the fixture, signed (debits negative) ----
const EFF = "2026-08-10", STORED = { cdf: 5_000, usd: 100 };
const FIX: { date: string; cdf: number; usd: number }[] = [
  { date: "2026-08-01", cdf: -111, usd: 0 }, { date: "2026-08-03", cdf: 0, usd: -7 },
  { date: "2026-08-12", cdf: -222, usd: 0 }, { date: "2026-08-14", cdf: 0, usd: -4 }, { date: "2026-08-16", cdf: -700, usd: 0 }, { date: "2026-08-20", cdf: -333, usd: 0 },
]; // (the submitted 999 / rejected 999 / pending 5,555 are deliberately NOT here)
const sum = (f: (d: string) => boolean) => FIX.filter((x) => f(x.date)).reduce((a, x) => ({ cdf: a.cdf + x.cdf, usd: a.usd + x.usd }), { cdf: 0, usd: 0 });
const expOpening = (from: string) => {
  if (from === EFF) return STORED;
  if (from < EFF) { const n = sum((d) => d >= from && d < EFF); return { cdf: STORED.cdf - n.cdf, usd: STORED.usd - n.usd }; }
  const n = sum((d) => d >= EFF && d < from); return { cdf: STORED.cdf + n.cdf, usd: STORED.usd + n.usd };
};

describe("Opening Cash Balance in effect (10 Aug): the first row is the true balance immediately before the selected From date", () => {
  test("every From/To combination — before, on, after the effective date; same-day; cross-month; empty; future; boundaries; repeated changes — matches the independent oracle", async (t) => {
    if (!ok) return t.skip(why);
    const froms = ["2026-07-01", "2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04", "2026-08-09", "2026-08-10", "2026-08-11", "2026-08-12", "2026-08-13", "2026-08-14", "2026-08-15", "2026-08-16", "2026-08-17", "2026-08-20", "2026-08-21", "2026-08-31"];
    const tos = ["2026-08-02", "2026-08-12", "2026-08-13", "2026-08-16", "2026-08-17", "2026-08-21", "2026-09-01"]; // exclusive upper bounds (To day = bound − 1)
    for (const from of froms) for (const to of tos) {
      if (to <= from) continue;
      const rows = await getCashLedger({ from: D(from), to: D(to) });
      const tag2 = `${from} → ${to}`;
      assert.equal(rows.filter((r) => r.description === LABEL).length, 1, `${tag2}: exactly one brought-forward row`);
      assert.equal(rows[0].description, LABEL, `${tag2}: it is the FIRST row`);
      assert.equal(rows[0].date.getTime(), D(from).getTime(), `${tag2}: dated the selected From`);
      assert.ok(!rows.some((r) => r.description === "Opening Cash Balance"), `${tag2}: stored opening never a movement row`);
      assert.ok(rows.slice(1).every((r) => r.date >= D(from) && r.date < D(to)), `${tag2}: every row inside the selected range`);
      const open = expOpening(from), inPeriod = sum((d) => d >= from && d < to);
      assert.deepEqual(carry(rows), open, `${tag2}: opening`);
      assert.deepEqual(move(rows.slice(1)), inPeriod, `${tag2}: period movements (each eligible transaction once; pending/rejected never)`);
      assert.deepEqual(last(rows), { cdf: open.cdf + inPeriod.cdf, usd: open.usd + inPeriod.usd }, `${tag2}: closing = opening + credits − debits, per currency`);
    }
  });
  test("a start BEFORE the effective date closes on the same figure as a start ON it (Available Cash basis) — earlier transactions are inside the period, not double-counted", async (t) => {
    if (!ok) return t.skip(why);
    for (const from of ["2026-07-01", "2026-08-01", "2026-08-05", "2026-08-10"]) assert.deepEqual(last(await getCashLedger({ from: D(from), to: END })), { cdf: 3_745, usd: 96 }, from);
  });
  test("same-day period, empty period and future period still lead with the brought-forward row", async (t) => {
    if (!ok) return t.skip(why);
    const one = await getCashLedger({ from: D("2026-08-12"), to: D("2026-08-13") });
    assert.deepEqual(one.map((r) => r.description === LABEL ? "BF" : r.outCdf), ["BF", 222]);
    const empty = await getCashLedger({ from: D("2026-08-17"), to: D("2026-08-18") });
    assert.deepEqual(empty.map((r) => r.description), [LABEL]);
    assert.deepEqual(carry(empty), expOpening("2026-08-17"));
    const fut = await getCashLedger({ from: D("2030-01-01"), to: D("2030-01-02") });
    assert.equal(fut[0].description, LABEL); assert.equal(fut[0].date.getTime(), D("2030-01-01").getTime());
  });
  test("a branch- or supplier-scoped book has no opening row, is never rolled back and its first row carries only its own earlier rows", async (t) => {
    if (!ok) return t.skip(why);
    const scoped = await getCashLedger({ from: D("2026-08-01"), to: END, supplierId });
    assert.ok(!scoped.some((r) => r.description === "Opening Cash Balance"));
    assert.deepEqual(carry(scoped), { cdf: 0, usd: 0 }, "the company opening does not leak into a supplier's book");
    assert.ok(scoped.some((r) => r.outCdf === 700), "the supplier's own approved payment is in its book");
    const later = await getCashLedger({ from: D("2026-08-17"), to: END, supplierId });
    assert.deepEqual(carry(later), { cdf: -700, usd: 0 }, "its earlier approved payment is carried; the company opening is not");
  });
});
