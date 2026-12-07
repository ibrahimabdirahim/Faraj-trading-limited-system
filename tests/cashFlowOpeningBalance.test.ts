// 2026-10-29 — Cash Flow Report: a period opens with the balance accumulated BEFORE its start date; closing = opening + inflows − outflows.
// Supplier-scoped ledgers isolate the fixture from the shared database's real cash movements (a scoped ledger has no other rows), and a
// second test checks the unscoped book by differences. [test]-tagged rows, removed after; skipped unless DATABASE_URL is a local test DB.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCashLedger } from "../lib/metrics";
import { noTestDatabase } from "./testDb";

let ok = false, skip = "database not reachable";
const tag = `[test] cfo ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let supplierId = "";
// The shared database holds real cash before 2031 (and a supplier-scoped ledger still carries the unscoped Daily Report rows), so every
// figure below is the fixture's effect ON TOP OF a BASE read first: the balance on 2031-03-01, before any fixture row.
let base = { cdf: 0, usd: 0 };
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const ids: string[] = [];

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  const mk = async (date: string, o: { cdf?: number; usd?: number; status?: string; kind?: string }) =>
    ids.push((await prisma.supplierPayment.create({ data: { supplierId, date: D(date), amountCdf: o.cdf ?? 0, amountUsd: o.usd ?? 0, status: o.status ?? "approved", kind: o.kind ?? "payment" } as never })).id);
  await mk("2031-03-05", { cdf: 100 });                       // out 100 CDF
  await mk("2031-03-10", { cdf: 200, usd: 50 });              // same day: out 200 CDF + 50 USD
  await mk("2031-03-10", { cdf: 30, kind: "receive_cash" });  // same day: IN 30 CDF
  await mk("2031-03-12", { cdf: 999, status: "pending" });    // pending → never counts
  await mk("2031-03-20", { cdf: 400 });                       // out 400 CDF
  base = last(await ledger(undefined, "2031-03-01"));
  ok = true;
});
after(async () => {
  if (await noTestDatabase()) return;
  await prisma.supplierPayment.deleteMany({ where: { id: { in: ids } } });
  if (supplierId) await prisma.supplier.delete({ where: { id: supplierId } }).catch(() => {});
  await prisma.$disconnect();
});

function ledger(from: string | undefined, to: string) { return getCashLedger({ from: from ? D(from) : undefined, to: D(to), supplierId }); }
function last(rows: Awaited<ReturnType<typeof ledger>>) { return rows.length ? { cdf: rows.at(-1)!.balanceCdf, usd: rows.at(-1)!.balanceUsd } : { cdf: 0, usd: 0 }; }
const plus = (a: { cdf: number; usd: number }, b: { cdf: number; usd: number }) => ({ cdf: a.cdf + b.cdf, usd: a.usd + b.usd });
const opening = (rows: Awaited<ReturnType<typeof ledger>>) => rows[0]?.description === "Opening Balance (Balance Brought Forward)" ? { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd } : { cdf: 0, usd: 0 };
const net = (rows: Awaited<ReturnType<typeof ledger>>) => rows.reduce((a, r) => ({ cdf: a.cdf + r.inCdf - r.outCdf, usd: a.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });

describe("a period opens with everything before its start date", () => {
  test("several historical start dates: the opening balance follows the start date; opening + net = closing every time", async (t) => {
    if (!ok) return t.skip(skip);
    const cases: [string, { cdf: number; usd: number }][] = [
      ["2031-03-01", { cdf: 0, usd: 0 }],        // before everything: nothing to carry
      ["2031-03-05", { cdf: 0, usd: 0 }],        // the first transaction's own day is IN the period, not the opening
      ["2031-03-06", { cdf: -100, usd: 0 }],
      ["2031-03-10", { cdf: -100, usd: 0 }],     // same-day transactions belong to the period
      ["2031-03-11", { cdf: -270, usd: -50 }],   // −100 −200 +30 ; −50 USD
      ["2031-03-13", { cdf: -270, usd: -50 }],   // the pending 999 on the 12th changes nothing
      ["2031-03-20", { cdf: -270, usd: -50 }],
      ["2031-03-21", { cdf: -670, usd: -50 }],   // after the last transaction: no activity, opening only
    ];
    const end = "2031-03-31";
    const closingAll = last(await ledger(undefined, end));
    assert.deepEqual(closingAll, plus(base, { cdf: -670, usd: -50 }), "the whole book: base −100 −200 +30 −400, pending excluded");
    for (const [from, open] of cases) {
      const rows = await ledger(from, end);
      assert.deepEqual(opening(rows), plus(base, open), `opening for a period starting ${from}`);
      const n = net(rows);
      assert.deepEqual(last(rows), plus(plus(base, open), n), `${from}: opening + net movement = closing`);
      assert.deepEqual(last(rows), closingAll, `${from}: every start date closes on the same balance (nothing lost, nothing counted twice)`);
    }
  });

  test("boundaries: a transaction dated on the start day is counted once (in the period); the end day is exclusive; no activity = just the carried balance", async (t) => {
    if (!ok) return t.skip(skip);
    const a = await ledger("2031-03-10", "2031-03-11");           // exactly one day
    assert.equal(a.filter((r) => r.description !== "Opening Balance (Balance Brought Forward)" && r.date.getTime() === D("2031-03-10").getTime()).length, 2, "the 2 same-day rows (a payment and a receipt), once each");
    assert.deepEqual(opening(a), plus(base, { cdf: -100, usd: 0 })); assert.deepEqual(last(a), plus(base, { cdf: -270, usd: -50 }));
    const b = await ledger("2031-03-10", "2031-03-10");           // empty window (to exclusive = from)
    assert.deepEqual(b.map((r) => r.description), ["Opening Balance (Balance Brought Forward)"], "nothing in the window → only the brought-forward row");
    assert.deepEqual(last(b), plus(base, { cdf: -100, usd: 0 }));
    const c = await ledger("2031-03-14", "2031-03-19");           // quiet period between two transactions
    assert.equal(c.length, 1); assert.deepEqual(last(c), plus(base, { cdf: -270, usd: -50 }));
    assert.deepEqual(c[0].description, "Opening Balance (Balance Brought Forward)");
    const d = await ledger("2031-03-21", "2031-03-31");           // after all activity
    assert.deepEqual([d.length, last(d)], [1, plus(base, { cdf: -670, usd: -50 })]);
  });

  test("moving the start date moves the opening by exactly the net of the days in between (unscoped book, by differences)", async (t) => {
    if (!ok) return t.skip(skip);
    const book = async (from: string) => getCashLedger({ from: D(from), to: D("2031-04-01") });
    const [s1, s2] = [await book("2031-03-01"), await book("2031-03-11")];
    const between = await getCashLedger({ from: D("2031-03-01"), to: D("2031-03-11") });
    // closing of the whole period is the same whichever start date is chosen
    assert.deepEqual(last(s1), last(s2));
    const open = (rows: typeof s1) => rows[0]?.description === "Opening Balance (Balance Brought Forward)" ? { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd } : { cdf: 0, usd: 0 };
    const nb = net(between.filter((r) => r.description !== "Opening Balance (Balance Brought Forward)"));
    assert.deepEqual({ cdf: open(s2).cdf - open(s1).cdf, usd: open(s2).usd - open(s1).usd }, nb, "opening(S2) − opening(S1) = the net of [S1, S2)");
  });
});
