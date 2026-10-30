// 2026-10-30 — scripts/diagnoseTransportCases.ts: the read-only case file for flagged Transport obligations. Runs the REAL script (child process, --json) against
// local [test] fixtures — an UNLINKED obligation with two identical approved payments (one twin also existing on another obligation), and a linked dispatch obligation —
// and checks it reports the evidence WITHOUT deciding duplication, assigns no driver/source, and changes nothing. Also pins it as strictly read-only.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/db";

let ready = false, skip = "database not reachable";
const tag = `[test] dtc ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let declarerId = "", driverId = "", dispatchId = "", unlinkedId = "", linkedId = "", otherId = "";
const D = new Date("2026-09-05T00:00:00.000Z");
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  dispatchId = (await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: `${tag} drv`, driverNo: "n", date: D, status: "approved", locked: true } as never })).id;
  linkedId = (await prisma.transport.create({ data: { dispatchId, transporterName: "x", amount: 900_000, currency: "CDF", date: D, lineAllocated: true } })).id;
  unlinkedId = (await prisma.transport.create({ data: { transporterName: `${tag} recorded`, amount: 1_500_000, currency: "CDF", date: D } })).id;
  otherId = (await prisma.transport.create({ data: { dispatchId, transporterName: "x", amount: 700_000, currency: "CDF", date: D } })).id;
  const pay = (transportId: string, ref = "") => prisma.transportPayment.create({ data: { transportId, amount: 700_000, currency: "CDF", date: D, method: "Cash", referenceNumber: ref, status: "approved", locked: true, approvedAt: new Date() } });
  await pay(unlinkedId); await pay(unlinkedId); await pay(otherId); // twin pair on the unlinked one + an identical payment on another obligation
  ready = true;
});
after(async () => {
  await prisma.transportPayment.deleteMany({ where: { transportId: { in: [unlinkedId, linkedId, otherId].filter(Boolean) } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { id: { in: [unlinkedId, linkedId, otherId].filter(Boolean) } } }).catch(() => {});
  if (dispatchId) await prisma.declarerDispatch.delete({ where: { id: dispatchId } }).catch(() => {});
  if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {});
  if (driverId) await prisma.driver.delete({ where: { id: driverId } }).catch(() => {});
  await prisma.$disconnect();
});

describe("scripts/diagnoseTransportCases.ts", () => {
  test("reports an unlinked obligation and an identical-payment pair as EVIDENCE (undetermined), assigns nothing, writes nothing", async (t) => {
    if (!ready) return t.skip(skip);
    const before = { t: await prisma.transport.count(), p: await prisma.transportPayment.count(), a: await prisma.auditLog.count() };
    const raw = execFileSync("npx", ["tsx", "scripts/diagnoseTransportCases.ts", unlinkedId, linkedId, "no-such-id", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const [un, li, missing] = JSON.parse(raw);
    assert.equal(missing.found, false);
    assert.equal(un.source.kind, "UNLINKED"); assert.equal(un.source.dispatchId, null);
    assert.deepEqual(un.source.candidateSources_REVIEW_ONLY_NOT_ASSIGNED, [], "no candidate is invented");
    assert.equal(un.payments.length, 2);
    assert.equal(un.identicalPaymentGroups.length, 1);
    const g = un.identicalPaymentGroups[0];
    assert.match(g.verdict, /UNDETERMINED/); assert.equal(g.count, 2); assert.equal(g.approvedTotalOnObligation, 1_400_000); assert.equal(g.bothFitInsideObligation, true);
    assert.equal(g.sameAmountSameDayOnOtherObligations.length, 1, "the identical payment on another obligation is surfaced");
    assert.match(un.impact.driver.note, /NOT in any driver's balance/);
    assert.equal(un.impact.obligationOutstanding, 100_000);
    assert.equal(li.source.kind, "Declarer Dispatch"); assert.equal(li.source.driverId, driverId); assert.equal(li.impact.driver.driverId, driverId);
    assert.deepEqual({ t: await prisma.transport.count(), p: await prisma.transportPayment.count(), a: await prisma.auditLog.count() }, before, "nothing was created, changed or removed");
  });
  test("source pin: strictly read-only (no create/update/upsert/delete, no raw SQL, no actions import)", () => {
    const code = fs.readFileSync("scripts/diagnoseTransportCases.ts", "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/);
    assert.doesNotMatch(code, /\$executeRaw|\$queryRaw|Unsafe|app\/actions|approve(Transport|Driver)Payment|approveDeclarerDispatch/);
  });
});
