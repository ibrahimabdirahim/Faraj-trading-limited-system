// Supplier and Declarer payments with a branch: the payment AND its charges come from that branch's money; company cash does not move. No branch = company cash for both.
// Real server actions, local test database, own fixtures. No audit entry is deleted.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getAvailableCash, getCashLedger, getBranchGoodsBalanceOnly, getBranchGoodsDetail, getBranchesWithGoodsBalances } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementReport";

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
const A = () => require("../app/actions") as typeof import("../app/actions");
/* eslint-enable @typescript-eslint/no-require-imports */

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] bpc ${Date.now()}`; const PASSWORD = "pw-test-1234";
let ready = false, userId = "", madeCentral = "", madeRate = "", categoryId = "";
const made = { declarers: [] as string[], suppliers: [] as string[], products: [] as string[], branches: [] as string[], drivers: [] as string[], transports: [] as string[] };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  // The new columns must exist (the migration is applied by the tester): otherwise the whole file skips, never fails on a stale database.
  const col = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM information_schema.columns WHERE table_name = 'CompanyExpense' AND column_name = 'paidByBranchId'`;
  if (Number(col[0]?.n ?? 0) === 0) return;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const u = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } }); userId = u.id;
  await prisma.session.create({ data: { token: tag, userId, expiresAt: new Date(Date.now() + 3_600_000) } }); token = tag;
  if (!(await prisma.branch.findFirst({ where: { type: "warehouse" } }))) madeCentral = (await prisma.branch.create({ data: { name: `${tag} central`, type: "warehouse" } })).id;
  if (!(await prisma.exchangeRate.findFirst())) madeRate = (await prisma.exchangeRate.create({ data: { rate: 2_000, effectiveAt: D("2026-01-01") } })).id;
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    const decl = { declarerId: { in: made.declarers } }, sup = { supplierId: { in: made.suppliers } };
    const payments = [...await prisma.supplierPayment.findMany({ where: sup, select: { id: true } }), ...await prisma.declarerPayment.findMany({ where: decl, select: { id: true } }), ...await prisma.transportPayment.findMany({ where: { transportId: { in: made.transports } }, select: { id: true } }), ...await prisma.driverPayment.findMany({ where: { driverId: { in: made.drivers } }, select: { id: true } })];
    await prisma.companyExpense.deleteMany({ where: { OR: [{ sourceId: { in: payments.map((p) => p.id) } }, { categoryId }] } });
    await prisma.transportPayment.deleteMany({ where: { OR: [{ transportId: { in: made.transports } }, { transport: { dispatch: decl } }] } });
    await prisma.transport.deleteMany({ where: { OR: [{ id: { in: made.transports } }, { dispatch: decl }, { purchase: sup }] } });
    await prisma.driverPayment.deleteMany({ where: { driverId: { in: made.drivers } } });
    await prisma.declarerDispatch.deleteMany({ where: decl }); await prisma.declarerStockAdjustment.deleteMany({ where: decl }); await prisma.declarerPayment.deleteMany({ where: decl });
    await prisma.supplierPayment.deleteMany({ where: sup }); await prisma.supplierPurchase.deleteMany({ where: sup }); await prisma.declarerOpeningStock.deleteMany({ where: decl });
    await prisma.stockPriceChange.deleteMany({ where: { productId: { in: made.products } } });
    await prisma.declarer.deleteMany({ where: { id: { in: made.declarers } } }); await prisma.supplier.deleteMany({ where: { id: { in: made.suppliers } } });
    await prisma.driver.deleteMany({ where: { id: { in: made.drivers } } }); await prisma.product.deleteMany({ where: { id: { in: made.products } } });
    await prisma.expenseCategory.deleteMany({ where: { id: categoryId } });
    await prisma.branch.deleteMany({ where: { id: { in: [...made.branches, ...(madeCentral ? [madeCentral] : [])] } } });
    if (madeRate) await prisma.exchangeRate.delete({ where: { id: madeRate } }).catch(() => {});
    await prisma.session.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } }); // AuditLog.userId is SetNull: the history stays
  }
  await prisma.$disconnect();
});

type Res = { ok: boolean; error?: string; id: string };
const ok = async (p: Promise<unknown>) => { const r = (await p) as Res; assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const fails = async (p: Promise<unknown>, re: RegExp) => { const r = (await p) as Res; assert.equal(r.ok, false); assert.match(r.error ?? "", re); };
let n = 0; const name = (k: string) => `${tag} ${k} ${++n}`;
const supplier = async () => { const s = await prisma.supplier.create({ data: { name: name("sup") } }); made.suppliers.push(s.id); return s; };
const declarer = async () => { const d = await prisma.declarer.create({ data: { name: name("decl") } }); made.declarers.push(d.id); return d; };
const product = async () => { const p = await prisma.product.create({ data: { name: name("prod"), unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } }); made.products.push(p.id); return p; };
const branch = async () => { const b = await prisma.branch.create({ data: { name: name("branch"), type: "branch" } }); made.branches.push(b.id); return b; };
const driverFor = async () => { const d = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(d.id); return d; };
const obligation = async (amount = 100_000, currency = "CDF") => { const t = await prisma.transport.create({ data: { amount, currency, date: D("2026-03-01"), transporterName: name("carrier") } }); made.transports.push(t.id); return t; };
const cdf = async () => (await getAvailableCash()).cdf;
const usd = async () => (await getAvailableCash()).usd;
const branchBal = async (id: string) => await getBranchGoodsBalanceOnly(id);
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);

const RATE = 2_000;
type Kind = "supplier" | "declarer";
// The same scenarios run against both workflows: only the action names and the payee differ.
const flows = {
  supplier: {
    table: "supplierPayment" as const,
    payee: async () => ({ supplierId: (await supplier()).id }),
    create: (i: object) => A().createSupplierPayment(i as never), update: (i: object) => A().updateSupplierPayment(i as never),
    approve: (id: string) => A().approveSupplierPayment(id), unapprove: (id: string) => A().unapproveSupplierPayment(id), remove: (id: string) => A().deleteSupplierPayment(id, PASSWORD),
    row: (id: string) => prisma.supplierPayment.findUniqueOrThrow({ where: { id } }),
  },
  declarer: {
    table: "declarerPayment" as const,
    payee: async () => ({ declarerId: (await declarer()).id }),
    create: (i: object) => A().createDeclarerPayment(i as never), update: (i: object) => A().updateDeclarerPayment(i as never),
    approve: (id: string) => A().approveDeclarerPayment(id), unapprove: (id: string) => A().unapproveDeclarerPayment(id), remove: (id: string) => A().deleteDeclarerPayment(id, PASSWORD),
    row: (id: string) => prisma.declarerPayment.findUniqueOrThrow({ where: { id } }),
  },
};
const input = (payee: object, over: object = {}) => ({ ...payee, date: "2026-03-02", amountCdf: 100_000, amountUsd: 0, exchangeRate: RATE, method: "Cash", referenceNumber: "", notes: "", charges: 7_000, chargesCurrency: "CDF", ...over });
const state = async (branchId: string) => { const [c, b] = await Promise.all([getAvailableCash(), getBranchGoodsBalanceOnly(branchId)]); return { cashCdf: c.cdf, cashUsd: c.usd, cdf: b.balanceCdf, usd: b.balanceUsd }; };
type State = Awaited<ReturnType<typeof state>>;
// What changed since `from`: company cash (both currencies) and the branch's outstanding (both views).
const moved = async (branchId: string, from: State, want: Partial<State>, msg: string) => {
  const now = await state(branchId);
  for (const k of ["cashCdf", "cashUsd", "cdf", "usd"] as const) near(now[k] - from[k], want[k] ?? 0, `${msg} · ${k}`);
};
const chargeRows = (sourceId: string) => prisma.companyExpense.findMany({ where: { sourceId } });

for (const kind of ["supplier", "declarer"] as Kind[]) {
  const f = flows[kind];
  const skip = "not a local test database";
  describe(`${kind} payment`, () => {
    test("branch selected, CDF with charges: all 107,000 from the branch, no company cash, once", async (t) => {
      if (!ready) return t.skip(skip);
      const b = await branch(), other = await branch(), from = await state(b.id), otherFrom = await state(other.id);
      const ledger0 = (await getCashLedger({})).filter((r) => r.outCdf === 7_000 || r.outCdf === 100_000).length;
      const p = await ok(f.create(input(await f.payee(), { branchId: b.id })));
      await moved(b.id, from, {}, "pending");
      await ok(f.approve(p.id));
      await moved(b.id, from, { cdf: -107_000, usd: -107_000 / RATE }, "approved");
      near((await state(other.id)).cdf, otherFrom.cdf, "another branch is untouched");
      await fails(f.approve(p.id), /already approved/);
      await moved(b.id, from, { cdf: -107_000, usd: -107_000 / RATE }, "second approval changes nothing");
      const [charge, ...extra] = await chargeRows(p.id);
      assert.equal(extra.length, 0); assert.equal(charge.paidByBranchId, b.id); assert.equal(charge.branchId, null); assert.equal(charge.amount, 7_000); assert.equal(charge.exchangeRate, RATE);
      assert.equal((await getCashLedger({})).filter((r) => r.outCdf === 7_000 || r.outCdf === 100_000).length, ledger0, "no company cash-flow row for the payment or its charge");
      const single = await getBranchGoodsBalanceOnly(b.id);
      near((await getBranchesWithGoodsBalances()).find((x) => x.id === b.id)!.balanceCdf, single.balanceCdf, "accounts list agrees");
      near((await getBranchGoodsDetail(b.id))!.balanceCdf, single.balanceCdf, "account detail agrees");
      const stmt = await getBranchStatement({ branchId: b.id, from: D("2026-01-01"), to: D("2026-12-31") });
      assert.ok(stmt!.statements.some((s) => s.rows.length >= 2), "statement lists payment and charge");
    });

    test("branch selected: no charges, USD with charges, and a two-currency payment", async (t) => {
      if (!ready) return t.skip(skip);
      const b = await branch();
      let from = await state(b.id);
      const plain = await ok(f.create(input(await f.payee(), { branchId: b.id, charges: 0 }))); await ok(f.approve(plain.id));
      await moved(b.id, from, { cdf: -100_000, usd: -50 }, "no charges"); assert.equal((await chargeRows(plain.id)).length, 0);
      from = await state(b.id);
      const dollars = await ok(f.create(input(await f.payee(), { branchId: b.id, amountCdf: 0, amountUsd: 80, charges: 3, chargesCurrency: "USD" }))); await ok(f.approve(dollars.id));
      await moved(b.id, from, { usd: -83, cdf: -83 * RATE }, "USD");
      from = await state(b.id);
      const both = await ok(f.create(input(await f.payee(), { branchId: b.id, amountCdf: 100_000, amountUsd: 20, charges: 2, chargesCurrency: "USD" }))); await ok(f.approve(both.id));
      await moved(b.id, from, { cdf: -(100_000 + 22 * RATE), usd: -(100_000 / RATE + 22) }, "two currencies");
    });

    test("no branch: payment and charges leave company cash, no branch moves", async (t) => {
      if (!ready) return t.skip(skip);
      const b = await branch(), from = await state(b.id);
      const plain = await ok(f.create(input(await f.payee(), { charges: 0 }))); await ok(f.approve(plain.id));
      await moved(b.id, from, { cashCdf: -100_000 }, "main amount only");
      const fee = await ok(f.create(input(await f.payee()))); await ok(f.approve(fee.id));
      await moved(b.id, from, { cashCdf: -207_000 }, "with charges");
      const dollars = await ok(f.create(input(await f.payee(), { amountCdf: 0, amountUsd: 80, charges: 3, chargesCurrency: "USD" }))); await ok(f.approve(dollars.id));
      await moved(b.id, from, { cashCdf: -207_000, cashUsd: -83 }, "USD");
      const [charge] = await chargeRows(fee.id); assert.equal(charge.paidByBranchId, null); assert.equal(charge.exchangeRate, null);
      for (const p of [plain, fee, dollars]) { await ok(f.unapprove(p.id)); await ok(f.remove(p.id)); }
      await moved(b.id, from, {}, "reversed");
    });

    test("unapprove, edit, switch branch ⇄ company cash and delete move each amount exactly once", async (t) => {
      if (!ready) return t.skip(skip);
      const a = await branch(), b = await branch(), a0 = await state(a.id), b0 = await state(b.id), payee = await f.payee();
      const p = await ok(f.create(input(payee, { branchId: a.id })));
      const edit = async (over: object) => ok(f.update(input(payee, { id: p.id, version: (await f.row(p.id)).version, ...over })));
      await ok(f.approve(p.id)); await ok(f.unapprove(p.id));
      await moved(a.id, a0, {}, "unapprove restores branch and cash");
      await edit({ branchId: a.id, charges: 9_000 }); await ok(f.approve(p.id));
      await moved(a.id, a0, { cdf: -109_000, usd: -54.5 }, "edited charge");
      await ok(f.unapprove(p.id)); await edit({ branchId: b.id }); await ok(f.approve(p.id));
      await moved(a.id, a0, {}, "first branch released"); near((await state(b.id)).cdf - b0.cdf, -107_000, "second branch pays");
      await ok(f.unapprove(p.id)); await edit({ branchId: undefined }); await ok(f.approve(p.id));
      await moved(b.id, b0, { cashCdf: -107_000 }, "company cash pays, branch released");
      await ok(f.unapprove(p.id)); await edit({ branchId: a.id }); await ok(f.approve(p.id));
      await moved(a.id, a0, { cdf: -107_000, usd: -53.5 }, "back to a branch");
      assert.equal((await chargeRows(p.id)).length, 1, "one charge row through every change");
      await ok(f.unapprove(p.id)); await ok(f.remove(p.id));
      await moved(a.id, a0, {}, "deleted");
      assert.equal((await chargeRows(p.id)).length, 0, "no orphan charge row left behind");
    });
  });
}
