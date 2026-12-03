// 2026-11-30 "historical accounting integrity": (1) editing a payment never rewrites its stored treatment; (2) stock adjustments never erase or create declaration charges;
// (3) purchases entered, edited or voided later never rewrite an established charge. Real server actions, local test database, own fixtures. No audit entry is deleted.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { declarationAllocationFor, getDeclarerBalanceOnly, getDeclarerBalancesAsOf, getDeclarersWithBalances, getDeclarerCharges, getDeclarerStockMap } from "../lib/declarers";
import { getDeclarerStatement } from "../lib/statementReport";
import { getAvailableCash, getCashLedger, getBranchGoodsBalanceOnly, getSupplierBalanceOnly } from "../lib/metrics";
import { resolveChargeAllocations, allocateForApproval, chargesFromAllocations, parseChargeAllocation, type ChargeLayer, type ChargeDispatch } from "../lib/declarerCharges";
import { editedBranchTreatment } from "../lib/paymentTreatment";
import { fmtDateInput } from "../lib/format";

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
const A = () => require("../app/actions") as typeof import("../app/actions"); // after the stubs: pulls in the session code
const G = () => require("../lib/managementSummary") as typeof import("../lib/managementSummary");
/* eslint-enable @typescript-eslint/no-require-imports */

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] ai1130 ${Date.now()}`; const PASSWORD = "pw-test-1234";
let ready = false, userId = "", madeCentral = "", madeRate = "";
const made = { declarers: [] as string[], suppliers: [] as string[], products: [] as string[], branches: [] as string[], customers: [] as string[], drivers: [] as string[] };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const u = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } }); userId = u.id;
  await prisma.session.create({ data: { token: tag, userId, expiresAt: new Date(Date.now() + 3_600_000) } }); token = tag;
  if (!(await prisma.branch.findFirst({ where: { type: "warehouse" } }))) madeCentral = (await prisma.branch.create({ data: { name: `${tag} central`, type: "warehouse" } })).id;
  if (!(await prisma.exchangeRate.findFirst())) madeRate = (await prisma.exchangeRate.create({ data: { rate: 2_000, effectiveAt: D("2026-01-01") } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    const decl = { declarerId: { in: made.declarers } }, sup = { supplierId: { in: made.suppliers } };
    const payments = [...await prisma.supplierPayment.findMany({ where: sup, select: { id: true } }), ...await prisma.declarerPayment.findMany({ where: decl, select: { id: true } }), ...await prisma.customerPayment.findMany({ where: { customerId: { in: made.customers } }, select: { id: true } }), ...await prisma.branchPayment.findMany({ where: { branchId: { in: made.branches } }, select: { id: true } }), ...await prisma.driverPayment.findMany({ where: { driverId: { in: made.drivers } }, select: { id: true } }), ...await prisma.transportPayment.findMany({ where: { transport: { dispatch: decl } }, select: { id: true } })];
    await prisma.companyExpense.deleteMany({ where: { sourceId: { in: payments.map((p) => p.id) } } });
    await prisma.transportPayment.deleteMany({ where: { transport: { dispatch: decl } } }); await prisma.transport.deleteMany({ where: { OR: [{ dispatch: decl }, { purchase: sup }] } });
    await prisma.driverPayment.deleteMany({ where: { driverId: { in: made.drivers } } });
    await prisma.declarerDispatch.deleteMany({ where: decl }); await prisma.declarerStockAdjustment.deleteMany({ where: decl }); await prisma.declarerPayment.deleteMany({ where: decl });
    await prisma.supplierPayment.deleteMany({ where: sup }); await prisma.supplierPurchase.deleteMany({ where: sup }); await prisma.declarerOpeningStock.deleteMany({ where: decl }); await prisma.declarerOpeningBalance.deleteMany({ where: decl });
    await prisma.customerPayment.deleteMany({ where: { customerId: { in: made.customers } } }); await prisma.branchPayment.deleteMany({ where: { branchId: { in: made.branches } } }); await prisma.dailyReport.deleteMany({ where: { branchId: { in: made.branches } } });
    await prisma.declarer.deleteMany({ where: { id: { in: made.declarers } } }); await prisma.supplier.deleteMany({ where: { id: { in: made.suppliers } } }); await prisma.customer.deleteMany({ where: { id: { in: made.customers } } });
    await prisma.driver.deleteMany({ where: { id: { in: made.drivers } } }); await prisma.stockPriceChange.deleteMany({ where: { productId: { in: made.products } } }).catch(() => {}); await prisma.product.deleteMany({ where: { id: { in: made.products } } });
    await prisma.branch.deleteMany({ where: { id: { in: [...made.branches, ...(madeCentral ? [madeCentral] : [])] } } });
    if (madeRate) await prisma.exchangeRate.delete({ where: { id: madeRate } }).catch(() => {});
    await prisma.session.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } }); // AuditLog.userId is SetNull: the history stays
  }
  await prisma.$disconnect();
});

type Res = { ok: boolean; error?: string; id?: string };
const ok = async (p: Promise<unknown>) => { const r = (await p) as Res; assert.equal(r.ok, true, JSON.stringify(r)); return r; };
let n = 0; const name = (k: string) => `${tag} ${k} ${++n}`;
const supplier = async () => { const s = await prisma.supplier.create({ data: { name: name("sup") } }); made.suppliers.push(s.id); return s; };
const declarer = async () => { const d = await prisma.declarer.create({ data: { name: name("decl") } }); made.declarers.push(d.id); return d; };
const profile = (d: { id: string; name: string }) => ({ id: d.id, name: d.name, company: "", contactPerson: "", phone: "", status: "Active", notes: "" });
const product = async () => { const p = await prisma.product.create({ data: { name: name("prod"), unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } }); made.products.push(p.id); return p; };
const branch = async () => { const b = await prisma.branch.create({ data: { name: name("branch"), type: "branch" } }); made.branches.push(b.id); return b; };
const driverFor = async () => { const d = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(d.id); return d; };
const chargesTotalQuantity = (a: { quantity: number }[]) => a.reduce((x, y) => x + y.quantity, 0);
const purchaseInput = (supplierId: string, declarerId: string, p: { id: string; name: string }, date: string, quantity: number, declarationFee: number) =>
  ({ supplierId, declarerId, date, currency: "CDF", exchangeRate: 2_000, totalAmount: quantity * 1_000, invoiceNumber: "", notes: "", lines: [{ productId: p.id, productName: p.name, quantity, unitCost: 1_000, declarationFee }] });
// These tests guard HISTORICAL charges (established by dispatches approved BEFORE the 2026-12-03 purchase rule). So the fixtures are pre-rule: the purchase is flagged declarationOnPurchase=false and an approval
// stores the snapshot the old rule stored (declarationAllocationFor — still the reader of that history). New-rule behaviour (purchase charges, dispatches never charge) lives in declarerPurchaseCharge.test.ts.
const buy = async (supplierId: string, declarerId: string, p: { id: string; name: string }, date: string, quantity: number, fee: number) => { const id = (await ok(A().createSupplierPurchase(purchaseInput(supplierId, declarerId, p, date, quantity, fee)))).id!; await prisma.supplierPurchase.update({ where: { id }, data: { declarationOnPurchase: false } }); return id; };
const establishLegacy = async (declarerId: string, id: string) => { await prisma.declarerDispatch.update({ where: { id }, data: { declarationAllocation: (await declarationAllocationFor(prisma, declarerId, id)) as never } }); };
const pending = (declarerId: string, productId: string, date: string, quantity: number) => prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "pending", exchangeRate: 2_000, lines: { create: [{ productId, quantity, unitCost: 1_000, currency: "CDF" }] } } });
const send = async (declarerId: string, productId: string, date: string, quantity: number) => { const d = await pending(declarerId, productId, date, quantity); await ok(A().approveDeclarerDispatch(d.id)); await establishLegacy(declarerId, d.id); return d; };
// A dispatch approved before allocations were stored.
const legacy = async (declarerId: string, productId: string, date: string, quantity: number) => { await new Promise((r) => setTimeout(r, 15)); return prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, approvedAt: new Date(), lines: { create: [{ productId, quantity, unitCost: 1_000, currency: "CDF" }] } } }); };
const owed = async (id: string) => (await getDeclarerBalanceOnly(id))!.balanceCdf;
const chargeRows = async (id: string) => ((await getDeclarerCharges([id])).get(id) ?? []).map((c) => [c.dispatchId, c.quantity, c.declarationFee, c.amount]);
const adjust = (declarerId: string, productId: string, direction: "increase" | "decrease", quantity: number, date: string) => ok(A().createDeclarerStockAdjustment({ declarerId, productId, direction, quantity, reason: "Physical count correction", notes: name("adj"), date }));
const audits = (entity: string, action: string) => prisma.auditLog.findMany({ where: { userId, entity, action }, orderBy: { createdAt: "asc" } });

describe("pure rules", () => {
  const layer = (o: Partial<ChargeLayer>): ChargeLayer => ({ declarerId: "d", productId: "p", source: "purchase", sourceId: "a", id: "a", date: D("2026-01-01"), createdAt: D("2026-01-01"), voidedAt: null, quantity: 10, declarationFee: 100, currency: "CDF", exchangeRate: 2_000, ...o });
  const dispatch = (o: Partial<ChargeDispatch>): ChargeDispatch => ({ id: "x", declarerId: "d", date: D("2026-02-01"), establishedAt: D("2026-02-01"), createdAt: D("2026-02-01"), lines: [{ id: "l", productId: "p", quantity: 10 }], stored: null, ...o });
  const total = (layers: ChargeLayer[], ds: ChargeDispatch[]) => (chargesFromAllocations(ds, resolveChargeAllocations(layers, ds, []).allocations).get("d") ?? []).reduce((a, c) => a + c.amount, 0);
  test("a purchase recorded after the approval cannot reach a derived charge, however early it is dated; one recorded before can", () => {
    assert.equal(total([layer({}), layer({ sourceId: "b", id: "b", date: D("2025-01-01"), createdAt: D("2026-03-01"), declarationFee: 900 })], [dispatch({})]), 1_000);
    assert.equal(total([layer({}), layer({ sourceId: "b", id: "b", date: D("2025-01-01"), createdAt: D("2026-01-02"), declarationFee: 900 })], [dispatch({})]), 9_000);
  });
  test("a void after the approval keeps the charge; no unit is charged twice; a stored allocation is returned as stored", () => {
    assert.equal(total([layer({ voidedAt: D("2026-03-01") })], [dispatch({})]), 1_000);
    const two = [dispatch({ lines: [{ id: "l", productId: "p", quantity: 6 }] }), dispatch({ id: "y", establishedAt: D("2026-02-02"), lines: [{ id: "m", productId: "p", quantity: 6 }] })];
    assert.equal(total([layer({})], two), 1_000);
    const stored = allocateForApproval([layer({})], [], [], dispatch({}));
    assert.equal(total([layer({ declarationFee: 900 })], [dispatch({ stored })]), 1_000);
    assert.equal(allocateForApproval([layer({ declarationFee: 900 })], [dispatch({ stored })], [], dispatch({ id: "y" })).length, 0, "those units are used even though the purchase value was later corrected");
  });
  test("malformed stored data is not trusted; the branch treatment rule", () => {
    assert.equal(parseChargeAllocation(null), null); assert.equal(parseChargeAllocation([{ quantity: "1" }]), null); assert.deepEqual(parseChargeAllocation([]), []);
    const legacyRow = { branchId: "a", affectsBranchBalance: false };
    assert.deepEqual([editedBranchTreatment(legacyRow, "a"), editedBranchTreatment(legacyRow, "b"), editedBranchTreatment(legacyRow, undefined)], [false, true, false]);
    assert.deepEqual([editedBranchTreatment({ branchId: null, affectsBranchBalance: false }, undefined), editedBranchTreatment({ branchId: "a", affectsBranchBalance: true }, "a")], [false, true]);
  });
});

describe("1. editing a payment keeps its recorded treatment", () => {
  const books = async (branchId: string) => { const g = await G().getGeneralReportUsd(await G().getManagementSummary()); const ledger = await getCashLedger({}); return { cash: await getAvailableCash(), flow: ledger.length ? [ledger[ledger.length - 1].balanceCdf, ledger[ledger.length - 1].balanceUsd] : [0, 0], branch: (await getBranchGoodsBalanceOnly(branchId))!.balanceCdf, general: [g.cash, g.branches, g.suppliers, g.declarers] }; };
  const base = { date: "2026-03-02", amountUsd: 0, exchangeRate: 2_000, method: "Cash", referenceNumber: "", notes: "" };

  test("legacy company-cash payments with a branch label: unapprove → note-only edit → approve leaves cash, branch, reports and status exactly as they were", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), b = await branch();
    const sp = await prisma.supplierPayment.create({ data: { supplierId: s.id, date: D("2026-03-02"), amountCdf: 7_000, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: 2_000, status: "approved", locked: true, branchId: b.id } });
    const dp = await prisma.declarerPayment.create({ data: { declarerId: d.id, date: D("2026-03-02"), amountCdf: 3_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_000, status: "approved", locked: true, branchId: b.id } });
    const before = await books(b.id); const supplierBefore = await getSupplierBalanceOnly(s.id), declarerBefore = await owed(d.id);
    await ok(A().unapproveSupplierPayment(sp.id)); await ok(A().unapproveDeclarerPayment(dp.id));
    const v1 = (await prisma.supplierPayment.findUniqueOrThrow({ where: { id: sp.id } })).version, v2 = (await prisma.declarerPayment.findUniqueOrThrow({ where: { id: dp.id } })).version;
    await ok(A().updateSupplierPayment({ ...base, id: sp.id, version: v1, supplierId: s.id, amountCdf: 7_000, branchId: b.id, notes: "note only" }));
    await ok(A().updateDeclarerPayment({ ...base, id: dp.id, version: v2, declarerId: d.id, amountCdf: 3_000, branchId: b.id, notes: "note only" }));
    const mid = await prisma.supplierPayment.findUniqueOrThrow({ where: { id: sp.id } });
    assert.deepEqual([mid.affectsBranchBalance, mid.usdSettlesCdf, mid.cdfSettlesUsd, mid.status, mid.locked], [false, false, false, "pending", false], "an edit changes neither treatment nor status");
    await ok(A().approveSupplierPayment(sp.id)); await ok(A().approveDeclarerPayment(dp.id));
    assert.deepEqual(await books(b.id), before); assert.deepEqual(await getSupplierBalanceOnly(s.id), supplierBefore); assert.equal(await owed(d.id), declarerBefore);
    assert.deepEqual([await prisma.supplierPayment.count({ where: { supplierId: s.id } }), await prisma.declarerPayment.count({ where: { declarerId: d.id } })], [1, 1], "the same rows: no duplicate payment");
    for (const [entity, id] of [["SupplierPayment", s.id], ["DeclarerPayment", d.id]] as const) {
      const log = (await audits(entity, "update")).find((l) => l.previousValues?.includes(id))!; const prev = JSON.parse(log.previousValues!), next = JSON.parse(log.newValues!);
      assert.deepEqual([prev.notes, next.notes, prev.affectsBranchBalance, next.affectsBranchBalance, prev.branchId, next.branchId], ["", "note only", false, false, b.id, b.id]);
      assert.doesNotMatch(log.detail, /paid from:/);
    }
  });

  test("a branch-paid payment stays branch-paid through an amount edit; only changing the branch selection changes where the money comes from, and the audit says so", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), one = await branch(), two = await branch();
    const id = (await ok(A().createSupplierPayment({ ...base, supplierId: s.id, amountCdf: 1_000, referenceNumber: name("ref"), branchId: one.id }))).id!;
    const row = () => prisma.supplierPayment.findUniqueOrThrow({ where: { id } });
    const edit = async (amountCdf: number, branchId?: string) => ok(A().updateSupplierPayment({ ...base, id, version: (await row()).version, supplierId: s.id, amountCdf, branchId }));
    await edit(1_500, one.id); assert.deepEqual([(await row()).affectsBranchBalance, (await row()).branchId], [true, one.id]);
    await edit(1_500, two.id); assert.equal((await row()).affectsBranchBalance, true);
    assert.match((await audits("SupplierPayment", "update")).at(-1)!.detail, new RegExp("paid from: .*branch .* money → .*branch .* money"));
    await edit(1_500, undefined); assert.deepEqual([(await row()).affectsBranchBalance, (await row()).branchId], [false, null]);
    assert.match((await audits("SupplierPayment", "update")).at(-1)!.detail, /paid from: .* money → company cash$/);
    await edit(1_500, one.id); assert.equal((await row()).affectsBranchBalance, true);
    const receipt = (await ok(A().createSupplierPayment({ ...base, supplierId: s.id, kind: "receive_cash", amountCdf: 400, referenceNumber: name("ref") }))).id!;
    await ok(A().updateSupplierPayment({ ...base, id: receipt, version: 1, supplierId: s.id, amountCdf: 400, branchId: one.id }));
    assert.equal((await prisma.supplierPayment.findUniqueOrThrow({ where: { id: receipt } })).affectsBranchBalance, false, "money received is never branch-paid");
    await ok(A().approveSupplierPayment(id)); assert.equal((await A().updateSupplierPayment({ ...base, id, version: (await row()).version, supplierId: s.id, amountCdf: 9, branchId: one.id })).ok, false, "approved stays locked");
    assert.equal((await row()).amountCdf, 1_500);
  });

  test("Cash Collections and Customer payments keep their saved direction; transport and driver payment edits record old and new values", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const b = await branch();
    const bp = await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-03-02"), amountCdf: 5_000, amountUsd: 0, settlementDirection: "none", flowDirection: "us_to_branch", exchangeRate: 2_000, status: "approved", locked: true } });
    const before = await books(b.id);
    await ok(A().unapproveBranchPayment(bp.id));
    await ok(A().updateBranchPayment({ id: bp.id, version: (await prisma.branchPayment.findUniqueOrThrow({ where: { id: bp.id } })).version, branchId: b.id, date: "2026-03-02", amountCdf: 5_000, amountUsd: 0, exchangeRate: 2_000, method: "Cash", referenceNumber: "", notes: "n" }));
    await ok(A().approveBranchPayment(bp.id));
    const saved = await prisma.branchPayment.findUniqueOrThrow({ where: { id: bp.id } });
    assert.deepEqual([saved.flowDirection, saved.settlementDirection], ["us_to_branch", "none"]); assert.deepEqual(await books(b.id), before);
    const c = await prisma.customer.create({ data: { name: name("cust") } }); made.customers.push(c.id);
    const cp = await prisma.customerPayment.create({ data: { customerId: c.id, date: D("2026-03-02"), amountCdf: 600, amountUsd: 0, usdSettlesCdf: false, cdfSettlesUsd: false, exchangeRate: 2_000 } });
    await ok(A().updateCustomerPayment({ ...base, id: cp.id, version: cp.version, customerId: c.id, amountCdf: 600, notes: "n" }));
    const cs = await prisma.customerPayment.findUniqueOrThrow({ where: { id: cp.id } }); assert.deepEqual([cs.usdSettlesCdf, cs.cdfSettlesUsd], [false, false]);
    const driver = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(driver.id);
    const dpid = (await ok(A().createDriverPayment({ driverId: driver.id, amount: 100, currency: "CDF", date: "2026-03-02", notes: "other" }))).id!;
    await ok(A().updateDriverPayment({ id: dpid, version: 1, driverId: driver.id, amount: 150, currency: "CDF", date: "2026-03-02", notes: "other" } as never));
    const d = await declarer(), p = await product(); const disp = await legacy(d.id, p.id, "2026-03-01", 0);
    const tr = await prisma.transport.create({ data: { dispatchId: disp.id, amount: 500, currency: "CDF", date: D("2026-03-01") } });
    const tpid = (await ok(A().createTransportPayment({ transportId: tr.id, amount: 200, currency: "CDF", date: "2026-03-02" } as never))).id!;
    await ok(A().updateTransportPayment({ id: tpid, version: 1, amount: 250, date: "2026-03-02" }));
    for (const [entity, from, to] of [["DriverPayment", 100, 150], ["TransportPayment", 200, 250]] as const) {
      const log = (await audits(entity, "update")).at(-1)!; assert.deepEqual([JSON.parse(log.previousValues!).amount, JSON.parse(log.newValues!).amount, JSON.parse(log.newValues!).status], [from, to, "pending"]);
    }
  });
});

describe("2. stock adjustments never erase or create a declaration charge", () => {
  test("a decrease and an increase before dispatch do not make it free; adjustments after approval change nothing; added units alone are never charged", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await buy(s.id, d.id, p, "2026-04-01", 10, 100); assert.equal(await owed(d.id), 0, "buying creates no obligation");
    await adjust(d.id, p.id, "decrease", 10, "2026-04-02"); await adjust(d.id, p.id, "increase", 10, "2026-04-03");
    assert.equal(await owed(d.id), 0, "adjustments are not charges");
    const disp = await send(d.id, p.id, "2026-04-05", 10);
    assert.equal(await owed(d.id), -1_000);
    const stored = parseChargeAllocation((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: disp.id } })).declarationAllocation)!;
    assert.deepEqual(stored.map((a) => [a.source, a.quantity, a.declarationFee, a.currency, a.exchangeRate]), [["purchase", 10, 100, "CDF", 2_000]]);
    assert.match((await audits("DeclarerDispatch", "approve")).at(-1)!.detail, /no declaration charge/, "an approval now establishes no charge (the purchase does) — the snapshot above is the pre-rule history this test protects");
    const rows = await chargeRows(d.id);
    await adjust(d.id, p.id, "increase", 7, "2026-04-06"); await adjust(d.id, p.id, "decrease", 7, "2026-04-07"); await adjust(d.id, p.id, "increase", 5, "2026-03-01");
    assert.deepEqual(await chargeRows(d.id), rows); assert.equal(await owed(d.id), -1_000);
    await send(d.id, p.id, "2026-04-08", 5); assert.equal(await owed(d.id), -1_000, "only found units left: no purchased unit, no charge");
    assert.equal((await getDeclarerStockMap([d.id])).get(d.id)!.get(p.id), 0, "stock quantities still include the adjustments");
  });

  test("opening goods are never charged; opening balance and payments settle; list, as-of, statement and stored allocation agree; no unit is charged twice", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: 300, amountUsd: 0, effectiveDate: D("2026-01-01") } }); // a credit
    await ok(A().updateDeclarer({ ...profile(d), openingBalanceCdf: 300, openingBalanceEffectiveDate: "2026-01-01", openingStockDate: "2026-04-01", openingStockLines: [{ productId: p.id, quantity: 4, unitCost: 900, currency: "CDF", exchangeRate: 2_000 }] } as never));
    await buy(s.id, d.id, p, "2026-04-02", 10, 100);
    await adjust(d.id, p.id, "decrease", 1, "2026-04-03"); // uses an opening unit: 3 left, all 10 purchased still chargeable
    await send(d.id, p.id, "2026-04-05", 8); assert.equal(await owed(d.id), 300 - 500);
    await send(d.id, p.id, "2026-04-06", 5); assert.equal(await owed(d.id), 300 - 1_000, "the 10 purchased units once");
    await ok(A().approveDeclarerPayment((await ok(A().createDeclarerPayment({ declarerId: d.id, date: "2026-04-07", amountCdf: 700, amountUsd: 0, exchangeRate: 2_000, method: "Cash", referenceNumber: name("ref"), notes: "" }))).id!));
    assert.equal(await owed(d.id), 0);
    assert.equal((await getDeclarersWithBalances()).find((x) => x.id === d.id)!.balanceCdf, 0);
    assert.equal((await getDeclarerBalancesAsOf(D("2026-04-06"), [d.id]))[0].balanceCdf, -200);
    const st = (await getDeclarerStatement({ declarerId: d.id, from: D("2026-01-01"), to: D("2026-05-01"), currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
    assert.deepEqual([st.closingBalance, st.totalGoods], [0, 1_000]);
  });
});

describe("3. later purchases, edits and voids never rewrite an established charge", () => {
  test("a backdated purchase entered, edited and voided leaves the charge, statement, history and payments unchanged; the supplier still records it", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await buy(s.id, d.id, p, "2026-05-10", 10, 100); await send(d.id, p.id, "2026-05-12", 10);
    const pay = await prisma.declarerPayment.create({ data: { declarerId: d.id, date: D("2026-05-13"), amountCdf: 400, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_000, status: "approved", locked: true } });
    const statement = async () => (await getDeclarerStatement({ declarerId: d.id, from: D("2026-05-11"), to: D("2026-06-01"), currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!.rows.filter((r) => r.debit > 0 || r.credit > 0).map((r) => [r.quantity, r.unitValue, r.debit, r.credit, r.balance]);
    const before = [await chargeRows(d.id), await owed(d.id), await statement(), (await getDeclarerBalancesAsOf(D("2026-05-13"), [d.id]))[0].balanceCdf];
    const supplierBefore = (await getSupplierBalanceOnly(s.id)).balanceCdf;
    const back = await buy(s.id, d.id, p, "2026-05-01", 10, 900);
    const after = async () => [await chargeRows(d.id), await owed(d.id), await statement(), (await getDeclarerBalancesAsOf(D("2026-05-13"), [d.id]))[0].balanceCdf];
    assert.deepEqual(await after(), before);
    assert.equal((await getSupplierBalanceOnly(s.id)).balanceCdf, supplierBefore - 10_000, "the purchase itself is a real supplier obligation");
    await ok(A().updateSupplierPurchase({ ...purchaseInput(s.id, d.id, p, "2026-04-01", 10, 5_000), id: back, version: 1 })); assert.deepEqual(await after(), before);
    await ok(A().voidSupplierPurchase(back, "wrong", PASSWORD)); assert.deepEqual(await after(), before);
    assert.deepEqual(await prisma.declarerPayment.findUniqueOrThrow({ where: { id: pay.id } }), pay);
  });

  test("a stored charge: correcting the purchase's value does not move it; removing the charged units is refused; unapprove → approve establishes it again", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    const first = await buy(s.id, d.id, p, "2026-06-01", 10, 100); const disp = await send(d.id, p.id, "2026-06-05", 8);
    await buy(s.id, d.id, p, "2026-06-06", 20, 100); // plenty of stock, so the ordinary stock guard would allow the next two
    const refused = await A().voidSupplierPurchase(first, "x", PASSWORD) as Res; assert.equal(refused.ok, false); assert.match(refused.error!, /DD-\d+/);
    const less = await A().updateSupplierPurchase({ ...purchaseInput(s.id, d.id, p, "2026-06-01", 5, 100), id: first, version: 1 }) as Res; assert.equal(less.ok, false); assert.match(less.error!, /declaration charge/);
    assert.deepEqual((await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: first }, include: { lines: true } })).lines.map((l) => l.quantity), [10], "rolled back");
    await ok(A().updateSupplierPurchase({ ...purchaseInput(s.id, d.id, p, "2026-06-01", 10, 700), id: first, version: 1 }));
    assert.equal(await owed(d.id), -800);
    await ok(A().unapproveDeclarerDispatch(disp.id)); assert.equal(await owed(d.id), 0);
    assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: disp.id } })).declarationAllocation, null);
    assert.match((await audits("DeclarerDispatch", "unapprove")).at(-1)!.detail, /DD-\d+ · declaration charge 800 FC reversed/);
    await ok(A().approveDeclarerDispatch(disp.id)); assert.equal(await owed(d.id), 0, "re-approval after the purchase rule establishes no charge: a dispatch is an inventory movement only");
  });

  test("a dispatch approved before allocations were stored: backdating cannot reach it; changing what it was derived from is refused, newest dispatch first", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    const a = await buy(s.id, d.id, p, "2026-07-01", 10, 100); await buy(s.id, d.id, p, "2026-07-02", 10, 300);
    const older = await legacy(d.id, p.id, "2026-07-05", 10); const newer = await legacy(d.id, p.id, "2026-07-06", 10);
    assert.equal(await owed(d.id), -4_000);
    await buy(s.id, d.id, p, "2026-06-01", 10, 900); assert.equal(await owed(d.id), -4_000);
    const edit = await A().updateSupplierPurchase({ ...purchaseInput(s.id, d.id, p, "2026-07-01", 10, 500), id: a, version: 1 }) as Res; assert.equal(edit.ok, false); assert.match(edit.error!, /declaration charge/);
    assert.equal((await A().voidSupplierPurchase(a, "x", PASSWORD) as Res).ok, false);
    const early = await A().unapproveDeclarerDispatch(older.id) as Res; assert.equal(early.ok, false); assert.match(early.error!, new RegExp(`DD-${1000 + newer.seq}`));
    assert.equal(await owed(d.id), -4_000);
    await ok(A().unapproveDeclarerDispatch(newer.id)); assert.equal(await owed(d.id), -1_000);
    await ok(A().updateDeclarer({ ...profile(d), openingStockDate: "2026-06-01", openingStockLines: [{ productId: p.id, quantity: 50, unitCost: 900, currency: "CDF", exchangeRate: 2_000 }] } as never));
    assert.equal(await owed(d.id), -1_000, "Opening Goods recorded later cannot reach an earlier approval either");
  });

  // The protected "edit an approved dispatch" flow replaces the dispatch's lines: the established charge must follow the edit exactly, not stay behind.
  test("editing an approved dispatch: unchanged goods keep their established values; a smaller quantity reduces the charge; only added units are charged from what is available now", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product(); const driver = await driverFor();
    await buy(s.id, d.id, p, "2026-09-01", 10, 100); const disp = await send(d.id, p.id, "2026-09-05", 10);
    await buy(s.id, d.id, p, "2026-08-01", 10, 900); // backdated, recorded after the approval
    const edit = (quantity: number, extra: Record<string, unknown> = {}) => ok(A().updateDeclarerDispatch({ id: disp.id, declarerId: d.id, driverId: driver.id, date: "2026-09-05", lines: [{ productId: p.id, quantity }], notes: "", ...extra } as never));
    const stored = async () => parseChargeAllocation((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: disp.id } })).declarationAllocation)!;
    const matchesLines = async () => { const ids = (await prisma.declarerDispatchLine.findMany({ where: { dispatchId: disp.id } })).map((l) => l.id); assert.ok((await stored()).every((a) => ids.includes(a.lineId)), "the allocation points at the dispatch's current lines"); };
    await edit(10, { notes: "note only" }); assert.equal(await owed(d.id), -1_000); await matchesLines();
    await edit(10, { date: "2026-09-06" }); assert.equal(await owed(d.id), -1_000);
    assert.equal(fmtDateInput(((await getDeclarerCharges([d.id])).get(d.id) ?? [])[0].date), "2026-09-06", "the owed date follows the edited dispatch date");
    await edit(6); assert.equal(await owed(d.id), -600); await matchesLines(); assert.deepEqual((await stored()).map((a) => [a.quantity, a.declarationFee]), [[6, 100]]);
    assert.match((await audits("DeclarerDispatch", "update-approved")).at(-1)!.detail, /declaration charge 1,000 FC → 600 FC/);
    // Added units are never charged (2026-12-03): the established 6 stay, nothing is drawn for the extra 6.
    await edit(12); assert.equal(await owed(d.id), -600, "added units carry no charge"); await matchesLines();
    assert.equal(chargesTotalQuantity(await stored()), 6, "the established units only");
  });

  test("editing a dispatch approved before allocations were stored keeps its derived charge, and is refused when it would move another dispatch's charge", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product(); const driver = await driverFor();
    await buy(s.id, d.id, p, "2026-10-01", 10, 100); await buy(s.id, d.id, p, "2026-10-02", 10, 300);
    const older = await legacy(d.id, p.id, "2026-10-05", 10); await legacy(d.id, p.id, "2026-10-06", 10);
    // legacy fixtures bypass the approval, so give Central Stock the goods an approved dispatch would have put there
    assert.equal(await owed(d.id), -4_000);
    const edit = (quantity: number, notes: string) => A().updateDeclarerDispatch({ id: older.id, declarerId: d.id, driverId: driver.id, date: "2026-10-05", lines: [{ productId: p.id, quantity }], notes } as never) as Promise<Res>;
    const smaller = await edit(5, ""); assert.equal(smaller.ok, false); assert.match(smaller.error!, /declaration charge/); assert.equal(await owed(d.id), -4_000);
    assert.equal((await prisma.declarerDispatchLine.findMany({ where: { dispatchId: older.id } }))[0].quantity, 10, "rolled back");
    await ok(edit(10, "note")); assert.equal(await owed(d.id), -4_000);
  });

  test("two approvals at the same moment never charge the same purchased unit twice", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await buy(s.id, d.id, p, "2026-08-01", 10, 100); await buy(s.id, d.id, p, "2026-08-02", 10, 300);
    const one = await pending(d.id, p.id, "2026-08-05", 10), two = await pending(d.id, p.id, "2026-08-05", 10);
    await Promise.all([ok(A().approveDeclarerDispatch(one.id)), ok(A().approveDeclarerDispatch(two.id))]);
    assert.equal(await owed(d.id), 0, "approvals establish no charge, concurrently or not");
    assert.deepEqual((await prisma.declarerDispatch.findMany({ where: { id: { in: [one.id, two.id] } } })).map((x) => x.declarationAllocation), [[], []]);
  });
});
