// 2026-10-30 — one driver outstanding everywhere. Formula: Outstanding = approved dispatch obligations + driver opening balance − approved Transport payments −
// approved Other payments (in full), per driver and currency: positive = owed to the driver, zero = settled, NEGATIVE = driver credit (overpaid).
// Scenario: three drivers in one run — P positive, Q zero, R negative (CDF and USD kept apart) — with pending payments that must change nothing.
// Compared against an INDEPENDENT oracle (raw rows, no lib/transport helper): Drivers List (getDrivers), Driver Profile (getDriverProfile), the Pay Transport
// form's own fold, the Transport Report (rows and totals), Saved Transport Payment records (obligation room + approved sums), the Transporter Statement,
// the company total, Dashboard and General Report. Real server actions on the local test DB; company-wide figures are DELTAS from a baseline.
import { totalsOf, cellAmounts } from "./helpers/transportReport";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportBalance, foldTransportByDriver, applyDriverOpeningBalance, getDriverOtherPayments, foldDriverOtherPayments, splitSavedTransportPayments, buildTransporterStatement } from "../lib/transport";
import { getDrivers, getDriverProfile, getTransportPayablePosition } from "../lib/drivers";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getDashboardOverview } from "../lib/dashboardOverview";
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
const num = (v: unknown) => Number(String(v).replace(/[^0-9.-]/g, "")) || 0;

let ready = false, skip = "database not reachable";
const tag = `[test] tnb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let userId = "", declarerId = "";
const driverIds: string[] = [], dispatchIds: string[] = [];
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
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
  if (driverIds.length) await prisma.driverPayment.deleteMany({ where: { driverId: { in: driverIds } } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId: { in: dispatchIds } } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { dispatchId: { in: dispatchIds } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
  if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {});
  if (driverIds.length) { await prisma.driverOpeningBalance.deleteMany({ where: { driverId: { in: driverIds } } }).catch(() => {}); await prisma.driver.deleteMany({ where: { id: { in: driverIds } } }).catch(() => {}); }
  if (userId) {
    await prisma.notification.deleteMany({ where: { type: "transport-payment-pending", createdAt: { gte: new Date(Date.now() - 3_600_000) } } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { userId } }); await prisma.session.deleteMany({ where: { userId } }); await prisma.userPermission.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

type Cur = "CDF" | "USD";
let n = 0;
async function mkDriver(opening: { cdf?: number; usd?: number } = {}) {
  const d = await prisma.driver.create({ data: { name: `${tag} drv${++n}`, driverNo: `T-${Date.now()}-${n}` } }); driverIds.push(d.id);
  if (opening.cdf || opening.usd) await prisma.driverOpeningBalance.create({ data: { driverId: d.id, amountCdf: opening.cdf ?? 0, amountUsd: opening.usd ?? 0, effectiveDate: new Date("2026-01-01") } });
  const dp = await prisma.declarerDispatch.create({ data: { declarerId, driverId: d.id, driverName: d.name, driverNo: d.driverNo, date: new Date("2026-08-01"), status: "approved", locked: true } as never }); dispatchIds.push(dp.id);
  return { ...d, dispatchId: dp.id };
}
const obligation = async (dispatchId: string, amount: number, currency: Cur) => (await prisma.transport.create({ data: { dispatchId, transporterName: "x", amount, currency, date: new Date("2026-08-01"), lineAllocated: currency === "CDF" } })).id;
const pay = async (transportId: string, amount: number, currency: Cur, approveIt: boolean) => { const c = await A().createTransportPayment({ transportId, amount, currency, date: "2026-09-01", method: "Cash" }) as { ok: boolean; id?: string; error?: string }; assert.ok(c.ok, c.error); if (approveIt) assert.ok((await A().approveTransportPayment(c.id!)).ok); return c.id!; };
const other = async (driverId: string, amount: number, currency: Cur, approveIt: boolean, notes: string) => { const c = await A().createDriverPayment({ driverId, amount, currency, date: "2026-09-02", method: "Cash", notes }) as { ok: boolean; id: string; error?: string }; assert.ok(c.ok, c.error); if (approveIt) assert.ok((await A().approveDriverPayment(c.id)).ok); return c.id; };

// INDEPENDENT oracle straight from the raw rows.
async function oracle(driverId: string, currency: Cur) {
  const opening = await prisma.driverOpeningBalance.findUnique({ where: { driverId } });
  const ts = await prisma.transport.findMany({ where: { currency, dispatch: { driverId, status: "approved" } }, include: { payments: true } });
  const oth = await prisma.driverPayment.findMany({ where: { driverId, currency, status: "approved" } });
  const cost = ts.reduce((a, t) => a + t.amount, 0), paid = ts.reduce((a, t) => a + t.payments.filter((p) => p.status === "approved").reduce((b, p) => b + p.amount, 0), 0);
  return { net: (currency === "CDF" ? opening?.amountCdf ?? 0 : opening?.amountUsd ?? 0) + cost - paid - oth.reduce((a, p) => a + p.amount, 0), rowsOutstanding: cost - paid, opening: currency === "CDF" ? opening?.amountCdf ?? 0 : opening?.amountUsd ?? 0, other: oth.reduce((a, p) => a + p.amount, 0) };
}

describe("one driver outstanding on every screen and report", () => {
  test("positive / zero / negative drivers, both currencies: Drivers List = Profile = Pay Transport = Transport Report = Statement = company = Dashboard = General Report", async (t) => {
    if (!ready) return t.skip(skip);
    const base = { rows: await getTransportPayableRows(), bal: await getTransportBalance(), rep: await getReportTable("transport", {}), others: await getDriverOtherPayments() };

    const P = await mkDriver({ cdf: 500 }), Q = await mkDriver({ usd: 20 }), R = await mkDriver();
    const pc = await obligation(P.dispatchId, 10_000, "CDF"); await obligation(P.dispatchId, 100, "USD");
    const qc = await obligation(Q.dispatchId, 3_000, "CDF");
    const rc = await obligation(R.dispatchId, 2_000, "CDF"); await obligation(R.dispatchId, 50, "USD");
    await pay(pc, 4_000, "CDF", true);                 // P: partial
    await pay(pc, 1_000, "CDF", false);                // P: pending → nothing
    await pay(qc, 3_000, "CDF", true);                 // Q: CDF fully paid → 0
    await other(Q.id, 20, "USD", true, "usd settle");  // Q: USD opening 20 − Other 20 → 0
    await pay(rc, 2_000, "CDF", true); await other(R.id, 700, "CDF", true, "advance"); await other(R.id, 999, "CDF", false, "pending advance"); // R: CDF 2,000 − 2,000 − 700 = −700
    await other(R.id, 80, "USD", true, "usd advance");                                                                                  // R: USD 50 − 80 = −30

    const expected = {
      P: { CDF: 500 + 10_000 - 4_000, USD: 100 }, Q: { CDF: 0, USD: 0 }, R: { CDF: -700, USD: -30 },
    } as const;
    const drivers = { P, Q, R };
    const rows = await getTransportPayableRows();
    const list = await getDrivers({ withTransport: true });
    const otherFold = foldDriverOtherPayments(await getDriverOtherPayments());
    const report = await getReportTable("transport", {});
    const savedAll = splitSavedTransportPayments(rows).all;
    for (const [key, d] of Object.entries(drivers) as ["P" | "Q" | "R", typeof P][]) {
      for (const cur of ["CDF", "USD"] as Cur[]) {
        const o = await oracle(d.id, cur);
        assert.equal(o.net, expected[key][cur], `${key} ${cur}: oracle = intended figure (${expected[key][cur]})`);
        const want = o.net + 0;
        const fromList = list.find((x) => x.id === d.id)!.transport.find((x) => x.currency === cur)?.outstanding ?? 0;
        const profile = (await getDriverProfile(d.id, { withTransport: true }))!;
        const fromProfile = profile.totals.find((x) => x.currency === cur)?.outstanding ?? 0;
        const payForm = applyDriverOpeningBalance(foldTransportByDriver(rows).filter((x) => x.driverId === d.id), (await prisma.driverOpeningBalance.findUnique({ where: { driverId: d.id } })) as never, { id: d.id, name: d.name, driverNo: d.driverNo }, otherFold).find((x) => x.currency === cur)?.outstanding ?? 0;
        assert.equal(fromList + 0, want, `${key} ${cur}: Drivers List`); assert.equal(fromProfile + 0, want, `${key} ${cur}: Driver Profile`); assert.equal(payForm + 0, want, `${key} ${cur}: Pay Transport form`);
        // Transport Report rows (obligation level): Σ row Outstanding + driver opening − Other = the driver's net
        const reportRows = report.rows.filter((r) => String(r[3]) === d.name); // simplified report: Transporter is column 3, Outstanding column 6 (amount + currency)
        const rowsSum = reportRows.reduce((a, r) => a + cellAmounts(r[4])[cur], 0);
        assert.equal(rowsSum, o.rowsOutstanding, `${key} ${cur}: Transport Report rows = Σ obligation − approved payments`);
        assert.equal(rowsSum + o.opening - o.other + 0, want, `${key} ${cur}: report rows + opening − Other = driver net`);
        // Transporter Statement (obligation level) closes on the same rows
        const stmt = buildTransporterStatement(d.name, rows).find((s) => s.currency === cur);
        assert.equal(stmt?.closingBalance ?? 0, o.rowsOutstanding, `${key} ${cur}: Transporter Statement closing = Σ row outstanding`);
        assert.equal((stmt?.closingBalance ?? 0) + o.opening - o.other + 0, want, `${key} ${cur}: statement + opening − Other = driver net`);
        // Saved Transport Payment records: approved obligation payments of this driver/currency sum to what the rows treat as Paid
        const myApproved = savedAll.filter((p) => p.status === "approved" && p.driverName === d.name && p.currency === cur).reduce((a, p) => a + p.amount, 0);
        const rowsPaid = rows.filter((r) => r.driverId === d.id && r.currency === cur).reduce((a, r) => a + r.paid, 0);
        assert.equal(myApproved, rowsPaid, `${key} ${cur}: Saved Transport Payment records = rows' Paid`);
      }
    }
    // pending payments are visible as records but moved nothing: P's pending 1,000 reserves room, R's pending Other is in the profile list only
    const pRow = rows.find((r) => r.id === pc)!; assert.deepEqual([pRow.paid, pRow.pendingPaid, pRow.outstanding], [4_000, 1_000, 6_000]);
    assert.equal(savedAll.filter((p) => p.transportId === pc && p.status === "pending").length, 1);
    assert.equal(((await getDriverProfile(R.id, { withTransport: true }))!.otherPayments).filter((p) => p.status === "pending").length, 1);

    // company-wide: Σ drivers' nets (opening of the drivers is inside them) — Transport Report totals, balance, Dashboard, General Report
    // (the company total is built from obligations and Other payments; a driver's own opening balance is a driver-level figure, so it is not part of these deltas)
    const bal = await getTransportBalance();
    const rep = await getReportTable("transport", {});
    // Σ obligations − approved obligation payments − ALL Other payments, for this test's drivers
    const obligationNet = async (cur: Cur) => { let s = 0; for (const d of Object.values(drivers)) { const o = await oracle(d.id, cur); s += o.rowsOutstanding - o.other; } return s; };
    // 2026-11-19: the Transport Report's Total row is the NET DRIVER OUTSTANDING = Σ each driver's NET (their own opening balance included), exactly the Drivers List basis.
    const driversNet = async (cur: Cur) => { let s = 0; for (const d of Object.values(drivers)) s += (await oracle(d.id, cur)).net; return s; };
    assert.equal(totalsOf(rep).outstanding.CDF - totalsOf(base.rep).outstanding.CDF, await driversNet("CDF"), "Transport Report Outstanding CDF total (Net Driver Outstanding)");
    assert.equal(totalsOf(rep).outstanding.USD - totalsOf(base.rep).outstanding.USD, await driversNet("USD"), "Transport Report Outstanding USD total (Net Driver Outstanding)");
    assert.equal(bal.cdf - base.bal.cdf + 0, -(await obligationNet("CDF")) + 0, "getTransportBalance CDF");
    assert.equal(bal.usd - base.bal.usd + 0, -(await obligationNet("USD")) + 0, "getTransportBalance USD");
    const overview = await getDashboardOverview();
    // 2026-11-17: Dashboard = General Report = the sum of every driver's final balance (getTransportPayablePosition); getTransportBalance stays the wider company basis
    const pos = await getTransportPayablePosition();
    assert.deepEqual([overview.transport.cdf, overview.transport.usd], [pos.nativeCdf, pos.nativeUsd], "Dashboard = the drivers' sum");
    const summary = await getManagementSummary(); const usd = await getGeneralReportUsd(summary);
    assert.deepEqual([summary.transport.cdf, summary.transport.usd], [pos.nativeCdf, pos.nativeUsd], "General Report summary = the drivers' sum");
    assert.equal(overview.transport.usdEquivalent, usd.transport, "Dashboard Transport Payable USD = General Report Transport");
    const generalRow = (await getReportTable("general", {})).rows.find((r) => r[0] === "Transport")!;
    const cell = String(generalRow[1]); assert.ok(Math.abs((cell.startsWith("(") ? -1 : 1) * num(cell.replace(/[()]/g, "")) - usd.transport) < 0.01, "General Report row = getGeneralReportUsd().transport");
  });
});

describe("production reconciliation script safety", () => {
  const src = fs.readFileSync("scripts/reconcile-transport-ledger.ts", "utf8");
  test("scripts/reconcile-transport-ledger.ts is strictly read-only: no create / update / upsert / delete / raw write / approve call anywhere", () => {
    const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/);
    assert.doesNotMatch(code, /\$executeRaw|\$queryRawUnsafe|\$executeRawUnsafe/);
    assert.doesNotMatch(code, /approve(Transport|Driver)Payment|createTransportPayment|createDriverPayment|app\/actions/);
  });
  test("it covers duplicates, currency mismatch, overpaid, unapproved-dispatch payments, split integrity, independent driver balances, credits and old-vs-new", () => {
    for (const code of ["L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "I1", "I2"]) assert.match(src, new RegExp(`"${code}"`), code);
    assert.match(src, /DISCREPANCIES/); assert.match(src, /INFORMATIONAL/); assert.match(src, /--json/);
  });
  test("the unique-index proposal is NOT in the migrations folder (nothing can auto-apply it)", () => {
    assert.ok(fs.existsSync("docs/proposals/transport-one-line-obligation-per-source.sql"));
    for (const m of fs.readdirSync("database/prisma/migrations")) if (m !== "migration_lock.toml") assert.ok(!/one-line|line_obligation|Transport_dispatchId_lineAllocated/i.test(fs.readFileSync(`database/prisma/migrations/${m}/migration.sql`, "utf8")), m);
  });
});
