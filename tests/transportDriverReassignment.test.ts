// 2026-11-29 — Driver reassignment (owner's example: a 2,000 FC transport moved from Eric to Joseph). The SAME transaction changes driver: its obligation and its payments
// are attributed to the new driver on every surface, nothing is created, deleted or re-priced, and every company figure stays put. Real server actions, local test DB, own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportDetail, splitSavedTransportPayments, buildTransporterStatement, getTransportBalance, transportNumber } from "../lib/transport";
import { getDrivers, getDriverProfile, getTransportPayablePosition } from "../lib/drivers";
import { getAvailableCash, getCashLedger } from "../lib/metrics";
import { reconcileTransportHistory } from "../scripts/reconcile-transport-history";
import { noTestDatabase } from "./testDb";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
// Loaded after the stubs above: these pull in the session code.
const A = () => require("../app/actions") as typeof import("../app/actions");
const R = () => require("../lib/reports") as typeof import("../lib/reports");
const G = () => require("../lib/managementSummary") as typeof import("../lib/managementSummary");
const DB = () => require("../lib/dashboardOverview") as typeof import("../lib/dashboardOverview");
/* eslint-enable @typescript-eslint/no-require-imports */

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] tdr ${Date.now()}`;
let ready = false, skip = "database not reachable";
let userId = "", viewerId = "", declarerId = "", supplierId = "", productId = "";
let eric = { id: "", name: "" }, joseph = { id: "", name: "" };
let dispatchId = "", moved = "", other = "", approvedPay = "", pendingPay = "";

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } }); const hash = await bcrypt.hash("pw-test-1234", 4);
  const login = async (n: string, perms: string[]) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${n}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${n}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } });
    for (const p of ["suppliers:view", "suppliers:edit", "inventory:edit", "inventory:approve"]) { const [module, action] = p.split(":"); await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: perms.includes(p) } }); }
    await prisma.session.create({ data: { token: `${tag}-${n}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } }); return u.id;
  };
  userId = await login("editor", ["suppliers:view", "suppliers:edit", "inventory:edit", "inventory:approve"]); viewerId = await login("viewer", ["suppliers:view"]);
  eric = await prisma.driver.create({ data: { name: `${tag} Eric`, driverNo: "E" } }); joseph = await prisma.driver.create({ data: { name: `${tag} Joseph`, driverNo: "J" } });
  // Joseph already has a credit (opening −700); Eric has another transport of their own that must stay.
  await prisma.driverOpeningBalance.create({ data: { driverId: joseph.id, amountCdf: -700, amountUsd: 0, effectiveDate: D("2026-01-01") } });
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id; supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } })).id;
  await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D("2026-02-01"), currency: "CDF", exchangeRate: 2_000, totalAmount: 1_000, lines: { create: [{ productId, productName: "p", quantity: 10, unitCost: 100, lineTotal: 1_000, declarationFee: 5 }] } } });
  const mk = (date: string) => prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, exchangeRate: 2_000, driverId: eric.id, driverName: eric.name, driverNo: "E", lines: { create: [{ productId, quantity: 2, unitCost: 105, currency: "CDF" }] } } });
  const first = await mk("2026-02-05"), second = await mk("2026-02-06"); dispatchId = first.id;
  moved = (await prisma.transport.create({ data: { dispatchId: first.id, amount: 2_000, currency: "CDF", date: D("2026-02-05"), reference: "TR-REF", notes: "n" } })).id;
  other = (await prisma.transport.create({ data: { dispatchId: second.id, amount: 900, currency: "CDF", date: D("2026-02-06") } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (await noTestDatabase()) return;
  if (declarerId) {
    await prisma.transportPayment.deleteMany({ where: { transport: { dispatch: { declarerId } } } }); await prisma.transport.deleteMany({ where: { dispatch: { declarerId } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId } }); await prisma.supplierPurchase.deleteMany({ where: { supplierId } });
    await prisma.declarer.delete({ where: { id: declarerId } }); await prisma.supplier.delete({ where: { id: supplierId } }); await prisma.product.delete({ where: { id: productId } });
  }
  await prisma.driverPayment.deleteMany({ where: { driver: { name: { startsWith: tag } } } });
  await prisma.driverOpeningBalance.deleteMany({ where: { driverId: joseph.id } }); await prisma.driver.deleteMany({ where: { name: { startsWith: tag } } });
  for (const id of [userId, viewerId].filter(Boolean)) { await prisma.session.deleteMany({ where: { userId: id } }); await prisma.userPermission.deleteMany({ where: { userId: id } }); await prisma.user.delete({ where: { id } }).catch(() => {}); }
  await prisma.$disconnect();
});

const owed = async () => { const l = await getDrivers({ withTransport: true }); return [eric, joseph].map((d) => l.find((x) => x.id === d.id)!.transport.reduce((a, r) => a + r.outstanding, 0)); };
// Every company-level figure, plus every record the change must not touch.
const company = async () => {
  const summary = await G().getManagementSummary(); const gr = await G().getGeneralReportUsd(summary); const dash = await DB().getDashboardOverview(); const report = await R().getReportTable("transport", {});
  const pick = <T,>(x: T) => JSON.parse(JSON.stringify(x)) as T;
  return pick({
    cash: await getAvailableCash(), balance: await getTransportBalance(), payable: (await getTransportPayablePosition()).usd,
    general: [gr.transport, gr.cash, gr.suppliers, gr.declarers, gr.declarerStock, gr.centralStock, gr.variance],
    dashboard: dash.transport, reportTotal: report.totals,
    reportRows: report.rows.map((r) => [r[0], r[1], r[4], r[5]]),
    transports: await prisma.transport.findMany({ where: { dispatch: { declarerId } }, orderBy: { id: "asc" } }),
    payments: await prisma.transportPayment.findMany({ where: { transport: { dispatch: { declarerId } } }, orderBy: { id: "asc" } }),
    counts: [await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.driverPayment.count(), await prisma.stockMovement.count(), await prisma.declarerDispatchLine.count(), await prisma.supplierPurchase.count(), await prisma.companyExpense.count()],
    lines: await prisma.declarerDispatchLine.findMany({ where: { dispatch: { declarerId } }, orderBy: { id: "asc" } }),
  });
};
// The moved transaction as every driver-attributed surface shows it.
const attribution = async (name: string) => {
  const rows = await getTransportPayableRows(); const row = rows.find((r) => r.id === moved)!;
  assert.equal(rows.filter((r) => r.id === moved).length, 1, "counted exactly once");
  const profiles = await Promise.all([eric, joseph].map((d) => getDriverProfile(d.id, { withTransport: true })));
  const holder = profiles.map((p) => p!.transports.some((t) => t.id === moved));
  const saved = splitSavedTransportPayments(rows).all.filter((p) => p.transportId === moved);
  const report = (await R().getReportTable("transport", {})).rows.find((r) => r[1] === transportNumber(row.seq))!;
  assert.equal(row.driverName, name); assert.equal(row.transporterName, name); assert.equal((await getTransportDetail(moved))!.driverName, name);
  assert.equal(report[3], name, "Transport Report (the table CSV / Excel / PDF / print are built from)");
  assert.ok(saved.every((p) => p.driverName === name), "payment edit / list views");
  assert.ok(buildTransporterStatement(name, rows)[0].lines.some((l) => JSON.stringify(l).includes(transportNumber(row.seq))) || JSON.stringify(buildTransporterStatement(name, rows)).includes(transportNumber(row.seq)), "transporter statement");
  assert.deepEqual(holder, [name === eric.name, name === joseph.name], "driver profile");
  const paidIds = profiles.map((p) => p!.payments.filter((x) => [approvedPay, pendingPay].includes(x.id)).length);
  assert.equal(saved.length, approvedPay ? 2 : 0, "both payments, approved and pending, stay linked to the one transaction");
  return { paidIds };
};
const reassign = async (to: { id: string }) => A().updateTransportDetails({ id: moved, driverId: to.id });

describe("driver reassignment: Eric → Joseph", () => {
  test("the owner's example (nothing paid yet): the 2,000 FC moves; Eric keeps only their own other transport; Joseph's credit is preserved; company figures identical", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    await attribution(eric.name); assert.deepEqual(await owed(), [2_900, -700]);
    const before = await company();
    const res = await reassign(joseph); assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(await owed(), [900, 1_300], "Eric 2,900 − 2,000; Joseph −700 + 2,000");
    await attribution(joseph.name);
    assert.deepEqual(await company(), before);
    const logs = await prisma.auditLog.findMany({ where: { userId, entity: { in: ["Transport", "DeclarerDispatch"] } }, include: { user: true } });
    const seq = (await prisma.transport.findUniqueOrThrow({ where: { id: moved } })).seq;
    const entry = logs.find((l) => l.entity === "Transport")!; assert.ok(entry.detail.includes(transportNumber(seq)) && entry.detail.includes(`"${eric.name}" → "${joseph.name}"`), entry.detail);
    assert.ok(entry.createdAt && entry.userId === userId); assert.ok(logs.some((l) => l.entity === "DeclarerDispatch" && l.previousValues?.includes(eric.id) && l.newValues?.includes(joseph.id)));
  });

  test("with an approved and a pending payment: both stay on the same transaction and follow the driver; approved counts once, pending does not count; history is kept", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    approvedPay = (await prisma.transportPayment.create({ data: { transportId: moved, amount: 500, charges: 20, chargesCurrency: "CDF", currency: "CDF", date: D("2026-02-07"), status: "approved", locked: true, approvedAt: new Date() } })).id;
    pendingPay = (await prisma.transportPayment.create({ data: { transportId: moved, amount: 300, currency: "CDF", date: D("2026-02-08"), status: "pending", locked: false } })).id;
    assert.deepEqual(await owed(), [900, 800], "Joseph: −700 + 2,000 − 500; the pending 300 is not counted");
    assert.deepEqual((await attribution(joseph.name)).paidIds, [0, 1], "the profile's payment history lists approved payments only");
    const auditBefore = await prisma.auditLog.count({ where: { userId } }); const before = await company();
    assert.equal((await reassign(eric)).ok, true);
    assert.deepEqual(await owed(), [2_400, -700], "back to Eric with its approved payment; Joseph is left with only their credit");
    assert.deepEqual((await attribution(eric.name)).paidIds, [1, 0]); assert.deepEqual(await company(), before);
    assert.equal((await reassign(joseph)).ok, true);
    assert.deepEqual(await owed(), [900, 800]); assert.deepEqual((await attribution(joseph.name)).paidIds, [0, 1]); assert.deepEqual(await company(), before);
    const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id: pendingPay } }); assert.deepEqual([p.status, p.locked, p.amount, p.transportId], ["pending", false, 300, moved]);
    assert.ok((await prisma.auditLog.count({ where: { userId } })) > auditBefore, "history added, never erased");
    const flow = (await getCashLedger({})).filter((e) => e.type === "Transport Payment" && e.description.includes(tag));
    assert.deepEqual(flow.map((e) => [e.outCdf, e.description.includes(joseph.name)]), [[500, true]], "Cash Flow: the one approved payment, same amount, named after the new driver");
  });

  test("a dispatch with two transports: both move and are named in the audit; Other payments and openings are untouched; later payment audit entries name the new driver; the reconciliation ignores pending payments", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-02-09"), status: "approved", locked: true, exchangeRate: 2_000, driverId: eric.id, driverName: eric.name, driverNo: "E", lines: { create: [{ productId, quantity: 1, unitCost: 105, currency: "CDF" }] } } });
    const a = await prisma.transport.create({ data: { dispatchId: d.id, amount: 300, currency: "CDF", date: D("2026-02-09"), reference: "WB-77" } });
    const b = await prisma.transport.create({ data: { dispatchId: d.id, amount: 400, currency: "CDF", date: D("2026-02-09") } });
    const paid = await prisma.transportPayment.create({ data: { transportId: a.id, amount: 100, currency: "CDF", date: D("2026-02-10"), status: "approved", locked: true, approvedAt: new Date() } });
    await prisma.transportPayment.create({ data: { transportId: b.id, amount: 50, currency: "CDF", date: D("2026-02-10"), status: "pending" } });
    await prisma.driverPayment.create({ data: { driverId: eric.id, amount: 200, currency: "CDF", date: D("2026-02-10"), notes: "other", status: "approved", locked: true, appliedToOutstanding: 200 } });
    const numbers = [a, b].map((x) => transportNumber(x.seq));
    assert.deepEqual((await A().getTransportDriverOptionsAction(a.id)).transportNumbers, numbers, "the form names every transport the change reaches");
    const untouched = async () => JSON.stringify([await prisma.driverPayment.findMany({ where: { driverId: { in: [eric.id, joseph.id] } } }), await prisma.driverOpeningBalance.findMany({ where: { driverId: { in: [eric.id, joseph.id] } } }),
      await prisma.transport.findMany({ where: { dispatchId: d.id }, orderBy: { id: "asc" } }), await prisma.transportPayment.findMany({ where: { transport: { dispatchId: d.id } }, orderBy: { id: "asc" } })]);
    const before = await untouched();
    assert.deepEqual(await owed(), [1_300, 800], "Eric: 900 + 700 − 100 − Other 200");
    assert.equal((await A().updateTransportDetails({ id: a.id, driverId: joseph.id })).ok, true);
    assert.deepEqual(await owed(), [700, 1_400], "both obligations and the approved 100 moved (600); Eric keeps their own 900 and their Other payment −200");
    assert.equal(await untouched(), before);
    const log = (await prisma.auditLog.findFirst({ where: { userId, entity: "DeclarerDispatch" }, orderBy: { createdAt: "desc" } }))!;
    for (const part of [`${eric.name} → ${joseph.name}`, `${numbers[0]} (ref "WB-77")`, numbers[1]]) assert.ok(log.detail.includes(part), log.detail);
    assert.deepEqual(JSON.parse(log.newValues!).transports.map((x: { number: string }) => x.number), numbers);
    assert.ok(log.previousValues!.includes(eric.id) && log.userId === userId && log.createdAt);
    assert.equal((await A().unapproveTransportPayment(paid.id)).ok, true);
    const pay = (await prisma.auditLog.findFirst({ where: { userId, entity: "TransportPayment" }, orderBy: { createdAt: "desc" } }))!;
    assert.ok(pay.detail.includes(`${joseph.name} (${numbers[0]})`) && !pay.detail.includes(eric.name), pay.detail);
    const r = await reconcileTransportHistory();
    assert.equal(r.counts.t8TotalsMismatches, 0, r.findings.filter((f) => f.check === "T8").map((f) => f.detail).join(" | "));
  });

  // The owner's report (2026-11-30): reassigned 2,000 FC, then Joseph showed 0 on the Drivers List — because its 2,000 payment had been approved.
  test("one transport, payment pending then approved: the obligation sits with the new driver at 2,000 while pending, and 0 once approved; profile = Drivers List; the edit form is told what is really paid", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-editor`;
    const [x, y] = await Promise.all(["Old", "New"].map((n) => prisma.driver.create({ data: { name: `${tag} ${n}` } })));
    const d = await prisma.declarerDispatch.create({ data: { declarerId, date: D("2026-02-12"), status: "approved", locked: true, exchangeRate: 2_000, driverId: x.id, driverName: x.name, lines: { create: [{ productId, quantity: 1, unitCost: 105, currency: "CDF" }] } } });
    const tr = await prisma.transport.create({ data: { dispatchId: d.id, amount: 2_000, currency: "CDF", date: D("2026-02-12") } });
    const pay = await prisma.transportPayment.create({ data: { transportId: tr.id, amount: 2_000, currency: "CDF", date: D("2026-02-13"), status: "pending", locked: false } });
    const balances = async () => {
      const list = await getDrivers({ withTransport: true });
      const out = [] as number[];
      for (const who of [x, y]) {
        const listed = list.find((r) => r.id === who.id)!.transport.reduce((a, r) => a + r.outstanding, 0);
        assert.equal((await getDriverProfile(who.id, { withTransport: true }))!.totals.reduce((a, r) => a + r.outstanding, 0), listed, "driver profile = Drivers List");
        out.push(listed);
      }
      return out;
    };
    const total = async () => (await getTransportBalance()).cdf;
    const saved = async () => splitSavedTransportPayments(await getTransportPayableRows()).all.find((p) => p.id === pay.id)!;
    assert.deepEqual(await balances(), [2_000, 0]); const before = await total();
    assert.equal((await A().updateTransportDetails({ id: tr.id, driverId: y.id })).ok, true);
    assert.deepEqual(await balances(), [0, 2_000], "moved while the payment is pending"); assert.equal(await total(), before, "company total unchanged");
    let s = await saved(); assert.deepEqual([s.driverName, s.transportPaid, s.transportRoom + s.amount], [y.name, 0, 2_000]);
    // approved: the same obligation, still the new driver's, now fully paid
    await prisma.transportPayment.update({ where: { id: pay.id }, data: { status: "approved", locked: true, approvedAt: new Date() } });
    assert.deepEqual(await balances(), [0, 0]); assert.equal(await total(), before + 2_000);
    assert.deepEqual([(await getDriverProfile(y.id, { withTransport: true }))!.transports.map((r) => [r.id, r.amount, r.paid, r.outstanding])], [[[tr.id, 2_000, 2_000, 0]]]);
    assert.equal((await A().updateTransportDetails({ id: tr.id, driverId: x.id })).ok, true);
    assert.deepEqual(await balances(), [0, 0], "a settled obligation moves without changing either balance"); assert.equal(await total(), before + 2_000);
    // approved part-payment plus a pending one: "Already paid" is the approved figure, never 0
    await prisma.transportPayment.update({ where: { id: pay.id }, data: { amount: 500 } });
    const second = await prisma.transportPayment.create({ data: { transportId: tr.id, amount: 300, currency: "CDF", date: D("2026-02-14"), status: "pending", locked: false } });
    s = splitSavedTransportPayments(await getTransportPayableRows()).all.find((p) => p.id === second.id)!;
    assert.deepEqual([s.transportPaid, s.transportAmount - s.transportPaid, s.transportRoom + s.amount], [500, 1_500, 1_500]);
    const panel = (await import("node:fs")).readFileSync(new URL("../components/suppliers/SavedTransportPaymentsPanel.tsx", import.meta.url), "utf8");
    assert.match(panel, /paidSoFar=\{p\.transportPaid\}/, "the edit form is never handed a hard-coded 0");
  });

  test("unauthorised users cannot reassign", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-viewer`; const before = await owed();
    await assert.rejects(reassign(eric)); await assert.rejects(A().updateTransportPayment({ id: pendingPay, version: 1, amount: 300, date: "2026-02-08", driverId: eric.id }));
    token = ""; await assert.rejects(reassign(eric));
    assert.deepEqual(await owed(), before); assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dispatchId } })).driverId, joseph.id);
    assert.ok(other, "Eric's own transport");
  });
});
