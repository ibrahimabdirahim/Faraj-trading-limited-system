// 2026-10-30 (TRUE NET BALANCE) — Outstanding = approved obligations − approved payments (obligation payments AND Other payments, in full); positive = owed to the
// driver, zero = settled, NEGATIVE = overpaid (driver credit), never capped. Last test below pins it across driver / company / Transport Report / General Report.
// 2026-10-30 — transport ledger audit: obligation ↔ payment relationships, per driver and per currency, through the REAL server actions on the local
// test database. Expected figures are an independent oracle over the fixtures (Σ obligations − Σ approved payments per driver/currency), never read back
// from the code under test. Every company-wide figure is a DELTA from a baseline taken first (the shared dev DB holds real data). Covers: multiple drivers
// and obligations, currency separation, pending / duplicate / partial / full / excess, repeated approval (sequential AND concurrent), reapproval after
// unapprove, a payment on an unapproved dispatch's obligation, unapproving a dispatch that has an approved payment (incl. racing the payment's approval),
// concurrent line-transport saves (one obligation per source), an unmatched (unlinked) obligation, and the dispatch's captured exchange rate staying put.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportBalance, foldTransportByDriver, foldTransportTotals, getTransportOpeningBalances, getDriverOtherPayments, foldDriverOtherPayments, applyDriverOpeningBalance } from "../lib/transport";
import { syncLineTransport } from "../lib/lineTransport";
import { totalsOf, grossTotals } from "./helpers/transportReport";
import { getTransportPaymentsTotal } from "../lib/metrics";
import { ensureFinanceRate } from "./testDb";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const getReportTable = (slug: string, f: object) => (require("../lib/reports") as typeof import("../lib/reports")).getReportTable(slug as never, f as never);

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let ready = false, skip = "database not reachable";
const tag = `[test] tla ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let userId = "", declarerId = "";
const driverIds: string[] = [], dispatchIds: string[] = [], transportIds: string[] = [];
let dropRate = async () => {};
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  userId = (await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } })).id;
  for (const [module, action] of [["suppliers", "view"], ["suppliers", "create"], ["suppliers", "edit"], ["suppliers", "approve"], ["suppliers", "delete"], ["inventory", "view"], ["inventory", "edit"], ["inventory", "approve"]]) await prisma.userPermission.create({ data: { userId, module, action, allowed: true } });
  token = `${tag}-tok`;
  await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
  if (driverIds.length) await prisma.driverPayment.deleteMany({ where: { driverId: { in: driverIds } } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transportId: { in: transportIds } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { OR: [{ id: { in: transportIds } }, { dispatchId: { in: dispatchIds } }] } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
  if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {});
  if (driverIds.length) await prisma.driver.deleteMany({ where: { id: { in: driverIds } } }).catch(() => {});
  if (userId) {
    await prisma.companyExpense.deleteMany({ where: { sourceType: "transportPayment", createdById: userId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { userId } }); await prisma.notification.deleteMany({ where: { type: "transport-payment-pending", createdAt: { gte: new Date(Date.now() - 3_600_000) } } }).catch(() => {});
    await prisma.session.deleteMany({ where: { userId } }); await prisma.userPermission.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

let n = 0;
async function driver() { const d = await prisma.driver.create({ data: { name: `${tag} drv${++n}`, driverNo: `T-${Date.now()}-${n}` } }); driverIds.push(d.id); return d; }
async function dispatch(driverId: string, status = "approved", rate: number | null = null) {
  const d = await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: "x", driverNo: "n", date: new Date("2026-08-01"), status, locked: status === "approved", ...(rate ? { exchangeRate: rate } : {}) } as never });
  dispatchIds.push(d.id); return d;
}
async function obligation(dispatchId: string | null, amount: number, currency: "CDF" | "USD", lineAllocated = false) {
  const t = await prisma.transport.create({ data: { ...(dispatchId ? { dispatchId } : {}), transporterName: "x", amount, currency, date: new Date("2026-08-01"), lineAllocated } }); transportIds.push(t.id); return t.id;
}
const pay = (transportId: string, amount: number, currency: "CDF" | "USD") => A().createTransportPayment({ transportId, amount, currency, date: "2026-09-01", method: "Cash" }) as Promise<{ ok: boolean; id?: string; error?: string }>;
const approve = (id: string) => A().approveTransportPayment(id) as Promise<{ ok: boolean; error?: string }>;
const unapprove = (id: string) => A().unapproveTransportPayment(id) as Promise<{ ok: boolean; error?: string }>;
// What a driver is owed per currency, independently: Σ obligation − Σ approved payments (only approved dispatches count).
async function oracle(driverId: string, currency: "CDF" | "USD") {
  const ts = await prisma.transport.findMany({ where: { currency, dispatch: { driverId, status: "approved" } }, include: { payments: true } });
  const others = await prisma.driverPayment.findMany({ where: { driverId, currency, status: "approved" } });
  return ts.reduce((a, t) => a + t.amount - t.payments.filter((p) => p.status === "approved").reduce((b, p) => b + p.amount, 0), 0) - others.reduce((a, p) => a + p.amount, 0);
}
async function readerFor(driverId: string, currency: "CDF" | "USD") {
  const rows = await getTransportPayableRows();
  const other = foldDriverOtherPayments(await getDriverOtherPayments());
  const fold = applyDriverOpeningBalance(foldTransportByDriver(rows).filter((t) => t.driverId === driverId), null, { id: driverId, name: "", driverNo: "" }, other);
  return fold.find((t) => t.currency === currency)?.outstanding ?? 0;
}
const companyOutstanding = async (c: "CDF" | "USD") => foldTransportTotals(await getTransportPayableRows(), await getTransportOpeningBalances(), foldDriverOtherPayments(await getDriverOtherPayments())).find((t) => t.currency === c)?.outstanding ?? 0;

describe("transport ledger: per driver, per obligation, per currency", () => {
  test("two drivers, several obligations, both currencies: each payment reduces only its own driver / obligation / currency; fully paid = 0; excess refused; readers = oracle", async (t) => {
    if (!ready) return t.skip(skip);
    const baseCo = { cdf: await companyOutstanding("CDF"), usd: await companyOutstanding("USD") };
    const baseBal = await getTransportBalance();
    const baseCash = await getTransportPaymentsTotal();
    const a = await driver(), b = await driver();
    const da1 = await dispatch(a.id), da2 = await dispatch(a.id), db1 = await dispatch(b.id);
    const a1 = await obligation(da1.id, 10_000, "CDF", true), a2 = await obligation(da2.id, 5_000, "CDF", true), a3 = await obligation(da1.id, 200, "USD");
    const b1 = await obligation(db1.id, 7_000, "CDF", true);
    const check = async (label: string, exp: { aCdf: number; aUsd: number; bCdf: number; cash: number }) => {
      assert.equal(await oracle(a.id, "CDF"), exp.aCdf, `${label}: oracle A CDF`); assert.equal(await readerFor(a.id, "CDF"), exp.aCdf, `${label}: reader A CDF`);
      assert.equal(await oracle(a.id, "USD"), exp.aUsd); assert.equal(await readerFor(a.id, "USD"), exp.aUsd, `${label}: reader A USD (never blended with CDF)`);
      assert.equal(await oracle(b.id, "CDF"), exp.bCdf); assert.equal(await readerFor(b.id, "CDF"), exp.bCdf, `${label}: reader B CDF — A's payments never touch B`);
      assert.equal((await companyOutstanding("CDF")) - baseCo.cdf, exp.aCdf + exp.bCdf, `${label}: company CDF outstanding = Σ drivers`);
      assert.equal((await companyOutstanding("USD")) - baseCo.usd, exp.aUsd, `${label}: company USD outstanding`);
      assert.equal((await getTransportBalance()).cdf - baseBal.cdf, -(exp.aCdf + exp.bCdf), `${label}: Dashboard / General Report transport balance (payable shown negative)`);
      assert.equal((await getTransportPaymentsTotal()).cdf - baseCash.cdf, exp.cash, `${label}: cash out`);
    };
    await check("unpaid", { aCdf: 15_000, aUsd: 200, bCdf: 7_000, cash: 0 });
    const p1 = await pay(a1, 4_000, "CDF"); assert.ok(p1.ok, p1.error);
    await check("pending moves nothing", { aCdf: 15_000, aUsd: 200, bCdf: 7_000, cash: 0 });
    assert.ok((await approve(p1.id!)).ok);
    await check("A's obligation 1 partially paid", { aCdf: 11_000, aUsd: 200, bCdf: 7_000, cash: 4_000 });
    const rows = await getTransportPayableRows();
    assert.deepEqual([a1, a2].map((id) => rows.find((r) => r.id === id)!.outstanding), [6_000, 5_000], "only obligation 1 reduced");
    const p2 = await pay(a3, 200, "USD"); assert.ok((await approve(p2.id!)).ok);
    await check("A's USD obligation fully paid", { aCdf: 11_000, aUsd: 0, bCdf: 7_000, cash: 4_000 });
    assert.equal((await pay(a3, 1, "USD")).ok, false, "excess on a fully paid obligation is refused, not silently capped or reassigned");
    assert.equal((await pay(a1, 6_001, "CDF")).ok, false, "excess over the remaining amount is refused");
    assert.equal((await pay(a2, 100, "USD")).ok, false, "a USD payment cannot reduce a CDF obligation");
    const p3 = await pay(b1, 7_000, "CDF"); assert.ok((await approve(p3.id!)).ok);
    await check("B fully paid", { aCdf: 11_000, aUsd: 0, bCdf: 0, cash: 11_000 });
    assert.equal(rows.length > 0 && (await getTransportPayableRows()).find((r) => r.id === b1)!.status, "paid");
  });

  test("repeated approval — sequential and CONCURRENT — deducts once; unapprove reverses; reapproval counts once again", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await driver(); const dp = await dispatch(d.id); const tr = await obligation(dp.id, 9_000, "CDF", true);
    const p = await pay(tr, 3_000, "CDF"); assert.ok(p.ok);
    const [x, y] = await Promise.all([approve(p.id!), approve(p.id!)]);
    assert.equal([x.ok, y.ok].filter(Boolean).length, 1, "exactly one of two simultaneous approvals wins");
    assert.equal(await readerFor(d.id, "CDF"), 6_000);
    assert.equal((await approve(p.id!)).ok, false);
    assert.equal(await readerFor(d.id, "CDF"), 6_000, "still deducted once");
    assert.ok((await unapprove(p.id!)).ok); assert.equal(await readerFor(d.id, "CDF"), 9_000, "unapprove restores the obligation");
    assert.equal((await unapprove(p.id!)).ok, false, "only an approved payment can be unapproved");
    assert.ok((await approve(p.id!)).ok); assert.equal(await readerFor(d.id, "CDF"), 6_000, "reapproval deducts once");
    assert.equal(await oracle(d.id, "CDF"), 6_000);
  });

  test("an unapproved dispatch's obligation is no obligation: not counted, cannot be paid; unapproving a dispatch with an approved payment is refused; a payment approval racing the unapprove can never leave both", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await driver();
    const pend = await dispatch(d.id, "pending"); const tp = await obligation(pend.id, 4_000, "CDF", true);
    assert.equal(await readerFor(d.id, "CDF"), 0, "pending dispatch: nothing owed");
    assert.equal((await pay(tp, 100, "CDF")).ok, false, "cannot pay a not-yet-approved dispatch's transport");
    // approved dispatch with a payment
    const ap = await dispatch(d.id); const ta = await obligation(ap.id, 4_000, "CDF", true);
    const p = await pay(ta, 1_000, "CDF"); assert.ok((await approve(p.id!)).ok);
    const un = await A().unapproveDeclarerDispatch(ap.id) as { ok: boolean; error?: string };
    assert.equal(un.ok, false, "refused while an approved payment exists"); assert.match(un.error ?? "", /approved transport payment/i);
    assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: ap.id } })).status, "approved");
    // the race: payment approval vs dispatch unapprove, repeated — the end state is never "dispatch pending AND payment approved"
    for (let i = 0; i < 4; i++) {
      const r = await dispatch(d.id); const tr = await obligation(r.id, 2_000, "CDF", true);
      const q = await pay(tr, 500, "CDF"); assert.ok(q.ok);
      await Promise.all([approve(q.id!), A().unapproveDeclarerDispatch(r.id)]);
      const [disp, pay2] = await Promise.all([prisma.declarerDispatch.findUniqueOrThrow({ where: { id: r.id } }), prisma.transportPayment.findUniqueOrThrow({ where: { id: q.id! } })]);
      assert.ok(!(disp.status === "pending" && pay2.status === "approved"), `run ${i}: dispatch ${disp.status} / payment ${pay2.status}`);
    }
  });

  test("concurrent saves of the same source's line transport create ONE obligation (never a duplicate)", async (t) => {
    if (!ready) return t.skip(skip);
    const d = await driver(); const dp = await dispatch(d.id, "pending");
    const save = () => prisma.$transaction((tx) => syncLineTransport(tx, { dispatchId: dp.id }, 6_000, { currency: "CDF", transporterName: "x" }, new Date("2026-08-01"), userId));
    await Promise.all([save(), save(), save()]);
    const rows = await prisma.transport.findMany({ where: { dispatchId: dp.id, lineAllocated: true } });
    assert.equal(rows.length, 1, "one line-allocated obligation per source"); assert.equal(rows[0].amount, 6_000);
    await prisma.transport.deleteMany({ where: { dispatchId: dp.id } });
  });

  test("an unmatched (unlinked) obligation is flagged as unlinked, reduces nobody's driver balance, and its payment still shows in the company totals once; the dispatch's captured exchange rate never moves", async (t) => {
    if (!ready) return t.skip(skip);
    const baseCo = await companyOutstanding("CDF");
    const d = await driver(); const dp = await dispatch(d.id, "approved", 2_800); const own = await obligation(dp.id, 1_000, "CDF", true);
    const orphan = await obligation(null, 3_000, "CDF");
    const row = (await getTransportPayableRows()).find((r) => r.id === orphan)!;
    assert.equal(row.sourceType, "unlinked"); assert.equal(row.driverId, null, "never attributed to a driver by guesswork");
    const p = await pay(orphan, 500, "CDF"); assert.ok((await approve(p.id!)).ok);
    assert.equal(await readerFor(d.id, "CDF"), 1_000, "the driver's own obligation is untouched by the orphan's payment");
    assert.equal((await companyOutstanding("CDF")) - baseCo, 1_000 + 2_500, "company total = driver obligation + orphan remainder, each counted once");
    const q = await pay(own, 400, "CDF"); assert.ok((await approve(q.id!)).ok);
    assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dp.id } })).exchangeRate, 2_800, "the dispatch's captured rate is a historical snapshot — payments never rewrite it");
    assert.equal(await readerFor(d.id, "CDF"), 600);
  });

  test("TRUE NET BALANCE: positive → zero → negative (never capped) with Other payments; pending/duplicate/other-driver/other-currency payments change nothing; driver, company, Transport Report and General Report all agree", async (t) => {
    if (!ready) return t.skip(skip);
    const base = { cdf: await companyOutstanding("CDF"), usd: await companyOutstanding("USD"), bal: await getTransportBalance(), rep: await getReportTable("transport", {}) };
    const x = await driver(), y = await driver();
    const dx = await dispatch(x.id), dy = await dispatch(y.id);
    const tx1 = await obligation(dx.id, 1_000, "CDF", true), ty1 = await obligation(dy.id, 800, "CDF", true), ty2 = await obligation(dy.id, 50, "USD");
    const otherPay = async (driverId: string, amount: number, currency: "CDF" | "USD", notes: string) => { const c = await A().createDriverPayment({ driverId, amount, currency, date: "2026-09-02", method: "Cash", notes }) as { ok: boolean; id: string; error?: string }; assert.ok(c.ok, c.error); return c.id; };
    const check = async (label: string, e: { xCdf: number; yCdf: number; yUsd: number }) => {
      for (const [d, c, v] of [[x.id, "CDF", e.xCdf], [y.id, "CDF", e.yCdf], [y.id, "USD", e.yUsd]] as const) {
        assert.equal(await oracle(d, c), v, `${label}: oracle`); assert.equal(await readerFor(d, c), v, `${label}: driver reader ${c}`);
      }
      assert.equal((await companyOutstanding("CDF")) - base.cdf, e.xCdf + e.yCdf, `${label}: company CDF`); assert.equal((await companyOutstanding("USD")) - base.usd, e.yUsd, `${label}: company USD`);
      const bal = await getTransportBalance();
      assert.equal(bal.cdf - base.bal.cdf + 0, -(e.xCdf + e.yCdf) + 0, `${label}: General Report / Dashboard transport balance`); assert.equal(bal.usd - base.bal.usd + 0, -e.yUsd + 0);
      const rep = await getReportTable("transport", {});
      // 2026-11-19: the simplified report — ONE Outstanding cell per TOTAL row, amounts with their currency ("1,000 FC · $50.00")
      const tr = totalsOf(rep), tb = totalsOf(base.rep);
      assert.equal(tr.outstanding.CDF - tb.outstanding.CDF, e.xCdf + e.yCdf, `${label}: Transport Report outstanding CDF`);
      assert.equal(tr.outstanding.USD - tb.outstanding.USD, e.yUsd, `${label}: Transport Report outstanding USD`);
      // Cost − Paid = Outstanding on the TOTAL row itself (Cost = obligations + driver openings, Paid = Transport + Other payments)
      const g = await grossTotals(); assert.ok(Math.abs(g.cost.CDF - g.paid.CDF - tr.outstanding.CDF) < 0.5 && Math.abs(g.cost.USD - g.paid.USD - tr.outstanding.USD) < 0.005, `${label}: report totals reconcile`);
    };
    await check("unpaid (positive)", { xCdf: 1_000, yCdf: 800, yUsd: 50 });
    const pend = await otherPay(x.id, 300, "CDF", "advance"); // pending: nothing
    await check("pending Other payment changes nothing", { xCdf: 1_000, yCdf: 800, yUsd: 50 });
    assert.equal((await A().createDriverPayment({ driverId: x.id, amount: 300, currency: "CDF", date: "2026-09-02", method: "Cash", notes: "advance" }) as { ok: boolean }).ok, false, "duplicate submission refused");
    assert.ok((await A().approveDriverPayment(pend)).ok);
    await check("Other 300 against 1,000 (still positive)", { xCdf: 700, yCdf: 800, yUsd: 50 });
    const p = await pay(tx1, 700, "CDF"); assert.ok((await approve(p.id!)).ok);
    await check("settled exactly (zero)", { xCdf: 0, yCdf: 800, yUsd: 50 });
    const big = await otherPay(x.id, 450, "CDF", "second advance"); assert.ok((await A().approveDriverPayment(big)).ok);
    await check("overpaid by 450 (NEGATIVE, not capped at zero)", { xCdf: -450, yCdf: 800, yUsd: 50 });
    assert.equal(await readerFor(x.id, "CDF"), -450);
    assert.equal((await A().approveDriverPayment(big)).ok, false, "repeat approval deducts nothing more");
    await check("repeat approval", { xCdf: -450, yCdf: 800, yUsd: 50 });
    // a USD Other payment to driver Y reduces only Y's USD; X's credit and Y's CDF are untouched
    const yu = await otherPay(y.id, 80, "USD", "usd advance"); assert.ok((await A().approveDriverPayment(yu)).ok);
    await check("USD overpayment is independent of CDF and of the other driver", { xCdf: -450, yCdf: 800, yUsd: -30 });
    // an obligation payment after the Other payments is a further payment (each counted once); the obligation's own cap still holds
    assert.equal((await pay(ty1, 800.01, "CDF")).ok, false, "an obligation cannot be paid beyond its own amount");
    const py = await pay(ty1, 800, "CDF"); assert.ok((await approve(py.id!)).ok);
    await check("obligation fully paid", { xCdf: -450, yCdf: 0, yUsd: -30 });
    // reversal restores exactly
    assert.ok((await A().unapproveDriverPayment(big)).ok);
    await check("unapproving the Other payment restores the previous balance", { xCdf: 0, yCdf: 0, yUsd: -30 });
    void ty2;
  });
});
