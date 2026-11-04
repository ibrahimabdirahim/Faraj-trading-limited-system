// 2026-09-25 "Unified Driver, Declarer Dispatch & Transport Management".
//
// The connection uses ONLY the relationships that already existed:
//   Driver ← DeclarerDispatch.driverId (nullable, SetNull)   [Driver → Dispatch]
//   DeclarerDispatch ← Transport.dispatchId (nullable)        [Dispatch → Transport, 1..n]
//   Transport ← TransportPayment.transportId                  [Transport → Payment]
// No new column, no Transport.driverId, no DriverBalance table. The Transporter column resolves
// Transport → Dispatch → Driver (resolveTransporterName); per-driver figures are foldTransportByDriver
// over the SAME getTransportPayableRows every Transport screen reads, one row per currency.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getTransportPayableRows, getTransportDetail, foldTransportByDriver, foldTransportTotals, flattenTransportPaymentHistory, resolveTransporterName, dispatchDriverSnapshot, transportPaymentStatus, transportNumber, getTransportOpeningBalances, type TransportPayableRow } from "../lib/transport";
import { getCashLedger } from "../lib/metrics";
import { getDrivers, getDriverProfile, getActiveDrivers } from "../lib/drivers";
import { syncLineTransport, lineTransportTotal } from "../lib/lineTransport";
import { transportSearchText } from "../components/suppliers/TransportPayableTable";
import { declarerDispatchNumber } from "../lib/format";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const DATE = new Date("2026-09-24T00:00:00.000Z");

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => { await prisma.$disconnect(); });

// A complete freight fixture: one user, one declarer, one product, one driver, N dispatches each
// with lines + a line-allocated Transport in a given currency (the exact way createDeclarerDispatch
// saves them), plus optional standalone transports. Everything is "[test]"-tagged and removed in
// `finally`, in dependency order.
type DispatchSpec = { qty: number; perUnit: number; currency: "CDF" | "USD"; driver?: "A" | "B" | null; standalone?: number };
async function withFreight(specs: DispatchSpec[], fn: (ctx: { userId: string; driverA: { id: string; name: string; driverNo: string }; driverB: { id: string; name: string; driverNo: string }; dispatches: { id: string; seq: number; transportId: string | null }[] }) => Promise<void>) {
  const tag = uniq();
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] freight ${tag}`, email: `freight-${tag}@example.invalid`, username: `freight${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const declarer = await prisma.declarer.create({ data: { name: `[test] freight-declarer ${tag}` } });
  const product = await prisma.product.create({ data: { name: `[test] Rice ${tag}`, unit: "Bag", baseCost: 20, currency: "CDF" } });
  const driverA = await prisma.driver.create({ data: { name: `[test] Ahmed Hassan ${tag}`, driverNo: `DR-A${tag.slice(-4)}` } });
  const driverB = await prisma.driver.create({ data: { name: `[test] Mohamed Ali ${tag}`, driverNo: `DR-B${tag.slice(-4)}` } });
  const dispatches: { id: string; seq: number; transportId: string | null }[] = [];
  try {
    for (const spec of specs) {
      const driverId = spec.driver === "A" ? driverA.id : spec.driver === "B" ? driverB.id : null;
      const driver = spec.driver === "A" ? driverA : spec.driver === "B" ? driverB : null;
      const d = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId: declarer.id, driverId, driverName: driver?.name ?? "", driverNo: driver?.driverNo ?? "", date: DATE, createdById: user.id } });
      const lineAmount = spec.qty * spec.perUnit;
      let transportId: string | null = null;
      await prisma.$transaction(async (tx) => {
        await tx.declarerDispatchLine.createMany({ data: [{ dispatchId: d.id, productId: product.id, quantity: spec.qty, unitCost: 20, currency: "CDF", transportCost: lineAmount }] });
        // transporterName deliberately EMPTY — exactly what the dispatch form sends (its transporter
        // input was removed 2026-09-22), i.e. the "Not assigned" case the ticket starts from.
        await syncLineTransport(tx, { dispatchId: d.id }, lineTransportTotal([{ transportCost: lineAmount }]), { transporterName: "", currency: spec.currency }, DATE, user.id);
      });
      const t = await prisma.transport.findFirst({ where: { dispatchId: d.id, lineAllocated: true } });
      transportId = t?.id ?? null;
      if (spec.standalone) await prisma.transport.create({ data: { dispatchId: d.id, transporterName: "", amount: spec.standalone, currency: spec.currency, date: DATE, createdById: user.id } });
      dispatches.push({ id: d.id, seq: d.seq, transportId });
    }
    await fn({ userId: user.id, driverA, driverB, dispatches });
  } finally {
    await prisma.transport.deleteMany({ where: { dispatchId: { in: dispatches.map((d) => d.id) } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
    await prisma.driver.deleteMany({ where: { id: { in: [driverA.id, driverB.id] } } });
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.declarer.delete({ where: { id: declarer.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

async function pay(transportId: string, amount: number, currency: "CDF" | "USD", userId: string, date = DATE) {
  return prisma.transportPayment.create({ data: { transportId, amount, currency, date, method: "Cash", referenceNumber: `RC-${uniq().slice(-4)}`, createdById: userId } });
}

describe("relationships & Transporter resolution (13–15, 32–33)", () => {
  test("resolveTransporterName: driver wins, then the recorded free-text name, then 'Not assigned' — never a guess", () => {
    assert.equal(resolveTransporterName("Ahmed Hassan", ""), "Ahmed Hassan");
    assert.equal(resolveTransporterName("Ahmed Hassan", "Prince"), "Ahmed Hassan", "the source dispatch's Managed Driver is THE transporter");
    assert.equal(resolveTransporterName(null, "Prince"), "Prince", "a purchase's free-text transporter is unchanged");
    assert.equal(resolveTransporterName(null, ""), "Not assigned");
    assert.equal(resolveTransporterName("  ", "  "), "Not assigned");
  });

  test("schema: the connection uses the existing FKs only — no Transport.driverId, no DriverBalance model; the only migration is the later, explicitly-required DriverOpeningBalance one", () => {
    const schema = read("database/prisma/schema.prisma");
    const transportModel = schema.slice(schema.indexOf("model Transport {"), schema.indexOf("\n}\n", schema.indexOf("model Transport {")));
    assert.match(transportModel, /dispatchId\s+String\?/); assert.doesNotMatch(transportModel, /driverId/);
    const dispatchModel = schema.slice(schema.indexOf("model DeclarerDispatch {"), schema.indexOf("\n}\n", schema.indexOf("model DeclarerDispatch {")));
    assert.match(dispatchModel, /driverId\s+String\?/);
    // `model DriverPayment` is the later, explicitly-required Pay Transport "Other" record (2026-10-29): a payment to a driver with no dispatch behind it.
    assert.doesNotMatch(schema, /model DriverBalance|model Transporter /);
    // The unified driver/dispatch/transport connection itself needed no migration (it reuses only
    // existing FKs). The one migration since is `driver_opening_balance` (2026-09-26), for a
    // genuinely new capability — see the dedicated describe block below for its own tests.
    const migrations = fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).filter((d) => /2026092[5-9]/.test(d));
    assert.deepEqual(migrations.filter((d) => !d.includes("driver_opening_balance") && !d.includes("goods_accounted") && !d.includes("company_expense_branch_balance") && !d.includes("supplier_settlement_branch_optional")), [], "no OTHER migration was added by this or the earlier connection ticket (the later Goods Settlement redesigns' additive goodsAccounted columns (branch + supplier), the Expense Settlement columns (company_expense_branch_balance), and the Supplier Goods Settlement branch removal (supplier_settlement_branch_optional) are named, not tripped)");
  });

  test("schema: DriverOpeningBalance is additive-only — one new table, no change to any existing table (2026-09-26 audit)", () => {
    const migrationDir = fs.readdirSync(path.join(__dirname, "../database/prisma/migrations")).find((d) => d.includes("driver_opening_balance"));
    assert.ok(migrationDir, "the migration exists");
    const sql = read(`database/prisma/migrations/${migrationDir}/migration.sql`);
    assert.match(sql, /CREATE TABLE "DriverOpeningBalance"/);
    assert.doesNotMatch(sql, /ALTER TABLE "Driver"|ALTER TABLE "Transport"|ALTER TABLE "TransportPayment"|ALTER TABLE "DeclarerDispatch"|DROP /, "no existing table is altered or dropped");
    const model = read("database/prisma/schema.prisma");
    const start = model.indexOf("model DriverOpeningBalance {");
    const body = model.slice(start, model.indexOf("\n}\n", start));
    assert.match(body, /driverId\s+String\s+@unique/, "one row per driver");
    assert.match(body, /amountCdf\s+Float\s+@default\(0\)/); assert.match(body, /amountUsd\s+Float\s+@default\(0\)/);
    assert.doesNotMatch(body, /convention/, "a straightforward amount-owed figure, not a signed/dual-convention balance");
  });

  test("real DB: a dispatch's Transport resolves its driver THROUGH the dispatch; a driverless dispatch stays 'Not assigned'; amounts untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }, { qty: 300, perUnit: 9, currency: "CDF", driver: null }], async ({ driverA, dispatches }) => {
      const rows = await getTransportPayableRows();
      const withDriver = rows.find((r) => r.id === dispatches[0].transportId)!;
      const without = rows.find((r) => r.id === dispatches[1].transportId)!;
      assert.equal(withDriver.transporterName, driverA.name, "14: Transporter shows the driver name");
      assert.deepEqual([withDriver.driverId, withDriver.driverNo, withDriver.recordedTransporterName, withDriver.dispatchSeq], [driverA.id, driverA.driverNo, "", dispatches[0].seq]);
      assert.equal(without.transporterName, "Not assigned", "15/33: no driver → Not assigned, nothing fabricated");
      assert.equal(without.driverId, null);
      assert.equal(withDriver.amount, 4700, "20/34: 500 × 9.40 stored amount unchanged by resolution");
      assert.equal(without.amount, 2700);
      const stored = await prisma.transport.findUniqueOrThrow({ where: { id: dispatches[0].transportId! } });
      assert.equal(stored.transporterName, "", "the stored free-text field is NOT rewritten — resolution is read-side only");
    });
  });
});

describe("Managed Drivers list & Driver Profile (1–8, 16–17, 28–31)", () => {
  test("drivers list: dispatch count from the relationship; Total Transport / Paid / Outstanding per currency, derived, never stored", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([
      { qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }, { qty: 300, perUnit: 9, currency: "CDF", driver: "A" },
      { qty: 100, perUnit: 2, currency: "USD", driver: "A" }, { qty: 1000, perUnit: 10.7, currency: "CDF", driver: "B" },
    ], async ({ userId, driverA, driverB, dispatches }) => {
      await pay(dispatches[0].transportId!, 2000, "CDF", userId);
      await pay(dispatches[2].transportId!, 50, "USD", userId);
      const rows = await getDrivers({ withTransport: true });
      const a = rows.find((r) => r.id === driverA.id)!;
      const b = rows.find((r) => r.id === driverB.id)!;
      assert.equal(a.dispatchCount, 3, "3/16: dispatches counted from DeclarerDispatch.driverId");
      assert.equal(b.dispatchCount, 1);
      assert.deepEqual(a.transport.map((x) => [x.currency, x.jobs, x.transportCost, x.paid, x.outstanding]), [["CDF", 2, 7400, 2000, 5400], ["USD", 1, 200, 50, 150]], "28–30: CDF and USD are separate rows, never summed");
      assert.deepEqual(b.transport.map((x) => [x.currency, x.jobs, x.transportCost, x.paid, x.outstanding]), [["CDF", 1, 10700, 0, 10700]]);
      const driverRow = await prisma.driver.findUniqueOrThrow({ where: { id: driverA.id } });
      assert.deepEqual(Object.keys(driverRow).sort(), ["createdAt", "driverNo", "id", "name", "notes", "status"], "nothing financial is stored on Driver");
    });
  });

  test("driver profile: dispatches, transport history, payments, per-currency outstanding — the driver's own slice of the Transport page rows", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([
      { qty: 500, perUnit: 9.4, currency: "CDF", driver: "A", standalone: 1000 }, { qty: 100, perUnit: 2, currency: "USD", driver: "A" }, { qty: 300, perUnit: 9, currency: "CDF", driver: "B" },
    ], async ({ userId, driverA, driverB, dispatches }) => {
      await pay(dispatches[0].transportId!, 2000, "CDF", userId, new Date("2026-09-25T00:00:00.000Z"));
      const profile = (await getDriverProfile(driverA.id, { withTransport: true }))!;
      assert.equal(profile.driver.name, driverA.name);
      assert.equal(profile.dispatchCount, 2, "5: dispatches");
      assert.equal(profile.transportJobs, 3, "17: a dispatch can carry more than one Transport (line-allocated + standalone) — jobs ≠ dispatches");
      assert.deepEqual(profile.dispatches.map((d) => d.totalQuantity).sort(), [100, 500]);
      assert.deepEqual(profile.totals.map((x) => [x.currency, x.jobs, x.transportCost, x.paid, x.outstanding]), [["CDF", 2, 5700, 2000, 3700], ["USD", 1, 200, 0, 200]], "8/31: outstanding per currency");
      assert.equal(profile.payments.length, 1, "7: payments");
      assert.deepEqual([profile.payments[0].amount, profile.payments[0].outstandingAfter, profile.payments[0].transportId], [2000, 2700, dispatches[0].transportId]);
      assert.ok(profile.transports.every((r) => r.driverId === driverA.id), "6: only this driver's obligations");
      // The profile's rows ARE the Transport page's rows (same ids, same figures) — not a second query.
      const pageRows = await getTransportPayableRows();
      for (const r of profile.transports) assert.deepEqual(pageRows.find((p) => p.id === r.id), r);
      // Another driver's data never leaks through this profile.
      const other = (await getDriverProfile(driverB.id, { withTransport: true }))!;
      assert.equal(other.transportJobs, 1); assert.equal(other.totals[0].transportCost, 2700);
      assert.equal(await getDriverProfile("no-such-driver", { withTransport: true }), null, "unknown id → null (the page 404s), never a fabricated profile");
    });
  });

  test("9/21: only Active drivers are offered on a new dispatch; an Inactive driver keeps its history and profile", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }], async ({ driverA }) => {
      assert.ok((await getActiveDrivers()).some((d) => d.id === driverA.id));
      await prisma.driver.update({ where: { id: driverA.id }, data: { status: "Inactive" } });
      assert.ok(!(await getActiveDrivers()).some((d) => d.id === driverA.id), "inactive → not selectable");
      const profile = (await getDriverProfile(driverA.id, { withTransport: true }))!;
      assert.equal(profile.transportJobs, 1); assert.equal(profile.driver.status, "Inactive");
      assert.equal((await getTransportPayableRows()).find((r) => r.driverId === driverA.id)!.transporterName, driverA.name, "historical transport still resolves to the inactive driver");
    });
  });
});

describe("payments & status (21–26), edit/duplicates (12, 22–23, 36)", () => {
  test("partial → Partially Paid, full → Paid; profile Paid/Outstanding follow; the obligation row is never duplicated", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }], async ({ userId, driverA, dispatches }) => {
      const tid = dispatches[0].transportId!;
      const row = async () => (await getTransportPayableRows()).find((r) => r.id === tid)!;
      assert.deepEqual([(await row()).paid, (await row()).outstanding, (await row()).status], [0, 4700, "unpaid"]);
      await pay(tid, 2000, "CDF", userId);
      assert.deepEqual([(await row()).paid, (await row()).outstanding, (await row()).status], [2000, 2700, "partial"], "25: partial");
      await pay(tid, 2700, "CDF", userId);
      assert.deepEqual([(await row()).paid, (await row()).outstanding, (await row()).status], [4700, 0, "paid"], "26: paid");
      const profile = (await getDriverProfile(driverA.id, { withTransport: true }))!;
      assert.deepEqual([profile.totals[0].paid, profile.totals[0].outstanding], [4700, 0], "22–24: Driver Profile reflects the same payments");
      assert.equal(transportPaymentStatus(4700, 2000), "partial"); assert.equal(transportPaymentStatus(4700, 4700), "paid"); assert.equal(transportPaymentStatus(4700, 0), "unpaid");
      assert.equal(await prisma.transport.count({ where: { dispatchId: dispatches[0].id } }), 1, "36: one obligation");
    });
  });

  test("12/22/23: re-saving a dispatch's lines (edit) updates the ONE line-allocated Transport in place — never a second row; a driver change re-resolves the transporter without touching the amount", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }], async ({ userId, driverA, driverB, dispatches }) => {
      const d = dispatches[0];
      const before = await prisma.transport.findFirstOrThrow({ where: { dispatchId: d.id } });
      // The same syncLineTransport updateDeclarerDispatch runs, twice (an unchanged save, then a quantity change).
      for (const amount of [4700, 4700, 9400]) {
        await prisma.$transaction(async (tx) => { await syncLineTransport(tx, { dispatchId: d.id }, amount, { transporterName: "", currency: "CDF" }, DATE, userId); });
      }
      const after = await prisma.transport.findMany({ where: { dispatchId: d.id } });
      assert.equal(after.length, 1, "no duplicate obligation on edit or double-save");
      assert.equal(after[0].id, before.id); assert.equal(after[0].amount, 9400);
      // Driver hand-over on the dispatch: Transport → Dispatch → Driver now resolves to B.
      await prisma.declarerDispatch.update({ where: { id: d.id }, data: { driverId: driverB.id, driverName: driverB.name, driverNo: driverB.driverNo } });
      const row = (await getTransportPayableRows()).find((r) => r.id === before.id)!;
      assert.equal(row.transporterName, driverB.name); assert.equal(row.amount, 9400);
      assert.equal((await getDriverProfile(driverA.id, { withTransport: true }))!.transportJobs, 0); assert.equal((await getDriverProfile(driverB.id, { withTransport: true }))!.transportJobs, 1);
    });
  });

  test("source: edit/lock/payment rules are the existing ones — locked dispatches can't be edited, a paid obligation can't change currency or drop below what was paid, payments can't exceed outstanding", () => {
    const actions = code("app/actions.ts");
    // 2026-11-05: an approved dispatch is no longer refused outright — it is edited through the protected reconciliation (stock re-validated under locks, transport updated in place, audited).
    assert.match(actions, /const approvedEdit = existing\.locked \|\| existing\.status === "approved";/);
    const lib = code("lib/lineTransport.ts");
    assert.match(lib, /Transport payments have already been recorded in \$\{existing\.currency\} — the transport currency can't be changed\./);
    assert.match(lib, /if \(amount < paid\) throw new LineTransportError/);
    assert.match(actions, /const amountError = transportPaymentAmountError\(input\.amount, room\);/);
    assert.match(actions, /const driverChange = existing\.driverId !== input\.driverId \? ` · driver changed: \$\{existing\.driverName \|\| "none"\} → \$\{driverResolved\.name\}` : "";/, "27: a driver change is written to the audit log");
    assert.match(actions, /const paidTo = resolveTransporterName\(dispatchDriverSnapshot\(transport\.dispatch\)\.driverName, transport\.transporterName\);/, "27: payment audit names the resolved (snapshot) driver");
  });
});

describe("historical attribution audit (2026-09-25): the dispatch's driver SNAPSHOT is what the Transport shows", () => {
  test("dispatchDriverSnapshot: snapshot name/number first; the live Driver row only supplies the id (profile link) and a fallback name", () => {
    const live = { id: "d1", name: "Ahmed Hassan (renamed)", driverNo: "DR-999" };
    assert.deepEqual(dispatchDriverSnapshot({ driverName: "Ahmed Hassan", driverNo: "DR-001", driver: live }), { driverId: "d1", driverName: "Ahmed Hassan", driverNo: "DR-001" });
    assert.deepEqual(dispatchDriverSnapshot({ driverName: "Ahmed Hassan", driverNo: "DR-001", driver: null }), { driverId: null, driverName: "Ahmed Hassan", driverNo: "DR-001" }, "driver deleted (SetNull): the name survives, the link does not");
    assert.deepEqual(dispatchDriverSnapshot({ driverName: "", driverNo: "", driver: live }), { driverId: "d1", driverName: "Ahmed Hassan (renamed)", driverNo: "DR-999" }, "empty snapshot → live fallback");
    assert.deepEqual(dispatchDriverSnapshot({ driverName: "", driverNo: "", driver: null }), { driverId: null, driverName: null, driverNo: null });
    assert.deepEqual(dispatchDriverSnapshot(null), { driverId: null, driverName: null, driverNo: null }, "purchase-sourced transport: no dispatch at all");
  });

  test("real DB: renaming the Driver later does NOT rewrite what the transport shows; deleting the Driver keeps the name and drops only the link/per-driver attribution; the stored rows are untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }], async ({ userId, driverA, dispatches }) => {
      const tid = dispatches[0].transportId!;
      await pay(tid, 700, "CDF", userId);
      await prisma.driver.update({ where: { id: driverA.id }, data: { name: `${driverA.name} RENAMED`, driverNo: "DR-NEW" } });
      let row = (await getTransportPayableRows()).find((r) => r.id === tid)!;
      assert.equal(row.transporterName, driverA.name, "the at-dispatch-time name, same as the dispatch table/detail/print show");
      assert.equal(row.driverNo, driverA.driverNo); assert.equal(row.driverId, driverA.id, "still linked to the profile");
      assert.equal((await getTransportDetail(tid))!.driverName, driverA.name);
      await prisma.driver.delete({ where: { id: driverA.id } });
      row = (await getTransportPayableRows()).find((r) => r.id === tid)!;
      assert.equal(row.transporterName, driverA.name, "deleted driver: the dispatch snapshot still names them (schema: 'deleting a party must never corrupt a real historical record')");
      assert.equal(row.driverId, null, "no profile to link to");
      assert.deepEqual([row.amount, row.paid, row.outstanding], [4700, 700, 4000], "amounts and the payment are untouched");
      assert.equal(foldTransportByDriver([row]).length, 0, "no Managed Driver to attribute the totals to");
      const stored = await prisma.transport.findUniqueOrThrow({ where: { id: tid }, include: { payments: true } });
      assert.equal(stored.transporterName, ""); assert.equal(stored.payments.length, 1);
      const dispatch = await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dispatches[0].id } });
      assert.deepEqual([dispatch.driverId, dispatch.driverName], [null, driverA.name], "SetNull kept the snapshot — the existing rule this resolution now honours");
    });
  });

  test("real DB: three transports on ONE dispatch (line-allocated + 2 standalone, one paid) all resolve to the dispatch's driver; payments never move when the driver changes", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A", standalone: 2000 }], async ({ userId, driverA, driverB, dispatches }) => {
      const d = dispatches[0];
      const third = await prisma.transport.create({ data: { dispatchId: d.id, transporterName: "", amount: 1500, currency: "CDF", date: DATE, createdById: userId } });
      const payment = await pay(d.transportId!, 4700, "CDF", userId);
      const rows = () => getTransportPayableRows().then((all) => all.filter((r) => r.sourceId === d.id));
      let mine = await rows();
      assert.equal(mine.length, 3);
      assert.ok(mine.every((r) => r.transporterName === driverA.name && r.driverId === driverA.id), "all three resolve to Ahmed");
      assert.deepEqual(mine.map((r) => [r.amount, r.status]).sort((a, b) => Number(a[0]) - Number(b[0])), [[1500, "unpaid"], [2000, "unpaid"], [4700, "paid"]]);
      assert.deepEqual(foldTransportByDriver(mine).map((x) => [x.jobs, x.transportCost, x.paid, x.outstanding]), [[3, 8200, 4700, 3500]]);
      const cashBefore = (await getCashLedger({})).filter((e) => e.type === "Transport Payment" && e.description.includes(transportNumber(mine.find((r) => r.id === d.transportId)!.seq)));
      // Driver hand-over on the (pending) dispatch, exactly as updateDeclarerDispatch writes it.
      await prisma.declarerDispatch.update({ where: { id: d.id }, data: { driverId: driverB.id, driverName: driverB.name, driverNo: driverB.driverNo } });
      mine = await rows();
      assert.ok(mine.every((r) => r.transporterName === driverB.name), "the dispatch (and so its transports) now show Mohamed — the dispatch's own screens do the same");
      const paidRow = mine.find((r) => r.id === d.transportId)!;
      assert.deepEqual([paidRow.paid, paidRow.outstanding, paidRow.status, paidRow.payments[0].id, paidRow.payments[0].amount], [4700, 0, "paid", payment.id, 4700], "the payment stays on its own Transport row, amount and outstanding unchanged");
      assert.equal(await prisma.transport.count({ where: { dispatchId: d.id } }), 3, "no duplicate");
      assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: payment.id } })).transportId, d.transportId);
      const cashAfter = (await getCashLedger({})).filter((e) => e.type === "Transport Payment" && e.description.includes(transportNumber(paidRow.seq)));
      assert.deepEqual(cashAfter.map((e) => [e.outCdf, e.description]), cashBefore.map((e) => [e.outCdf, e.description]), "Cash Flow amount and description unchanged by the hand-over");
      assert.match(cashAfter[0].description, /Cash to Transporter — Not assigned \(TR-/, "Cash Flow deliberately prints the RECORDED transporter snapshot (empty for a dispatch's line transport) — pre-existing, pinned elsewhere, not the resolved driver");
      void third;
    });
  });

  test("permission split: without suppliers:view the driver list and profile carry NO transport figures at all", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }], async ({ driverA }) => {
      const listRow = (await getDrivers()).find((r) => r.id === driverA.id)!;
      assert.deepEqual([listRow.dispatchCount, listRow.transport], [1, []], "default (inventory-only) list: dispatch count yes, money no");
      const profile = (await getDriverProfile(driverA.id))!;
      assert.deepEqual([profile.dispatchCount, profile.transportJobs, profile.totals, profile.transports, profile.payments], [1, 0, [], [], []]);
    });
    const table = code("components/inventory/DriversTable.tsx");
    assert.match(table, /\{canViewTransport && h\("Total Transport", "transport", "num"\)\}/);
    assert.match(table, /\{canViewTransport && <td className="num"><MoneyByCurrency rows=\{r\.transport\} field="outstanding" highlight \/><\/td>\}/);
    assert.match(code("app/(app)/inventory/drivers/page.tsx"), /getDrivers\(\{ withTransport: canViewTransport \}\)/);
    assert.match(code("app/(app)/inventory/drivers/\[id\]/page.tsx"), /getDriverProfile\(id, \{ withTransport: canViewTransport \}\)/);
    assert.match(code("app/actions.ts"), /export async function getDriversAction\(\) \{\n\s+await requirePermission\("inventory", "view"\);\n\s+return getDrivers\(\);/, "the inventory-gated action never returns transport money");
  });
});

describe("Drivers List tab helpers (2026-09-25 redesign) — pure, over canonical rows", () => {
  test("buildDriverListRows: every driver appears; Outstanding per currency, reconciling with the transactions; pageWindow is a display window", async () => {
    const { buildDriverListRows, pageWindow } = await import("../components/suppliers/DriversListPanel");
    const row = (over: Partial<TransportPayableRow>): TransportPayableRow => ({
      id: "t", seq: 1, transporterName: "A", amount: 0, currency: "CDF", date: "2026-09-24", reference: "", notes: "", paid: 0, outstanding: 0, status: "unpaid",
      sourceType: "dispatch", sourceId: "d", sourceLabel: "", sourceSupplierId: null, sourceDeclarerId: null, driverId: "A", driverName: "A", driverNo: "DR-1", recordedTransporterName: "",
      dispatchSeq: 1, dispatchDate: "2026-09-24", dispatchStatus: "approved", createdByName: "", payments: [], ...over,
    });
    const rows = [
      row({ id: "1", amount: 8700, paid: 4000, outstanding: 4700, status: "partial" }),
      row({ id: "2", currency: "USD", amount: 500, paid: 200, outstanding: 300, status: "partial" }),
      row({ id: "3", driverId: null, driverName: null, driverNo: null, transporterName: "Not assigned", amount: 1000, outstanding: 1000 }),
    ];
    const drivers = [
      { id: "A", name: "THIERY", driverNo: "DR-1", status: "Active", notes: "", openingBalance: { amountCdf: 3000, amountUsd: 0, effectiveDate: "2026-09-01", notes: "" } },
      { id: "B", name: "Nobody", driverNo: "", status: "Active", notes: "", openingBalance: null },
    ];
    const all = buildDriverListRows(drivers, rows);
    assert.deepEqual(all.map((r) => [r.name, r.totals.map((t) => [t.currency, t.jobs, t.transportCost, t.paid, t.outstanding, t.openingBalance])]), [["THIERY", [["CDF", 1, 8700, 4000, 7700, 3000], ["USD", 1, 500, 200, 300, 0]]], ["Nobody", []]], "Outstanding = Opening Balance + Transport Costs − Transport Payments, per currency, never 8,700 + 500");
    // Driver Outstanding reconciles: Opening Balance (3,000) + the CDF rows' own outstanding sum (4,700) = 7,700.
    assert.equal(all[0].totals[0].outstanding, 3000 + rows.filter((r) => r.driverId === "A" && r.currency === "CDF").reduce((a, r) => a + r.outstanding, 0));
    assert.deepEqual(pageWindow(18, 1), { page: 1, pages: 2, from: 1, to: 10 });
    assert.deepEqual(pageWindow(18, 2), { page: 2, pages: 2, from: 11, to: 18 });
    assert.deepEqual(pageWindow(18, 9), { page: 2, pages: 2, from: 11, to: 18 }, "clamped");
    assert.deepEqual(pageWindow(0, 1), { page: 1, pages: 1, from: 0, to: 0 });
  });
});

describe("Transport search & detail (16–19)", () => {
  test("search text covers driver name, driver no., DD-number, TR-number, source and reference", () => {
    const r: TransportPayableRow = {
      id: "t1", seq: 38, transporterName: "Ahmed Hassan", amount: 4700, currency: "CDF", date: "2026-09-24", reference: "REF-9", notes: "",
      paid: 0, outstanding: 4700, status: "unpaid", sourceType: "dispatch", sourceId: "d1", sourceLabel: "ABC Declarer", sourceSupplierId: null, sourceDeclarerId: "dec",
      driverId: "drv", driverName: "Ahmed Hassan", driverNo: "DR-001", recordedTransporterName: "", dispatchSeq: 38, dispatchDate: "2026-09-24", dispatchStatus: "approved", createdByName: "x", payments: [],
    };
    const text = transportSearchText(r);
    for (const q of ["ahmed hassan", "dr-001", declarerDispatchNumber(38).toLowerCase(), transportNumber(38).toLowerCase(), "abc declarer", "ref-9"]) assert.ok(text.includes(q), q);
    assert.ok(!transportSearchText({ ...r, driverId: null, driverName: null, driverNo: null, transporterName: "Not assigned", dispatchSeq: null }).includes("dr-001"));
  });

  test("real DB: Transport Detail shows the driver (through the dispatch), the dispatch number, quantity, per-unit, amount, paid, outstanding, goods and payments", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }], async ({ userId, driverA, dispatches }) => {
      await pay(dispatches[0].transportId!, 2000, "CDF", userId);
      const d = (await getTransportDetail(dispatches[0].transportId!))!;
      assert.deepEqual([d.driverId, d.driverName, d.driverNo, d.transporterName], [driverA.id, driverA.name, driverA.driverNo, driverA.name], "19: detail shows the driver");
      assert.deepEqual([d.sourceType, d.sourceNumber, d.sourceDate], ["dispatch", declarerDispatchNumber(dispatches[0].seq), "2026-09-24"]);
      assert.deepEqual([d.totalQuantity, d.transportPerUnit, d.amount, d.paid, d.outstanding, d.status], [500, 9.4, 4700, 2000, 2700, "partial"]);
      assert.deepEqual(d.lines.map((l) => [l.quantity, l.unitCost, l.value, l.transportCost, l.transportPerUnit]), [[500, 20, 10000, 4700, 9.4]]);
      assert.equal(d.payments.length, 1);
      assert.equal(await getTransportDetail("no-such-transport"), null);
    });
  });

  test("source: the Transporter cell links to THE Driver Profile page; the profile page is the only driver profile; the detail action is gated server-side", () => {
    const table = code("components/suppliers/TransportPayableTable.tsx");
    assert.match(table, /<Link href=\{`\/inventory\/drivers\/\$\{r\.driverId\}`\}/, "7: transporter click → driver profile");
    assert.match(table, /r\.driverId \? <Link/, "a driverless row stays plain text");
    assert.match(table, /<TransportDetailModal transportId=\{detailFor\}/, "11: Transport Details");
    assert.match(code("components/suppliers/TransportWorkspace.tsx"), /<DriversListPanel drivers=\{drivers\} rows=\{rows\} otherPayments=\{otherPayments\} canManageDrivers=\{canManageDrivers\} \/>/, "19: the Drivers List tab (per-driver overview)");
    assert.match(code("components/inventory/DriversTable.tsx"), /<Link href=\{`\/inventory\/drivers\/\$\{row\.id\}`\} className="icon-btn"/, "4: View → the same profile page");
    assert.doesNotMatch(code("components/inventory/DriversTable.tsx"), /DriverDetailModal/, "the list no longer opens a separate driver modal");
    const page = code("app/(app)/inventory/drivers/[id]/page.tsx");
    assert.match(page, /checkPageAccess\("inventory", "view"\)/); assert.match(page, /hasPermission\(user\.id, "suppliers", "view"\)/); assert.match(page, /hasPermission\(user\.id, "suppliers", "create"\)/);
    assert.match(page, /if \(!profile\) notFound\(\);/);
    const actions = code("app/actions.ts");
    assert.match(actions, /export async function getTransportDetailAction\(id: string\) \{\n\s+await requirePermission\("suppliers", "view"\);/, "38: unauthorized transport detail is refused server-side");
    assert.match(actions, /export async function createTransportPayment\(input: TransportPaymentInput\) \{\n\s+const user = await requirePermission\("suppliers", "create"\);/, "27/41: paying needs suppliers:create; transportId is looked up server-side");
    assert.match(actions, /const room = await transportRoomFor\(tx, input\.transportId/, "42: outstanding is recomputed inside the lock, never trusted from the client");
    assert.match(actions, /async function resolveDeclarerDispatchDriver\(driverId: string\)/, "40: the driver is resolved from the real Driver row, never a client-supplied name");
    assert.match(code("components/suppliers/DeclarerDispatchForm.tsx"), /Driver \/ Transporter<\/label>/);
    assert.match(code("components/suppliers/RecordTransportPaymentForm.tsx"), /\{editing \? "Edit Transport Payment" : driverName \? "Pay Driver" : "Pay Transport"\}/, "12: Pay Driver identifies the driver, same payment action");
    assert.doesNotMatch(read("app/actions.ts") + read("lib/drivers.ts") + read("lib/transport.ts"), /calculateDriverBalance|calculateDriverOutstanding|calculateTransportPayable/, "33: no duplicate balance formula");
    for (const f of ["lib/drivers.ts", "components/inventory/DriverProfile.tsx", "components/inventory/DriversTable.tsx", "components/suppliers/DriversListPanel.tsx", "components/suppliers/TransportDetailModal.tsx"]) assert.doesNotMatch(read(f), /Math\.abs\(/, `${f}: no Math.abs`);
    // lib/transport.ts: the only Math.abs is a pre-existing one outside this ticket's functions.
    const transportLib = code("lib/transport.ts");
    for (const fn of ["export function foldTransportByDriver(", "export async function getTransportDetail(", "export function resolveTransporterName("]) {
      const body = transportLib.slice(transportLib.indexOf(fn), transportLib.indexOf("\n}\n", transportLib.indexOf(fn)));
      assert.doesNotMatch(body, /Math\.abs\(|-\s*\(/, `${fn}: no sign tricks`);
    }
    // Driver profile: transport money is shown only with suppliers:view; Pay Driver only with suppliers:create.
    const profile = code("components/inventory/DriverProfile.tsx");
    assert.match(profile, /canViewTransport && canPay && \(/); assert.match(profile, /\{canViewTransport && \(/);
  });
});

describe("regression (43–50): company totals, statement, opening balance unchanged by driver resolution", () => {
  test("foldTransportTotals over the same rows is unchanged; per-driver rows sum to the driver-attributed part of it; the opening balance is never attributed to a driver", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFreight([{ qty: 500, perUnit: 9.4, currency: "CDF", driver: "A" }, { qty: 300, perUnit: 9, currency: "CDF", driver: null }, { qty: 100, perUnit: 2, currency: "USD", driver: "B" }], async ({ userId, dispatches, driverA }) => {
      await pay(dispatches[0].transportId!, 700, "CDF", userId);
      const rows = (await getTransportPayableRows()).filter((r) => dispatches.some((d) => d.transportId === r.id));
      const totals = foldTransportTotals(rows, await getTransportOpeningBalances());
      const cdf = totals.find((x) => x.currency === "CDF")!;
      assert.deepEqual([cdf.transportCost, cdf.paid, cdf.outstanding - cdf.openingBalance], [7400, 700, 6700], "50: Transport Balance Summary figures unchanged");
      const byDriver = foldTransportByDriver(rows);
      assert.deepEqual(byDriver.map((x) => [x.driverId === driverA.id ? "A" : "B", x.currency, x.transportCost, x.paid, x.outstanding]), [["A", "CDF", 4700, 700, 4000], ["B", "USD", 200, 0, 200]]);
      assert.equal(byDriver.reduce((a, x) => a + (x.currency === "CDF" ? x.transportCost : 0), 0) + 2700, cdf.transportCost, "driver rows + the unassigned row = the company CDF total");
      assert.ok(byDriver.every((x) => !("openingBalance" in x)), "no opening balance on a driver");
      assert.equal(flattenTransportPaymentHistory(rows).length, 1);
    });
  });

  test("source: no accounting module reads Driver; stock costing, supplier/customer/branch balances and cash flow are untouched by this ticket", () => {
    for (const f of ["lib/stockCosting.ts", "lib/distribution.ts", "lib/centralStockPrice.ts", "lib/accountSigns.ts", "lib/cashWindow.ts"]) assert.doesNotMatch(read(f), /driver/i, f);
    assert.doesNotMatch(read("lib/metrics.ts"), /getDriverProfile|foldTransportByDriver/);
    // The transport balance every other system reads is still foldTransportTotals, untouched (2026-11-03: now through getTransportReportOutstanding, the Transport Report's final Outstanding, which getTransportBalance only negates).
    assert.match(code("lib/transport.ts"), /const totals = foldTransportTotals\(rows, openingBalances, foldDriverOtherPayments\(otherPayments\)\);\n\s+return \{ CDF: totals\.find/);
    assert.match(code("lib/transport.ts"), /return \{ cdf: -o\.CDF \+ 0, usd: -o\.USD \+ 0, count: o\.count \};/);
  });
});
