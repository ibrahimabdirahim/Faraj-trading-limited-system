// 2026-11-05 — sensitive actions separated from ordinary editing. Unapproving a branch transaction / customer payment / Declarer Dispatch, changing a branch's opening goods balance and voiding a
// Declarer Dispatch no longer ride on *:edit: they need *:approve (or inventory:delete). Real server actions as REAL role users (inventory_officer, viewer + explicit grants, super_admin) on the
// local test DB; authorization is asserted at the backend. Also: customer-payment branch scoping for a branch-restricted Inventory Officer. [test] fixtures removed after.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { roleDefaultMap } from "../lib/permissionTypes";
import { getCentralStockAvailability, getCentralBranch } from "../lib/distribution";
import { getAvailableCash } from "../lib/metrics";
import { fmtDateInput } from "../lib/format";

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
const PERM = /permission/i;

let ready = false, skip = "database not reachable", centralId = "";
const tag = `[test] sap ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
const tokens: Record<string, string> = {}, ids: Record<string, string> = {};
let branchA = "", branchB = "", branchC = "", declarerId = "", driverId = "", supplierId = "", productId = "", priced = "", customerId = "";
const dispatchIds: string[] = [];
const as = (who: string) => { token = tokens[who]; };
const day = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0); return fmtDateInput(d); };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const central = await getCentralBranch(); if (!central) { skip = "no Central branch"; return; } centralId = central.id;
  branchA = (await prisma.branch.create({ data: { name: `${tag} A`, type: "branch" } as never })).id;
  branchB = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  branchC = (await prisma.branch.create({ data: { name: `${tag} C`, type: "branch" } as never })).id;
  const hash = await bcrypt.hash(PASSWORD, 4);
  const mk = async (key: string, roleKey: string, grants: [string, string][], opts: { all: boolean; branches?: string[] }) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: opts.all } });
    for (const b of opts.branches ?? []) await prisma.userBranch.create({ data: { userId: u.id, branchId: b } });
    for (const [module, action] of grants) await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: true } });
    tokens[key] = `${tag}-${key}`; ids[key] = u.id; await prisma.session.create({ data: { token: tokens[key], userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("admin", "super_admin", [], { all: true });
  await mk("brEdit", "viewer", [["branches", "create"], ["branches", "edit"]], { all: true });        // branches view/create/edit — NO approve
  await mk("brApprove", "viewer", [["branches", "approve"]], { all: true });                          // branches view/approve
  await mk("cuEdit", "viewer", [["customers", "create"], ["customers", "edit"]], { all: true });     // customers view/create/edit — NO approve
  await mk("cuApprove", "viewer", [["customers", "approve"]], { all: true });
  await mk("invEdit", "inventory_officer", [], { all: true });                                        // the real Inventory Officer defaults
  await mk("invApprove", "inventory_officer", [["inventory", "approve"]], { all: true });
  await mk("invDelete", "inventory_officer", [["inventory", "delete"]], { all: true });
  await mk("io", "inventory_officer", [], { all: false, branches: [branchA] });                       // branch-restricted Inventory Officer
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bags", baseCost: 10, currency: "CDF", openingQuantity: 0 } as never })).id;
  priced = (await prisma.product.create({ data: { name: `${tag} priced`, baseCost: 1_000, currency: "CDF", unit: "bags", status: "Active" } })).id;
  await prisma.stockReceipt.create({ data: { branchId: centralId, productId: priced, quantity: 50, date: new Date("2026-09-01T00:00:00Z") } });
  const p = await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: new Date("2026-09-01T00:00:00Z"), totalAmount: 100_000, currency: "CDF" } });
  await prisma.supplierPurchaseLine.create({ data: { purchaseId: p.id, productId, productName: `${tag} prod`, quantity: 1000, unitCost: 100, lineTotal: 100_000 } as never });
  customerId = (await prisma.customer.create({ data: { name: `${tag} cust` } })).id;
  await prisma.exchangeRate.create({ data: { rate: 2_300, effectiveAt: new Date(Date.UTC(2099, 0, 1)), notes: tag, createdById: ids.admin } });
  ready = true;
});
after(async () => {
  M._load = origLoad;
  const users = Object.values(ids), bs = [branchA, branchB, branchC].filter(Boolean);
  await prisma.customerPayment.deleteMany({ where: { customerId } }).catch(() => {}); await prisma.customer.deleteMany({ where: { id: customerId } }).catch(() => {});
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId: { in: dispatchIds } } } }).catch(() => {}); await prisma.transport.deleteMany({ where: { dispatchId: { in: dispatchIds } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
  await prisma.stockMovement.deleteMany({ where: { productId: priced } }).catch(() => {});
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: bs } } }).catch(() => {}); await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: { in: bs } } }).catch(() => {});
  await prisma.branchCashGiven.deleteMany({ where: { branchId: { in: bs } } }).catch(() => {}); await prisma.branchToBranchPayment.deleteMany({ where: { OR: [{ fromBranchId: { in: bs } }, { toBranchId: { in: bs } }] } }).catch(() => {});
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: bs } } }).catch(() => {}); await prisma.dailyReport.deleteMany({ where: { branchId: { in: bs } } }).catch(() => {});
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: bs } } }).catch(() => {});
  await prisma.stockReceipt.deleteMany({ where: { productId: priced } }).catch(() => {}); await prisma.supplierPurchase.deleteMany({ where: { supplierId } }).catch(() => {});
  await prisma.exchangeRate.deleteMany({ where: { notes: tag } }).catch(() => {});
  await prisma.auditLog.deleteMany({ where: { userId: { in: users } } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
  await prisma.userBranch.deleteMany({ where: { userId: { in: users } } }).catch(() => {}); await prisma.userPermission.deleteMany({ where: { userId: { in: users } } }).catch(() => {}); await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});
  for (const [m, id] of [["declarer", declarerId], ["driver", driverId], ["supplier", supplierId], ["product", productId], ["product", priced]] as const) if (id) await (prisma as never as Record<string, { delete: (a: unknown) => Promise<unknown> }>)[m].delete({ where: { id } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: { in: bs } } }).catch(() => {});
  await prisma.$disconnect();
});

// ------------------------------------------------------------------------------------------------ branch transactions
describe("Branch transactions — unapproval needs branches:approve, not branches:edit", () => {
  test("1-5/7 edit-without-approve cannot unapprove a payment, dispatch, settlement, Give Cash or transfer (records stay approved); branches:approve can; ordinary editing still works", async (t) => {
    if (!ready) return t.skip(skip);
    as("admin");
    const pay = (await A().createBranchPayment({ branchId: branchA, date: day(), amountCdf: 30_000, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { id: string }).id;
    const give = (await A().createBranchCashGiven({ branchId: branchA, date: day(), amountCdf: 8_000, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { id: string }).id;
    const xfer = (await A().createBranchToBranchPayment({ fromBranchId: branchA, toBranchId: branchB, date: day(), amountCdf: 5_000, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { id: string }).id;
    const disp = (await A().createBranchGoodsDispatch({ branchId: branchA, date: day(), currency: "CDF", notes: tag, lines: [{ productId: priced, productName: `${tag} priced`, quantity: 3, unitPrice: 1_000 }] } as never) as { id: string }).id;
    assert.equal((await A().submitBranchGoodsDispatch(disp)).ok, true);
    const stl = (await A().createBranchGoodsSettlement({ branchId: branchA, date: day(), currency: "CDF", notes: tag, amountCdf: 0, amountUsd: 0, exchangeRate: 2_300, lines: [{ productId: priced, productName: `${tag} priced`, quantity: 1, unitCost: 1_000 }] } as never) as { id: string }).id;
    for (const f of [() => A().approveBranchPayment(pay), () => A().approveBranchCashGiven(give), () => A().approveBranchToBranchPayment(xfer), () => A().approveBranchGoodsDispatch(disp)]) assert.equal((await f()).ok, true);
    await prisma.branchGoodsSettlement.update({ where: { id: stl }, data: { status: "approved" } });          // status guard fixture: approving a settlement needs branch stock this test does not model
    const status = async () => [(await prisma.branchPayment.findUniqueOrThrow({ where: { id: pay } })).status, (await prisma.branchCashGiven.findUniqueOrThrow({ where: { id: give } })).status, (await prisma.branchToBranchPayment.findUniqueOrThrow({ where: { id: xfer } })).status, (await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: disp } })).status, (await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: stl } })).status];
    const cash0 = await getAvailableCash(), stock0 = (await getCentralStockAvailability())[priced];
    as("brEdit");
    for (const f of [() => A().unapproveBranchPayment(pay), () => A().unapproveBranchCashGiven(give), () => A().unapproveBranchToBranchPayment(xfer), () => A().unapproveBranchGoodsDispatch(disp), () => A().unapproveBranchGoodsSettlement(stl)]) await assert.rejects(f(), PERM);
    assert.deepEqual(await status(), ["approved", "approved", "approved", "approved", "approved"], "nothing unapproved");
    assert.deepEqual(await getAvailableCash(), cash0); assert.equal((await getCentralStockAvailability())[priced], stock0, "no balance or stock moved");
    // ordinary editing is unaffected: branches:edit still edits a pending record
    const pend = (await A().createBranchPayment({ branchId: branchA, date: day(), amountCdf: 1_111, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { id: string; ok: boolean }); assert.equal(pend.ok, true);
    const v = (await prisma.branchPayment.findUniqueOrThrow({ where: { id: pend.id } })).version;
    assert.equal((await A().updateBranchPayment({ id: pend.id, version: v, branchId: branchA, date: day(), amountCdf: 2_222, amountUsd: 0, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never)).ok, true);
    assert.equal((await A().updateBranch({ id: branchA, name: `${tag} A`, manager: "mgr", color: "#0E7C6B", type: "branch" } as never)).ok, true, "ordinary branch editing still works with branches:edit");
    // branches:approve may reverse them
    as("brApprove");
    for (const f of [() => A().unapproveBranchPayment(pay), () => A().unapproveBranchCashGiven(give), () => A().unapproveBranchToBranchPayment(xfer), () => A().unapproveBranchGoodsDispatch(disp)]) { const r = await f(); assert.equal(r.ok, true, (r as { error?: string }).error); }
    assert.equal((await A().unapproveBranchGoodsSettlement(stl)).ok, true);
    const after = await status(); assert.ok(after.every((x) => x !== "approved"), `the approver's unapproval works: ${after.join(",")}`); assert.deepEqual(after.slice(0, 3), ["pending", "pending", "pending"]);
  });
});

// ------------------------------------------------------------------------------------------------ opening goods balance
describe("Branch opening goods balance — branches:approve only; audited", () => {
  test("branches:edit alone is refused (nothing written); branches:approve writes and audits; history untouched", async (t) => {
    if (!ready) return t.skip(skip);
    const input = { branchId: branchC, amountCdf: 120_000, amountUsd: 40, effectiveDate: "2026-09-01", notes: tag };
    as("brEdit"); await assert.rejects(A().setBranchGoodsOpeningBalance(input), PERM);
    assert.equal(await prisma.branchGoodsOpeningBalance.count({ where: { branchId: branchC } }), 0, "refused: no opening row created");
    as("brApprove"); const r = await A().setBranchGoodsOpeningBalance(input); assert.equal(r.ok, true, (r as { error?: string }).error);
    const row = await prisma.branchGoodsOpeningBalance.findFirstOrThrow({ where: { branchId: branchC } }); assert.equal(row.amountCdf, 120_000);
    const audit = await prisma.auditLog.findMany({ where: { userId: ids.brApprove, entity: { contains: "BranchGoodsOpeningBalance" } }, orderBy: { createdAt: "desc" }, take: 1 });
    assert.equal(audit.length, 1, "the change is audited"); assert.match(audit[0].newValues ?? "", /120000/);
    as("brEdit"); await assert.rejects(A().setBranchGoodsOpeningBalance({ ...input, amountCdf: 999_999 }), PERM);
    assert.equal((await prisma.branchGoodsOpeningBalance.findFirstOrThrow({ where: { branchId: branchC } })).amountCdf, 120_000, "an edit-only user cannot overwrite it");
  });
});

// ------------------------------------------------------------------------------------------------ customer payments
describe("Customer payments — unapproval needs customers:approve", () => {
  test("customers:edit alone cannot unapprove; customers:approve can; ordinary customer editing works; amounts and balances stay intact", async (t) => {
    if (!ready) return t.skip(skip);
    as("admin"); const c = await A().createCustomerPayment({ customerId, date: day(), amountUsd: 0, amountCdf: 50_000, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never) as { ok: boolean; id: string; error?: string };
    assert.equal(c.ok, true, c.error); assert.equal((await A().approveCustomerPayment(c.id)).ok, true);
    const snap = async () => { const p = await prisma.customerPayment.findUniqueOrThrow({ where: { id: c.id } }); return [p.status, p.amountCdf, p.amountUsd, p.exchangeRate, p.customerId]; };
    const before = await snap(); const cash0 = await getAvailableCash();
    as("cuEdit"); await assert.rejects(A().unapproveCustomerPayment(c.id), PERM);
    assert.deepEqual(await snap(), before, "refused: still approved, nothing moved"); assert.deepEqual(await getAvailableCash(), cash0);
    assert.equal((await A().updateCustomer({ id: customerId, name: `${tag} cust`, company: "co", phone: "", email: "", address: "", customerType: "Individual", status: "Active", notes: "edited" } as never)).ok, true, "ordinary customer editing is unaffected");
    as("cuApprove"); assert.equal((await A().unapproveCustomerPayment(c.id)).ok, true); const after = await snap();
    assert.equal(after[0], "pending"); assert.deepEqual(after.slice(1), before.slice(1), "amount, rate and customer unchanged — only the status moved");
  });
});

// ------------------------------------------------------------------------------------------------ Declarer Dispatch
describe("Declarer Dispatch — edit / approved edit / unapprove / delete permissions", () => {
  const mk = async (qty: number) => { as("admin"); const r = await A().createDeclarerDispatch({ declarerId, driverId, date: day(), lines: [{ productId, quantity: qty, unitCost: 0, currency: "CDF", transportPerUnit: 1_000 }], transport: { transporterName: tag, currency: "CDF" }, reference: `r${qty}`, notes: tag, exchangeRate: 2_350 } as never) as { ok: boolean; id: string; error?: string }; assert.equal(r.ok, true, r.error); dispatchIds.push(r.id); return r.id; };
  const edit = (who: string, id: string, qty: number) => { as(who); return A().updateDeclarerDispatch({ id, declarerId, driverId, date: day(), lines: [{ productId, quantity: qty, unitCost: 0, currency: "CDF", transportPerUnit: 1_000 }], transport: { transporterName: tag, currency: "CDF" }, reference: `r${qty}`, notes: tag } as never) as Promise<{ ok: boolean; error?: string }>; };
  const state = async (id: string) => { const d = await prisma.declarerDispatch.findUnique({ where: { id }, include: { lines: true, transports: true } }); return d ? { status: d.status, qty: d.lines.reduce((a, l) => a + l.quantity, 0), transport: d.transports.map((x) => x.amount) } : null; };

  test("1-3: pending needs only inventory:edit; approved needs BOTH edit and approve", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mk(5); assert.equal((await edit("invEdit", id, 6)).ok, true, "inventory:edit alone edits a PENDING dispatch"); assert.equal((await state(id))!.qty, 6);
    as("admin"); assert.equal((await A().approveDeclarerDispatch(id)).ok, true);
    const e = await edit("invEdit", id, 4); assert.equal(e.ok, false); assert.match(e.error!, /both Inventory: Edit and Inventory: Approve/); assert.equal((await state(id))!.qty, 6, "unchanged");
    assert.equal((await edit("invApprove", id, 4)).ok, true, "edit + approve edits an approved dispatch"); assert.equal((await state(id))!.qty, 4);
  });

  test("4/6: inventory:edit alone cannot unapprove; unauthorized requests change nothing; inventory:approve can", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mk(3); as("admin"); assert.equal((await A().approveDeclarerDispatch(id)).ok, true);
    const before = await state(id), central0 = (await getCentralStockAvailability())[productId];
    as("invEdit"); await assert.rejects(A().unapproveDeclarerDispatch(id), PERM);
    as("brEdit"); await assert.rejects(A().unapproveDeclarerDispatch(id), PERM);
    assert.deepEqual(await state(id), before); assert.equal((await getCentralStockAvailability())[productId], central0, "stock untouched");
    as("invApprove"); assert.equal((await A().unapproveDeclarerDispatch(id)).ok, true); assert.equal((await state(id))!.status, "pending");
  });

  test("5/6: deleting (voiding) needs inventory:delete — inventory:edit alone cannot; the record, lines and obligation are untouched when refused", async (t) => {
    if (!ready) return t.skip(skip);
    const id = await mk(2); const before = await state(id);
    as("invEdit"); await assert.rejects(A().deleteDeclarerDispatch(id, PASSWORD), PERM);
    as("invApprove"); await assert.rejects(A().deleteDeclarerDispatch(id, PASSWORD), PERM);
    assert.deepEqual(await state(id), before, "refused twice: nothing changed");
    as("invDelete"); const r = await A().deleteDeclarerDispatch(id, PASSWORD); assert.equal(r.ok, true, (r as { error?: string }).error);
    assert.equal(await state(id), null); assert.equal(await prisma.transport.count({ where: { dispatchId: id } }), 0, "no orphan obligation");
  });
});

// ------------------------------------------------------------------------------------------------ customer branch scoping
describe("Customer payments respect a branch-restricted Inventory Officer's branches", () => {
  const pay = (who: string, branchId?: string, n = 1_000) => { as(who); return A().createCustomerPayment({ customerId, date: day(), amountUsd: 0, amountCdf: n, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag, ...(branchId ? { branchId } : {}) } as never) as Promise<{ ok: boolean; id: string; error?: string }>; };

  test("1-3: an officer assigned to branch A records payments for A, but not for B or company-wide; cannot touch or approve what is outside A", async (t) => {
    if (!ready) return t.skip(skip);
    const ok = await pay("io", branchA, 1_111); assert.equal(ok.ok, true, ok.error);
    const other = await pay("io", branchB, 2_222); assert.equal(other.ok, false); assert.match(other.error!, /not assigned/);
    const wide = await pay("io", undefined, 3_333); assert.equal(wide.ok, false, "company-wide (no branch) needs an all-branches user");
    assert.equal(await prisma.customerPayment.count({ where: { customerId, amountCdf: { in: [2_222, 3_333] } } }), 0, "nothing was created outside the assignment");
    const inB = await pay("admin", branchB, 4_444); assert.equal(inB.ok, true);                                  // Head Office records one for branch B
    as("io"); const upd = await A().updateCustomerPayment({ id: inB.id, version: 1, customerId, date: day(), amountUsd: 0, amountCdf: 1, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag, branchId: branchB } as never);
    assert.equal(upd.ok, false); assert.equal((await prisma.customerPayment.findUniqueOrThrow({ where: { id: inB.id } })).amountCdf, 4_444, "unchanged");
    await assert.rejects(A().deleteCustomerPayment(inB.id, PASSWORD), PERM);                                       // no customers:delete either
    await assert.rejects(A().approveCustomerPayment(inB.id), PERM);                                                // and no approve
  });

  test("4/5: payments with no branch (existing company-wide data) stay as they are; the officer's own edits do not reassign a branch", async (t) => {
    if (!ready) return t.skip(skip);
    const wide = await pay("admin", undefined, 5_555); assert.equal(wide.ok, true);
    const row = await prisma.customerPayment.findUniqueOrThrow({ where: { id: wide.id } }); assert.equal(row.branchId, null, "a company-wide payment keeps no branch");
    as("io"); const upd = await A().updateCustomerPayment({ id: wide.id, version: row.version, customerId, date: day(), amountUsd: 0, amountCdf: 6_666, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag } as never);
    assert.equal(upd.ok, false, "a branch-restricted officer cannot modify a company-wide payment"); assert.equal((await prisma.customerPayment.findUniqueOrThrow({ where: { id: wide.id } })).amountCdf, 5_555);
    assert.equal(await prisma.customerPayment.count({ where: { customerId, branchId: { not: null }, amountCdf: 5_555 } }), 0, "nothing was assigned a branch");
  });
});

describe("regression — matrix, branch creation, Branch Manager rules", () => {
  test("the Inventory Officer matrix is exactly view/create/edit on Central Stock, Customers and Branches; no delete or approve anywhere", () => {
    const io = roleDefaultMap("inventory_officer");
    for (const m of ["inventory", "customers", "branches"] as const) assert.deepEqual([io[m].view, io[m].create, io[m].edit, io[m].delete, io[m].approve], [true, true, true, false, false], m);
    for (const [mod, perms] of Object.entries(io)) assert.ok(!perms.delete && !perms.approve || mod === "tasks", `${mod}: no delete/approve (tasks keeps its existing approve)`);
  });
  test("branch creation stays admin-tier only; Branch Manager own-pending rule untouched", async (t) => {
    if (!ready) return t.skip(skip);
    as("invEdit"); const r = await A().createBranch({ name: `${tag} nope`, manager: "m", color: "#0E7C6B", type: "branch" } as never); assert.equal(r.ok, false);
    as("brEdit"); assert.equal((await A().createBranch({ name: `${tag} nope2`, manager: "m", color: "#0E7C6B", type: "branch" } as never)).ok, false);
    assert.equal(await prisma.branch.count({ where: { name: { startsWith: `${tag} nope` } } }), 0);
    as("admin"); const a = await A().createBranch({ name: `${tag} yes`, manager: "m", color: "#0E7C6B", type: "branch" } as never) as { ok: boolean; id: string }; assert.equal(a.ok, true); await prisma.branch.delete({ where: { id: a.id } });
    const src = fs.readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
    for (const fn of ["unapproveBranchPayment", "unapproveBranchGoodsDispatch", "unapproveBranchGoodsSettlement", "unapproveBranchCashGiven", "unapproveBranchToBranchPayment", "setBranchGoodsOpeningBalance", "unapproveCustomerPayment", "unapproveDeclarerDispatch"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}(`)); assert.match(body.slice(0, 400), /requirePermission\("(branches|customers|inventory)", "approve"\)/, fn);
    }
    assert.match(src.slice(src.indexOf("export async function deleteDeclarerDispatch(")).slice(0, 300), /requirePermission\("inventory", "delete"\)/);
    assert.match(src.slice(src.indexOf("async function requireBranchTxnEditor(")).slice(0, 700), /BRANCH_MANAGER_ROLE_KEY/, "the Branch Manager own-pending helper is intact");
  });
});
