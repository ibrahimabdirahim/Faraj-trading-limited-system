// 2026-09-26 "Final Transport Workflow Audit" — the consolidated proof matrix the ticket asks for.
// Most points are already proven in depth by their own suites (transportTransactionsCompleteness,
// driverTransportWorkflow, driverOpeningBalance, purchaseInventoryValue, transportTabs); this file
// adds the two things none of them pins as ONE picture: (a) the server-side permission gate of
// every transport/driver action and page, and (b) one end-to-end trace — a purchase with a free-text
// transporter and no driver, a dispatch with a driver, both in one read, paid, folded into the
// driver's outstanding with an opening balance, and reflected in Cash Flow — all through the
// canonical functions the app itself calls.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getTransportPayableRows, transportNumber } from "../lib/transport";
import { getDriverProfile } from "../lib/drivers";
import { getCashLedger } from "../lib/metrics";
import { syncLineTransport, lineTransportTotal } from "../lib/lineTransport";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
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

describe("16 — server-side authorization: every transport/driver action and page is gated by requirePermission/checkPageAccess, never by UI alone", () => {
  test("action → permission matrix", () => {
    const actions = code("app/actions.ts");
    const gate = (fn: string) => {
      const start = actions.indexOf(`export async function ${fn}(`);
      assert.ok(start >= 0, `${fn} exists`);
      const head = actions.slice(start, start + 400);
      const m = head.match(/requirePermission\("([a-z-]+)", "([a-z]+)"\)/);
      assert.ok(m, `${fn}: has a server-side requirePermission before any read/write`);
      return `${m![1]}:${m![2]}`;
    };
    assert.deepEqual({
      getTransportDetailAction: gate("getTransportDetailAction"), getTransporterStatementAction: gate("getTransporterStatementAction"),
      createTransport: gate("createTransport"), createTransportPayment: gate("createTransportPayment"), updateTransportPayment: gate("updateTransportPayment"), approveTransportPayment: gate("approveTransportPayment"), unapproveTransportPayment: gate("unapproveTransportPayment"), deleteTransportPayment: gate("deleteTransportPayment"),
      getDriversAction: gate("getDriversAction"), getActiveDriversAction: gate("getActiveDriversAction"),
      createDriver: gate("createDriver"), updateDriver: gate("updateDriver"), deleteDriver: gate("deleteDriver"),
    }, {
      getTransportDetailAction: "suppliers:view", getTransporterStatementAction: "suppliers:view",
      createTransport: "suppliers:create", createTransportPayment: "suppliers:create", updateTransportPayment: "suppliers:edit", approveTransportPayment: "suppliers:approve", unapproveTransportPayment: "suppliers:edit", deleteTransportPayment: "suppliers:delete",
      getDriversAction: "inventory:view", getActiveDriversAction: "inventory:view",
      createDriver: "inventory:edit", updateDriver: "inventory:edit", deleteDriver: "inventory:edit",
    });
    // Deleting a payment is additionally password-gated (a permanent, unrecoverable reversal).
    assert.match(actions, /export async function deleteTransportPayment\(id: string, password: string\) \{\n\s+const user = await requirePermission\("suppliers", "delete"\);\n\s+if \(!\(await verifyOwnPassword\(user, password\)\)\) return/);
    // Concurrency: the payment's outstanding is recomputed INSIDE the advisory lock, never trusted from the client.
    assert.match(actions, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, input\.transportId, async \(tx\) => \{[\s\S]*?const room = await transportRoomFor\(tx, input\.transportId/);
  });

  test("page gates: Transport page needs suppliers:view; Managed Drivers and the Driver Profile need inventory:view, with transport money behind suppliers:view on both", () => {
    assert.match(code("app/(app)/suppliers/transport/page.tsx"), /checkPageAccess\("suppliers", "view"\)/);
    const drivers = code("app/(app)/inventory/drivers/page.tsx"), profile = code("app/(app)/inventory/drivers/[id]/page.tsx");
    assert.match(drivers, /checkPageAccess\("inventory", "view"\)/); assert.match(drivers, /getDrivers\(\{ withTransport: canViewTransport \}\)/);
    assert.match(profile, /checkPageAccess\("inventory", "view"\)/); assert.match(profile, /getDriverProfile\(id, \{ withTransport: canViewTransport \}\)/);
    for (const f of [drivers, profile]) assert.match(f, /hasPermission\(user\.id, "suppliers", "view"\)/);
  });
});

describe("end-to-end trace — purchase (free-text transporter, no driver) + dispatch (driver) → one table → payment → driver outstanding (with opening balance) → Cash Flow", () => {
  test("real DB", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const tag = uniq();
    const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
    const user = await prisma.user.create({ data: { name: `[test] audit ${tag}`, email: `audit-${tag}@example.invalid`, username: `audit${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
    const supplier = await prisma.supplier.create({ data: { name: `[test] audit-supplier ${tag}` } });
    const declarer = await prisma.declarer.create({ data: { name: `[test] audit-declarer ${tag}` } });
    const product = await prisma.product.create({ data: { name: `[test] audit-product ${tag}`, unit: "Bag", baseCost: 10, currency: "CDF" } });
    const driver = await prisma.driver.create({ data: { name: `[test] Audit Driver ${tag}`, driverNo: `DR-AU${tag.slice(-4)}` } });
    try {
      // Purchase: two lines, transport per line, a free-text transporter, no driver (purchases never have one).
      const purchase = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: DATE, totalAmount: 190_000, currency: "CDF", invoiceNumber: `INV-${tag.slice(-5)}` } });
      await prisma.$transaction(async (tx) => {
        await tx.supplierPurchaseLine.createMany({ data: [
          { purchaseId: purchase.id, productName: "Rice", quantity: 100, unitCost: 1900, lineTotal: 190_000, transportCost: 10_000 },
          { purchaseId: purchase.id, productName: "Salt", quantity: 20, unitCost: 500, lineTotal: 10_000, transportCost: 500 },
        ] });
        await syncLineTransport(tx, { purchaseId: purchase.id }, lineTransportTotal([{ transportCost: 10_000 }, { transportCost: 500 }]), { transporterName: "Kambale Transport", currency: "CDF" }, DATE, user.id);
      });
      // A second purchase with NO transporter name at all.
      const bare = await prisma.supplierPurchase.create({ data: { supplierId: supplier.id, date: DATE, totalAmount: 1000, currency: "CDF" } });
      await prisma.$transaction(async (tx) => {
        await tx.supplierPurchaseLine.createMany({ data: [{ purchaseId: bare.id, productName: "Oil", quantity: 10, unitCost: 100, lineTotal: 1000, transportCost: 300 }] });
        await syncLineTransport(tx, { purchaseId: bare.id }, 300, { transporterName: "", currency: "CDF" }, DATE, user.id);
      });
      // Dispatch with a driver and an opening balance on that driver.
      await prisma.driverOpeningBalance.create({ data: { driverId: driver.id, amountCdf: 3000, amountUsd: 0, effectiveDate: DATE, createdById: user.id } });
      const dispatch = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId: declarer.id, driverId: driver.id, driverName: driver.name, driverNo: driver.driverNo, date: DATE, createdById: user.id } });
      await prisma.$transaction(async (tx) => {
        await tx.declarerDispatchLine.createMany({ data: [{ dispatchId: dispatch.id, productId: product.id, quantity: 500, unitCost: 20, currency: "CDF", transportCost: 4700 }] });
        await syncLineTransport(tx, { dispatchId: dispatch.id }, 4700, { transporterName: "", currency: "CDF" }, DATE, user.id);
      });

      let rows = await getTransportPayableRows();
      const pRow = rows.find((r) => r.sourceId === purchase.id)!, bRow = rows.find((r) => r.sourceId === bare.id)!, dRow = rows.find((r) => r.sourceId === dispatch.id)!;
      assert.ok(pRow && bRow && dRow, "1/2/3: all three obligations, from both sources, in ONE read");
      assert.deepEqual([pRow.sourceType, pRow.transporterName, pRow.driverId, pRow.amount], ["purchase", "Kambale Transport", null, 10_500], "purchase: free-text transporter kept, no driver, transport = Σ line amounts (counted once)");
      assert.deepEqual([bRow.sourceType, bRow.transporterName, bRow.driverId], ["purchase", "Not assigned", null], "5: a purchase with no transporter reads 'Not assigned', still visible");
      assert.deepEqual([dRow.sourceType, dRow.transporterName, dRow.driverId, dRow.dispatchSeq, dRow.dispatchStatus, dRow.amount], ["dispatch", driver.name, driver.id, dispatch.seq, "approved", 4700], "6: driver via the dispatch snapshot; real source status");
      assert.equal((await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).totalAmount, 190_000, "9: the supplier amount is never inflated by transport");

      // Payment against the dispatch's obligation — through the exact row the table shows.
      await prisma.transportPayment.create({ data: { transportId: dRow.id, amount: 2000, currency: "CDF", date: DATE, method: "Cash", referenceNumber: "TP-AUDIT", createdById: user.id } });
      rows = await getTransportPayableRows();
      const paid = rows.find((r) => r.id === dRow.id)!;
      assert.deepEqual([paid.paid, paid.outstanding, paid.status], [2000, 2700, "partial"], "9: partial payment → correct remaining outstanding on the correct obligation");
      assert.deepEqual([rows.find((r) => r.id === pRow.id)!.paid, rows.find((r) => r.id === bRow.id)!.paid], [0, 0], "the purchase obligations are untouched");

      // Driver outstanding = opening balance + transport − payments, per currency.
      const profile = (await getDriverProfile(driver.id, { withTransport: true }))!;
      assert.deepEqual(profile.totals.map((x) => [x.currency, x.openingBalance, x.transportCost, x.paid, x.outstanding]), [["CDF", 3000, 4700, 2000, 5700]], "12: 3,000 + 4,700 − 2,000 = 5,700, CDF only — no USD line is invented");

      // Cash Flow: the payment is an outflow through the canonical ledger, tied to the TR-number.
      const ledger = (await getCashLedger({})).filter((e) => e.type === "Transport Payment" && e.description.includes(transportNumber(dRow.seq)));
      assert.equal(ledger.length, 1);
      assert.deepEqual([ledger[0].outCdf, ledger[0].outUsd], [2000, 0], "9: Cash Flow reflects the payment, in its own currency only");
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
  });
});

describe("policy boundaries the audit must confirm are still in place", () => {
  test("Inventory Value (purchase form) includes transport once; the SAME transport now feeds Declarer/Central Stock landed cost (2026-09-28 fix — see tests/purchaseTransportLandedCost.test.ts); the pure moving-average formula/engine files never read it directly; no Math.abs in the transport/driver seams", () => {
    assert.match(code("components/suppliers/RecordPurchaseForm.tsx"), /transactionInventoryValue\(/);
    assert.match(code("components/suppliers/TransactionProductLines.tsx"), /inventoryValue: transportInPurchaseCurrency == null \? null : totals\.stockValue \+ transportInPurchaseCurrency,/);
    // lib/stockCosting.ts and lib/centralStockPrice.ts are the PURE moving-average formula/engine —
    // they only ever see already-computed cost VALUES, never transport specifics, exactly like they
    // never see declarationFee either (see tests/declarerUnitCost.test.ts's own source-inspection
    // suite). lib/declarerStockCost.ts and lib/distribution.ts are the two cost-AGGREGATION seams —
    // as of 2026-09-28 they deliberately DO read transport, folding it into landed cost before it
    // ever reaches the formula/engine, the same way they already fold in declarationFee.
    for (const f of ["lib/stockCosting.ts", "lib/centralStockPrice.ts"]) assert.doesNotMatch(read(f), /transportCost|transportPerUnit/, `${f}: the pure formula/engine never reads transport directly`);
    for (const f of ["lib/declarerStockCost.ts", "lib/distribution.ts"]) assert.match(read(f), /transportCost/, `${f}: landed cost now includes transport (2026-09-28)`);
    for (const f of ["lib/drivers.ts", "components/suppliers/TransportPayableTable.tsx", "components/suppliers/PayTransportButton.tsx", "components/suppliers/DriversListPanel.tsx", "components/inventory/DriverProfile.tsx"]) assert.doesNotMatch(code(f), /Math\.abs\(/, f);
    // Two segments only; + Pay Transport and + Add Driver where the ticket keeps them.
    const ws = code("components/suppliers/TransportWorkspace.tsx");
    assert.equal((ws.match(/key: "/g) ?? []).length, 2);
    assert.match(code("components/suppliers/SavedTransportPaymentsPanel.tsx"), /<PayTransportButton drivers=\{drivers\} rows=\{rows\} otherPayments=\{otherPayments\} tz=\{tz\} \/>/);
    assert.match(code("components/suppliers/DriversListPanel.tsx"), /\{canManageDrivers && <DriverForm \/>\}/);
    assert.match(code("components/inventory/DriverForm.tsx"), /Opening Balance \(CDF\)/);
  });
});
