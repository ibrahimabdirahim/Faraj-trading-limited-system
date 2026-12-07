// 2026-09-26 "System-wide historical data compatibility and reconciliation".
//
// Every recent change (per-unit transport, driver resolution through the dispatch snapshot, driver
// opening balances, the Transport page, the purchase Inventory Value, the dispatch currency summary)
// is READ-SIDE: nothing is stored differently, every screen recomputes from the same rows it always
// had. This suite proves that records shaped exactly like PRE-change history are interpreted
// correctly by the CURRENT code, that re-saving them changes nothing, and that the read-only
// reconciliation script (scripts/reconcile-transport-history.ts) reports the local database clean.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import fs from "node:fs";
import path from "node:path";
import { getTransportPayableRows, getTransportDetail, resolveTransporterName, dispatchDriverSnapshot, transportPaymentStatus, applyDriverOpeningBalance, foldTransportByDriver, transportSourceType, TRANSPORT_SOURCE_LABEL } from "../lib/transport";
import { getDrivers, getDriverProfile } from "../lib/drivers";
import { lineTransportPerUnit, lineTransportFromPerUnit, syncLineTransport, lineTransportTotal, resolveLineTransportAmount } from "../lib/lineTransport";
import { dispatchSummaryTotals } from "../lib/dispatchSummary";
import { getCashLedger } from "../lib/metrics";
import { transactionInventoryValue, transactionLineTransport } from "../components/suppliers/TransactionProductLines";
import { reconcileTransportHistory } from "../scripts/reconcile-transport-history";

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const OLD = new Date("2026-09-20T00:00:00.000Z"); // before every change under test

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

// Legacy-shaped fixture: a purchase whose line transport was entered as a LINE AMOUNT (2026-09-21
// era, not divisible by quantity), a Transport with a free-text transporter, a dispatch recorded
// BEFORE drivers existed (driverId null, driverName ""), one recorded with a driver but no snapshot
// text (the brief 2026-09-14 window), and a driver with no opening balance row at all.
async function withLegacy(fn: (ctx: Record<string, string>) => Promise<void>) {
  const tag = uniq();
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `[test] legacy ${tag}`, email: `legacy-${tag}@example.invalid`, username: `legacy${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
  const supplier = await prisma.supplier.create({ data: { name: `[test] legacy-supplier ${tag}` } });
  const declarer = await prisma.declarer.create({ data: { name: `[test] legacy-declarer ${tag}` } });
  const product = await prisma.product.create({ data: { name: `[test] legacy-product ${tag}`, unit: "Bag", baseCost: 10, currency: "CDF" } });
  const driver = await prisma.driver.create({ data: { name: `[test] Legacy Driver ${tag}`, driverNo: `DR-LG${tag.slice(-4)}` } });
  const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: OLD, totalAmount: 7000, currency: "CDF", invoiceNumber: "INV-OLD" } });
  await prisma.$transaction(async (tx) => {
    await tx.supplierPurchaseLine.createMany({ data: [{ purchaseId: purchase.id, productName: "Rice", quantity: 7, unitCost: 1000, lineTotal: 7000, transportCost: 1000 }] });
    await syncLineTransport(tx, { purchaseId: purchase.id }, 1000, { transporterName: "Old Free-Text Transporter", currency: "CDF" }, OLD, user.id);
  });
  const preDriver = await prisma.declarerDispatch.create({ data: { declarerId: declarer.id, date: OLD, createdById: user.id, status: "approved", locked: true, approvedAt: OLD } });
  await prisma.$transaction(async (tx) => {
    await tx.declarerDispatchLine.createMany({ data: [{ dispatchId: preDriver.id, productId: product.id, quantity: 3, unitCost: 20, currency: "USD", transportCost: 1000 }] });
    await syncLineTransport(tx, { dispatchId: preDriver.id }, 1000, { transporterName: "", currency: "CDF" }, OLD, user.id);
  });
  const noSnapshot = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId: declarer.id, driverId: driver.id, driverName: "", driverNo: "", date: OLD, createdById: user.id } });
  await prisma.$transaction(async (tx) => {
    await tx.declarerDispatchLine.createMany({ data: [{ dispatchId: noSnapshot.id, productId: product.id, quantity: 100, unitCost: 20, currency: "CDF", transportCost: 940 }] });
    await syncLineTransport(tx, { dispatchId: noSnapshot.id }, 940, { transporterName: "", currency: "CDF" }, OLD, user.id);
  });
  try {
    await fn({ userId: user.id, supplierId: supplier.id, declarerId: declarer.id, productId: product.id, driverId: driver.id, driverName: driver.name, purchaseId: purchase.id, preDriverId: preDriver.id, noSnapshotId: noSnapshot.id });
  } finally {
    await prisma.transportPayment.deleteMany({ where: { transport: { OR: [{ purchase: { supplierId: supplier.id } }, { dispatch: { declarerId: declarer.id } }] } } });
    await prisma.transport.deleteMany({ where: { OR: [{ purchase: { supplierId: supplier.id } }, { dispatch: { declarerId: declarer.id } }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchase: { supplierId: supplier.id } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
    await prisma.driverOpeningBalance.deleteMany({ where: { driverId: driver.id } });
    await prisma.driver.delete({ where: { id: driver.id } });
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.declarer.delete({ where: { id: declarer.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

describe("historical records under the current rules — read-side, nothing rewritten", () => {
  test("real DB: legacy purchase transport (line amount, free-text transporter), a pre-driver dispatch, and a driver-but-no-snapshot dispatch all display correctly today", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withLegacy(async ({ purchaseId, preDriverId, noSnapshotId, driverId, driverName }) => {
      const rows = await getTransportPayableRows();
      const p = rows.find((r) => r.sourceId === purchaseId)!, pre = rows.find((r) => r.sourceId === preDriverId)!, ns = rows.find((r) => r.sourceId === noSnapshotId)!;
      assert.deepEqual([p.sourceType, p.transporterName, p.driverId, p.amount, p.status], ["purchase", "Old Free-Text Transporter", null, 1000, "unpaid"], "a free-text transporter recorded before drivers existed is kept as-is");
      assert.deepEqual([pre.sourceType, pre.transporterName, pre.driverId, pre.dispatchStatus], ["dispatch", "Not assigned", null, "approved"], "a dispatch recorded before Driver existed: 'Not assigned', real approved status, still visible");
      assert.deepEqual([ns.transporterName, ns.driverId], [driverName, driverId], "empty snapshot + live driver row → the documented live fallback");
      assert.equal(resolveTransporterName(dispatchDriverSnapshot({ driverName: "", driverNo: "", driver: null }).driverName, ""), "Not assigned");
    });
  });

  test("real DB: a legacy line amount not divisible by quantity (1,000 on 7) reloads as its exact per-unit figure and re-saves to the SAME stored amount — editing an old purchase changes nothing", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withLegacy(async ({ purchaseId, userId }) => {
      const line = await prisma.supplierPurchaseLine.findFirstOrThrow({ where: { purchaseId } });
      const perUnit = lineTransportPerUnit(line.transportCost, line.quantity);
      assert.equal(lineTransportFromPerUnit(line.quantity, perUnit), 1000, "lossless round-trip");
      // Exactly what updateSupplierPurchase now does: resolve the amount from the reloaded per-unit, then sync.
      const resolved = resolveLineTransportAmount({ quantity: line.quantity, transportPerUnit: perUnit });
      const before = await prisma.transport.findFirstOrThrow({ where: { purchaseId, lineAllocated: true } });
      const result = await prisma.$transaction(async (tx) => syncLineTransport(tx, { purchaseId }, lineTransportTotal([{ transportCost: resolved }]), { transporterName: before.transporterName, currency: before.currency }, OLD, userId));
      assert.equal(result, null, "no change → the obligation is not even touched");
      const after = await prisma.transport.findFirstOrThrow({ where: { purchaseId, lineAllocated: true } });
      assert.deepEqual([after.id, after.amount, after.transporterName], [before.id, 1000, "Old Free-Text Transporter"]);
      // The form's readonly path reads the stored line amount directly (no per-unit stored anywhere).
      assert.equal(transactionLineTransport({ productId: null, productName: "Rice", quantity: "7", unitCost: "1000", declarationFee: "", transportCost: "1000" }), 1000);
    });
  });

  test("real DB: a driver with NO opening-balance row (every pre-2026-09-26 driver) folds as opening 0 — Outstanding is exactly what it was before the feature", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withLegacy(async ({ driverId, noSnapshotId, userId }) => {
      const tid = (await getTransportPayableRows()).find((r) => r.sourceId === noSnapshotId)!.id;
      await prisma.transportPayment.create({ data: { transportId: tid, amount: 400, currency: "CDF", date: OLD, createdById: userId } });
      const row = (await getDrivers({ withTransport: true })).find((d) => d.id === driverId)!;
      assert.equal(row.openingBalance, null, "no row → null, never a fabricated 0/0 row");
      assert.deepEqual(row.transport.map((x) => [x.currency, x.openingBalance, x.transportCost, x.paid, x.outstanding]), [["CDF", 0, 940, 400, 540]]);
      const profile = (await getDriverProfile(driverId, { withTransport: true }))!;
      assert.deepEqual([profile.openingBalance, profile.totals[0].outstanding], [null, 540]);
      assert.deepEqual(applyDriverOpeningBalance(foldTransportByDriver(await getTransportPayableRows()).filter((x) => x.driverId === driverId), null, { id: driverId, name: "", driverNo: "" }).map((x) => x.outstanding), [540]);
      assert.equal(transportPaymentStatus(940, 400), "partial");
    });
  });

  test("pure: a historical dispatch's summary (USD-valued lines, CDF transport) under the new currency rule uses the stored line currencies and the company rate — no stored amount or currency is changed", () => {
    // The lines of the pre-driver dispatch above: 3 × $20 goods in USD, 1,000 FC transport.
    const lines = [{ currency: "USD" as const, goods: 60, transportCurrency: "CDF" as const, transport: 1000 }];
    const cdf = dispatchSummaryTotals(lines, "CDF", 2800);
    assert.deepEqual([cdf.goods, cdf.transport, cdf.grandTotal, cdf.converted], [168_000, 1000, 169_000, true]);
    const none = dispatchSummaryTotals(lines, "CDF", null);
    assert.deepEqual([none.goods, none.grandTotal, none.unconvertible], [null, null, ["USD"]], "no rate → withheld with a reason, never a wrong number");
    // A saved purchase reopened in the form: its Inventory Value now includes its stored line transport, once.
    const iv = transactionInventoryValue([{ productId: null, productName: "Rice", quantity: "7", unitCost: "1000", declarationFee: "", transportCost: "1000" }], "hidden", "editable", "CDF", "CDF", null);
    assert.deepEqual([iv.goods, iv.declaration, iv.transport, iv.inventoryValue], [7000, 0, 1000, 8000]);
  });
});

describe("TR-1052 class: a paid standalone obligation whose source was later deleted", () => {
  test("pure: the source type of a Transport with neither purchase nor dispatch is 'unlinked' — never relabelled as a dispatch", () => {
    assert.equal(transportSourceType({ purchase: null, dispatch: null }), "unlinked");
    assert.equal(transportSourceType({ purchase: { goodsReceiptId: null }, dispatch: null }), "purchase");
    assert.equal(transportSourceType({ purchase: { goodsReceiptId: "gr" }, dispatch: null }), "goods_received");
    assert.equal(transportSourceType({ purchase: null, dispatch: {} }), "dispatch");
    assert.equal(TRANSPORT_SOURCE_LABEL.unlinked, "Unlinked (source deleted)");
  });

  test("real DB: void + hard-delete a purchase → its paid standalone Transport survives (SetNull), stays in the table and Cash Flow, and reads as Unlinked with no invented reference; payment untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
    const user = await prisma.user.create({ data: { name: `[test] orphan ${tag}`, email: `orphan-${tag}@example.invalid`, username: `orphan${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] orphan-supplier ${tag}` } });
    let transportId = "";
    try {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: OLD, totalAmount: 5000, currency: "CDF" } });
      const transport = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "", amount: 10_000, currency: "CDF", date: OLD, createdById: user.id } });
      transportId = transport.id;
      const payment = await prisma.transportPayment.create({ data: { transportId, amount: 10_000, currency: "CDF", date: OLD, method: "Cash", createdById: user.id } });
      // The exact sequence deleteSupplierPurchase allows: void first, then hard-delete.
      await prisma.supplierPurchase.update({ where: { id: purchase.id }, data: { voidedAt: new Date(), voidedById: user.id, voidReason: "test" } });
      await prisma.supplierPurchase.delete({ where: { id: purchase.id } });
      const stored = await prisma.transport.findUniqueOrThrow({ where: { id: transportId }, include: { payments: true } });
      assert.deepEqual([stored.purchaseId, stored.dispatchId, stored.amount, stored.payments.length, stored.payments[0].id], [null, null, 10_000, 1, payment.id], "SetNull: the obligation and its payment are preserved exactly");
      const row = (await getTransportPayableRows()).find((r) => r.id === transportId)!;
      assert.deepEqual([row.sourceType, row.sourceId, row.sourceLabel, row.transporterName, row.paid, row.outstanding, row.status], ["unlinked", "", "—", "Not assigned", 10_000, 0, "paid"], "visible, honest, fully paid — no fabricated source");
      const detail = (await getTransportDetail(transportId))!;
      assert.deepEqual([detail.sourceType, detail.sourceNumber, detail.declarerName, detail.supplierName, detail.lines], ["unlinked", null, null, null, []]);
      const cash = (await getCashLedger({})).filter((e) => e.type === "Transport Payment" && e.description.includes(`TR-${1000 + stored.seq}`));
      assert.equal(cash.length, 1, "its payment still appears in Cash Flow");
      const r = await reconcileTransportHistory();
      const finding = r.findings.find((f) => f.check === "T3" && f.detail.includes(transportId));
      assert.ok(finding && finding.severity === "warn" && /Unlinked \(source deleted\)/.test(finding.detail), "the reconciliation reports it as a WARNING for review, not an error, and never touches it");
    } finally {
      if (transportId) { await prisma.transportPayment.deleteMany({ where: { transportId } }); await prisma.transport.deleteMany({ where: { id: transportId } }); }
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});

describe("reconciliation — the read-only script reports the LOCAL database's invariants", () => {
  test("source: the script contains no write — only reads through the canonical loaders and prisma find/count/aggregate", () => {
    const src = fs.readFileSync(path.join(__dirname, "../scripts/reconcile-transport-history.ts"), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    assert.doesNotMatch(src, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$queryRaw|\$transaction/, "no prisma write, raw SQL or transaction anywhere in the script");
    assert.doesNotMatch(src, /--apply|--fix|--write/, "no apply mode exists");
  });

  test("real DB: running the script changes NOTHING — every affected table (incl. immutable GeneratedReport / SavedStatement snapshots) has identical row counts and identical newest rows before and after", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const snapshot = async () => ({
      transport: await prisma.transport.count(), payment: await prisma.transportPayment.count(), purchase: await prisma.supplierPurchase.count(), purchaseLine: await prisma.supplierPurchaseLine.count(),
      dispatch: await prisma.declarerDispatch.count(), dispatchLine: await prisma.declarerDispatchLine.count(), driver: await prisma.driver.count(), opening: await prisma.driverOpeningBalance.count(),
      reports: await prisma.generatedReport.count(), statements: await prisma.savedStatement.count(), audit: await prisma.auditLog.count(),
      newestTransport: await prisma.transport.findFirst({ orderBy: { createdAt: "desc" } }), newestReport: await prisma.generatedReport.findFirst({ orderBy: { generatedAt: "desc" } }),
    });
    const before = await snapshot();
    await reconcileTransportHistory();
    await reconcileTransportHistory();
    assert.deepEqual(await snapshot(), before, "two runs, zero effect — idempotent and read-only");
  });

  test("real DB: no line-allocated obligation disagrees with its lines, nothing is overpaid, per-unit is lossless everywhere, driver folds and company totals reconcile, valuations hold (orphans are reported, never touched)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const r = await reconcileTransportHistory();
    assert.match(r.database, /localhost|127\.0\.0\.1/, "this is a LOCAL check — production is never reached from here");
    for (const k of ["t1Mismatches", "t2MissingObligations", "t3UnlinkedLineAllocated", "t4Overpaid", "t6LossyPerUnitLines", "t7DriverFoldMismatches", "t8TotalsMismatches", "t9ValuationMismatches"]) assert.equal(r.counts[k], 0, k);
    assert.equal(r.counts.t8CashFlowTransportPaymentEntries, r.counts.transportPayments + r.counts.otherDriverPayments - r.counts.branchPaidTransportPayments, "one Cash Flow entry per company-paid TransportPayment (and Other driver payment); a branch-paid one moves no company cash");
    // Standalone unlinked obligations (source deleted, SetNull) are WARNINGS for review — the script
    // never deletes or reattaches them; a line-allocated one would be an error and is asserted 0 above.
    for (const f of r.findings.filter((x) => x.check === "T3")) assert.equal(f.severity, "warn");
  });
});
