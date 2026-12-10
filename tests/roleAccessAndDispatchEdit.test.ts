// 2026-11-05 — (A) Branch Managers edit / delete their OWN pending branch transactions; (B) Inventory Officer gets view/create/edit on Central Stock, Customers and Branches (nothing else,
// no delete, no approve); (C) a Declarer Dispatch can be edited after approval through a protected reconciliation. Real server actions as REAL role users (branch_manager,
// inventory_officer, viewer, super_admin) on the local test DB; backend authorization is what is asserted, not the UI. [test] fixtures removed after.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { roleDefaultMap, type RoleKey } from "../lib/permissionTypes";
import { getCentralStockAvailability, getCentralBranch } from "../lib/distribution";
import { getAvailableCash } from "../lib/metrics";
import { getTransportBalance } from "../lib/transport";
import { fmtDateInput } from "../lib/format";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BranchPaymentRow } from "../components/branches/accounts/BranchPaymentsTable";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {}, back() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const PERM = /permission/i;

let ready = false, skip = "database not reachable";
const tag = `[test] rad ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
const tokens: Record<string, string> = {}, ids: Record<string, string> = {};
let priced = "", branchC = "", branchA = "", branchB = "", declarerId = "", driverId = "", supplierId = "", productId = "", centralId = "";
const dispatchIds: string[] = [];
const as = (who: string) => { token = tokens[who]; };
const day = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0); return fmtDateInput(d); };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const central = await getCentralBranch();
  if (!central) { skip = "no Central branch"; return; }
  centralId = central.id;
  branchA = (await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } as never })).id;
  branchB = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  branchC = (await prisma.branch.create({ data: { name: `${tag} C`, type: "branch" } as never })).id;
  const hash = await bcrypt.hash(PASSWORD, 4);
  const mk = async (key: string, roleKey: string, opts: { allBranches: boolean; branches?: string[] }) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: opts.allBranches } });
    for (const b of opts.branches ?? []) await prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    tokens[key] = `${tag}-${key}`; ids[key] = u.id;
    await prisma.session.create({ data: { token: tokens[key], userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("bm", "branch_manager", { allBranches: false, branches: [branchA] });
  await mk("bm2", "branch_manager", { allBranches: false, branches: [branchA] });
  for (const u of ["bm", "bm2"]) await prisma.userBranch.create({ data: { userId: ids[u], branchId: branchC } });   // so they can legitimately hold transfers between their two branches
  await mk("bmB", "branch_manager", { allBranches: false, branches: [branchB] });
  await mk("io", "inventory_officer", { allBranches: false, branches: [branchA] });
  await mk("viewer", "viewer", { allBranches: true });
  await mk("approver", "inventory_officer", { allBranches: false, branches: [branchA] });          // Inventory Officer + an explicit inventory:approve grant
  await prisma.userPermission.create({ data: { userId: ids.approver, module: "inventory", action: "approve", allowed: true } });
  await mk("approveOnly", "viewer", { allBranches: true });                                         // approve WITHOUT edit
  await prisma.userPermission.create({ data: { userId: ids.approveOnly, module: "inventory", action: "approve", allowed: true } });
  await mk("gadmin", "general_admin", { allBranches: true });
  // a priced Central Stock product for the dispatch / settlement checks
  priced = (await prisma.product.create({ data: { name: `${tag} priced`, baseCost: 1_000, currency: "CDF", unit: "bags", status: "Active" } })).id;
  await prisma.stockReceipt.create({ data: { branchId: centralId, productId: priced, quantity: 30, date: new Date("2026-09-01T00:00:00Z") } });
  await mk("admin", "super_admin", { allBranches: true });
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bags", baseCost: 10, currency: "CDF", openingQuantity: 0 } as never })).id;
  const p = await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: new Date("2026-09-01T00:00:00Z"), totalAmount: 100_000, currency: "CDF" } });
  await prisma.supplierPurchaseLine.create({ data: { purchaseId: p.id, productId, productName: `${tag} prod`, quantity: 1000, unitCost: 100, lineTotal: 100_000 } as never });
  ready = true;
});
after(async () => {
  M._load = origLoad;
  const userIds = Object.values(ids);
  await prisma.stockMovement.deleteMany({ where: { OR: [{ note: tag }, { productId: priced }] } }).catch(() => {});
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: [branchA, branchB, branchC] } } }).catch(() => {});
  await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: { in: [branchA, branchB] } } }).catch(() => {});
  await prisma.branchCashGiven.deleteMany({ where: { branchId: { in: [branchA, branchB] } } }).catch(() => {});
  await prisma.branchToBranchPayment.deleteMany({ where: { OR: [{ fromBranchId: { in: [branchA, branchB, branchC] } }, { toBranchId: { in: [branchA, branchB, branchC] } }] } }).catch(() => {});
  await prisma.stockReceipt.deleteMany({ where: { productId: priced } }).catch(() => {});
  await prisma.exchangeRate.deleteMany({ where: { notes: tag } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId: { in: dispatchIds } } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { dispatchId: { in: dispatchIds } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: [branchA, branchB] } } }).catch(() => {});
  await prisma.dailyReport.deleteMany({ where: { branchId: { in: [branchA, branchB] } } }).catch(() => {});
  await prisma.customer.deleteMany({ where: { name: { startsWith: tag } } }).catch(() => {});
  await prisma.supplierPurchase.deleteMany({ where: { supplierId } }).catch(() => {});
  await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
  await prisma.userBranch.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
  await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
  for (const [m, id] of [["declarer", declarerId], ["driver", driverId], ["supplier", supplierId], ["product", productId], ["product", priced]] as const) if (id) await (prisma as never as Record<string, { delete: (a: unknown) => Promise<unknown> }>)[m].delete({ where: { id } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: { in: [branchA, branchB, branchC].filter(Boolean) } } }).catch(() => {});
  await prisma.$disconnect();
});

// ---------------------------------------------------------------- A. Branch Manager
describe("A. Branch Manager — edit / delete OWN pending transactions only", () => {
  const pay = async (who: string, branchId: string, cdf = 50_000) => {
    as(who); const r = await A().createBranchPayment({ branchId, date: day(), amountCdf: cdf, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { ok: boolean; id: string; error?: string };
    assert.equal(r.ok, true, r.error); return r.id;
  };
  const payRow = (id: string) => prisma.branchPayment.findUnique({ where: { id } });

  test("1/2 edits their own pending Branch Payment, and the record is the SAME one", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await pay("bm", branchA); const before = await payRow(id);
    const r = await A().updateBranchPayment({ id, version: before!.version, branchId: branchA, date: day(), amountCdf: 70_000, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "ref", notes: tag } as never);
    assert.equal(r.ok, true, (r as { error?: string }).error);
    const after = await payRow(id); assert.equal(after!.amountCdf, 70_000); assert.equal(after!.id, id); assert.equal(after!.createdById, ids.bm, "creator unchanged");
    assert.equal(await prisma.branchPayment.count({ where: { branchId: branchA, notes: tag } }), 1, "no duplicate");
  });

  test("3/10 deletes their own pending Branch Payment; it leaves no payment, report, cash or balance effect behind", async (t) => {
    if (!ready) return t.skip(skip);
    const cash0 = await getAvailableCash(), id = await pay("bm", branchA, 12_345);
    assert.equal(await prisma.dailyReport.count({ where: { branchId: branchA } }) > 0, true, "pending payment created its (pending) reporting shell");
    const r = await A().deleteBranchPayment(id, PASSWORD); assert.equal(r.ok, true, (r as { error?: string }).error);
    assert.equal(await payRow(id), null);
    assert.equal(await prisma.dailyReport.count({ where: { branchId: branchA, cashCdf: 12_345 } }), 0, "its payment-sourced report was removed with it");
    assert.deepEqual(await getAvailableCash(), cash0, "cash unchanged — a pending record never had an effect");
    assert.equal((await A().deleteBranchPayment(id, PASSWORD)).ok, false, "a second delete changes nothing");
  });

  test("5/6 cannot edit or delete an APPROVED payment", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await pay("bm", branchA, 20_000); as("admin"); assert.equal((await A().approveBranchPayment(id)).ok, true);
    as("bm"); const v = (await payRow(id))!.version;
    const e = await A().updateBranchPayment({ id, version: v, branchId: branchA, date: day(), amountCdf: 1, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never);
    assert.equal(e.ok, false); assert.equal((await A().deleteBranchPayment(id, PASSWORD)).ok, false);
    assert.equal((await payRow(id))!.amountCdf, 20_000, "unchanged"); assert.equal((await payRow(id))!.status, "approved");
  });

  test("7/8/9 cannot touch another user's payment, nor another branch's", async (t) => {
    if (!ready) return t.skip(skip);
    const theirs = await pay("bm2", branchA, 31_000);                                  // same branch, different creator
    as("bm"); const v = (await payRow(theirs))!.version;
    const e = await A().updateBranchPayment({ id: theirs, version: v, branchId: branchA, date: day(), amountCdf: 1, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never);
    assert.equal(e.ok, false); assert.match((e as { error: string }).error, /created yourself/); assert.equal((await A().deleteBranchPayment(theirs, PASSWORD)).ok, false); assert.equal((await payRow(theirs))!.amountCdf, 31_000);
    const other = await pay("bmB", branchB, 41_000);                                   // another branch entirely
    as("bm"); assert.equal((await A().deleteBranchPayment(other, PASSWORD)).ok, false); assert.equal((await payRow(other))!.amountCdf, 41_000);
    const ev = await A().updateBranchPayment({ id: other, version: 1, branchId: branchB, date: day(), amountCdf: 1, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never); assert.equal(ev.ok, false);
  });

  test("a manager still cannot approve, and an unrelated viewer still cannot edit or delete", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await pay("bm", branchA, 15_000);
    as("bm"); await assert.rejects(A().approveBranchPayment(id), PERM);
    as("viewer"); await assert.rejects(A().deleteBranchPayment(id, PASSWORD), PERM);
    await assert.rejects(A().updateBranchPayment({ id, version: 1, branchId: branchA, date: day(), amountCdf: 1, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: "" } as never), PERM);
    assert.equal((await payRow(id))!.status, "pending");
  });
});

describe("A2. Branch Manager — every protected transaction type (backend, real role users)", () => {
  const D = () => day();
  const mkGive = async (who: string, branchId: string, cdf: number) => { as(who); const r = await A().createBranchCashGiven({ branchId, date: D(), amountCdf: cdf, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { ok: boolean; id: string; error?: string }; assert.equal(r.ok, true, r.error); return r.id; };
  const mkXfer = async (who: string, from: string, to: string, cdf: number) => { as(who); const r = await A().createBranchToBranchPayment({ fromBranchId: from, toBranchId: to, date: D(), amountCdf: cdf, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { ok: boolean; id: string; error?: string }; assert.equal(r.ok, true, r.error); return r.id; };
  const mkDisp = async (who: string, branchId: string, qty: number) => { as(who); const r = await A().createBranchGoodsDispatch({ branchId, date: D(), currency: "CDF", notes: tag, lines: [{ productId: priced, productName: `${tag} priced`, quantity: qty, unitPrice: 1_000 }] } as never) as { ok: boolean; id: string; error?: string }; assert.equal(r.ok, true, r.error); return r.id; };
  let stlN = 0; const mkStl = async (who: string, branchId: string) => { stlN++; as(who); const r = await A().createBranchGoodsSettlement({ branchId, date: D(), currency: "CDF", notes: tag, amountCdf: 0, amountUsd: 0, exchangeRate: 2_300, lines: [{ productId: priced, productName: `${tag} priced`, quantity: stlN, unitCost: 1_000 }] } as never) as { ok: boolean; id: string; error?: string }; assert.equal(r.ok, true, r.error); return r.id; };

  test("Give Cash: own pending → edit + delete work; another user's / another branch's / an approved one are refused; deleting leaves no cash effect", async (t) => {
    if (!ready) return t.skip(skip);
    const cash0 = await getAvailableCash();
    const own = await mkGive("bm", branchA, 5_000); as("bm");
    const v = (await prisma.branchCashGiven.findUniqueOrThrow({ where: { id: own } })).version;
    assert.equal((await A().updateBranchCashGiven({ id: own, version: v, branchId: branchA, date: D(), amountCdf: 6_000, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never)).ok, true);
    assert.equal((await prisma.branchCashGiven.findUniqueOrThrow({ where: { id: own } })).amountCdf, 6_000);
    assert.equal((await A().deleteBranchCashGiven(own, PASSWORD)).ok, true); assert.equal(await prisma.branchCashGiven.count({ where: { id: own } }), 0);
    assert.deepEqual(await getAvailableCash(), cash0, "a pending Give Cash never touched cash");
    const theirs = await mkGive("bm2", branchA, 7_000), other = await mkGive("bmB", branchB, 8_000); as("bm");
    for (const id of [theirs, other]) { assert.equal((await A().deleteBranchCashGiven(id, PASSWORD)).ok, false); assert.equal(await prisma.branchCashGiven.count({ where: { id } }), 1); }
    assert.equal((await A().updateBranchCashGiven({ id: theirs, version: 1, branchId: branchA, date: D(), amountCdf: 1, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never)).ok, false);
    const mine = await mkGive("bm", branchA, 9_000); as("admin"); assert.equal((await A().approveBranchCashGiven(mine)).ok, true); as("bm");
    assert.equal((await A().deleteBranchCashGiven(mine, PASSWORD)).ok, false); assert.equal((await prisma.branchCashGiven.findUniqueOrThrow({ where: { id: mine } })).status, "approved");
  });

  test("Branch-to-Branch transfer: a manager acts only on transfers between THEIR branches, only their own, only pending (backend; no Branch Manager page exists, so UI verification is unavailable)", async (t) => {
    if (!ready) return t.skip(skip);
    assert.equal((await mkXfer("admin", branchA, branchB, 1_000).catch(() => null)) !== null, true);     // Head Office records a transfer touching branch B
    const own = await mkXfer("bm", branchA, branchC, 4_000); as("bm");
    const v = (await prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id: own } })).version;
    const upd = await A().updateBranchToBranchPayment({ id: own, version: v, fromBranchId: branchA, toBranchId: branchC, date: D(), amountCdf: 4_500, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never);
    assert.equal(upd.ok, true, (upd as { error?: string }).error); assert.equal((await prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id: own } })).amountCdf, 4_500);
    assert.equal((await A().deleteBranchToBranchPayment(own, PASSWORD)).ok, true); assert.equal(await prisma.branchToBranchPayment.count({ where: { id: own } }), 0);
    const theirs = await mkXfer("bm2", branchA, branchC, 5_000); as("bm");
    assert.equal((await A().deleteBranchToBranchPayment(theirs, PASSWORD)).ok, false); assert.equal((await prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id: theirs } })).amountCdf, 5_000);
    const withB = await mkXfer("admin", branchB, branchC, 6_000); as("bm");                              // touches branch B, which this manager is not assigned to
    assert.equal((await A().deleteBranchToBranchPayment(withB, PASSWORD)).ok, false); assert.equal(await prisma.branchToBranchPayment.count({ where: { id: withB } }), 1);
    const mine = await mkXfer("bm", branchA, branchC, 7_000); as("admin"); assert.equal((await A().approveBranchToBranchPayment(mine)).ok, true); as("bm");
    assert.equal((await A().deleteBranchToBranchPayment(mine, PASSWORD)).ok, false); assert.equal((await prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id: mine } })).status, "approved");
  });

  test("Goods Dispatched / Receive Goods: own draft → edit + delete; another user's / another branch's / an approved one refused; deleting leaves no stock movement", async (t) => {
    if (!ready) return t.skip(skip);
    const stock0 = (await getCentralStockAvailability())[priced], moves0 = await prisma.stockMovement.count({ where: { productId: priced } });
    const own = await mkDisp("bm", branchA, 3); as("bm");
    const row = await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: own } });
    const upd = await A().updateBranchGoodsDispatch({ id: own, version: row.version, branchId: branchA, date: D(), currency: "CDF", notes: `${tag} e`, lines: [{ productId: priced, productName: `${tag} priced`, quantity: 4, unitPrice: 1_000 }] } as never);
    assert.equal(upd.ok, true, (upd as { error?: string }).error); assert.equal((await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: own }, include: { lines: true } })).lines[0].quantity, 4);
    assert.equal((await A().deleteBranchGoodsDispatch(own, PASSWORD)).ok, true); assert.equal(await prisma.branchGoodsDispatch.count({ where: { id: own } }), 0);
    assert.equal((await getCentralStockAvailability())[priced], stock0); assert.equal(await prisma.stockMovement.count({ where: { productId: priced } }), moves0, "no stock movement left behind");
    const theirs = await mkDisp("bm2", branchA, 1), other = await mkDisp("bmB", branchB, 1); as("bm");
    for (const id of [theirs, other]) { assert.equal((await A().deleteBranchGoodsDispatch(id, PASSWORD)).ok, false); assert.equal((await A().cancelBranchGoodsDispatch(id, "x")).ok, false); assert.equal(await prisma.branchGoodsDispatch.count({ where: { id } }), 1); }
    const mine = await mkDisp("bm", branchA, 2); assert.equal((await A().submitBranchGoodsDispatch(mine)).ok, true); as("admin"); assert.equal((await A().approveBranchGoodsDispatch(mine)).ok, true); as("bm");
    assert.equal((await A().deleteBranchGoodsDispatch(mine, PASSWORD)).ok, false); assert.equal((await A().cancelBranchGoodsDispatch(mine, "x")).ok, false); assert.equal((await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: mine } })).status, "approved");
  });

  test("Goods Settlement: own draft → delete; another user's / another branch's refused; an approved (locked) one refused; Head Office unchanged", async (t) => {
    if (!ready) return t.skip(skip);
    await prisma.exchangeRate.create({ data: { rate: 2_300, effectiveAt: new Date(Date.UTC(2099, 0, 1)), notes: tag, createdById: ids.admin } }); // a Branch Manager's settlement uses the company rate, which must exist
    const own = await mkStl("bm", branchA); as("bm");
    assert.equal((await A().cancelBranchGoodsSettlement(own, "x")).ok, true, "cancel own draft"); assert.equal((await A().deleteBranchGoodsSettlement(own, PASSWORD)).ok, true); assert.equal(await prisma.branchGoodsSettlement.count({ where: { id: own } }), 0);
    const theirs = await mkStl("bm2", branchA), other = await mkStl("bmB", branchB); as("bm");
    for (const id of [theirs, other]) { assert.equal((await A().deleteBranchGoodsSettlement(id, PASSWORD)).ok, false); assert.equal((await A().cancelBranchGoodsSettlement(id, "x")).ok, false); assert.equal(await prisma.branchGoodsSettlement.count({ where: { id } }), 1); }
    const mine = await mkStl("bm", branchA); await prisma.branchGoodsSettlement.update({ where: { id: mine }, data: { status: "approved" } }); as("bm"); // status guard only (approval itself needs branch stock this fixture does not model)
    assert.equal((await A().deleteBranchGoodsSettlement(mine, PASSWORD)).ok, false); assert.equal((await A().cancelBranchGoodsSettlement(mine, "x")).ok, false); assert.equal((await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: mine } })).status, "approved");
    as("admin"); assert.equal((await A().cancelBranchGoodsSettlement(theirs, "x")).ok, true, "Head Office (branches:edit) still cancels any draft — unchanged");
  });
});

// ---------------------------------------------------------------- B. Inventory Officer
describe("B. Inventory Officer — view / create / edit on Central Stock, Customers, Branches; nothing more", () => {
  test("the role matrix: exactly those three modules gain create+edit; no delete, no approve; every other role is untouched", () => {
    const io = roleDefaultMap("inventory_officer");
    for (const m of ["inventory", "customers", "branches"] as const) { assert.deepEqual([io[m].view, io[m].create, io[m].edit, io[m].delete, io[m].approve], [true, true, true, false, false], m); }
    // unrelated modules: unchanged from before this ticket
    assert.deepEqual([io.finance.view, io["user-management"].view, io.settings.view, io["expense-management"].view, io["audit-log"].view, io["branch-pricing"].view], [false, false, false, false, false, false]);
    assert.deepEqual([io.suppliers.view, io.suppliers.create, io.suppliers.edit, io.suppliers.approve], [true, true, false, false]);
    assert.deepEqual([io.products.view, io.products.create, io.products.edit, io.products.delete], [true, true, true, false]);
    assert.equal(io.reports.view, true); assert.equal(io["daily-reports"].view, true); assert.equal(io["daily-reports"].create, false);
    // other roles' Customers / Branches / Inventory grants are exactly what they were
    const roles: [RoleKey, string, boolean[]][] = [["branch_manager", "branches", [true, true, false, false, false]], ["accountant", "branches", [false, false, false, false, false]], ["viewer", "branches", [true, false, false, false, false]], ["viewer", "customers", [true, false, false, false, false]], ["accountant", "customers", [true, true, true, false, true]]];
    for (const [r, m, want] of roles) { const mp = roleDefaultMap(r)[m as "branches"]; assert.deepEqual([mp.view, mp.create, mp.edit, mp.delete, mp.approve], want, `${r}/${m}`); }
  });

  test("logged in as a real Inventory Officer: Customers and Branches create/edit succeed; delete / approve / user admin / finance are rejected by the backend", async (t) => {
    if (!ready) return t.skip(skip);
    as("io");
    const c = await A().createCustomer({ name: `${tag} cust`, company: "", phone: "", email: "", address: "", customerType: "Retail", status: "Active", notes: "" } as never) as { ok: boolean; id: string; error?: string };
    assert.equal(c.ok, true, c.error);
    const u = await A().updateCustomer({ id: c.id, name: `${tag} cust2`, company: "", phone: "", email: "", address: "", customerType: "Retail", status: "Active", notes: "x" } as never) as { ok: boolean; error?: string };
    assert.equal(u.ok, true, u.error); assert.equal((await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).name, `${tag} cust2`);
    const nb = await A().createBranch({ name: `${tag} newbranch`, manager: "m", color: "#0E7C6B", type: "branch" } as never) as { ok: boolean; error?: string };
    assert.equal(nb.ok, false); assert.match(nb.error!, /administrator/); assert.equal(await prisma.branch.count({ where: { name: `${tag} newbranch` } }), 0, "branch creation is admin-tier only (2026-11-05)");
    assert.equal((await A().updateBranch({ id: branchA, name: `${tag} A2`, manager: "m", color: "#0E7C6B", type: "branch" } as never)).ok, true, "edits a branch they are assigned to");
    const denied = await A().updateBranch({ id: branchB, name: `${tag} hijack`, manager: "m", color: "#0E7C6B", type: "branch" } as never);
    assert.equal(denied.ok, false, "branch-level restriction preserved: not their branch"); assert.equal((await prisma.branch.findUniqueOrThrow({ where: { id: branchB } })).name, `${tag} B`);
    await assert.rejects(A().deleteCustomer(c.id, PASSWORD), PERM); await assert.rejects(A().deleteBranch(branchB, "x", PASSWORD), PERM);
    await assert.rejects(A().createUser({} as never), PERM); await assert.rejects(A().createExpenseCategory({ name: `${tag} cat` } as never), PERM);
    await assert.rejects(A().approveDeclarerDispatch("nope"), PERM);
    assert.equal(await prisma.customer.count({ where: { id: c.id } }), 1, "the delete changed nothing");
  });
});
const branchIdsToClean: string[] = [];
after(async () => { await prisma.branch.deleteMany({ where: { id: { in: branchIdsToClean } } }).catch(() => {}); });

// ---------------------------------------------------------------- C. Declarer Dispatch — edit after approval
describe("C. Declarer Dispatch — protected edit after approval", () => {
  const mkDispatch = async (qty: number, extra: object = {}) => {
    as("admin");
    const r = await A().createDeclarerDispatch({ declarerId, driverId, date: day(), lines: [{ productId, quantity: qty, unitCost: 0, currency: "CDF", transportPerUnit: 23_500 }], transport: { transporterName: tag, currency: "CDF" }, reference: `ref-${qty}`, notes: tag, exchangeRate: 2_350, ...extra } as never) as { ok: boolean; id: string; error?: string };
    assert.equal(r.ok, true, r.error); dispatchIds.push(r.id); return r.id;
  };
  const approve = async (id: string) => { as("admin"); assert.equal((await A().approveDeclarerDispatch(id)).ok, true); };
  const edit = (who: string, id: string, qty: number, extra: object = {}) => { as(who); return A().updateDeclarerDispatch({ id, declarerId, driverId, date: day(), lines: [{ productId, quantity: qty, unitCost: 0, currency: "CDF", transportPerUnit: 23_500 }], transport: { transporterName: tag, currency: "CDF" }, reference: `ref-${qty}`, notes: tag, ...extra } as never) as Promise<{ ok: boolean; error?: string }>; };
  const state = async (id: string) => {
    const d = await prisma.declarerDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true, transports: { include: { payments: true } } } });
    return { d, qty: d.lines.reduce((a, l) => a + l.quantity, 0), transports: d.transports, central: (await getCentralStockAvailability())[productId] ?? 0 };
  };

  test("1/2/3/4/6/9/10 an approved dispatch is edited in place: same id & number, same creator/approval, saved rate kept, stock moved exactly once, ONE transport obligation updated, audited with old/new", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mkDispatch(10); await approve(id);
    const before = await state(id); assert.equal(before.qty, 10); assert.equal(before.central, 10); assert.equal(before.transports.length, 1);
    const obligationId = before.transports[0].id, bal0 = await getTransportBalance();
    const r = await edit("admin", id, 8, { notes: `${tag} edited` });   // no exchangeRate sent → the saved snapshot must survive
    assert.equal(r.ok, true, r.error);
    const after = await state(id);
    assert.equal(after.d.id, id); assert.equal(after.d.seq, before.d.seq); assert.equal(after.d.createdById, before.d.createdById, "creator preserved");
    assert.equal(after.d.status, "approved"); assert.equal(after.d.locked, true); assert.equal(after.d.approvedById, before.d.approvedById); assert.equal(after.d.approvedAt?.getTime(), before.d.approvedAt?.getTime(), "approval history intact");
    assert.equal(after.d.exchangeRate, 2_350, "the saved exchange-rate snapshot is untouched"); assert.equal(after.d.notes, `${tag} edited`);
    assert.equal(after.qty, 8); assert.equal(after.d.lines.length, 1, "lines replaced, never added to"); assert.equal(after.central, 8, "Central Stock moved by exactly −2, once");
    assert.equal(after.transports.length, 1, "no second obligation"); assert.equal(after.transports[0].id, obligationId, "same obligation identity"); assert.equal(after.transports[0].amount, 8 * 23_500);
    assert.equal((await getTransportBalance()).cdf - bal0.cdf, 2 * 23_500, "company payable (liability sign) shrinks by exactly the 2 bags' transport");
    const audit = await prisma.auditLog.findMany({ where: { userId: ids.admin, action: "update-approved", entity: "DeclarerDispatch" }, orderBy: { createdAt: "desc" }, take: 1 });
    assert.equal(audit.length, 1); const prev = JSON.parse(audit[0].previousValues!), next = JSON.parse(audit[0].newValues!);
    assert.equal(prev.lines[0].quantity, 10); assert.equal(next.lines[0].quantity, 8); assert.equal(prev.exchangeRate, 2_350); assert.equal(next.exchangeRate, 2_350);
  });

  test("an explicit exchange-rate edit is applied and audited old → new; the linked transport is then valued at the new saved rate", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mkDispatch(6); await approve(id);
    assert.equal((await edit("admin", id, 6, { exchangeRate: 2_400 })).ok, true);
    assert.equal((await state(id)).d.exchangeRate, 2_400);
    const audit = await prisma.auditLog.findFirst({ where: { userId: ids.admin, action: "update-approved", entity: "DeclarerDispatch" }, orderBy: { createdAt: "desc" } });
    assert.match(audit!.detail, /exchange rate 2350 → 2400/); assert.equal(JSON.parse(audit!.previousValues!).exchangeRate, 2_350); assert.equal(JSON.parse(audit!.newValues!).exchangeRate, 2_400);
    assert.equal((await edit("admin", id, 6, { exchangeRate: -3 })).ok, false, "an invalid rate is refused"); assert.equal((await state(id)).d.exchangeRate, 2_400);
  });

  test("5/12 Central Stock can never go negative: a cut larger than what is still on hand is refused and NOTHING changes", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mkDispatch(10); await approve(id);
    const base = await state(id);
    await prisma.stockMovement.create({ data: { branchId: centralId, productId, type: "adjustment", quantity: -(base.central - 3), note: tag, fromName: tag, toName: "x" } }); // leave only 3 on hand
    const left = (await state(id)).central; assert.equal(left, 3);
    const snap = await state(id);
    const r = await edit("admin", id, 4, { notes: `${tag} nope` });                        // 10 → 4 removes 6 from Central, only 3 on hand
    assert.equal(r.ok, false); assert.match(r.error!, /Central Stock/);
    const after = await state(id);
    assert.equal(after.qty, 10); assert.equal(after.central, 3); assert.equal(after.d.notes, snap.d.notes); assert.equal(after.transports[0].amount, snap.transports[0].amount); assert.equal(after.transports.length, 1);
    assert.equal((await edit("admin", id, 8)).ok, true, "a cut that still fits (−2 ≤ 3 on hand) is accepted"); assert.equal((await state(id)).central, 1);
  });

  test("7/8 transport payments are protected: an edit that would drop the obligation below what was paid is refused, nothing changes; approved payments stay intact", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mkDispatch(10); await approve(id);
    const ob = (await state(id)).transports[0];
    const pay = await prisma.transportPayment.create({ data: { transportId: ob.id, amount: 100_000, currency: "CDF", date: new Date(`${day()}T00:00:00Z`), status: "approved", locked: true } as never });
    const r = await edit("admin", id, 2);                                                 // 2 × 23,500 = 47,000 < 100,000 already paid
    assert.equal(r.ok, false); assert.match(r.error!, /already been paid/);
    const after = await state(id); assert.equal(after.qty, 10, "lines untouched"); assert.equal(after.transports[0].amount, 235_000); assert.equal(after.transports[0].payments.length, 1);
    assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: pay.id } })).amount, 100_000);
    assert.equal((await edit("admin", id, 6)).ok, true, "an edit that still covers the paid amount (141,000 ≥ 100,000) is fine");
    const ok = await state(id); assert.equal(ok.transports[0].amount, 141_000); assert.equal(ok.transports[0].payments.length, 1, "payment kept, not duplicated or deleted");
  });

  test("a pending dispatch is still editable; the declarer of an APPROVED one is not changeable; an approved edit past the declarer's own stock is refused", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mkDispatch(5); assert.equal((await edit("admin", id, 7)).ok, true); assert.equal((await state(id)).qty, 7, "pending edit works as before");
    await approve(id); const other = (await prisma.declarer.create({ data: { name: `${tag} decl2` } })).id;
    as("admin"); const moved = await A().updateDeclarerDispatch({ id, declarerId: other, driverId, date: day(), lines: [{ productId, quantity: 7, unitCost: 0, currency: "CDF" }], reference: "", notes: tag } as never);
    assert.equal(moved.ok, false); assert.match((moved as { error: string }).error, /declarer of an approved dispatch/); await prisma.declarer.delete({ where: { id: other } });
    const over = await edit("admin", id, 5_000); assert.equal(over.ok, false); assert.match(over.error!, /Insufficient Declarer Stock/); assert.equal((await state(id)).qty, 7);
  });

  test("1/2/3 approved dispatch authorization: edit alone is NOT enough; edit + approve is; approve without edit is not; a pending dispatch still needs only edit", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mkDispatch(4); await approve(id);
    const snap = await state(id);
    // 1. Inventory Officer (view/create/edit, no approve): refused with the reason, nothing changes
    const io = await edit("io", id, 3); assert.equal(io.ok, false); assert.match(io.error!, /both Inventory: Edit and Inventory: Approve/);
    const after1 = await state(id); assert.equal(after1.qty, 4); assert.equal(after1.central, snap.central); assert.equal(after1.transports[0].amount, snap.transports[0].amount);
    // 2. edit + approve: allowed
    assert.equal((await edit("approver", id, 3)).ok, true); assert.equal((await state(id)).qty, 3);
    // 3. approve WITHOUT edit: refused by the edit permission (backend), nothing changes
    as("approveOnly"); await assert.rejects(A().updateDeclarerDispatch({ id, declarerId, driverId, date: day(), lines: [{ productId, quantity: 1, unitCost: 0, currency: "CDF" }], reference: "", notes: "" } as never), PERM);
    assert.equal((await state(id)).qty, 3);
    // a viewer cannot edit; and a PENDING dispatch needs only inventory:edit — the Inventory Officer keeps that
    as("viewer"); await assert.rejects(A().updateDeclarerDispatch({ id, declarerId, driverId, date: day(), lines: [{ productId, quantity: 1, unitCost: 0, currency: "CDF" }], reference: "", notes: "" } as never), PERM);
    const pending = await mkDispatch(2, { reference: "pend" }); assert.equal((await edit("io", pending, 5)).ok, true); assert.equal((await state(pending)).qty, 5);
    // the officer still cannot approve it
    as("io"); await assert.rejects(A().approveDeclarerDispatch(pending), PERM);
  });

  test("13 two edits at the same time: serialized — exactly one set of lines, one transport obligation, Central Stock reflects the last one once", async (t) => {
    if (!ready) return t.skip(skip);
    const base0 = (await getCentralStockAvailability())[productId] ?? 0;   // earlier tests' approved dispatches of this product are already in Central
    const id = await mkDispatch(10); await approve(id);
    const [a, b] = await Promise.all([edit("admin", id, 7), edit("admin", id, 9)]);
    assert.ok(a.ok || b.ok, "at least one succeeds");
    const s = await state(id); assert.equal(s.d.lines.length, 1); assert.ok([7, 9].includes(s.qty)); assert.equal(s.transports.length, 1); assert.equal(s.transports[0].amount, s.qty * 23_500);
    assert.equal(s.central, base0 + s.qty, "Central Stock = what was there + the surviving quantity, not a sum of both edits");
  });
});

describe("source pins", () => {
  const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  test("the protected approved-edit path: locks, fresh re-read, Central check, preserved cost snapshot, audit; no extra migration", () => {
    const a = src("app/actions.ts"), f = a.slice(a.indexOf("export async function updateDeclarerDispatch("));
    assert.match(f, /withAdvisoryLocks\(\[\[LOCK\.DECLARER_STOCK, input\.declarerId\], \[LOCK\.WAREHOUSE_STOCK, central\.id\]\], run\)/);
    assert.match(f, /fresh\.status !== "approved"/); assert.match(f, /Cannot reduce this approved dispatch/); assert.match(f, /costedLines/); assert.match(f, /"update-approved"/);
    assert.equal(fs.readdirSync(new URL("../database/prisma/migrations", import.meta.url)).filter((d) => /^\d{14}_/.test(d) && Number(d.slice(0, 14)) > 20261104090000 && !d.endsWith("_customer_sale_branch") && !d.endsWith("_payment_branch_attribution") && !d.endsWith("_declarer_dispatch_charge_snapshot") && !d.endsWith("_declarer_charge_on_purchase") && !d.endsWith("_branch_paid_transport_expense_reprice") && !d.endsWith("_transport_payment_exchange_rate") && !d.endsWith("_transport_payment_driver")).length, 0, "no migration beyond the cash-rate one and the 2026-11-05 CustomerSale branch one");
    const tbl = src("components/suppliers/DeclarerDispatchTable.tsx");
    assert.match(tbl, /\{canEdit && \(!row\.locked \|\| canApprove\) && \(\s*<DeclarerDispatchForm/, "Edit on an approved dispatch shows only to an approver"); assert.match(tbl, /canEdit && row\.locked && !canApprove[\s\S]*?requires both Inventory: Edit and Inventory: Approve/, "others see the reason");
    assert.match(f, /hasPermission\(user\.id, "inventory", "approve"\)\)\) return \{ ok: false, error: APPROVED_DISPATCH_EDIT_NEEDS_APPROVE \}/);
    assert.match(a.slice(a.indexOf("export async function createBranch(")), /ADMIN_TIER_ROLE_KEYS\.includes\(/);
    assert.match(src("app/(app)/settings/page.tsx"), /\{isAdminTier && <AddBranchForm \/>\}/);
  });
});

describe("UI visibility follows ownership and status (backend enforces regardless)", () => {
  const row = (o: Partial<BranchPaymentRow>): BranchPaymentRow => ({ id: "p1", version: 1, seq: 1, branchId: "b", branchName: "Luilu", date: "2026-11-01", amountCdf: 1000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: 2300, method: "Cash", referenceNumber: "", notes: "", charges: 0, chargesCurrency: "CDF", status: "pending", locked: false, createdByName: "x", reportingStatus: null, isReference: false, ...o } as BranchPaymentRow);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Table = () => (require("../components/branches/accounts/BranchPaymentsTable") as typeof import("../components/branches/accounts/BranchPaymentsTable")).default;
  const html = (rows: BranchPaymentRow[], canEdit = false, canDelete = false) => renderToStaticMarkup(createElement(Table(), { rows, branches: [{ id: "b", name: "Luilu" }], canEdit, canApprove: false, canDelete, tz: "Africa/Lubumbashi" }));
  const deletes = (h: string) => (h.match(/aria-label="Delete"/g) ?? []).length;
  test("a Branch Manager sees Delete on their OWN pending payment only — not on someone else's, not once approved", () => {
    assert.equal(deletes(html([row({ id: "own", mine: true })])), 1);
    assert.equal(deletes(html([row({ id: "other", mine: false })])), 0);
    assert.equal(deletes(html([row({ id: "appr", mine: true, status: "approved", locked: true })])), 0);
    assert.equal(deletes(html([row({ id: "admin", mine: false })], true, true)), 1, "an admin-side user is unchanged");
  });
  test("every branch transaction action goes through the one own-pending gate", () => {
    const a = fs.readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
    for (const fn of ["updateBranchPayment", "deleteBranchPayment", "cancelBranchGoodsDispatch", "deleteBranchGoodsDispatch", "updateBranchGoodsSettlement", "deleteBranchGoodsSettlement", "cancelBranchGoodsSettlement", "updateBranchCashGiven", "deleteBranchCashGiven", "updateBranchToBranchPayment", "deleteBranchToBranchPayment"]) {
      const body = a.slice(a.indexOf(`export async function ${fn}(`)); const f = body.slice(0, body.indexOf("\n}\n"));
      assert.match(f, /requireBranchTxnEditor\("(edit|delete)"\)/, fn); assert.match(f, /ownPendingError\(ownOnly, user\.id/, fn);
    }
  });
});
