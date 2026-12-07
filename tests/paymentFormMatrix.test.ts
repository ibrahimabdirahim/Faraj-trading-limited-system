// PAYMENT FORM MATRIX: every form that moves company cash or a branch balance, through the real server actions the form calls.
// For each: CDF and USD, with / without a branch, with / without charges, pending, approve, second approve, unapprove, edit + re-approve, delete.
// Real server actions, local test database, own fixtures. No audit entry is deleted.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/db";
import { getAvailableCash, getBranchGoodsBalanceOnly, getCashLedger, getBranchGoodsDetail, getBranchesWithGoodsBalances } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { getManagementSummary } from "../lib/managementSummary";
import { getExpenseReportRows } from "../lib/expensesReport";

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
const tag = `[test] mtx ${Date.now()}`; const PASSWORD = "pw-test-1234";
let ready = false, userId = "", madeCentral = "", madeRate = "", categoryId = "";
const made = { customers: [] as string[], conversions: [] as string[], expenses: [] as string[], declarers: [] as string[], suppliers: [] as string[], products: [] as string[], branches: [] as string[], drivers: [] as string[], transports: [] as string[] };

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
    const mine = { branchId: { in: made.branches } };
    const branchTx = [...await prisma.branchPayment.findMany({ where: mine, select: { id: true } }), ...await prisma.branchCashGiven.findMany({ where: mine, select: { id: true } }), ...await prisma.branchToBranchPayment.findMany({ where: { fromBranchId: { in: made.branches } }, select: { id: true } }), ...await prisma.driverPayment.findMany({ where: { driverId: { in: made.drivers } }, select: { id: true } })];
    await prisma.companyExpense.deleteMany({ where: { OR: [{ sourceId: { in: branchTx.map((p) => p.id) } }, { id: { in: made.expenses } }] } });
    await prisma.branchPayment.deleteMany({ where: mine }); await prisma.branchCashGiven.deleteMany({ where: mine }); await prisma.branchToBranchPayment.deleteMany({ where: { fromBranchId: { in: made.branches } } }); await prisma.dailyReport.deleteMany({ where: mine });
    await prisma.customerPayment.deleteMany({ where: { customerId: { in: made.customers } } }); await prisma.customer.deleteMany({ where: { id: { in: made.customers } } });
    await prisma.currencyConversion.deleteMany({ where: { id: { in: made.conversions } } });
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
const branch = async () => { const b = await prisma.branch.create({ data: { name: name("branch"), type: "branch" } }); made.branches.push(b.id); return b; };
const driverFor = async () => { const d = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(d.id); return d; };
const obligation = async (amount = 100_000, currency = "CDF") => { const t = await prisma.transport.create({ data: { amount, currency, date: D("2026-03-01"), transporterName: name("carrier") } }); made.transports.push(t.id); return t; };
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);

const RATE = 2_000;
type Cur = "CDF" | "USD";
type Ctx = { a: string; b: string; payee: Record<string, string> };
type Case = { cur: Cur; branch: boolean; charges: number; amount: number };
// Expected movement. cash = company Available Cash; A = the selected / sending branch's balance; B = the receiving branch. Each is [CDF view, USD view].
type Fx = { cash: [number, number]; A: [number, number]; B: [number, number] };
const own = (c: Cur, n: number): [number, number] => (c === "CDF" ? [n, 0] : [0, n]);                 // moves one currency only
const both = (c: Cur, n: number): [number, number] => (c === "CDF" ? [n, n / RATE] : [n * RATE, n]); // a branch balance at the record's own rate
const zero: [number, number] = [0, 0];
const add = (x: [number, number], y: [number, number]): [number, number] => [x[0] + y[0], x[1] + y[1]];
const two = (c: Cur, n: number) => ({ amountCdf: c === "CDF" ? n : 0, amountUsd: c === "USD" ? n : 0 });
type R = { ok: boolean; error?: string; id?: string };
type Form = {
  name: string; table: string; branch: "optional" | "required" | "label" | "none"; charges: boolean;
  setup: () => Promise<Record<string, string>>;
  input: (c: Case, x: Ctx) => Record<string, unknown>;
  create: (i: never) => Promise<unknown>; update: (i: never) => Promise<unknown>; approve: (id: string) => Promise<unknown>; unapprove: (id: string) => Promise<unknown>; remove: (id: string) => Promise<unknown>;
  submit?: (id: string) => Promise<unknown>;
  expect: (c: Case) => Fx;
};
const meta = { date: "2026-03-04", method: "Cash", referenceNumber: "", notes: "matrix" };
const charge = (c: Case) => ({ charges: c.charges, chargesCurrency: c.cur });
const paidOut = (c: Case): Fx => c.branch ? { cash: zero, A: both(c.cur, -(c.amount + c.charges)), B: zero } : { cash: own(c.cur, -(c.amount + c.charges)), A: zero, B: zero };
const paidOutOwnCurrency = (c: Case): Fx => c.branch ? { cash: zero, A: own(c.cur, -(c.amount + c.charges)), B: zero } : { cash: own(c.cur, -(c.amount + c.charges)), A: zero, B: zero };
const incoming = (c: Case): Fx => ({ cash: own(c.cur, c.amount), A: zero, B: zero });

const forms: Form[] = [
  { name: "Pay Supplier", table: "supplierPayment", branch: "optional", charges: true,
    setup: async () => ({ supplierId: (await supplier()).id }),
    input: (c, x) => ({ ...x.payee, ...meta, ...two(c.cur, c.amount), ...charge(c), exchangeRate: RATE, branchId: c.branch ? x.a : undefined }),
    create: (i) => A().createSupplierPayment(i), update: (i) => A().updateSupplierPayment(i), approve: (id) => A().approveSupplierPayment(id), unapprove: (id) => A().unapproveSupplierPayment(id), remove: (id) => A().deleteSupplierPayment(id, PASSWORD), expect: paidOut },
  { name: "Receive Cash from Supplier", table: "supplierPayment", branch: "label", charges: false,
    setup: async () => ({ supplierId: (await supplier()).id }),
    input: (c, x) => ({ ...x.payee, ...meta, ...two(c.cur, c.amount), charges: 999, kind: "receive_cash", exchangeRate: RATE, branchId: c.branch ? x.a : undefined }),
    create: (i) => A().createSupplierPayment(i), update: (i) => A().updateSupplierPayment(i), approve: (id) => A().approveSupplierPayment(id), unapprove: (id) => A().unapproveSupplierPayment(id), remove: (id) => A().deleteSupplierPayment(id, PASSWORD), expect: incoming },
  { name: "Pay Declarer", table: "declarerPayment", branch: "optional", charges: true,
    setup: async () => ({ declarerId: (await declarer()).id }),
    input: (c, x) => ({ ...x.payee, ...meta, ...two(c.cur, c.amount), ...charge(c), exchangeRate: RATE, branchId: c.branch ? x.a : undefined }),
    create: (i) => A().createDeclarerPayment(i), update: (i) => A().updateDeclarerPayment(i), approve: (id) => A().approveDeclarerPayment(id), unapprove: (id) => A().unapproveDeclarerPayment(id), remove: (id) => A().deleteDeclarerPayment(id, PASSWORD), expect: paidOut },
  { name: "Pay Transport (obligation)", table: "transportPayment", branch: "optional", charges: true,
    setup: async () => ({}),
    input: (c, x) => ({ ...x.payee, ...meta, amount: c.amount, currency: c.cur, charges: c.charges, branchId: c.branch ? x.a : null }),
    create: async (i: Record<string, unknown>) => A().createTransportPayment({ ...i, branchId: (i.branchId as string) ?? undefined, transportId: (await obligation(1_000_000, i.currency as string)).id } as never),
    update: (i) => A().updateTransportPayment(i), approve: (id) => A().approveTransportPayment(id), unapprove: (id) => A().unapproveTransportPayment(id), remove: (id) => A().deleteTransportPayment(id, PASSWORD), expect: paidOutOwnCurrency },
  { name: "Pay Transport (Other driver payment)", table: "driverPayment", branch: "optional", charges: true,
    setup: async () => ({ driverId: (await driverFor()).id }),
    input: (c, x) => ({ ...x.payee, ...meta, amount: c.amount, currency: c.cur, charges: c.charges, branchId: c.branch ? x.a : null }),
    create: (i: Record<string, unknown>) => A().createDriverPayment({ ...i, branchId: (i.branchId as string) ?? undefined } as never),
    update: (i) => A().updateDriverPayment(i), approve: (id) => A().approveDriverPayment(id), unapprove: (id) => A().unapproveDriverPayment(id), remove: (id) => A().deleteDriverPayment(id, PASSWORD), expect: paidOutOwnCurrency },
  { name: "General Expense", table: "companyExpense", branch: "optional", charges: false,
    setup: async () => ({}),
    input: (c, x) => ({ type: "general", date: meta.date, categoryId, branchId: "", currency: c.cur, amount: c.amount, paymentMethod: "Cash", receiptImage: "", notes: "", exchangeRate: RATE, description: "matrix", balanceEffect: "increase", paidByBranchId: c.branch ? x.a : "" }),
    create: async (i) => { const r = (await A().createCompanyExpense(i)) as R; if (r.id) made.expenses.push(r.id); return r; }, update: (i) => A().updateCompanyExpense(i), submit: (id) => A().submitCompanyExpense(id), approve: (id) => A().approveCompanyExpense(id), unapprove: (id) => A().unapproveCompanyExpense(id), remove: (id) => A().deleteCompanyExpense(id, PASSWORD), expect: paidOut },
  { name: "Expense Settlement", table: "companyExpense", branch: "required", charges: false,
    setup: async () => ({}),
    input: (c, x) => ({ type: "settlement", date: meta.date, categoryId, branchId: x.a, currency: c.cur, amount: c.amount, paymentMethod: "Cash", receiptImage: "", notes: "", exchangeRate: RATE, description: "matrix", balanceEffect: "increase" }),
    create: async (i) => { const r = (await A().createCompanyExpense(i)) as R; if (r.id) made.expenses.push(r.id); return r; }, update: (i) => A().updateCompanyExpense(i), submit: (id) => A().submitCompanyExpense(id), approve: (id) => A().approveCompanyExpense(id), unapprove: (id) => A().unapproveCompanyExpense(id), remove: (id) => A().deleteCompanyExpense(id, PASSWORD),
    expect: (c) => ({ cash: zero, A: both(c.cur, c.amount), B: zero }) },
  { name: "Customer Receive Payment", table: "customerPayment", branch: "label", charges: false,
    setup: async () => { const cu = await prisma.customer.create({ data: { name: name("cust") } }); made.customers.push(cu.id); return { customerId: cu.id }; },
    input: (c, x) => ({ ...x.payee, ...meta, ...two(c.cur, c.amount), exchangeRate: RATE, branchId: c.branch ? x.a : undefined }),
    create: (i) => A().createCustomerPayment(i), update: (i) => A().updateCustomerPayment(i), approve: (id) => A().approveCustomerPayment(id), unapprove: (id) => A().unapproveCustomerPayment(id), remove: (id) => A().deleteCustomerPayment(id, PASSWORD), expect: incoming },
  { name: "Cash Collection", table: "branchPayment", branch: "required", charges: true,
    setup: async () => ({}),
    input: (c, x) => ({ ...meta, ...two(c.cur, c.amount), ...charge(c), exchangeRate: RATE, branchId: x.a }),
    create: (i) => A().createBranchPayment(i), update: (i) => A().updateBranchPayment(i), approve: (id) => A().approveBranchPayment(id), unapprove: (id) => A().unapproveBranchPayment(id), remove: (id) => A().deleteBranchPayment(id, PASSWORD),
    // The branch sends the money: the company receives the amount; the branch's account is credited with the amount and the charge it paid.
    expect: (c) => ({ cash: own(c.cur, c.amount), A: add(both(c.cur, -c.amount), both(c.cur, -c.charges)), B: zero }) },
  { name: "Give Cash", table: "branchCashGiven", branch: "required", charges: true,
    setup: async () => ({}),
    input: (c, x) => ({ ...meta, ...two(c.cur, c.amount), ...charge(c), exchangeRate: RATE, branchId: x.a }),
    create: (i) => A().createBranchCashGiven(i), update: (i) => A().updateBranchCashGiven(i), approve: (id) => A().approveBranchCashGiven(id), unapprove: (id) => A().unapproveBranchCashGiven(id), remove: (id) => A().deleteBranchCashGiven(id, PASSWORD),
    // The company sends: it pays amount and charge; the receiving branch owes the amount only.
    expect: (c) => ({ cash: own(c.cur, -(c.amount + c.charges)), A: both(c.cur, c.amount), B: zero }) },
  { name: "Branch to Branch Payment", table: "branchToBranchPayment", branch: "required", charges: true,
    setup: async () => ({}),
    input: (c, x) => ({ ...meta, ...two(c.cur, c.amount), ...charge(c), exchangeRate: RATE, fromBranchId: x.a, toBranchId: x.b }),
    create: (i) => A().createBranchToBranchPayment(i), update: (i) => A().updateBranchToBranchPayment(i), approve: (id) => A().approveBranchToBranchPayment(id), unapprove: (id) => A().unapproveBranchToBranchPayment(id), remove: (id) => A().deleteBranchToBranchPayment(id, PASSWORD),
    expect: (c) => ({ cash: zero, A: add(both(c.cur, -c.amount), both(c.cur, -c.charges)), B: both(c.cur, c.amount) }) },
];

const snap = async (x: Ctx): Promise<Fx> => {
  const [cash, a, b] = await Promise.all([getAvailableCash(), getBranchGoodsBalanceOnly(x.a), getBranchGoodsBalanceOnly(x.b)]);
  return { cash: [cash.cdf, cash.usd], A: [a.balanceCdf, a.balanceUsd], B: [b.balanceCdf, b.balanceUsd] };
};
const moved = async (x: Ctx, from: Fx, want: Fx | null, msg: string) => {
  const now = await snap(x);
  for (const k of ["cash", "A", "B"] as const) for (const i of [0, 1] as const) near(now[k][i] - from[k][i], want ? want[k][i] : 0, `${msg} · ${k} ${i ? "USD" : "CDF"}`);
};

// How many company-cash and branch-ledger lines one approval must add: the principal and the charge each appear exactly ONCE, in exactly one place.
const linesFor = (f: Form, c: Case) => {
  const fee = c.charges > 0 ? 1 : 0;
  const optional = ["supplierPayment", "declarerPayment", "transportPayment", "driverPayment"].includes(f.table) && f.branch === "optional" || f.name === "General Expense";
  if (optional) return c.branch ? { cash: 0, A: 1 + fee, B: 0 } : { cash: 1 + fee, A: 0, B: 0 };
  if (f.branch === "label") return { cash: 1, A: 0, B: 0 };
  if (f.name === "Expense Settlement") return { cash: 0, A: 1, B: 0 };
  if (f.name === "Cash Collection") return { cash: 1, A: 1 + fee, B: 0 };
  if (f.name === "Give Cash") return { cash: 1 + fee, A: 1, B: 0 };
  return { cash: 0, A: 1 + fee, B: 1 }; // Branch to Branch
};
const cashBook = async () => {
  const rows = (await getCashLedger({})).filter((r) => r.type !== "Opening Balance");
  return { count: rows.length, cdf: rows.reduce((a, r) => a + r.inCdf - r.outCdf, 0), usd: rows.reduce((a, r) => a + r.inUsd - r.outUsd, 0) };
};
// Every screen that shows these movements, against the same expectation.
const readersAgree = async (f: Form, c: Case, x: Ctx, id: string, book: Awaited<ReturnType<typeof cashBook>>, summaryCash: { cdf: number; usd: number }, want: Fx) => {
  const lines = linesFor(f, c), now = await cashBook(), summary = (await getManagementSummary()).cash;
  assert.equal(now.count - book.count, lines.cash, "company cash ledger: one line per movement");
  near(now.cdf - book.cdf, want.cash[0], "cash ledger CDF"); near(now.usd - book.usd, want.cash[1], "cash ledger USD");
  near(summary.cdf - summaryCash.cdf, want.cash[0], "dashboard summary cash CDF"); near(summary.usd - summaryCash.usd, want.cash[1], "dashboard summary cash USD");
  const list = await getBranchesWithGoodsBalances([x.a, x.b]);
  for (const [key, branchId] of [["A", x.a], ["B", x.b]] as const) {
    const balance = await getBranchGoodsBalanceOnly(branchId), detail = (await getBranchGoodsDetail(branchId))!, row = list.find((r) => r.id === branchId)!;
    const statement = (await getBranchStatement({ branchId, from: D("2026-03-01"), to: D("2026-04-01") }))!;
    for (const cur of ["CDF", "USD"] as const) {
      const expected = cur === "CDF" ? balance.balanceCdf : balance.balanceUsd;
      near(cur === "CDF" ? detail.balanceCdf : detail.balanceUsd, expected, `branch popup ${key} ${cur}`);
      near(cur === "CDF" ? row.balanceCdf : row.balanceUsd, expected, `branch list ${key} ${cur}`);
      const st = statement.statements.find((t) => t.currency === cur);
      near(st?.closingBalance ?? 0, expected, `branch statement closing ${key} ${cur}`);
      const moves = want[key][cur === "CDF" ? 0 : 1] !== 0;
      if (moves) assert.equal(st?.rows.filter((r) => r.debit || r.credit).length, lines[key], `branch statement ${key} ${cur}: one line per movement`);
    }
  }
  const own = await prisma.companyExpense.findMany({ where: { OR: [{ sourceId: id }, { id }], status: "approved" }, select: { id: true } });
  const report = await getExpenseReportRows({ from: "2026-03-01", to: "2026-03-31", type: "all" });
  for (const e of own) assert.equal(report.filter((r) => r.id === e.id).length, 1, "expense report: listed once");
};

for (const f of forms) describe(f.name, () => {
  const branches = f.branch === "required" ? [true] : [true, false];
  for (const cur of ["CDF", "USD"] as const) for (const withBranch of branches) for (const fee of f.charges ? [false, true] : [false]) {
    test(`${cur} · ${withBranch ? "branch" : "no branch"} · ${fee ? "amount + charges" : "amount only"}: approve once, reverse, edit, delete`, async (t) => {
      if (!ready) return t.skip("not a local test database");
      const x: Ctx = { a: (await branch()).id, b: (await branch()).id, payee: await f.setup() };
      const unique = ++n; // a different amount per case, so the duplicate-submission guard never mistakes one case for another
      const amount = (cur === "CDF" ? 100_000 : 80) + unique, charges = fee ? (cur === "CDF" ? 7_000 : 3) : 0;
      const c: Case = { cur, branch: withBranch, charges, amount };
      const from = await snap(x);
      const created = await ok(f.create(f.input(c, x) as never)); const id = created.id;
      const book = await cashBook(), summaryCash = (await getManagementSummary()).cash;
      const version = async () => (await (prisma as never as Record<string, { findUniqueOrThrow: (a: object) => Promise<{ version: number }> }>)[f.table].findUniqueOrThrow({ where: { id } })).version;
      await moved(x, from, null, "pending moves nothing");
      if (f.submit) await ok(f.submit(id));
      await ok(f.approve(id));
      await moved(x, from, f.expect(c), "approved");
      await readersAgree(f, c, x, id, book, summaryCash, f.expect(c));
      assert.equal(((await f.approve(id)) as R).ok, false, "a second approval is refused");
      await moved(x, from, f.expect(c), "no duplicate deduction");
      assert.equal((await prisma.companyExpense.count({ where: { sourceId: id } })), charges > 0 ? 1 : 0, "at most one charge record");
      await ok(f.unapprove(id));
      await moved(x, from, null, "reversed");
      // Edit while pending (amount and charge), approve again: only the new figures apply.
      if (f.table === "companyExpense") await ok(A().rejectCompanyExpense(id, "matrix")); // an expense is edited from rejected / draft
      const edited: Case = { ...c, amount: amount * 2 + 1, charges: charges * 2 };
      const partial = f.table === "transportPayment" ? { transportId: undefined, currency: undefined } : {};
      await ok(f.update({ ...f.input(edited, x), ...partial, id, version: await version() } as never));
      if (f.submit) await ok(f.submit(id));
      await ok(f.approve(id));
      await moved(x, from, f.expect(edited), "re-approved after edit");
      assert.equal((await prisma.companyExpense.count({ where: { sourceId: id } })), charges > 0 ? 1 : 0, "the same charge record is reused");
      // An expense is deleted while approved (the app does not delete a submitted one); every payment is unapproved first.
      if (f.table !== "companyExpense") await ok(f.unapprove(id));
      await ok(f.remove(id));
      await moved(x, from, null, "deleted");
      assert.equal((await prisma.companyExpense.count({ where: { sourceId: id } })), 0, "no charge record left behind");
    });
  }
});

describe("Currency Conversion (company cash only: no branch, no charges)", () => {
  for (const type of ["CDF_TO_USD", "USD_TO_CDF"] as const) test(`${type}: approve once, reverse, edit, delete`, async (t) => {
    if (!ready) return t.skip("not a local test database");
    const x: Ctx = { a: (await branch()).id, b: (await branch()).id, payee: {} };
    const input = (n: number) => ({ date: meta.date, type, amount: type === "CDF_TO_USD" ? n * RATE : n, exchangeRate: RATE, convertedAmount: type === "CDF_TO_USD" ? n : n * RATE, notes: "matrix" });
    const effect = (n: number): Fx => ({ cash: type === "CDF_TO_USD" ? [-n * RATE, n] : [n * RATE, -n], A: zero, B: zero });
    const from = await snap(x);
    await ok(A().createCurrencyConversion(input(10)));
    const row = await prisma.currencyConversion.findFirstOrThrow({ where: { createdById: userId, type }, orderBy: { createdAt: "desc" } }); made.conversions.push(row.id);
    const version = async () => (await prisma.currencyConversion.findUniqueOrThrow({ where: { id: row.id } })).version;
    await moved(x, from, null, "pending");
    await ok(A().approveCurrencyConversion(row.id)); await moved(x, from, effect(10), "approved");
    assert.equal(((await A().approveCurrencyConversion(row.id)) as R).ok, false); await moved(x, from, effect(10), "no duplicate");
    await ok(A().unapproveCurrencyConversion(row.id)); await moved(x, from, null, "reversed");
    await ok(A().updateCurrencyConversion({ ...input(20), id: row.id, version: await version() }));
    await ok(A().approveCurrencyConversion(row.id)); await moved(x, from, effect(20), "edited");
    await ok(A().unapproveCurrencyConversion(row.id)); await ok(A().deleteCurrencyConversion(row.id, "matrix")); await moved(x, from, null, "deleted");
  });
});

describe("Cancel (General Expense and Expense Settlement only: no payment form has a cancel action)", () => {
  for (const f of forms.filter((x) => x.table === "companyExpense")) for (const submitted of [false, true]) test(`${f.name}: cancelling a ${submitted ? "submitted" : "draft"} record moves nothing; an approved one is refused`, async (t) => {
    if (!ready) return t.skip("not a local test database");
    const x: Ctx = { a: (await branch()).id, b: (await branch()).id, payee: {} };
    const c: Case = { cur: "CDF", branch: true, charges: 0, amount: 300_000 + ++n };
    const from = await snap(x);
    const first = await ok(f.create(f.input(c, x) as never));
    if (submitted) await ok(f.submit!(first.id));
    await ok(A().cancelCompanyExpense(first.id, "matrix"));
    await moved(x, from, null, "cancelled");
    assert.equal(((await f.approve(first.id)) as R).ok, false, "a cancelled record cannot be approved");
    await moved(x, from, null, "still nothing");
    const second = await ok(f.create(f.input({ ...c, amount: c.amount + 1 }, x) as never));
    await ok(f.submit!(second.id)); await ok(f.approve(second.id));
    await fails(A().cancelCompanyExpense(second.id, "matrix"), /unapprove/i);
    await moved(x, from, f.expect({ ...c, amount: c.amount + 1 }), "approved stays applied");
    await ok(f.remove(second.id)); await ok(f.remove(first.id));
    await moved(x, from, null, "deleted");
  });
});

describe("Both currencies in one payment (forms that take CDF and USD together)", () => {
  for (const f of forms.filter((x) => !["transportPayment", "driverPayment", "companyExpense"].includes(x.table))) for (const feeCur of ["CDF", "USD"] as const) test(`${f.name}: charge in ${feeCur}`, async (t) => {
    if (!ready) return t.skip("not a local test database");
    const x: Ctx = { a: (await branch()).id, b: (await branch()).id, payee: await f.setup() };
    const cdfPart = 90_000 + ++n, usdPart = 40 + n, fee = f.charges ? (feeCur === "CDF" ? 6_000 : 4) : 0;
    const withBranch = f.branch !== "label";
    const input = { ...f.input({ cur: "CDF", branch: withBranch, charges: fee, amount: cdfPart }, x), amountCdf: cdfPart, amountUsd: usdPart, chargesCurrency: feeCur };
    // Each leg of the amount, then the charge in its own currency, through the same expectation the single-currency cases use.
    const legs = [f.expect({ cur: "CDF", branch: withBranch, charges: 0, amount: cdfPart }), f.expect({ cur: "USD", branch: withBranch, charges: 0, amount: usdPart })];
    const withFee = f.expect({ cur: feeCur, branch: withBranch, charges: fee, amount: 0 });
    const want: Fx = { cash: zero, A: zero, B: zero };
    for (const part of [...legs, withFee]) for (const k of ["cash", "A", "B"] as const) want[k] = add(want[k], part[k]);
    const from = await snap(x);
    const id = (await ok(f.create(input as never))).id;
    await ok(f.approve(id)); await moved(x, from, want, "approved");
    await ok(f.unapprove(id)); await moved(x, from, null, "reversed");
    await ok(f.remove(id)); assert.equal(await prisma.companyExpense.count({ where: { sourceId: id } }), 0);
  });
});

describe("Branch authorization on approve, unapprove and delete", () => {
  const cases = forms.filter((f) => ["supplierPayment", "declarerPayment", "transportPayment", "driverPayment", "branchPayment", "branchCashGiven", "branchToBranchPayment"].includes(f.table) && f.branch !== "label");
  for (const f of cases) test(`${f.name}: a user assigned to another branch is refused`, async (t) => {
    if (!ready) return t.skip("not a local test database");
    const x: Ctx = { a: (await branch()).id, b: (await branch()).id, payee: await f.setup() };
    const elsewhere = (await branch()).id;
    const role = await prisma.role.findFirstOrThrow({ where: { key: "accountant" } }).catch(() => prisma.role.findFirstOrThrow({ where: { key: { notIn: ["general_admin", "super_admin", "admin", "owner", "branch_manager"] } } }));
    const grants = ["suppliers", "branches"].flatMap((module) => ["view", "create", "edit", "approve", "delete"].map((action) => ({ module, action, allowed: true })));
    const u = await prisma.user.create({ data: { name: name("restricted"), email: `r${Date.now()}${n}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, branches: { create: [{ branchId: elsewhere }] }, permissions: { create: grants } } });
    const session = name("session"); await prisma.session.create({ data: { token: session, userId: u.id, expiresAt: new Date(Date.now() + 600_000) } });
    const admin = token;
    const refused = async (p: Promise<unknown>, step: string) => { const r = (await p) as R; assert.equal(r.ok, false, `${step} must be refused`); assert.match(r.error ?? "", /not assigned/i, step); };
    try {
      const c: Case = { cur: "CDF", branch: true, charges: 1_000, amount: 50_000 + n };
      const from = await snap(x);
      const id = (await ok(f.create(f.input(c, x) as never))).id;
      token = session; await refused(f.approve(id), "approve"); await refused(f.remove(id), "delete");
      await moved(x, from, null, "nothing moved");
      token = admin; await ok(f.approve(id));
      token = session; await refused(f.unapprove(id), "unapprove");
      await moved(x, from, f.expect(c), "still applied");
      token = admin; await ok(f.unapprove(id)); await ok(f.remove(id));
    } finally {
      token = admin;
      await prisma.session.deleteMany({ where: { userId: u.id } }); await prisma.user.delete({ where: { id: u.id } });
    }
  });
});

describe("Other routes that approve or delete payments", () => {
  test("approving a Daily Report books the linked Cash Collection's charge; unlocking reverses it", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const f = forms.find((x) => x.name === "Cash Collection")!;
    const x: Ctx = { a: (await branch()).id, b: (await branch()).id, payee: {} };
    const c: Case = { cur: "CDF", branch: true, charges: 2_500, amount: 60_000 + ++n };
    const from = await snap(x);
    const id = (await ok(f.create(f.input(c, x) as never))).id;
    const reportId = (await prisma.branchPayment.findUniqueOrThrow({ where: { id } })).dailyReportId!;
    assert.ok(reportId, "the collection is linked to a Daily Report");
    for (const round of [1, 2]) {
      await ok(A().approveReport(reportId));
      await moved(x, from, f.expect(c), `report approved (${round})`);
      const charge = await prisma.companyExpense.findMany({ where: { sourceId: id } });
      assert.equal(charge.length, 1); assert.equal(charge[0].status, "approved"); assert.equal(charge[0].paidByBranchId, x.a);
      await ok(A().unlockReport(reportId));
      await moved(x, from, null, `report unlocked (${round})`);
    }
    await ok(A().deleteBranchPayment(id, PASSWORD));
    assert.equal(await prisma.companyExpense.count({ where: { sourceId: id } }), 0);
  });
  test("the paying branch must be a real branch, checked on the server", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const warehouse = (await prisma.branch.findFirstOrThrow({ where: { type: "warehouse" } })).id;
    const money = { ...meta, amountCdf: 1_000 + ++n, amountUsd: 0, exchangeRate: RATE, branchId: warehouse };
    await fails(A().createSupplierPayment({ ...money, supplierId: (await supplier()).id } as never), /valid branch/i);
    await fails(A().createDeclarerPayment({ ...money, declarerId: (await declarer()).id } as never), /valid branch/i);
  });
  test("deleting a Declarer Dispatch takes its pending transport payment's charge record with it", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const decl = await declarer(), tr = await obligation(500_000);
    const dispatch = await prisma.declarerDispatch.create({ data: { declarerId: decl.id, date: D("2026-03-01"), status: "approved" } });
    await prisma.transport.update({ where: { id: tr.id }, data: { dispatchId: dispatch.id } });
    const id = (await ok(A().createTransportPayment({ transportId: tr.id, amount: 1_000 + ++n, currency: "CDF", date: meta.date, charges: 100 } as never))).id;
    await ok(A().approveTransportPayment(id)); await ok(A().unapproveTransportPayment(id));
    assert.equal(await prisma.companyExpense.count({ where: { sourceId: id } }), 1);
    await prisma.declarerDispatch.update({ where: { id: dispatch.id }, data: { status: "pending", locked: false } });
    await ok(A().deleteDeclarerDispatch(dispatch.id, PASSWORD));
    assert.equal(await prisma.companyExpense.count({ where: { sourceId: id } }), 0);
  });
  test("a branch with payment history cannot be hard-deleted", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const b = (await branch()).id;
    await ok(A().createBranchCashGiven({ ...meta, amountCdf: 1_000 + ++n, amountUsd: 0, exchangeRate: RATE, branchId: b } as never));
    const r = await A().getBranchDeletionPreview(b);
    assert.ok(r.ok && r.preview.hasDependents && r.preview.dependents.some((d) => d.label === "Give Cash records"));
  });
  test("the financial reset removes supplier payment charges with the payments (source check; never run here)", () => {
    const source = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
    assert.ok(source.includes('removeAllChargeExpenses(tx, "supplierPayment")'));
  });
  test("every approval books its charge through the one funding rule", () => {
    const source = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
    for (const t of ["supplierPayment", "declarerPayment", "transportPayment", "driverPayment", "branchCashGiven", "branchToBranchPayment"]) assert.ok(source.includes(`chargeFundingFor("${t}", current)`), t);
    assert.ok(source.includes("syncCashCollectionCharge(tx, current,"));
    assert.equal(source.match(/syncPaymentChargeExpense\(tx, \{/g)?.length, 6);
  });
});

describe("every form is connected to the handler tested above", () => {
  const wiring: [string, string[]][] = [
    ["suppliers/PaySupplierForm", ["createSupplierPayment", "updateSupplierPayment"]], ["suppliers/PayDeclarerForm", ["createDeclarerPayment", "updateDeclarerPayment"]],
    ["suppliers/RecordTransportPaymentForm", ["createTransportPayment", "updateTransportPayment"]], ["suppliers/PayTransportButton", ["createTransportPayment", "createDriverPayment"]],
    ["suppliers/EditDriverPaymentButton", ["updateDriverPayment"]], ["expenses/NewExpenseForm", ["createCompanyExpense", "updateCompanyExpense"]],
    ["customers/ReceiveCustomerPaymentForm", ["createCustomerPayment", "updateCustomerPayment"]], ["branches/accounts/RecordBranchPaymentForm", ["createBranchPayment", "createBranchCashGiven", "updateBranchPayment", "updateBranchCashGiven"]],
    ["branches/accounts/RecordBranchToBranchPaymentForm", ["createBranchToBranchPayment", "updateBranchToBranchPayment"]],
    ["finance/AddConvertedUsdForm", ["createCurrencyConversion"]], ["finance/EditConversionForm", ["updateCurrencyConversion"]],
  ];
  for (const [file, actions] of wiring) test(file, () => {
    const source = readFileSync(new URL(`../components/${file}.tsx`, import.meta.url), "utf8");
    for (const action of actions) assert.match(source, new RegExp(`\\b${action}\\(`));
  });
  test("every payment EDIT form reloads the saved record each time it is opened", () => {
    for (const file of ["suppliers/PaySupplierForm", "suppliers/PayDeclarerForm", "suppliers/EditDriverPaymentButton", "customers/ReceiveCustomerPaymentForm", "branches/accounts/RecordBranchPaymentForm", "branches/accounts/RecordBranchToBranchPaymentForm", "finance/EditConversionForm", "finance/OpeningBalanceForm"]) {
      const source = readFileSync(new URL(`../components/${file}.tsx`, import.meta.url), "utf8");
      assert.match(source, /const openForm = \(\) => \{/, file); assert.doesNotMatch(source, /onClick=\{\(\) => setOpen\(true\)\}/, file);
    }
  });
  test("Edit Conversion recalculates the converted amount when direction, amount or rate change", () => {
    const source = readFileSync(new URL("../components/finance/EditConversionForm.tsx", import.meta.url), "utf8");
    for (const call of ['recompute("CDF_TO_USD", amount, exchangeRate)', 'recompute("USD_TO_CDF", amount, exchangeRate)', "recompute(type, e.target.value, exchangeRate)", "recompute(type, amount, e.target.value)", "if (convertedTouched) return;"]) assert.ok(source.includes(call), call);
  });
});
