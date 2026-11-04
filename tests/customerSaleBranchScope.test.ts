// 2026-11-05 — Customer Sales belong to a branch (CustomerSale.branchId, nullable, never back-filled). A branch-restricted user records / sees / edits only THEIR branches' sales and
// can never touch a historical company-wide (branchId NULL) sale; an all-branches user keeps company-wide access. Real server actions as REAL role users on the local test DB.
// Customer payments keep their existing optional-branch scoping. Balances are unaffected by the new column. [test] fixtures removed after.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getCentralBranch } from "../lib/distribution";
import { getCustomersWithBalances } from "../lib/customers";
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
const tag = `[test] csb ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
const tokens: Record<string, string> = {}, ids: Record<string, string> = {};
let branchA = "", branchB = "", branchC = "", productId = "", custX = "", custY = "", legacySaleId = "";
let n = 0;
const as = (who: string) => { token = tokens[who]; };
const day = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0); return fmtDateInput(d); };
const sale = (who: string, customerId: string, branchId?: string | null, amount = 1_000, extra: object = {}) => {
  as(who); n++;
  return A().createCustomerSale({ customerId, date: day(), referenceNumber: `${tag}-${n}`, currency: "CDF", notes: tag, amountCdf: amount + n, amountUsd: 0, exchangeRate: 2_300, ...(branchId !== undefined ? { branchId } : {}), lines: [{ productId, productName: `${tag} prod`, quantity: 1, unit: "bags", unitPrice: amount + n }], ...extra } as never) as Promise<{ ok: boolean; id: string; error?: string }>;
};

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
  await mk("ioA", "inventory_officer", [], { all: false, branches: [branchA] });                              // real Inventory Officer, branch A only
  await mk("ioB", "inventory_officer", [], { all: false, branches: [branchB] });
  await mk("ioAdel", "inventory_officer", [["customers", "delete"]], { all: false, branches: [branchA] });  // restricted, plus delete (void)
  await mk("allEdit", "inventory_officer", [], { all: true });                                               // all-branches, ordinary edit rights
  await mk("bmA", "branch_manager", [], { all: false, branches: [branchA] });                                // Branch Manager records sales at their branch
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bags", baseCost: 10, currency: "CDF", status: "Active" } as never })).id;
  await prisma.stockReceipt.create({ data: { branchId: centralId, productId, quantity: 500, date: new Date("2026-09-01T00:00:00Z") } });
  custX = (await prisma.customer.create({ data: { name: `${tag} X` } })).id; custY = (await prisma.customer.create({ data: { name: `${tag} Y` } })).id;
  // a "historical" company-wide sale, exactly as every pre-existing sale looks (branchId NULL), written straight to the table
  legacySaleId = (await prisma.customerSale.create({ data: { customerId: custX, date: new Date("2026-09-01T00:00:00Z"), referenceNumber: `${tag}-legacy`, currency: "CDF", amountCdf: 777, exchangeRate: 2_300, notes: tag } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  const users = Object.values(ids), bs = [branchA, branchB, branchC].filter(Boolean);
  await prisma.customerPayment.deleteMany({ where: { customerId: { in: [custX, custY] } } }).catch(() => {});
  await prisma.customerSale.deleteMany({ where: { customerId: { in: [custX, custY] } } }).catch(() => {});
  await prisma.customer.deleteMany({ where: { id: { in: [custX, custY] } } }).catch(() => {});
  await prisma.stockMovement.deleteMany({ where: { productId } }).catch(() => {}); await prisma.stockReceipt.deleteMany({ where: { productId } }).catch(() => {});
  await prisma.product.deleteMany({ where: { id: productId } }).catch(() => {});
  await prisma.auditLog.deleteMany({ where: { userId: { in: users } } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
  await prisma.userBranch.deleteMany({ where: { userId: { in: users } } }).catch(() => {}); await prisma.userPermission.deleteMany({ where: { userId: { in: users } } }).catch(() => {}); await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: { in: bs } } }).catch(() => {});
  await prisma.$disconnect();
});

describe("Customer Sales — recording is branch-scoped", () => {
  test("1/2/3: a Branch A user records sales for A only — not B, not company-wide — and the branch is saved on the sale", async (t) => {
    if (!ready) return t.skip(skip);
    const ok = await sale("ioA", custX, branchA); assert.equal(ok.ok, true, ok.error);
    assert.equal((await prisma.customerSale.findUniqueOrThrow({ where: { id: ok.id } })).branchId, branchA, "saved on the record");
    const toB = await sale("ioA", custX, branchB); assert.equal(toB.ok, false); assert.match(toB.error!, /not assigned/);
    const wide = await sale("ioA", custX, null); assert.equal(wide.ok, false); assert.match(wide.error!, /Select the branch/);
    const omitted = await sale("ioA", custX); assert.equal(omitted.ok, false, "no branch sent at all is the same as company-wide");
    assert.equal(await prisma.customerSale.count({ where: { customerId: custX, branchId: { not: branchA }, NOT: { id: legacySaleId } } }), 0, "nothing was created for B or company-wide");
    // a Branch Manager (also branch-restricted, has customers:create) follows the same rule
    assert.equal((await sale("bmA", custY, null)).ok, false); assert.equal((await sale("bmA", custY, branchA)).ok, true);
  });

  test("4/5: an all-branches user may record a company-wide sale or a branch sale; only real regular branches are accepted", async (t) => {
    if (!ready) return t.skip(skip);
    const wide = await sale("allEdit", custX, null); assert.equal(wide.ok, true, wide.error); assert.equal((await prisma.customerSale.findUniqueOrThrow({ where: { id: wide.id } })).branchId, null);
    const br = await sale("admin", custX, branchC); assert.equal(br.ok, true, br.error); assert.equal((await prisma.customerSale.findUniqueOrThrow({ where: { id: br.id } })).branchId, branchC);
    assert.equal((await sale("admin", custX, "no-such-branch")).ok, false);
    assert.equal((await sale("admin", custX, centralId)).ok, false, "a warehouse is not a branch");
  });
});

describe("Customer Sales — viewing and editing are branch-scoped", () => {
  test("6/8: a Branch A user lists/exports only A's sales — never B's, never the historical company-wide ones; all-branches users see everything", async (t) => {
    if (!ready) return t.skip(skip);
    const inA = await sale("ioA", custY, branchA, 2_000), inB = await sale("ioB", custY, branchB, 3_000);
    assert.ok(inA.ok && inB.ok);
    as("ioA"); const page = await A().getCustomerSalesPage(0, { q: tag }); const idsA = page.items.map((r) => r.id);
    assert.ok(idsA.includes(inA.id)); assert.ok(!idsA.includes(inB.id), "Branch B's sale is not visible"); assert.ok(!idsA.includes(legacySaleId), "the company-wide historical sale is not visible");
    assert.ok(page.items.every((r) => r.branchId === branchA), "every visible row belongs to A");
    const exp = await A().getCustomerSalesExportData({ q: tag }); assert.ok(exp.rows.length === page.items.length, "the export is scoped identically");
    assert.equal(await A().getCustomerSaleBalanceContext(inB.id), null, "balance context of another branch's sale is not served");
    assert.equal(await A().getSaleLinesForSaleAction(inB.id), null); assert.ok(await A().getSaleLinesForSaleAction(inA.id));
    assert.ok(!(await A().getCustomerSaleOptionsAction(custY)).some((o) => o.id === inB.id), "the payment form's sale picker is scoped too");
    as("admin"); const all = (await A().getCustomerSalesPage(0, { q: tag })).items.map((r) => r.id);
    for (const id of [inA.id, inB.id, legacySaleId]) assert.ok(all.includes(id), "an all-branches user keeps seeing everything");
  });

  test("7/8/10: a Branch A user cannot edit B's sale or a company-wide one; can edit A's, keeping its branch; cannot move it or clear its branch; an all-branches user can change it (audited)", async (t) => {
    if (!ready) return t.skip(skip);
    const mineId = (await sale("ioA", custY, branchA, 4_000)).id, theirs = (await sale("ioB", custY, branchB, 5_000)).id;
    const upd = (who: string, id: string, patch: object) => { as(who); return prisma.customerSale.findUniqueOrThrow({ where: { id }, include: { lines: true } }).then((s) => A().updateCustomerSale({ id, version: s.version, customerId: s.customerId, date: day(), referenceNumber: s.referenceNumber, currency: "CDF", notes: `${tag} edited`, amountCdf: s.amountCdf, amountUsd: 0, exchangeRate: 2_300, lines: s.lines.map((l) => ({ productId: l.productId ?? undefined, productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice })), ...patch } as never) as Promise<{ ok: boolean; error?: string }>); };
    const row = (id: string) => prisma.customerSale.findUniqueOrThrow({ where: { id } });
    // outside the scope
    assert.equal((await upd("ioA", theirs, {})).ok, false); assert.equal((await upd("ioA", legacySaleId, {})).ok, false, "historical company-wide sale is off limits");
    assert.equal((await row(theirs)).notes, tag); assert.equal((await row(legacySaleId)).notes, tag);
    // inside the scope: ordinary edit keeps the branch (branchId omitted)
    assert.equal((await upd("ioA", mineId, {})).ok, true); assert.equal((await row(mineId)).branchId, branchA); assert.equal((await row(mineId)).notes, `${tag} edited`);
    // cannot move or clear
    const move = await upd("ioA", mineId, { branchId: branchB }); assert.equal(move.ok, false); assert.match(move.error!, /can't move a sale/);
    assert.equal((await upd("ioA", mineId, { branchId: null })).ok, false); assert.equal((await row(mineId)).branchId, branchA, "unchanged");
    // sending the SAME branch is not a change
    assert.equal((await upd("ioA", mineId, { branchId: branchA })).ok, true);
    // an all-branches user may change it, validated and audited
    assert.equal((await upd("allEdit", mineId, { branchId: "no-such-branch" })).ok, false);
    assert.equal((await upd("allEdit", mineId, { branchId: branchC })).ok, true); assert.equal((await row(mineId)).branchId, branchC);
    const audit = await prisma.auditLog.findFirst({ where: { userId: ids.allEdit, entity: "CustomerSale", action: "update" }, orderBy: { createdAt: "desc" } });
    assert.match(audit!.detail, /branch changed/);
  });

  test("void / delete are scoped too: a restricted user with delete can void A's sale but not B's or a company-wide one", async (t) => {
    if (!ready) return t.skip(skip);
    const mineId = (await sale("ioA", custY, branchA, 6_000)).id, theirs = (await sale("ioB", custY, branchB, 7_000)).id;
    as("ioA"); await assert.rejects(A().voidCustomerSale(mineId, "x", PASSWORD), PERM);                       // an ordinary officer has no delete at all
    as("ioAdel"); assert.equal((await A().voidCustomerSale(theirs, "x", PASSWORD)).ok, false); assert.equal((await A().voidCustomerSale(legacySaleId, "x", PASSWORD)).ok, false);
    assert.equal((await prisma.customerSale.findUniqueOrThrow({ where: { id: theirs } })).voidedAt, null); assert.equal((await prisma.customerSale.findUniqueOrThrow({ where: { id: legacySaleId } })).voidedAt, null);
    assert.equal((await A().voidCustomerSale(mineId, "mistake", PASSWORD)).ok, true);
  });
});

describe("history, balances and payments", () => {
  test("9/11: the new column changes nothing historical — existing sales stay branch-less, balances are identical with or without a branch, nothing is duplicated", async (t) => {
    if (!ready) return t.skip(skip);
    assert.equal((await prisma.customerSale.findUniqueOrThrow({ where: { id: legacySaleId } })).branchId, null, "the legacy sale was never assigned a branch");
    assert.equal(await prisma.customerSale.count({ where: { branchId: { not: null }, createdAt: { lt: new Date(Date.now() - 3_600_000) } } }), 0, "no sale that existed before today carries a branch");
    const bal = async (id: string) => { const c = (await getCustomersWithBalances()).find((x) => x.id === id)!; return [c.balanceCdf, c.balanceUsd]; };
    const cA = (await prisma.customer.create({ data: { name: `${tag} cmpA` } })).id, cB = (await prisma.customer.create({ data: { name: `${tag} cmpB` } })).id;
    try {
      const b0A = await bal(cA), b0B = await bal(cB);
      const noBranch = await sale("admin", cA, null, 10_000, { amountCdf: 10_000, lines: [{ productId, productName: `${tag} prod`, quantity: 1, unit: "bags", unitPrice: 10_000 }] });
      const withBranch = await sale("admin", cB, branchA, 10_000, { amountCdf: 10_000, lines: [{ productId, productName: `${tag} prod`, quantity: 1, unit: "bags", unitPrice: 10_000 }] });
      assert.ok(noBranch.ok && withBranch.ok);
      const dA = (await bal(cA)).map((v, i) => v - b0A[i]), dB = (await bal(cB)).map((v, i) => v - b0B[i]);
      assert.deepEqual(dA, dB, "the same sale moves the customer's balance identically, branch or not"); assert.notEqual(dA[0], 0);
      assert.equal(await prisma.customerSale.count({ where: { customerId: cA } }), 1); assert.equal(await prisma.customerSale.count({ where: { customerId: cB } }), 1);
    } finally { await prisma.customerSale.deleteMany({ where: { customerId: { in: [cA, cB] } } }); await prisma.customer.deleteMany({ where: { id: { in: [cA, cB] } } }); }
  });

  test("customer payments keep their existing scoping: A ok, B refused, company-wide refused for a restricted user, all-branches unaffected; a payment cannot be tied to another branch's sale", async (t) => {
    if (!ready) return t.skip(skip);
    const pay = (who: string, o: object = {}) => { as(who); return A().createCustomerPayment({ customerId: custY, date: day(), amountUsd: 0, amountCdf: 500, exchangeRate: 2_300, method: "Cash", referenceNumber: "", notes: tag, ...o } as never) as Promise<{ ok: boolean; id: string; error?: string }>; };
    assert.equal((await pay("ioA", { branchId: branchA })).ok, true);
    assert.equal((await pay("ioA", { branchId: branchB, amountCdf: 501 })).ok, false); assert.equal((await pay("ioA", { amountCdf: 502 })).ok, false, "company-wide refused");
    assert.equal((await pay("admin", { amountCdf: 503 })).ok, true, "all-branches users keep company-wide payments");
    const inB = (await sale("ioB", custY, branchB, 8_000)).id;
    const linked = await pay("ioA", { branchId: branchA, amountCdf: 504, saleId: inB }); assert.equal(linked.ok, false); assert.match(linked.error!, /branch you are not assigned/);
    assert.equal(await prisma.customerPayment.count({ where: { customerId: custY, amountCdf: { in: [501, 502, 504] } } }), 0, "nothing was created outside the scope");
    assert.equal(await prisma.customerPayment.count({ where: { customerId: custY, branchId: null, amountCdf: 503 } }), 1, "the company-wide payment keeps no branch (nothing reassigned)");
  });
});

describe("source pins", () => {
  const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  test("additive nullable migration, FK + index, no backfill; every sale reader / writer is scoped on the server", () => {
    const mig = src("database/prisma/migrations/20261105090000_customer_sale_branch/migration.sql").replace(/^--.*$/gm, "");
    assert.match(mig, /ADD COLUMN "branchId" TEXT;/); assert.match(mig, /CREATE INDEX "CustomerSale_branchId_idx"/); assert.match(mig, /FOREIGN KEY \("branchId"\) REFERENCES "Branch"\("id"\) ON DELETE SET NULL/);
    assert.doesNotMatch(mig, /\bUPDATE\s+"|INSERT INTO|DELETE FROM|NOT NULL|\bDEFAULT\b|DROP/i, "no backfill, no default, nothing destructive");
    const a = src("app/actions.ts");
    for (const fn of ["createCustomerSale", "updateCustomerSale", "deleteCustomerSale", "voidCustomerSale", "getCustomerSaleBalanceContext"]) assert.match(a.slice(a.indexOf(`export async function ${fn}(`)).slice(0, 5200), /checkBranchAccess\(|getBranchAccess\(/, fn);
    assert.match(src("lib/listFilters.ts"), /customerSalesWhere\(filters: CustomerSalesExportFilters, access: BranchAccess\)[\s\S]*?\.\.\.branchWhere\(access\)/);
    assert.match(src("components/customers/RecordSaleForm.tsx"), /id="sale-branch"[\s\S]*?Select a branch…/); assert.match(src("components/customers/RecordSaleForm.tsx"), /if \(!allBranches && !branchId\) \{ setError\("Select the branch this sale belongs to\."\)/);
    assert.match(src("lib/customers.ts"), /c\.sales\.filter\(\(s\) => !access \|\| canAccessBranch\(access, s\.branchId\)\)/, "the profile's Sales tab is scoped, the balance is not");
    assert.match(src("app/(app)/customers/sales/page.tsx"), /where: branchWhere\(access\)/); assert.match(src("lib/search.ts"), /voidedAt: null, \.\.\.branchWhere\(access\)/);
  });
});
