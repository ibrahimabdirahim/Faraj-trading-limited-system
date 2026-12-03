// 2026-12-03 — (1) Transport / "Other" driver payments and (2) General Expenses can be PAID BY A BRANCH (the Supplier / Declarer branch-paid rule): the branch's outstanding falls, Available Cash does
// not, nothing is deducted twice; (3) the Declarer Statement agrees with the stored dispatch charges whatever mix of goods it carries; (4) a declarer's Set New Price reprices the stock on hand and
// applies to later dispatches without touching a charge, a balance, an earlier dispatch or an earlier statement.
// Real server actions, local test database, own fixtures. No audit entry is deleted.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { declarationAllocationFor, getDeclarerBalanceOnly, getDeclarerCharges, getDeclarerStockRows } from "../lib/declarers";
import { getDeclarerStatement } from "../lib/statementReport";
import { buildCrossCurrencyEntityLedgerRows, type LedgerRow } from "../lib/statementExportRows";
import { summarizeStatement } from "../lib/statementSummary";
import { getAvailableCash, getCashLedger, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getTransportPaymentsTotal } from "../lib/metrics";
import { getCompanyExpenses } from "../lib/expenses";
import { declarerReferencePrice } from "../lib/inventoryExport";
import { getBranchStatement } from "../lib/statementReport";
import { replayFifo, type FifoInflow, type FifoOutflow } from "../lib/declarerFifo";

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
const tag = `[test] w3 ${Date.now()}`; const PASSWORD = "pw-test-1234";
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

describe("1. Transport Payment with a branch", () => {
  test("a selected branch pays it: branch outstanding falls, Available Cash and Cash Flow do not move, the transport is paid, nothing is deducted twice", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), tr = await obligation(100_000);
    const cashBefore = await cdf(), branchBefore = await branchBal(b.id);
    const created = await ok(A().createTransportPayment({ transportId: tr.id, amount: 40_000, currency: "CDF", date: "2026-03-02", branchId: b.id }));
    const row = await prisma.transportPayment.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(row.branchId, b.id); assert.equal(row.affectsBranchBalance, true); assert.equal(row.status, "pending");
    near(await cdf(), cashBefore, "pending moves no cash"); near((await branchBal(b.id)).balanceCdf, branchBefore.balanceCdf, "pending moves no branch balance");
    await ok(A().approveTransportPayment(created.id));
    near(await cdf(), cashBefore, "approved branch-paid: Available Cash unchanged");
    near((await branchBal(b.id)).balanceCdf, branchBefore.balanceCdf - 40_000, "branch outstanding reduced once");
    // The transport itself is paid (its payable balance falls) — the payee side is unaffected by WHO paid.
    assert.equal((await prisma.transportPayment.aggregate({ where: { transportId: tr.id, status: "approved" }, _sum: { amount: true } }))._sum.amount, 40_000);
    // Cash Flow has no row for it; every branch reader agrees with the single-account reader.
    const ledger = await getCashLedger({});
    assert.ok(!ledger.some((r) => r.type === "Transport Payment" && r.outCdf === 40_000 && r.description.includes(tr.transporterName)), "no company cash-flow row");
    const listed = (await getBranchesWithGoodsBalances()).find((x) => x.id === b.id)!;
    near(listed.balanceCdf, (await branchBal(b.id)).balanceCdf, "account list = single reader");
    const detail = (await getBranchGoodsDetail(b.id))!;
    near(detail.balanceCdf, (await branchBal(b.id)).balanceCdf, "pop-up headline = single reader");
    assert.ok(detail.attributedPayments.some((p) => p.id === created.id && /Transport Payment/.test(p.description) && p.amountCdf === 40_000));
    const stmt = await getBranchStatement({ branchId: b.id, from: D("2026-01-01"), to: D("2026-12-31") });
    assert.ok(stmt!.statements.some((s) => s.rows.some((r) => /Transport Payment/.test(r.description))), "branch statement lists it");
    const audit = await prisma.auditLog.findFirst({ where: { userId, entity: "TransportPayment", action: "approve" }, orderBy: { createdAt: "desc" } });
    assert.match(audit?.detail ?? "", /Paid with .* money — branch outstanding reduced, no company cash moved/);
  });

  test("no branch = company cash exactly as before (Available Cash falls, no branch moves)", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), tr = await obligation(100_000);
    const cashBefore = await cdf(), branchBefore = await branchBal(b.id);
    const created = await ok(A().createTransportPayment({ transportId: tr.id, amount: 25_000, currency: "CDF", date: "2026-03-02" }));
    await ok(A().approveTransportPayment(created.id));
    near(await cdf(), cashBefore - 25_000); near((await branchBal(b.id)).balanceCdf, branchBefore.balanceCdf);
    assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: created.id } })).affectsBranchBalance, false);
    near((await getTransportPaymentsTotal()).cdf >= 25_000 ? 1 : 0, 1);
  });

  test("edit keeps the stored treatment (no duplicate deduction), can switch company cash ⇄ branch, and unapprove / delete reverse it exactly once", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), b2 = await branch(), tr = await obligation(100_000);
    const cash0 = await cdf(), bal0 = (await branchBal(b.id)).balanceCdf;
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: 40_000, currency: "CDF", date: "2026-03-02", branchId: b.id }));
    await ok(A().approveTransportPayment(p.id));
    await ok(A().unapproveTransportPayment(p.id));
    near((await branchBal(b.id)).balanceCdf, bal0, "unapprove restores the branch");
    let row = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    // Edit with the branch OMITTED keeps it; the amount changes; approval applies the NEW amount only.
    await ok(A().updateTransportPayment({ id: p.id, version: row.version, amount: 30_000, date: "2026-03-02" }));
    row = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(row.branchId, b.id); assert.equal(row.affectsBranchBalance, true);
    await ok(A().approveTransportPayment(p.id));
    near((await branchBal(b.id)).balanceCdf, bal0 - 30_000, "one deduction of the edited amount"); near(await cdf(), cash0, "still no company cash");
    await ok(A().unapproveTransportPayment(p.id));
    row = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    // Another branch: the new branch's money pays it.
    await ok(A().updateTransportPayment({ id: p.id, version: row.version, amount: 30_000, date: "2026-03-02", branchId: b2.id }));
    await ok(A().approveTransportPayment(p.id));
    near((await branchBal(b.id)).balanceCdf, bal0, "the first branch is no longer charged"); near((await branchBal(b2.id)).balanceCdf, -30_000);
    await ok(A().unapproveTransportPayment(p.id));
    row = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    // Back to company cash: branch cleared.
    await ok(A().updateTransportPayment({ id: p.id, version: row.version, amount: 30_000, date: "2026-03-02", branchId: null }));
    row = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(row.branchId, null); assert.equal(row.affectsBranchBalance, false);
    await ok(A().approveTransportPayment(p.id));
    near(await cdf(), cash0 - 30_000, "now company cash pays it, once"); near((await branchBal(b2.id)).balanceCdf, 0);
    const edits = await prisma.auditLog.findMany({ where: { userId, entity: "TransportPayment", action: "update" } });
    assert.ok(edits.some((e) => /paid from:/.test(e.detail)), "the audit says where the money came from when an edit changes it");
    await ok(A().unapproveTransportPayment(p.id));
    const gone = await A().deleteTransportPayment(p.id, PASSWORD); assert.equal((gone as Res).ok, true);
    near(await cdf(), cash0, "deleted: nothing left"); near((await branchBal(b.id)).balanceCdf, bal0);
  });

  test("an 'Other' driver payment follows the same rule; a branch the user cannot reach / a warehouse is refused", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), dr = await driverFor();
    const cash0 = await cdf(), bal0 = (await branchBal(b.id)).balanceCdf;
    const p = await ok(A().createDriverPayment({ driverId: dr.id, amount: 12_000, currency: "CDF", date: "2026-03-02", notes: "advance", branchId: b.id }));
    await ok(A().approveDriverPayment(p.id!));
    near(await cdf(), cash0); near((await branchBal(b.id)).balanceCdf, bal0 - 12_000);
    assert.equal((await prisma.driverPayment.findUniqueOrThrow({ where: { id: p.id } })).affectsBranchBalance, true);
    const row = await prisma.driverPayment.findUniqueOrThrow({ where: { id: p.id } });
    await ok(A().unapproveDriverPayment(p.id!));
    await ok(A().updateDriverPayment({ id: p.id!, version: row.version + 1, amount: 12_000, currency: "CDF", date: "2026-03-02", notes: "advance" }));
    assert.equal((await prisma.driverPayment.findUniqueOrThrow({ where: { id: p.id } })).branchId, b.id, "an edit that leaves the branch out keeps it");
    const wh = await prisma.branch.findFirstOrThrow({ where: { type: "warehouse" } });
    await fails(A().createDriverPayment({ driverId: dr.id, amount: 5, currency: "CDF", date: "2026-03-02", notes: "x", branchId: wh.id }), /valid branch/);
    await prisma.driverPayment.deleteMany({ where: { id: p.id } });
  });
});

describe("2. General Expense paid by a branch", () => {
  const general = (over: Record<string, unknown> = {}) => ({ type: "general" as const, date: "2026-03-03", categoryId, branchId: "", currency: "CDF", amount: 50_000, paymentMethod: "Cash", receiptImage: "", notes: "", exchangeRate: 2_000, description: "fuel", balanceEffect: "increase", ...over });
  const approveNew = async (input: Record<string, unknown>) => { const e = await ok(A().createCompanyExpense(general(input))); await ok(A().submitCompanyExpense(e.id!)); await ok(A().approveCompanyExpense(e.id!)); return e.id!; };

  test("paid by a branch: the expense stays a General Expense in every report, the branch's outstanding falls in both currencies at the stored rate, Available Cash does not move", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch();
    const cash0 = await cdf(), usd0 = await usd(), bal0 = await branchBal(b.id);
    const ledgerExpenses0 = (await getCashLedger({})).filter((r) => r.type === "Company Expense").length;
    const id = await approveNew({ paidByBranchId: b.id });
    const row = await prisma.companyExpense.findUniqueOrThrow({ where: { id } });
    assert.equal(row.paidByBranchId, b.id); assert.equal(row.branchId, null, "a General Expense keeps no settlement branch"); assert.equal(row.affectsBranchBalance, false);
    near(await cdf(), cash0, "Available Cash CDF unchanged"); near(await usd(), usd0, "Available Cash USD unchanged");
    const bal = await branchBal(b.id);
    near(bal.balanceCdf, bal0.balanceCdf - 50_000); near(bal.balanceUsd, bal0.balanceUsd - 25, "the other currency at the expense's own rate");
    const listed = (await getCompanyExpenses({})).find((r) => r.id === id)!;
    assert.equal(listed.paidByBranchName, b.name); assert.equal(listed.affectsBranchBalance, false);
    assert.ok((await getCompanyExpenses({ branchId: b.id })).some((r) => r.id === id), "found by the branch filter");
    assert.ok((await getCompanyExpenses({ branchIds: [b.id] })).some((r) => r.id === id), "visible to that branch's own manager");
    assert.equal((await getCashLedger({})).filter((r) => r.type === "Company Expense").length, ledgerExpenses0, "no Cash Flow row for it");
    const detail = (await getBranchGoodsDetail(b.id))!;
    near(detail.balanceCdf, bal.balanceCdf); assert.ok(detail.attributedPayments.some((p) => p.id === id && /General Expense/.test(p.description)));
    const audit = await prisma.auditLog.findFirst({ where: { userId, entity: "CompanyExpense", action: "approve" }, orderBy: { createdAt: "desc" } });
    assert.match(audit?.detail ?? "", /paid with .* money — branch outstanding reduced, no company cash moved/);
    // unapprove restores; re-approve; delete restores once more.
    await ok(A().unapproveCompanyExpense(id)); near((await branchBal(b.id)).balanceCdf, bal0.balanceCdf); near(await cdf(), cash0);
    await ok(A().approveCompanyExpense(id)); near((await branchBal(b.id)).balanceCdf, bal0.balanceCdf - 50_000);
    await ok(A().deleteCompanyExpense(id, PASSWORD)); near((await branchBal(b.id)).balanceCdf, bal0.balanceCdf); near(await cdf(), cash0, "deleted: still no cash effect");
  });

  test("without a branch it is a company-cash expense exactly as before; a branch needs a rate; a warehouse is refused; an edit keeps / changes the payer", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), b2 = await branch();
    const cash0 = await cdf(), bal0 = (await branchBal(b.id)).balanceCdf;
    const id0 = await approveNew({ amount: 51_000 }); near(await cdf(), cash0 - 51_000, "company cash expense deducts Available Cash"); near((await branchBal(b.id)).balanceCdf, bal0);
    await ok(A().deleteCompanyExpense(id0, PASSWORD)); near(await cdf(), cash0);
    await fails(A().createCompanyExpense(general({ paidByBranchId: b.id, exchangeRate: null, amount: 52_000 })), /exchange rate/i);
    const wh = await prisma.branch.findFirstOrThrow({ where: { type: "warehouse" } });
    await fails(A().createCompanyExpense(general({ paidByBranchId: wh.id, amount: 53_000 })), /regular branch/);
    const e = await ok(A().createCompanyExpense(general({ paidByBranchId: b.id, amount: 54_000 })));
    let row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } });
    await ok(A().updateCompanyExpense({ ...general(), paidByBranchId: undefined, amount: 60_000, id: e.id!, version: row.version }));
    row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } });
    assert.equal(row.paidByBranchId, b.id, "the stored payer is kept when the edit leaves it out"); assert.equal(row.amount, 60_000);
    await ok(A().updateCompanyExpense({ ...general(), paidByBranchId: b2.id, amount: 60_000, id: e.id!, version: row.version }));
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } })).paidByBranchId, b2.id);
    row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } });
    await ok(A().updateCompanyExpense({ ...general(), paidByBranchId: "", amount: 60_000, id: e.id!, version: row.version }));
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } })).paidByBranchId, null, "cleared = company cash again");
    await ok(A().cancelCompanyExpense(e.id!)); await prisma.companyExpense.deleteMany({ where: { id: e.id } });
  });

  test("an Expense Settlement is untouched: it raises the branch's outstanding and never moves cash", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch();
    const cash0 = await cdf(), bal0 = (await branchBal(b.id)).balanceCdf;
    const e = await ok(A().createCompanyExpense({ type: "settlement", date: "2026-03-03", categoryId, branchId: b.id, currency: "CDF", amount: 10_000, paymentMethod: "Cash", receiptImage: "", notes: "", exchangeRate: 2_000 }));
    await ok(A().submitCompanyExpense(e.id!)); await ok(A().approveCompanyExpense(e.id!));
    near((await branchBal(b.id)).balanceCdf, bal0 + 10_000); near(await cdf(), cash0);
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: e.id } })).paidByBranchId, null);
  });
});

describe("5. Transport Payment charges follow the funding source of the whole payment (2026-12-03)", () => {
  const PAY = 40_000, CHG = 5_000;
  // Every figure a funding source can move, read together: company cash, the branch's outstanding, and the linked charge expense.
  const pay = async (branchId: string | undefined, charges: number, amount = PAY) => {
    const tr = await obligation(100_000);
    return ok(A().createTransportPayment({ transportId: tr.id, amount, currency: "CDF", date: "2026-03-02", ...(branchId ? { branchId } : {}), ...(charges ? { charges } : {}) }));
  };
  const chargeRow = (id: string) => prisma.companyExpense.findUnique({ where: { sourceType_sourceId: { sourceType: "transportPayment", sourceId: id } } });
  const state = async (b: { id: string }) => ({ cash: await cdf(), branch: (await branchBal(b.id)).balanceCdf });
  const moved = async (b: { id: string }, before: { cash: number; branch: number }) => { const now = await state(b); return { cash: before.cash - now.cash, branch: before.branch - now.branch }; };

  test("1 · branch selected, no charges: the branch falls by the payment, cash does not move", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), before = await state(b); const p = await pay(b.id, 0); await ok(A().approveTransportPayment(p.id));
    assert.deepEqual(await moved(b, before), { cash: 0, branch: PAY }); assert.equal(await chargeRow(p.id), null, "no charge row");
  });

  test("2 · branch selected, with charges: the branch falls by payment + charges (one total), Available Cash by nothing; the charge row names the same branch", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), before = await state(b); const p = await pay(b.id, CHG); await ok(A().approveTransportPayment(p.id));
    assert.deepEqual(await moved(b, before), { cash: 0, branch: PAY + CHG }, "total deduction = payment + charges, all from the branch");
    const c = await chargeRow(p.id); assert.equal(c?.status, "approved"); assert.equal(c?.paidByBranchId, b.id, "the charge is funded by the payment's branch"); near(c!.amount, CHG);
    // The branch's own reader lists both amounts (and the single-account reader agrees).
    const detail = (await getBranchGoodsDetail(b.id))!; near(detail.balanceCdf, (await branchBal(b.id)).balanceCdf, "pop-up headline = single reader");
    assert.equal(detail.attributedPayments.reduce((a, x) => a + x.amountCdf, 0), PAY + CHG, "the branch's attributed payments list the payment and its charge");
  });

  test("3 · no branch, no charges: Available Cash falls by the payment, no branch moves", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), before = await state(b); const p = await pay(undefined, 0); await ok(A().approveTransportPayment(p.id));
    assert.deepEqual(await moved(b, before), { cash: PAY, branch: 0 });
  });

  test("4 · no branch, with charges: Available Cash falls by payment + charges, no branch moves; the charge row has no payer branch", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), before = await state(b); const p = await pay(undefined, CHG); await ok(A().approveTransportPayment(p.id));
    assert.deepEqual(await moved(b, before), { cash: PAY + CHG, branch: 0 }, "total deduction = payment + charges, all from company cash");
    assert.equal((await chargeRow(p.id))?.paidByBranchId, null);
  });

  test("5 · editing a pending payment: changing its branch moves the whole total to the NEW source once; nothing moves before approval", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b1 = await branch(), b2 = await branch(), s1 = await state(b1), s2 = await state(b2);
    const p = await pay(b1.id, CHG); const edit = async (patch: Record<string, unknown>) => { const r = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } }); await ok(A().updateTransportPayment({ id: p.id, version: r.version, amount: PAY, date: "2026-03-02", charges: CHG, ...patch } as never)); };
    await edit({ branchId: b2.id });
    assert.deepEqual(await moved(b1, s1), { cash: 0, branch: 0 }, "pending moves nothing"); assert.deepEqual(await moved(b2, s2), { cash: 0, branch: 0 });
    await ok(A().approveTransportPayment(p.id));
    assert.deepEqual([(await moved(b1, s1)).branch, (await moved(b2, s2)).branch, (await moved(b2, s2)).cash], [0, PAY + CHG, 0], "the old branch untouched, the new branch charged payment + charges, no cash");
    assert.equal((await chargeRow(p.id))?.paidByBranchId, b2.id);
    // Branch → company cash after an unapprove: the branch is restored exactly, cash now carries the total.
    await ok(A().unapproveTransportPayment(p.id)); assert.deepEqual(await moved(b2, s2), { cash: 0, branch: 0 }, "unapprove reverses both entries from the branch");
    await edit({ branchId: "" }); await ok(A().approveTransportPayment(p.id));
    assert.deepEqual([(await moved(b2, s2)).branch, (await moved(b2, s2)).cash], [0, PAY + CHG], "company cash now pays payment + charges; the branch is untouched");
    assert.equal((await chargeRow(p.id))?.paidByBranchId, null);
  });

  test("6 · editing the Charges amount: the new total (payment + new charges) is applied once, from the same source", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), before = await state(b); const p = await pay(b.id, CHG); await ok(A().approveTransportPayment(p.id));
    await ok(A().unapproveTransportPayment(p.id));
    const r = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    await ok(A().updateTransportPayment({ id: p.id, version: r.version, amount: PAY, date: "2026-03-02", charges: 8_000 }));
    await ok(A().approveTransportPayment(p.id));
    assert.deepEqual(await moved(b, before), { cash: 0, branch: PAY + 8_000 }, "one deduction of the edited total");
    assert.equal(await prisma.companyExpense.count({ where: { sourceType: "transportPayment", sourceId: p.id } }), 1, "the charge row is reused, never duplicated");
    near((await chargeRow(p.id))!.amount, 8_000);
    await ok(A().unapproveTransportPayment(p.id)); const r2 = await prisma.transportPayment.findUniqueOrThrow({ where: { id: p.id } });
    await ok(A().updateTransportPayment({ id: p.id, version: r2.version, amount: PAY, date: "2026-03-02", charges: 0 })); await ok(A().approveTransportPayment(p.id));
    assert.deepEqual(await moved(b, before), { cash: 0, branch: PAY }, "charges removed: only the payment is left");
  });

  test("7 · reversing (unapprove) a payment with charges restores the branch / cash exactly, once; 8 · deleting it leaves nothing behind", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch();
    for (const source of [b.id, undefined]) {
      const before = await state(b); const p = await pay(source, CHG); await ok(A().approveTransportPayment(p.id));
      assert.deepEqual(await moved(b, before), source ? { cash: 0, branch: PAY + CHG } : { cash: PAY + CHG, branch: 0 });
      await ok(A().unapproveTransportPayment(p.id)); assert.deepEqual(await moved(b, before), { cash: 0, branch: 0 }, "both entries reversed from the original source");
      assert.equal((await chargeRow(p.id))?.status, "cancelled", "the charge stops counting (history kept)");
      const again = (await A().unapproveTransportPayment(p.id)) as Res; assert.equal(again.ok, false); assert.deepEqual(await moved(b, before), { cash: 0, branch: 0 }, "a repeat reverses nothing twice");
      await ok(A().deleteTransportPayment(p.id, PASSWORD)); assert.deepEqual(await moved(b, before), { cash: 0, branch: 0 }, "deleted: nothing left on either source");
      assert.equal(await prisma.transportPayment.count({ where: { id: p.id } }), 0);
      assert.equal(await prisma.companyExpense.count({ where: { sourceType: "transportPayment", sourceId: p.id } }), 0, "its cancelled charge row is removed with it — no orphan");
    }
  });

  test("9 · Driver 'Other' payments follow the same rule (the same form): charges ride with the payer", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), driver = await driverFor();
    for (const [k, source] of [b.id, undefined].entries()) {
      const before = await state(b);
      const p = await ok(A().createDriverPayment({ driverId: driver.id, amount: PAY + k, currency: "CDF", date: "2026-03-02", notes: "advance", charges: CHG, ...(source ? { branchId: source } : {}) } as never));
      await ok(A().approveDriverPayment(p.id));
      assert.deepEqual(await moved(b, before), source ? { cash: 0, branch: PAY + k + CHG } : { cash: PAY + k + CHG, branch: 0 }, source ? "branch pays both" : "cash pays both");
      await ok(A().unapproveDriverPayment(p.id)); assert.deepEqual(await moved(b, before), { cash: 0, branch: 0 }, "reversed from the original source");
    }
  });
});

describe("6. General Expense has no category-balance control (2026-12-03)", () => {
  const general = (over: Record<string, unknown> = {}) => ({ type: "general" as const, date: "2026-03-03", categoryId, branchId: "", currency: "CDF", amount: 12_345, paymentMethod: "Cash", receiptImage: "", notes: "", exchangeRate: 2_000, ...over });
  const rowOf = (id: string) => prisma.companyExpense.findUniqueOrThrow({ where: { id } });

  test("a new General Expense is always stored with the neutral default — a client-sent Decrease is ignored; omitted is the same", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const sent = await ok(A().createCompanyExpense({ ...general({ amount: 12_001 }), balanceEffect: "decrease" } as never));
    assert.equal((await rowOf(sent.id)).balanceEffect, "increase", "no hidden value can reduce a category balance");
    const omitted = await ok(A().createCompanyExpense(general({ amount: 12_002 }) as never));
    assert.equal((await rowOf(omitted.id)).balanceEffect, "increase");
  });

  test("editing keeps what an existing record stored (older data is never rewritten); an Expense Settlement still stores what was chosen", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const old = await ok(A().createCompanyExpense(general({ amount: 12_003 }) as never));
    await prisma.companyExpense.update({ where: { id: old.id }, data: { balanceEffect: "decrease" } }); // as recorded before this change
    const r = await rowOf(old.id);
    await ok(A().updateCompanyExpense({ ...general({ amount: 12_004 }), id: old.id, version: r.version, balanceEffect: "increase" } as never));
    assert.equal((await rowOf(old.id)).balanceEffect, "decrease", "the stored effect of an existing General Expense is untouched by an edit");
    assert.equal((await rowOf(old.id)).amount, 12_004);
    const b = await branch();
    const settle = await ok(A().createCompanyExpense({ ...general({ amount: 12_005, branchId: b.id }), type: "settlement", balanceEffect: "decrease" } as never));
    assert.equal((await rowOf(settle.id)).balanceEffect, "decrease", "the settlement form still carries its own control");
  });

  test("branch-funded and company-cash-funded General Expenses still follow their rules, draft → approve, with the effect field gone", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const b = await branch(), cash0 = await cdf(), bal0 = (await branchBal(b.id)).balanceCdf;
    const draft = await ok(A().createCompanyExpense(general({ amount: 20_001 }) as never)); near(await cdf(), cash0, "a draft moves nothing");
    await ok(A().submitCompanyExpense(draft.id)); await ok(A().approveCompanyExpense(draft.id)); near(await cdf(), cash0 - 20_001, "company cash pays");
    const paid = await ok(A().createCompanyExpense(general({ amount: 20_002, paidByBranchId: b.id }) as never));
    await ok(A().submitCompanyExpense(paid.id)); await ok(A().approveCompanyExpense(paid.id));
    near(await cdf(), cash0 - 20_001, "branch-funded: Available Cash unchanged"); near((await branchBal(b.id)).balanceCdf, bal0 - 20_002, "the selected branch is the funding source");
    assert.equal((await rowOf(paid.id)).balanceEffect, "increase");
  });
});

describe("3. Declarer Statement agrees with the stored charges", () => {
  const buy = async (s: { id: string }, d: { id: string }, p: { id: string; name: string }, date: string, quantity: number, fee: number, unitCost = 1_000, currency = "CDF") =>
    ok(A().createSupplierPurchase({ supplierId: s.id, declarerId: d.id, date, currency, exchangeRate: 2_000, totalAmount: quantity * unitCost, invoiceNumber: "", notes: "", lines: [{ productId: p.id, productName: p.name, quantity, unitCost, declarationFee: fee }] })).then(async (r) => { await prisma.supplierPurchase.update({ where: { id: r.id! }, data: { declarationOnPurchase: false } }); return r; }); // pre-rule purchase: this block checks charges ESTABLISHED BEFORE the 2026-12-03 purchase rule (history is kept)
  const pending = (declarerId: string, lines: { productId: string; quantity: number }[], date: string) => prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "pending", exchangeRate: 2_000, lines: { create: lines.map((l) => ({ ...l, unitCost: 1_000, currency: "CDF" })) } }, include: { lines: true } });
  const send = async (declarerId: string, lines: { productId: string; quantity: number }[], date: string) => { const d = await pending(declarerId, lines, date); await ok(A().approveDeclarerDispatch(d.id)); await prisma.declarerDispatch.update({ where: { id: d.id }, data: { declarationAllocation: (await declarationAllocationFor(prisma, declarerId, d.id)) as never } }); return d; }; // the snapshot the pre-rule approval stored
  const data = (rows: LedgerRow[]) => rows.filter((r): r is Extract<LedgerRow, { kind: "data" }> => r.kind === "data");

  test("several declarers, goods, dispatches, FC / USD and mixed, charged / uncharged: Detailed, Summary and export rows equal the stored dispatch charges and each dispatch's quantities", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const s = await supplier(), d1 = await declarer(), d2 = await declarer(), pA = await product(), pB = await product(), pC = await product();
    // d1: A bought in FC (fee 100) and in USD (fee 2), B in FC (fee 50), C bought with NO declaration value. d2: A only (must never leak into d1).
    await buy(s, d1, pA, "2026-02-01", 10, 100); await buy(s, d1, pA, "2026-02-02", 10, 2, 5, "USD"); await buy(s, d1, pB, "2026-02-03", 20, 50); await buy(s, d1, pC, "2026-02-03", 8, 0);
    await buy(s, d2, pA, "2026-02-01", 30, 777);
    await send(d2.id, [{ productId: pA.id, quantity: 25 }], "2026-02-10");
    // One dispatch mixing FC-charged A, USD-charged A (the second batch), uncharged C and B; and a second dispatch of the leftovers.
    const x = await send(d1.id, [{ productId: pA.id, quantity: 14 }, { productId: pB.id, quantity: 5 }, { productId: pC.id, quantity: 3 }], "2026-02-12");
    const y = await send(d1.id, [{ productId: pA.id, quantity: 6 }], "2026-02-14");
    const stored = ((await getDeclarerCharges([d1.id])).get(d1.id) ?? []);
    const st = (await getDeclarerStatement({ declarerId: d1.id, from: D("2026-01-01"), to: D("2026-03-01") }))!;
    // Every charged unit is in exactly one dispatch row group; nothing of d2 (777) is anywhere.
    const chargedQty = (dispatchId: string) => stored.filter((c) => c.dispatchId === dispatchId).reduce((a, c) => a + c.quantity, 0);
    assert.equal(chargedQty(x.id), 14 + 5, "A (14, FC and USD layers) and B are charged; C had no declaration value"); assert.equal(chargedQty(y.id), 6);
    const cdfStatement = st.statements.find((q) => q.currency === "CDF")!, usdStatement = st.statements.find((q) => q.currency === "USD")!;
    assert.equal(cdfStatement.totalGoodsQuantity, chargedQty(x.id) + chargedQty(y.id)); assert.equal(usdStatement.totalGoodsQuantity, cdfStatement.totalGoodsQuantity);
    // Money: closing balance = opening − Σ charges per ledger currency (native), plus the equivalent rows in the other.
    const nativeTotal = (cur: string) => stored.filter((c) => c.currency === cur).reduce((a, c) => a + c.amount, 0);
    near(cdfStatement.totalGoods, nativeTotal("CDF") + stored.filter((c) => c.currency === "USD").reduce((a, c) => a + (c.exchangeRate ? c.amount * c.exchangeRate : 0), 0), "FC ledger = FC charges + USD charges at their own saved rate");
    for (const view of ["detailed", "summary"] as const) {
      for (const [cur, q] of [["CDF", cdfStatement], ["USD", usdStatement]] as const) {
        const shown = view === "summary" ? summarizeStatement(q) : q;
        const rows = data(buildCrossCurrencyEntityLedgerRows(d1.name, [shown], cur));
        // Nothing of the other declarer (fee 777, 25 dispatched) appears anywhere, in any figure.
        assert.ok(!rows.some((r) => /777/.test(`${r.unitValue} ${r.debit} ${r.credit}`) || r.qtyValue === 25), `${view}/${cur}: no unrelated record`);
        if (view === "summary") {
          const rowX = rows.find((r) => r.reference === shown.rows.find((q2) => q2.txn === `dispatch:${x.id}`)?.reference);
          // The Summary quantity of dispatch X is its CHARGED units: A 10 (FC) + A 4 (USD layer) + B 5 = 19 — never the 3 uncharged C units (that would be 22).
          assert.equal(rowX?.qtyValue, 19, `${cur}: dispatch X summary quantity`);
          const rowY = rows.find((r) => r.reference === shown.rows.find((q2) => q2.txn === `dispatch:${y.id}`)?.reference);
          assert.equal(rowY?.qtyValue, 6, `${cur}: dispatch Y summary quantity`);
        }
      }
    }
    // Detailed and Summary agree: the sum of a dispatch's charged-row quantities (per ledger) equals its Summary quantity.
    for (const q of [cdfStatement, usdStatement]) {
      const detailed = q.rows.filter((r) => r.txn === `dispatch:${x.id}` && !r.unchargedGoods && r.kind === "goods");
      const summaryRow = summarizeStatement(q).rows.find((r) => r.txn === `dispatch:${x.id}`);
      const detailedQty = detailed.reduce((a, r) => a + (r.quantity ?? r.shownGoods?.quantity ?? 0), 0);
      if (summaryRow) near(summaryRow.quantity ?? 0, detailedQty, `Summary = Detailed charged quantity (${q.currency})`);
    }
    // The uncharged units are listed, labelled, and not counted into the charged quantity.
    const uncharged = cdfStatement.rows.concat(usdStatement.rows).filter((r) => r.unchargedGoods);
    assert.ok(uncharged.some((r) => r.quantity === 3 && /no declaration charge/.test(r.description)), "C: 3 units dispatched with no declaration value are listed, flagged");
    // Goods Received rows are kept as information, labelled — and are not charges.
    const received = cdfStatement.rows.filter((r) => /^Goods Received/.test(r.description));
    assert.ok(received.length > 0 && received.every((r) => /^Goods Received — /.test(r.description) && r.debit === 0 && r.credit === 0), "older purchases: information rows, no debit or credit");
    assert.ok(received.every((r) => !/\(|not charged|,/.test(r.description.replace(/ — .*/, ""))), "description is only Goods Received — product");
    // The statement's own money never changes with presentation: closing balance = the canonical balance reader.
    near(cdfStatement.closingBalance, (await getDeclarerBalanceOnly(d1.id))!.balanceCdf);
  });
});

describe("4. Declarer Set New Price", () => {
  test("pure replay: a price event reprices the units on hand from its date, leaves earlier consumption alone, converts other-currency layers only with a saved rate", () => {
    const inflow = (id: string, date: string, qty: number, unit: number, currency = "CDF", rate: number | null = 2_000): FifoInflow => ({ key: id, kind: "purchase", id, date: D(date), createdAt: D(date), quantity: qty, costKnown: true, unitCost: unit, declarationFee: 10, transportCost: 0, currency, exchangeRate: rate, refs: {} });
    const out = (id: string, date: string, qty: number): FifoOutflow => ({ key: id, kind: "dispatch", id, date: D(date), createdAt: D(date), quantity: qty, refs: {} });
    const price = { id: "pr", date: D("2026-03-01"), createdAt: D("2026-03-01"), unitCost: 500, currency: "CDF", exchangeRate: 2_000 };
    const r = replayFifo([inflow("a", "2026-01-01", 10, 100)], [out("e", "2026-02-01", 4), out("l", "2026-03-02", 3)], [price]);
    const early = r.consumptions.find((c) => c.outflowKey === "e")!, late = r.consumptions.find((c) => c.outflowKey === "l")!;
    near(early.landedUnitCost, 110, "dispatched before the price keeps its cost"); near(late.landedUnitCost, 500, "dispatched after consumes the new price");
    near(r.layers[0].remaining, 3); assert.equal(r.remaining, 3);
    // No price events = the replay is byte-for-byte what it was.
    assert.deepEqual(replayFifo([inflow("a", "2026-01-01", 10, 100)], [out("e", "2026-02-01", 4)], []), replayFifo([inflow("a", "2026-01-01", 10, 100)], [out("e", "2026-02-01", 4)]));
    // A USD layer under a CDF price: converted at the price's saved rate; with none, left untouched.
    const usdLayer = inflow("u", "2026-01-01", 2, 1, "USD", 2_000);
    near(replayFifo([usdLayer], [], [price]).layers[0].landedUnitCost, 0.25, "500 FC at 2,000 = $0.25");
    near(replayFifo([usdLayer], [], [{ ...price, exchangeRate: null }]).layers[0].landedUnitCost, 11, "no saved rate on the price: untouched ($1 + $10 fee)");
  });

  test("Set New Price saves, shows after reload, reprices the stock on hand and applies to later dispatches — earlier charges, dispatches, balances and statements do not move", async (t) => {
    if (!ready) return t.skip("not a local test database or the migration is not applied");
    const s = await supplier(), d = await declarer(), p = await product();
    await ok(A().createSupplierPurchase({ supplierId: s.id, declarerId: d.id, date: "2026-02-01", currency: "CDF", exchangeRate: 2_000, totalAmount: 100_000, invoiceNumber: "", notes: "", lines: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 1_000, declarationFee: 100 }] }));
    // An earlier approved dispatch, with its stored cost, charge and statement.
    const first = await prisma.declarerDispatch.create({ data: { declarerId: d.id, date: D("2026-02-10"), status: "pending", exchangeRate: 2_000, lines: { create: [{ productId: p.id, quantity: 30, unitCost: 1_100, currency: "CDF" }] } }, include: { lines: true } });
    await ok(A().approveDeclarerDispatch(first.id));
    const snapshot = async () => ({
      balance: (await getDeclarerBalanceOnly(d.id))!.balanceCdf,
      charges: ((await getDeclarerCharges([d.id])).get(d.id) ?? []).map((c) => [c.dispatchId, c.quantity, c.declarationFee, c.amount]),
      lines: (await prisma.declarerDispatchLine.findMany({ where: { dispatchId: first.id }, select: { unitCost: true, currency: true } })),
      allocation: JSON.stringify((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: first.id } })).declarationAllocation),
      statement: JSON.stringify((await getDeclarerStatement({ declarerId: d.id, from: D("2026-01-01"), to: D("2026-03-01") }))!.statements.map((q) => ({ ...q, rows: q.rows }))),
    });
    const before = await snapshot();
    const rowBefore = (await getDeclarerStockRows(d.id)).find((r) => r.productId === p.id)!;
    near(rowBefore.quantity, 70); near(rowBefore.unitCost, 1_100, "landed cost before");
    // Set the price: 70 units on hand are valued at 1,400 from today.
    await ok(A().setStockPrice({ productId: p.id, declarerId: d.id, unitCost: 1_400, expectedUnitCost: rowBefore.unitCost }));
    const saved = await prisma.stockPriceChange.findFirstOrThrow({ where: { productId: p.id, declarerId: d.id } });
    assert.equal(saved.appliesToStock, true);
    const rowAfter = (await getDeclarerStockRows(d.id)).find((r) => r.productId === p.id)!;   // a fresh read = after a refresh, no cache
    near(rowAfter.unitCost, 1_400, "the price shows after reload"); near(rowAfter.stockValue, 70 * 1_400, "stock on hand valued at the new price");
    // Nothing historical moved.
    assert.deepEqual(await snapshot(), before, "earlier charges, dispatch lines, allocation, balance and the earlier statement are exactly as before");
    // A NEW eligible dispatch uses the new price for Central Stock; its declaration charge is still the purchase's fee, established the usual way.
    const second = await prisma.declarerDispatch.create({ data: { declarerId: d.id, date: saved.date, status: "pending", exchangeRate: 2_000, lines: { create: [{ productId: p.id, quantity: 20, unitCost: 1_100, currency: "CDF" }] } }, include: { lines: true } });
    await ok(A().approveDeclarerDispatch(second.id));
    const line = await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: second.id } });
    near(line.unitCost, 1_400, "the new dispatch records the repriced cost"); assert.equal(line.currency, "CDF");
    const charges = ((await getDeclarerCharges([d.id])).get(d.id) ?? []).filter((c) => c.dispatchId === second.id);
    assert.equal(charges.length, 0, "a dispatch creates no declaration charge at all (the purchase did: 100 × 100 at purchase), whatever the stock price");
    near((await getDeclarerBalanceOnly(d.id))!.balanceCdf, before.balance, "the repriced dispatch moves no Declarer balance");
    // The earlier dispatch is still exactly as it was (no recost, no allocation rewrite), and a second price change is a normal stale-checked event.
    assert.equal((await prisma.declarerDispatchLine.findFirstOrThrow({ where: { dispatchId: first.id } })).unitCost, 1_100);
    await fails(A().setStockPrice({ productId: p.id, declarerId: d.id, unitCost: 1_500, expectedUnitCost: 1_100 }), /changed since/);
    // A price saved BEFORE this rule (appliesToStock false) stays the reference-only figure it was: it never reprices anything.
    const old = await prisma.stockPriceChange.create({ data: { productId: p.id, declarerId: d.id, unitCost: 9_999, currency: "CDF", previousUnitCost: 1, quantity: 1, date: saved.date, appliesToStock: false } });
    const rowLegacy = (await getDeclarerStockRows(d.id)).find((r) => r.productId === p.id)!;
    near(declarerReferencePrice(rowLegacy).unitCost, 9_999, "a legacy price is still the reference figure shown"); near(rowLegacy.stockValue, 50 * 1_400, "…but the stock is still valued by its layers (repriced once, not by the legacy row)");
    await prisma.stockPriceChange.delete({ where: { id: old.id } });
  });
});
