// 2026-10-29 — transport obligations vs payments, reconciled across EVERY reader: the obligation row, the driver's fold
// (Drivers List / Profile), the Transport Report (rows + totals), the company transport balance (Dashboard, via
// getTransportBalance), the General Report's Transport row and Available Cash. Scenarios: unpaid, partially paid, pending,
// duplicate payment, fully paid, over-payment, "Other" excess and zero balance, both currencies. Real server actions against the
// local test DB; every figure is a DELTA from a baseline read first (the shared DB holds real data); skipped otherwise.
import { totalsOf, cellAmounts, grossTotals } from "./helpers/transportReport";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportBalance, foldTransportByDriver, getDriverOtherPayments, foldDriverOtherPayments, applyDriverOpeningBalance } from "../lib/transport";
import { getTransportPaymentsTotal } from "../lib/metrics";
import { ensureFinanceRate } from "./testDb";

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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const getReportTable = (slug: string, f: object) => (require("../lib/reports") as typeof import("../lib/reports")).getReportTable(slug as never, f as never);

let ready = false, skip = "database not reachable";
const tag = `[test] trc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let userId = "", declarerId = "", driverId = "", dispatchId = "", cdfId = "", usdId = "";

let dropRate = async () => {};
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  userId = (await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } })).id;
  for (const [module, action] of [["suppliers", "view"], ["suppliers", "create"], ["suppliers", "edit"], ["suppliers", "approve"], ["suppliers", "delete"]]) await prisma.userPermission.create({ data: { userId, module, action, allowed: true } });
  token = `${tag}-tok`;
  await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } });
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  dispatchId = (await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: `${tag} drv`, driverNo: "n", date: new Date("2026-08-01"), status: "approved", locked: true } })).id;
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
  if (driverId) await prisma.driverPayment.deleteMany({ where: { driverId } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { dispatchId } }).catch(() => {});
  if (dispatchId) await prisma.declarerDispatch.delete({ where: { id: dispatchId } }).catch(() => {});
  if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {});
  if (driverId) await prisma.driver.delete({ where: { id: driverId } }).catch(() => {});
  if (userId) {
    await prisma.auditLog.deleteMany({ where: { userId } });
    await prisma.session.deleteMany({ where: { userId } });
    await prisma.userPermission.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

const pay = (transportId: string, amount: number, currency: "CDF" | "USD") => A().createTransportPayment({ transportId, amount, currency, date: "2026-09-01", method: "Cash" }) as Promise<{ ok: boolean; id?: string; error?: string }>;

// Every reader's view of THIS driver's / the company's CDF and USD figures right now.
async function snapshot() {
  const rows = await getTransportPayableRows();
  const mine = rows.filter((r) => r.driverId === driverId);
  const other = foldDriverOtherPayments(await getDriverOtherPayments());
  const fold = applyDriverOpeningBalance(foldTransportByDriver(rows).filter((t) => t.driverId === driverId), null, { id: driverId, name: "", driverNo: "" }, other);
  const drv = (c: "CDF" | "USD") => fold.find((t) => t.currency === c);
  const rep = await getReportTable("transport", {});
  const bal = await getTransportBalance();
  const cash = await getTransportPaymentsTotal();
  return {
    mine, cdfRow: mine.find((r) => r.id === cdfId), usdRow: mine.find((r) => r.id === usdId),
    drvCdf: drv("CDF")?.outstanding ?? 0, drvUsd: drv("USD")?.outstanding ?? 0, drvBeyondCdf: drv("CDF")?.otherBeyondOwed ?? 0,
    // 2026-11-19 simplified report: Transporter is column 3, one Outstanding cell per row / TOTAL with its currency ("10,000 FC", "$100.00")
    repRowCdf: rep.rows.filter((r) => String(r[3]).includes(tag)).reduce((a, r) => a + cellAmounts(r[4]).CDF, 0),
    repRowUsd: rep.rows.filter((r) => String(r[3]).includes(tag)).reduce((a, r) => a + cellAmounts(r[4]).USD, 0),
    repTotals: { costCdf: (await grossTotals()).cost.CDF, paidCdf: (await grossTotals()).paid.CDF, outCdf: totalsOf(rep).outstanding.CDF, outUsd: totalsOf(rep).outstanding.USD },
    balCdf: bal.cdf, balUsd: bal.usd, cashCdf: cash.cdf, cashUsd: cash.usd,
  };
}

describe("transport obligations and payments reconcile across every reader", () => {
  test("unpaid → pending → duplicate → partial → full → over-payment → Other excess, CDF and USD kept apart", async (t) => {
    if (!ready) return t.skip(skip);
    const base = await snapshot();
    const cdf = await prisma.transport.create({ data: { dispatchId, transporterName: "x", amount: 10_000, currency: "CDF", date: new Date("2026-08-01"), lineAllocated: true } });
    const usd = await prisma.transport.create({ data: { dispatchId, transporterName: "x", amount: 100, currency: "USD", date: new Date("2026-08-01") } });
    cdfId = cdf.id; usdId = usd.id;
    const check = (s: Awaited<ReturnType<typeof snapshot>>, d: { drvCdf: number; drvUsd: number; balCdf: number; cash: number; paidTotal: number }, label: string) => {
      assert.equal(s.drvCdf - base.drvCdf, d.drvCdf, `${label}: driver CDF outstanding`);
      assert.equal(s.drvUsd - base.drvUsd, d.drvUsd, `${label}: driver USD outstanding (never blended with CDF)`);
      assert.equal(s.balCdf - base.balCdf, d.balCdf, `${label}: company transport balance (Dashboard / General Report source)`);
      assert.equal(s.cashCdf - base.cashCdf, d.cash, `${label}: cash out`);
      assert.equal(s.repTotals.paidCdf - base.repTotals.paidCdf, d.paidTotal, `${label}: report Paid total`);
      assert.equal(s.repTotals.costCdf - base.repTotals.costCdf, 10_000, `${label}: report Cost total — the obligation is counted ONCE, however many payments`);
    };

    // 1 unpaid
    let s = await snapshot();
    assert.deepEqual([s.cdfRow!.status, s.cdfRow!.outstanding, s.usdRow!.outstanding], ["unpaid", 10_000, 100]);
    check(s, { drvCdf: 10_000, drvUsd: 100, balCdf: -10_000, cash: 0, paidTotal: 0 }, "unpaid");
    assert.equal(s.repRowCdf, 10_000); assert.equal(s.repRowUsd, 100);

    // 2 pending payment: reserved, moves nothing
    const p1 = await pay(cdfId, 4_000, "CDF"); assert.equal(p1.ok, true);
    s = await snapshot();
    assert.deepEqual([s.cdfRow!.paid, s.cdfRow!.pendingPaid, s.cdfRow!.outstanding], [0, 4_000, 10_000]);
    check(s, { drvCdf: 10_000, drvUsd: 100, balCdf: -10_000, cash: 0, paidTotal: 0 }, "pending");

    // 3 duplicate submit and over-reservation refused
    assert.equal((await pay(cdfId, 4_000, "CDF")).ok, false, "accidental double submit");
    assert.equal(await prisma.transportPayment.count({ where: { transportId: cdfId } }), 1);
    assert.equal((await pay(cdfId, 6_001, "CDF")).ok, false, "pending reserves room");
    assert.equal((await pay(cdfId, 10, "USD")).ok, false, "payment currency must match the obligation's");

    // 4 approve → partial, outstanding = remaining only; a second approval deducts nothing more
    assert.equal((await A().approveTransportPayment(p1.id!)).ok, true);
    s = await snapshot();
    assert.deepEqual([s.cdfRow!.status, s.cdfRow!.paid, s.cdfRow!.outstanding], ["partial", 4_000, 6_000]);
    check(s, { drvCdf: 6_000, drvUsd: 100, balCdf: -6_000, cash: 4_000, paidTotal: 4_000 }, "partially paid");
    assert.equal((await A().approveTransportPayment(p1.id!)).ok, false, "repeated approval");
    check(await snapshot(), { drvCdf: 6_000, drvUsd: 100, balCdf: -6_000, cash: 4_000, paidTotal: 4_000 }, "after repeated approval");
    assert.equal(s.repRowCdf, 6_000);

    // 5 full payment → zero outstanding; anything more is refused (no negative obligation)
    const p2 = await pay(cdfId, 6_000, "CDF"); assert.equal(p2.ok, true);
    assert.equal((await A().approveTransportPayment(p2.id!)).ok, true);
    s = await snapshot();
    assert.deepEqual([s.cdfRow!.status, s.cdfRow!.outstanding], ["paid", 0]);
    check(s, { drvCdf: 0, drvUsd: 100, balCdf: 0, cash: 10_000, paidTotal: 10_000 }, "fully paid");
    assert.equal((await pay(cdfId, 1, "CDF")).ok, false, "over-payment of an obligation is refused");

    // 6 "Other" payment on a zero CDF balance (TRUE NET BALANCE, 2026-10-30): the whole amount is subtracted, so the driver is overpaid by 500 → −500
    const o1 = await A().createDriverPayment({ driverId, amount: 500, currency: "CDF", date: "2026-09-02", method: "Cash", notes: "advance" }) as { ok: boolean; id: string };
    s = await snapshot(); assert.equal(s.drvBeyondCdf, 0, "pending moves nothing");
    assert.equal((await A().approveDriverPayment(o1.id)).ok, true);
    s = await snapshot();
    assert.equal(s.drvCdf - base.drvCdf, -500, "outstanding goes NEGATIVE (overpaid), never capped at zero"); assert.equal(s.drvBeyondCdf, 500, "the 500 is informational — inside the −500 once");
    assert.equal(s.balCdf - base.balCdf, 500, "the company balance (payable shown negative) moves by the same 500, once");
    assert.equal(s.cashCdf - base.cashCdf, 10_500, "cash out is the full 500");
    assert.equal((await A().approveDriverPayment(o1.id)).ok, false, "no double approval");

    // 7 "Other" USD payment against an open USD obligation reduces it only in USD
    const o2 = await A().createDriverPayment({ driverId, amount: 30, currency: "USD", date: "2026-09-02", method: "Cash", notes: "fuel" }) as { ok: boolean; id: string };
    assert.equal((await A().approveDriverPayment(o2.id)).ok, true);
    s = await snapshot();
    assert.equal(s.drvUsd - base.drvUsd, 70, "100 − 30"); assert.equal(s.drvCdf - base.drvCdf, -500, "CDF untouched by the USD payment (still the −500 from step 6)");

    // 8 the Transport Report's totals row reconciles on the page: Opening + Cost − Paid (obligation payments + ALL Other payments) = Outstanding
    const rep = await getReportTable("transport", {});
    const tt = totalsOf(rep); const g = await grossTotals(); const cost = g.cost.CDF, paid = g.paid.CDF, out = tt.outstanding.CDF;
    assert.equal(cost - paid, out, "the report's TOTAL Outstanding reconciles with its gross figures (no longer displayed): Cost (obligations + driver openings) − Paid (Transport + Other payments) = Outstanding (the company-wide opening balance is not part of it)");

    // 9 unapprove reverses exactly once
    assert.equal((await A().unapproveTransportPayment(p2.id!)).ok, true);
    s = await snapshot();
    assert.deepEqual([s.cdfRow!.status, s.cdfRow!.outstanding], ["partial", 6_000]);
    assert.equal(s.drvCdf - base.drvCdf, 5_500, "6,000 re-opened − the 500 Other payment");
  });
});
