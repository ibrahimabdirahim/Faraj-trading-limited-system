// 2026-09-26 "Mandatory: All Transport Costs Must Appear in Transport Transactions".
//
// Every requirement here was already established by earlier tickets (per-line transport →
// syncLineTransport → getTransportPayableRows, driver snapshot resolution, revalidatePath on both
// Purchase and Declarer Dispatch actions). This suite is the end-to-end AUDIT the ticket asks for:
// it traces the real pipeline from creation through payment through edit/approval, for BOTH source
// types together, using the exact canonical functions the app itself calls — never a re-implemented
// shortcut — so a real regression here would also break the Transport page.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getTransportPayableRows, transportNumber, transportPaymentStatus } from "../lib/transport";
import { syncLineTransport, lineTransportTotal } from "../lib/lineTransport";

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const DATE = new Date("2026-09-26T00:00:00.000Z");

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

async function makeUser() {
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const u = uniq();
  return prisma.user.create({ data: { name: `[test] completeness ${u}`, email: `completeness-${u}@example.invalid`, username: `completeness${u}`, passwordHash: "x", roleId: role.id, allBranches: true } });
}

// Mirrors createSupplierPurchase's/updateSupplierPurchase's own line + syncLineTransport pipeline
// exactly — the SAME two calls, in the SAME order, inside the SAME transaction.
async function savePurchaseLines(purchaseId: string, lines: { name: string; qty: number; price: number; transport: number }[], userId: string, currency: "CDF" | "USD" = "CDF") {
  return prisma.$transaction(async (tx) => {
    await tx.supplierPurchaseLine.deleteMany({ where: { purchaseId } });
    await tx.supplierPurchaseLine.createMany({ data: lines.map((l) => ({ purchaseId, productName: l.name, quantity: l.qty, unitCost: l.price, lineTotal: l.qty * l.price, transportCost: l.transport })) });
    return syncLineTransport(tx, { purchaseId }, lineTransportTotal(lines.map((l) => ({ transportCost: l.transport }))), { transporterName: "", currency }, DATE, userId);
  });
}

// Mirrors createDeclarerDispatch's/updateDeclarerDispatch's own line + syncLineTransport pipeline.
async function saveDispatchLines(dispatchId: string, productId: string, lines: { qty: number; price: number; transport: number }[], userId: string, currency: "CDF" | "USD" = "CDF") {
  return prisma.$transaction(async (tx) => {
    await tx.declarerDispatchLine.deleteMany({ where: { dispatchId } });
    await tx.declarerDispatchLine.createMany({ data: lines.map((l) => ({ dispatchId, productId, quantity: l.qty, unitCost: l.price, currency: "CDF", transportCost: l.transport })) });
    return syncLineTransport(tx, { dispatchId }, lineTransportTotal(lines.map((l) => ({ transportCost: l.transport }))), { transporterName: "", currency }, DATE, userId);
  });
}

async function pay(transportId: string, amount: number, currency: "CDF" | "USD", userId: string) {
  return prisma.transportPayment.create({ data: { transportId, amount, currency, date: DATE, method: "Cash", referenceNumber: `RC-${uniq().slice(-4)}`, createdById: userId } });
}

async function withFixture(fn: (ctx: { userId: string; supplierId: string; declarerId: string; productId: string; driverId: string; driverName: string; driverNo: string }) => Promise<void>) {
  const tag = uniq();
  const user = await makeUser();
  const supplier = await prisma.supplier.create({ data: { name: `[test] completeness-supplier ${tag}` } });
  const declarer = await prisma.declarer.create({ data: { name: `[test] completeness-declarer ${tag}` } });
  const product = await prisma.product.create({ data: { name: `[test] completeness-product ${tag}`, unit: "Bag", baseCost: 10, currency: "CDF" } });
  const driver = await prisma.driver.create({ data: { name: `[test] Completeness Driver ${tag}`, driverNo: `DR-CP${tag.slice(-4)}` } });
  try {
    await fn({ userId: user.id, supplierId: supplier.id, declarerId: declarer.id, productId: product.id, driverId: driver.id, driverName: driver.name, driverNo: driver.driverNo });
  } finally {
    await prisma.transportPayment.deleteMany({ where: { transport: { OR: [{ purchase: { supplierId: supplier.id } }, { dispatch: { declarerId: declarer.id } }] } } });
    await prisma.transport.deleteMany({ where: { OR: [{ purchase: { supplierId: supplier.id } }, { dispatch: { declarerId: declarer.id } }] } });
    await prisma.supplierPurchaseLine.deleteMany({ where: { purchase: { supplierId: supplier.id } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: supplier.id } });
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
    await prisma.driver.delete({ where: { id: driver.id } });
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.declarer.delete({ where: { id: declarer.id } });
    await prisma.supplier.delete({ where: { id: supplier.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

describe("1/2/3 — a Purchase's transport and a Declarer Dispatch's transport both appear in ONE Transport Transactions read", () => {
  test("real DB: creating each produces exactly one visible row, correctly attributed to its own source", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, supplierId, declarerId, productId, driverId, driverName, driverNo }) => {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId, date: DATE, totalAmount: 10_000, currency: "CDF", invoiceNumber: "INV-9001" } });
      await savePurchaseLines(purchase.id, [{ name: "Rice", qty: 100, price: 100, transport: 2000 }], userId);
      const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId, driverId, driverName, driverNo, date: DATE, createdById: userId, reference: "DSP-REF-1" } });
      await saveDispatchLines(dispatch.id, productId, [{ qty: 300, price: 20, transport: 2700 }], userId);

      const rows = await getTransportPayableRows();
      const purchaseRow = rows.find((r) => r.sourceId === purchase.id)!;
      const dispatchRow = rows.find((r) => r.sourceId === dispatch.id)!;
      assert.ok(purchaseRow, "1: the purchase's transport is visible");
      assert.ok(dispatchRow, "2: the dispatch's transport is visible");
      assert.notEqual(purchaseRow.id, dispatchRow.id, "3: both appear together, as distinct rows, in the SAME table read");

      assert.equal(purchaseRow.sourceType, "purchase");
      assert.ok(purchaseRow.sourceLabel.includes("INV-9001"), "1: the purchase reference is shown");
      assert.deepEqual([purchaseRow.amount, purchaseRow.paid, purchaseRow.outstanding, purchaseRow.status, purchaseRow.date], [2000, 0, 2000, "unpaid", "2026-09-26"]);

      assert.equal(dispatchRow.sourceType, "dispatch");
      assert.equal(dispatchRow.dispatchSeq, dispatch.seq, "2: the dispatch number is available");
      assert.equal(transportNumber(dispatchRow.seq), `TR-${1000 + dispatchRow.seq}`, "2: a transport number exists");
      assert.deepEqual([dispatchRow.driverId, dispatchRow.transporterName], [driverId, driverName], "2: the assigned driver is resolved");
      assert.deepEqual([dispatchRow.amount, dispatchRow.paid, dispatchRow.outstanding, dispatchRow.status], [2700, 0, 2700, "unpaid"]);
      assert.equal(dispatchRow.dispatchStatus, "approved", "2: only an APPROVED dispatch's transport is an obligation (2026-10-29); its real source status is shown, never fabricated");
    });
  });
});

describe("4 — multiple transport entries on ONE source are all represented, none lost or merged incorrectly", () => {
  test("real DB: a purchase's line-allocated Transport PLUS a standalone Transport recorded against the same purchase both appear, as two separate rows", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, supplierId }) => {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId, date: DATE, totalAmount: 5000, currency: "CDF" } });
      const lineResult = await savePurchaseLines(purchase.id, [{ name: "Cement", qty: 50, price: 40, transport: 500 }], userId);
      assert.equal(lineResult?.action, "created");
      // The exact write createTransport (the "+ Record Transport" entry point) performs for a
      // standalone obligation against the same source.
      const standalone = await prisma.transport.create({ data: { purchaseId: purchase.id, transporterName: "Kimbilio Transport", amount: 1200, currency: "CDF", date: DATE, createdById: userId } });
      const rows = (await getTransportPayableRows()).filter((r) => r.sourceId === purchase.id);
      assert.equal(rows.length, 2, "both the line-allocated and the standalone obligation are visible");
      assert.deepEqual(rows.map((r) => r.amount).sort((a, b) => a - b), [500, 1200]);
      assert.ok(rows.some((r) => r.id === standalone.id));
    });
  });

  test("real DB: a dispatch's line-allocated Transport plus two standalone ones all appear, and fold correctly per driver", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId, driverId, driverName, driverNo, date: DATE, createdById: userId } });
      await saveDispatchLines(dispatch.id, productId, [{ qty: 200, price: 15, transport: 1900 }], userId);
      await prisma.transport.create({ data: { dispatchId: dispatch.id, transporterName: "", amount: 800, currency: "CDF", date: DATE, createdById: userId } });
      await prisma.transport.create({ data: { dispatchId: dispatch.id, transporterName: "", amount: 400, currency: "CDF", date: DATE, createdById: userId } });
      const rows = (await getTransportPayableRows()).filter((r) => r.sourceId === dispatch.id);
      assert.equal(rows.length, 3);
      assert.ok(rows.every((r) => r.driverId === driverId), "all three resolve to the same assigned driver");
      assert.equal(rows.reduce((a, r) => a + r.amount, 0), 1900 + 800 + 400);
    });
  });
});

describe("3 (payments) — recording a payment updates ONLY the correct transaction's Paid/Outstanding/Status", () => {
  test("real DB: partial then full payment on one purchase-sourced transaction never affects a sibling dispatch-sourced one", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, supplierId, declarerId, productId, driverId, driverName, driverNo }) => {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId, date: DATE, totalAmount: 3000, currency: "CDF" } });
      await savePurchaseLines(purchase.id, [{ name: "Sugar", qty: 100, price: 10, transport: 1000 }], userId);
      const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId, driverId, driverName, driverNo, date: DATE, createdById: userId } });
      await saveDispatchLines(dispatch.id, productId, [{ qty: 100, price: 10, transport: 1000 }], userId);

      const purchaseTid = (await getTransportPayableRows()).find((r) => r.sourceId === purchase.id)!.id;
      const dispatchTid = (await getTransportPayableRows()).find((r) => r.sourceId === dispatch.id)!.id;

      await pay(purchaseTid, 400, "CDF", userId);
      let rows = await getTransportPayableRows();
      let purchaseRow = rows.find((r) => r.id === purchaseTid)!;
      let dispatchRow = rows.find((r) => r.id === dispatchTid)!;
      assert.deepEqual([purchaseRow.paid, purchaseRow.outstanding, purchaseRow.status], [400, 600, "partial"], "partial payment leaves the remaining balance outstanding");
      assert.deepEqual([dispatchRow.paid, dispatchRow.outstanding, dispatchRow.status], [0, 1000, "unpaid"], "the sibling transaction is untouched");

      await pay(purchaseTid, 600, "CDF", userId);
      rows = await getTransportPayableRows();
      purchaseRow = rows.find((r) => r.id === purchaseTid)!;
      dispatchRow = rows.find((r) => r.id === dispatchTid)!;
      assert.deepEqual([purchaseRow.paid, purchaseRow.outstanding, purchaseRow.status], [1000, 0, "paid"], "fully paid — Paid status, and the row remains visible");
      assert.deepEqual([dispatchRow.paid, dispatchRow.outstanding, dispatchRow.status], [0, 1000, "unpaid"], "still untouched by the other transaction's payments");
      assert.equal(transportPaymentStatus(1000, 1000), "paid");
    });
  });
});

describe("6/edit/approve — no duplicates on edit, approval, or repeated viewing", () => {
  test("real DB: re-saving a purchase's lines (edit) and re-reading the table repeatedly never creates a second Transport row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, supplierId }) => {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId, date: DATE, totalAmount: 2000, currency: "CDF" } });
      const first = await savePurchaseLines(purchase.id, [{ name: "Salt", qty: 100, price: 5, transport: 700 }], userId);
      assert.equal(first?.action, "created");
      const tid = (await getTransportPayableRows()).find((r) => r.sourceId === purchase.id)!.id;
      // "Viewed again" — plain reads create nothing.
      await getTransportPayableRows(); await getTransportPayableRows();
      assert.equal(await prisma.transport.count({ where: { purchaseId: purchase.id } }), 1);
      // Edited with the same total — a genuine no-op.
      const noop = await savePurchaseLines(purchase.id, [{ name: "Salt", qty: 100, price: 5, transport: 700 }], userId);
      assert.equal(noop, null, "no change → no update event, and certainly no duplicate");
      // Edited with a real change — updates the SAME row in place.
      const changed = await savePurchaseLines(purchase.id, [{ name: "Salt", qty: 100, price: 5, transport: 900 }], userId);
      assert.equal(changed?.action, "updated");
      assert.equal(await prisma.transport.count({ where: { purchaseId: purchase.id } }), 1, "still exactly one obligation");
      const row = (await getTransportPayableRows()).find((r) => r.sourceId === purchase.id)!;
      assert.deepEqual([row.id, row.amount], [tid, 900], "the SAME row, updated — never a second one");
    });
  });

  test("real DB: a PENDING Declarer Dispatch's Transport is hidden (2026-10-29); approving it makes the one existing row count, never duplicating it", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      const dispatch = await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName, driverNo, date: DATE, createdById: userId } });
      await saveDispatchLines(dispatch.id, productId, [{ qty: 100, price: 10, transport: 400 }], userId);
      assert.equal((await getTransportPayableRows()).some((r) => r.sourceId === dispatch.id), false, "pending: not an obligation yet");
      const before = await prisma.transport.findFirstOrThrow({ where: { dispatchId: dispatch.id } });
      // approveDeclarerDispatch's own effect: status/locked flip, nothing else — reproduced exactly
      // (the action itself needs a session and can't be called from a test).
      await prisma.declarerDispatch.update({ where: { id: dispatch.id }, data: { status: "approved", locked: true, approvedAt: DATE } });
      const after = (await getTransportPayableRows()).find((r) => r.sourceId === dispatch.id)!;
      assert.equal(after.dispatchStatus, "approved", "5: the real source approval status is reflected — never a separate/fabricated Transport approval");
      assert.deepEqual([after.id, after.amount], [before.id, before.amount], "the Transport row itself is untouched");
      assert.equal(await prisma.transport.count({ where: { dispatchId: dispatch.id } }), 1, "no duplicate created by approving");
    });
  });
});

describe("7 — a driverless dispatch's transport is shown as 'Not assigned', never hidden", () => {
  test("real DB: a dispatch created with no driver still produces a visible Transport Transactions row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, declarerId, productId }) => {
      const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId, date: DATE, createdById: userId } });
      await saveDispatchLines(dispatch.id, productId, [{ qty: 50, price: 8, transport: 300 }], userId);
      const rows = await getTransportPayableRows();
      const row = rows.find((r) => r.sourceId === dispatch.id);
      assert.ok(row, "7: present in the table, not silently omitted for lacking a driver");
      assert.deepEqual([row!.driverId, row!.transporterName], [null, "Not assigned"]);
      assert.equal(row!.amount, 300, "the amount is still accurately displayed");
    });
  });
});

describe("8 — historical transactions remain visible after later, unrelated activity", () => {
  test("real DB: a transaction created first is still present, unchanged, after a second one is created and paid", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withFixture(async ({ userId, supplierId, declarerId, productId, driverId, driverName, driverNo }) => {
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId, date: new Date("2026-09-01"), totalAmount: 1000, currency: "CDF" } });
      await savePurchaseLines(purchase.id, [{ name: "Historical Goods", qty: 20, price: 50, transport: 250 }], userId);
      const historicalTid = (await getTransportPayableRows()).find((r) => r.sourceId === purchase.id)!.id;
      const historicalSnapshot = (await getTransportPayableRows()).find((r) => r.id === historicalTid)!;

      const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId, driverId, driverName, driverNo, date: DATE, createdById: userId } });
      await saveDispatchLines(dispatch.id, productId, [{ qty: 60, price: 12, transport: 600 }], userId);
      const newTid = (await getTransportPayableRows()).find((r) => r.sourceId === dispatch.id)!.id;
      await pay(newTid, 600, "CDF", userId);

      const rows = await getTransportPayableRows();
      const stillThere = rows.find((r) => r.id === historicalTid);
      assert.ok(stillThere, "the earlier transaction remains visible");
      assert.deepEqual([stillThere!.amount, stillThere!.paid, stillThere!.outstanding, stillThere!.status], [historicalSnapshot.amount, historicalSnapshot.paid, historicalSnapshot.outstanding, historicalSnapshot.status], "completely unaffected by later, unrelated activity");
    });
  });
});

describe("source: revalidatePath ties both creation paths to the Transport page, so a fresh page load always shows new obligations", () => {
  test("createSupplierPurchase/updateSupplierPurchase revalidate /suppliers/transport (via revalidateSuppliers); createDeclarerDispatch/updateDeclarerDispatch do too (via revalidateDeclarers)", () => {
    const actions = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
    const suppliersFn = actions.slice(actions.indexOf("function revalidateSuppliers()"), actions.indexOf("\n}\n", actions.indexOf("function revalidateSuppliers()")));
    const declarersFn = actions.slice(actions.indexOf("function revalidateDeclarers()"), actions.indexOf("\n}\n", actions.indexOf("function revalidateDeclarers()")));
    assert.match(suppliersFn, /revalidatePath\("\/suppliers\/transport"\)/);
    assert.match(declarersFn, /revalidatePath\("\/suppliers\/transport"\)/);
    for (const fn of ["export async function createSupplierPurchase(", "export async function updateSupplierPurchase("]) {
      const body = actions.slice(actions.indexOf(fn), actions.indexOf(fn, actions.indexOf(fn) + 1) === -1 ? actions.length : actions.indexOf("\nexport async function", actions.indexOf(fn) + 1));
      assert.match(body, /revalidateSuppliers\(\);/, fn);
    }
    for (const fn of ["export async function createDeclarerDispatch(", "export async function updateDeclarerDispatch("]) {
      const body = actions.slice(actions.indexOf(fn), actions.indexOf("\nexport async function", actions.indexOf(fn) + 1));
      assert.match(body, /revalidateDeclarers\(\);/, fn);
    }
  });

  test("source: getTransportPayableRows has no source-type filter and no per-source row limit — every Transport row, from either source, is read", () => {
    const lib = fs.readFileSync(path.join(__dirname, "../lib/transport.ts"), "utf8");
    const fn = lib.slice(lib.indexOf("export async function getTransportPayableRows("), lib.indexOf("\n}\n", lib.indexOf("export async function getTransportPayableRows(")));
    assert.match(fn, /const rows = await prisma\.transport\.findMany\(\{\n\s+where: range \? \{ AND: \[APPROVED_SOURCE_WHERE, \{ date: \{ gte: range\.from, lt: range\.to \} \}\] \} : APPROVED_SOURCE_WHERE,/, "the ONLY filters are the optional date range and the approved-source rule (a pending dispatch's transport is not yet an obligation, 2026-10-29) — never purchaseId/driverId");
    assert.match(lib, /export const APPROVED_SOURCE_WHERE[^\n]*\{ OR: \[\{ dispatchId: null \}, \{ dispatch: \{ status: "approved" \} \}\] \}/);
    assert.doesNotMatch(fn, /\.slice\(0, |take:|\btop\b/i, "no row limit that could silently drop obligations");
  });
});
