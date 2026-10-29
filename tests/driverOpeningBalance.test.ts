// 2026-09-26 "Move Driver Opening Balance into the Driver Edit form".
//
// Canonical formula (lib/transport.ts applyDriverOpeningBalance, THE one place this arithmetic
// exists):
//
//   Outstanding = Opening Balance + Transport Costs − Transport Payments
//
// per currency, folded on top of foldTransportByDriver's own transportCost/paid/outstanding —
// never a second formula in a component. DriverOpeningBalance is its own model (one row per
// driver, additive-only migration `driver_opening_balance`), completely separate from the
// COMPANY-WIDE TransportOpeningBalance (a different model, unrelated to any one driver — see that
// model's own schema comment). Editing it never creates, edits or deletes a Transport or
// TransportPayment row.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getTransportPayableRows, foldTransportTotals, applyDriverOpeningBalance, getTransportOpeningBalances, type DriverOpeningBalanceRow } from "../lib/transport";
import { getDrivers, getDriverProfile } from "../lib/drivers";
import { buildDriverListRows, type DriverListEntry } from "../components/suppliers/DriversListPanel";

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

async function makeUser() {
  const role = await prisma.role.upsert({ where: { key: "super_admin" }, update: {}, create: { key: "super_admin", name: "super_admin" } });
  const u = uniq();
  return prisma.user.create({ data: { name: `[test] opening ${u}`, email: `opening-${u}@example.invalid`, username: `opening${u}`, passwordHash: "x", roleId: role.id, allBranches: true } });
}

// Upserts a driver's opening balance the EXACT way saveDriverOpeningBalance (app/actions.ts) does
// — server actions themselves need a session and can't be called from tests, so the same
// prisma.driverOpeningBalance.upsert on driverId is reproduced here.
async function setOpening(driverId: string, amountCdf: number, amountUsd: number, userId: string, effectiveDate = DATE, notes = "") {
  const existing = await prisma.driverOpeningBalance.findUnique({ where: { driverId } });
  return prisma.driverOpeningBalance.upsert({
    where: { driverId },
    create: { driverId, amountCdf, amountUsd, effectiveDate, notes, createdById: userId },
    update: { amountCdf, amountUsd, effectiveDate, notes, updatedById: userId },
  }).then((r) => ({ row: r, existed: !!existing }));
}

async function withDriver(fn: (ctx: { userId: string; declarerId: string; productId: string; driverId: string; driverNo: string; driverName: string }) => Promise<void>) {
  const tag = uniq();
  const user = await makeUser();
  const declarer = await prisma.declarer.create({ data: { name: `[test] opening-declarer ${tag}` } });
  const product = await prisma.product.create({ data: { name: `[test] opening-product ${tag}`, unit: "Bag", baseCost: 10, currency: "CDF" } });
  const driver = await prisma.driver.create({ data: { name: `[test] Opening Driver ${tag}`, driverNo: `DR-OB${tag.slice(-4)}` } });
  try {
    await fn({ userId: user.id, declarerId: declarer.id, productId: product.id, driverId: driver.id, driverNo: driver.driverNo, driverName: driver.name });
  } finally {
    await prisma.transportPayment.deleteMany({ where: { transport: { dispatch: { declarerId: declarer.id } } } });
    await prisma.transport.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
    await prisma.declarerDispatchLine.deleteMany({ where: { dispatch: { declarerId: declarer.id } } });
    await prisma.declarerDispatch.deleteMany({ where: { declarerId: declarer.id } });
    await prisma.driverOpeningBalance.deleteMany({ where: { driverId: driver.id } });
    await prisma.driver.delete({ where: { id: driver.id } });
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.declarer.delete({ where: { id: declarer.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

async function makeTransport(declarerId: string, productId: string, driverId: string, driverName: string, driverNo: string, userId: string, qty: number, unitCost: number, transportAmount: number, currency: "CDF" | "USD") {
  const d = await prisma.declarerDispatch.create({ data: { status: "approved", locked: true, declarerId, driverId, driverName, driverNo, date: DATE, createdById: userId } });
  await prisma.declarerDispatchLine.create({ data: { dispatchId: d.id, productId, quantity: qty, unitCost, currency: "CDF", transportCost: transportAmount } });
  const t = await prisma.transport.create({ data: { dispatchId: d.id, transporterName: "", amount: transportAmount, currency, lineAllocated: true, date: DATE, createdById: userId } });
  return { dispatchId: d.id, transportId: t.id };
}

describe("1/2 — creating and editing a driver's opening balance, CDF and USD separate", () => {
  test("real DB: setting CDF and USD opening balances creates one DriverOpeningBalance row (driverId is @unique); editing upserts, never duplicates", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withDriver(async ({ userId, driverId }) => {
      const first = await setOpening(driverId, 3000, 0, userId);
      assert.equal(first.existed, false, "created");
      assert.deepEqual([first.row.amountCdf, first.row.amountUsd], [3000, 0]);
      const second = await setOpening(driverId, 3000, 500, userId);
      assert.equal(second.existed, true, "updated in place");
      assert.deepEqual([second.row.amountCdf, second.row.amountUsd], [3000, 500], "CDF and USD are independent fields — setting USD never touched CDF");
      assert.equal(await prisma.driverOpeningBalance.count({ where: { driverId } }), 1, "never duplicated");
    });
  });

  test("source: createDriver/updateDriver parse and save the opening balance through the SAME mirrored pattern as Declarer's own (one canonical shape, no duplicate formula)", () => {
    const actions = code("app/actions.ts");
    assert.match(actions, /openingBalanceCdf\?: number; openingBalanceUsd\?: number; openingBalanceEffectiveDate\?: string; openingBalanceNote\?: string;/);
    assert.match(actions, /function parseDriverOpeningBalanceInput\(/);
    assert.match(actions, /async function saveDriverOpeningBalance\(userId: string, driverId: string, driverName: string, data: ParsedDriverOpeningBalance\)/);
    assert.match(actions, /await prisma\.driverOpeningBalance\.upsert\(\{\n\s+where: \{ driverId \},/);
    const create = actions.slice(actions.indexOf("export async function createDriver("), actions.indexOf("export type DriverUpdateInput"));
    const update = actions.slice(actions.indexOf("export async function updateDriver("));
    for (const [name, src] of [["create", create], ["update", update.slice(0, update.indexOf("\n}\n"))]]) {
      assert.match(src, /const parsedOpening = parseDriverOpeningBalanceInput\(input\);/, name);
      assert.match(src, /if \(!parsedOpening\.ok\) return parsedOpening;/, name);
      assert.match(src, /if \(parsedOpening\.data\) await saveDriverOpeningBalance\(user\.id, d\.id, d\.name, parsedOpening\.data\);/, name);
    }
    // Both are gated by the SAME "inventory","edit" permission the rest of Driver CRUD already
    // requires — no separate/weaker permission surface for the money field.
    assert.equal((code("app/actions.ts").match(/const user = await requirePermission\("inventory", "edit"\);\n\s+if \(!input\.name\.trim\(\)\)/g) ?? []).length, 2, "createDriver and updateDriver both gate on inventory:edit before touching the opening balance");
  });
});

describe("3 — Outstanding = Opening Balance + Transport Costs − Transport Payments, per currency", () => {
  test("applyDriverOpeningBalance: pure formula, both when a currency already has transport and when it exists only because of the opening balance", () => {
    const totals = [{ driverId: "d1", driverName: "A", driverNo: "DR-1", currency: "CDF" as const, jobs: 2, transportCost: 8700, paid: 4000, outstanding: 4700 }];
    const withOpening = applyDriverOpeningBalance(totals, { amountCdf: 3000, amountUsd: 500 }, { id: "d1", name: "A", driverNo: "DR-1" });
    assert.deepEqual(withOpening.map((t) => [t.currency, t.openingBalance, t.transportCost, t.paid, t.outstanding]), [["CDF", 3000, 8700, 4000, 7700], ["USD", 500, 0, 0, 500]], "USD gets its own row purely from the opening balance — no Transport activity needed");
    assert.deepEqual(applyDriverOpeningBalance(totals, null, { id: "d1", name: "A", driverNo: "DR-1" }).map((t) => [t.currency, t.openingBalance, t.outstanding]), [["CDF", 0, 4700]], "no opening balance at all leaves Outstanding exactly as foldTransportByDriver computed it");
    assert.deepEqual(applyDriverOpeningBalance([], { amountCdf: 0, amountUsd: 0 }, { id: "d1", name: "A", driverNo: "DR-1" }), [], "zero opening balance and no transport → no row at all, nothing fabricated");
    assert.deepEqual(applyDriverOpeningBalance(totals, { amountCdf: -1000, amountUsd: 0 }, { id: "d1", name: "A", driverNo: "DR-1" }).map((t) => t.outstanding), [3700], "a negative opening balance (Faraj already overpaid) reduces Outstanding — additive, never clamped or Math.abs()'d");
  });

  test("real DB: getDrivers/getDriverProfile fold the driver's stored opening balance into Outstanding exactly by that formula", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withDriver(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      await setOpening(driverId, 3000, 0, userId);
      await makeTransport(declarerId, productId, driverId, driverName, driverNo, userId, 500, 20, 8700, "CDF");
      const listRow = (await getDrivers({ withTransport: true })).find((r) => r.id === driverId)!;
      assert.deepEqual([listRow.openingBalance?.amountCdf, listRow.transport.find((t) => t.currency === "CDF")!.outstanding], [3000, 3000 + 8700], "3,000 opening + 8,700 transport − 0 paid = 11,700");
      const profile = (await getDriverProfile(driverId, { withTransport: true }))!;
      assert.deepEqual([profile.openingBalance?.amountCdf, profile.totals[0].outstanding], [3000, 11700]);
    });
  });
});

describe("4 — payments reduce Outstanding correctly, on top of the opening balance", () => {
  test("real DB: a partial then a full payment reduce Outstanding by the payment amount; Opening Balance itself never moves", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withDriver(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      await setOpening(driverId, 3000, 0, userId);
      const { transportId } = await makeTransport(declarerId, productId, driverId, driverName, driverNo, userId, 500, 20, 8700, "CDF");
      const outstandingOf = async () => (await getDriverProfile(driverId, { withTransport: true }))!.totals[0];
      assert.equal((await outstandingOf()).outstanding, 11700, "3,000 + 8,700 − 0");
      await prisma.transportPayment.create({ data: { transportId, amount: 2000, currency: "CDF", date: DATE, createdById: userId } });
      assert.deepEqual([( await outstandingOf()).paid, (await outstandingOf()).outstanding, (await outstandingOf()).openingBalance], [2000, 9700, 3000], "3,000 + 8,700 − 2,000 = 9,700; Opening Balance itself unchanged");
      await prisma.transportPayment.create({ data: { transportId, amount: 6700, currency: "CDF", date: DATE, createdById: userId } });
      assert.deepEqual([(await outstandingOf()).paid, (await outstandingOf()).outstanding], [8700, 3000], "the Transport obligation is now fully paid (8,700); the driver still shows their 3,000 opening balance as owed");
      const opening = await prisma.driverOpeningBalance.findUniqueOrThrow({ where: { driverId } });
      assert.equal(opening.amountCdf, 3000, "recording payments never writes to DriverOpeningBalance");
    });
  });
});

describe("5 — editing an opening balance touches ONLY DriverOpeningBalance; historical transactions are untouched", () => {
  test("real DB: changing a driver's opening balance after transport/payments already exist leaves those rows byte-for-byte unchanged", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withDriver(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      const { transportId } = await makeTransport(declarerId, productId, driverId, driverName, driverNo, userId, 300, 15, 4000, "CDF");
      const payment = await prisma.transportPayment.create({ data: { transportId, amount: 1500, currency: "CDF", date: DATE, createdById: userId } });
      await setOpening(driverId, 1000, 0, userId);
      const before = { transport: await prisma.transport.findUniqueOrThrow({ where: { id: transportId } }), payment: await prisma.transportPayment.findUniqueOrThrow({ where: { id: payment.id } }) };
      await setOpening(driverId, 5000, 200, userId, new Date("2026-09-01"), "revised");
      const after = { transport: await prisma.transport.findUniqueOrThrow({ where: { id: transportId } }), payment: await prisma.transportPayment.findUniqueOrThrow({ where: { id: payment.id } }) };
      assert.deepEqual(before.transport, after.transport, "the Transport row is byte-for-byte unchanged");
      assert.deepEqual(before.payment, after.payment, "the TransportPayment row is byte-for-byte unchanged");
      assert.equal(await prisma.transport.count({ where: { dispatch: { declarerId } } }), 1, "no Transport was created or duplicated by editing the opening balance");
      const outstanding = (await getDriverProfile(driverId, { withTransport: true }))!.totals[0];
      assert.deepEqual([outstanding.openingBalance, outstanding.outstanding], [5000, 5000 + 4000 - 1500], "only the DISPLAYED Outstanding moves, computed fresh from the new opening balance");
    });
  });

  test("source: saveDriverOpeningBalance touches only prisma.driverOpeningBalance — never Transport/TransportPayment/DeclarerDispatch", () => {
    const actions = code("app/actions.ts");
    const fn = actions.slice(actions.indexOf("async function saveDriverOpeningBalance("), actions.indexOf("\n}\n", actions.indexOf("async function saveDriverOpeningBalance(")));
    assert.match(fn, /prisma\.driverOpeningBalance\.(findUnique|upsert)/);
    assert.doesNotMatch(fn, /prisma\.transport\.|prisma\.transportPayment\.|prisma\.declarerDispatch\./);
    assert.match(fn, /auditChange\(\n\s+userId, existing \? "update" : "create", "DriverOpeningBalance",/, "recorded in the audit log with a before/after snapshot, same as Declarer's own");
  });
});

describe("6 — permissions: modify requires inventory:edit (server-side); the raw opening balance is visible with only inventory:view; the derived Outstanding stays suppliers:view-gated", () => {
  test("real DB: getDrivers()/getDriverProfile() WITHOUT withTransport still return the driver's own opening balance, but no transport totals at all", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withDriver(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      await setOpening(driverId, 2500, 0, userId);
      await makeTransport(declarerId, productId, driverId, driverName, driverNo, userId, 100, 10, 900, "CDF");
      const listRow = (await getDrivers()).find((r) => r.id === driverId)!;
      assert.deepEqual([listRow.openingBalance?.amountCdf, listRow.transport], [2500, []], "opening balance: visible to an inventory-only viewer; Outstanding/transport money: not, until suppliers:view is proven");
      const profile = (await getDriverProfile(driverId))!;
      assert.deepEqual([profile.openingBalance?.amountCdf, profile.totals], [2500, []]);
    });
  });

  test("source: modifying a driver (incl. its opening balance) is enforced server-side by requirePermission — never a client-side-only gate", () => {
    const actions = code("app/actions.ts");
    assert.match(actions, /export async function createDriver\(input: DriverInput\)[\s\S]*?\n\s+const user = await requirePermission\("inventory", "edit"\);/);
    assert.match(actions, /export async function updateDriver\(input: DriverUpdateInput\)[\s\S]*?\n\s+const user = await requirePermission\("inventory", "edit"\);/);
    const form = code("components/inventory/DriverForm.tsx");
    assert.match(form, /Opening Balance \(CDF\)/); assert.match(form, /Opening Balance \(USD\)/);
    assert.doesNotMatch(form, /hasPermission|requirePermission/, "the form itself does no permission check — it is only ever rendered behind a server-checked canEdit/canManageDrivers flag, and the server re-checks regardless");
  });
});

describe("7 — the company-wide Transport Balance Summary is unaffected by driver opening balances", () => {
  test("real DB: foldTransportTotals (company-wide) is unchanged by a driver's own DriverOpeningBalance — the two are never combined or substituted for each other", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    await withDriver(async ({ userId, declarerId, productId, driverId, driverName, driverNo }) => {
      const before = foldTransportTotals(await getTransportPayableRows(), await getTransportOpeningBalances()).find((t) => t.currency === "CDF");
      await setOpening(driverId, 50_000, 0, userId);
      await makeTransport(declarerId, productId, driverId, driverName, driverNo, userId, 100, 10, 1000, "CDF");
      const after = foldTransportTotals(await getTransportPayableRows(), await getTransportOpeningBalances());
      const afterCdf = after.find((t) => t.currency === "CDF")!;
      // The company total DOES gain this driver's new 1,000 Transport obligation (it is a real
      // company-wide Transport row) — but NOT the 50,000 driver-level opening balance, which has
      // no company-wide representation at all.
      assert.equal(afterCdf.transportCost, (before?.transportCost ?? 0) + 1000);
      assert.equal(afterCdf.openingBalance, before?.openingBalance ?? 0, "the company-wide opening balance figure is untouched by a driver's own opening balance");
    });
  });

  test("source: the company-wide summary panel no longer offers an edit button, but still reads the exact same foldTransportTotals/getTransportOpeningBalances it always did", () => {
    const page = code("app/(app)/suppliers/transport/page.tsx");
    assert.match(page, /getTransportOpeningBalances\(\),/);
    assert.doesNotMatch(page, /<TransportBalanceSummary /, "2026-10-01: the summary panel was removed from the Transport page (component and fold untouched)");
    const summary = code("components/suppliers/TransportBalanceSummary.tsx");
    assert.doesNotMatch(summary, /TransportOpeningBalanceForm/, "the edit button is gone from this panel");
    assert.doesNotMatch(read("components/suppliers/TransportOpeningBalanceForm.tsx"), /^$/, "the component itself still exists, untouched, simply unrendered from here");
    assert.match(code("app/actions.ts"), /export async function saveTransportOpeningBalance\(/, "the company-wide action still exists and still works");
  });
});

describe("Drivers List / Pay Transport: the opening balance shows up wherever Outstanding is shown, never duplicated", () => {
  test("buildDriverListRows folds a driver's opening balance in exactly like getDriverProfile does", () => {
    const rows = getTransportPayableRows; void rows; // (real getTransportPayableRows not needed — pure fixture below)
    const entry: DriverListEntry = { id: "d1", name: "Driver", driverNo: "DR-1", status: "Active", notes: "", openingBalance: { amountCdf: 1000, amountUsd: 0, effectiveDate: "2026-09-01", notes: "" } as DriverOpeningBalanceRow };
    const listRows = buildDriverListRows([entry], []);
    assert.deepEqual(listRows[0].totals.map((t) => [t.currency, t.openingBalance, t.outstanding]), [["CDF", 1000, 1000]], "an opening balance alone, with no Transport at all, still shows up as Outstanding");
  });

  test("source: Pay Transport's 'Current Outstanding' display uses the SAME applyDriverOpeningBalance fold — informational only, the payment itself is still capped at the chosen obligation's own outstanding", () => {
    const btn = code("components/suppliers/PayTransportButton.tsx");
    assert.match(btn, /applyDriverOpeningBalance\(byDriver\.filter\(\(t\) => t\.driverId === driverId\), selectedDriver\.openingBalance, selectedDriver, otherAmounts\)/);
    assert.match(btn, /transportPaymentAmountError\(amountNum, transportRoom\(obligation\)\)/, "the actual payment cap is still the real Transport obligation's own outstanding, never the driver's combined figure");
  });
});
