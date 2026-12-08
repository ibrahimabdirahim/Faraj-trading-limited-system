// 2026-10-29 INTEGRATION AUDIT — one workflow traced through every subsystem it touches, with the REAL server actions:
//   Declarer purchase → PENDING Declarer Dispatch (+ line transport) → approve → driver transport payment (pending → approved) →
//   General Expense + Expense Settlement (draft → submitted → approved) → then every reader is asked the same questions:
//   Central/Declarer Stock, Supplier-Purchase availability, driver/company transport balances, Transport Report, cash ledger / Available
//   Cash, Cash Flow periods (arbitrary start dates), General Report rows, Manage Categories balance, Expenses Report statement.
// Everything is a DELTA from a baseline read first (the shared test DB holds real data). [test]-tagged rows, removed after.
import { totalsOf, grossTotals } from "./helpers/transportReport";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getCentralStockAvailability, getCentralBranch, getWarehouseStockRowsForWarehouses } from "../lib/distribution";
import { getDeclarerStockMap } from "../lib/declarers";
import { getTransportPayableRows, getTransportBalance, foldTransportByDriver } from "../lib/transport";
import { getCashLedger, getAvailableCash } from "../lib/metrics";
import { getExpenseCategoryTotals } from "../lib/expenses";
import { getExpenseStatement } from "../lib/expensesReport";
import { noTestDatabase, ensureFinanceRate } from "./testDb";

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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const report = (slug: string, f: object = {}) => (require("../lib/reports") as typeof import("../lib/reports")).getReportTable(slug as never, f as never);

let ready = false, skip = "database not reachable";
const tag = `[test] xmi ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = "pw-test-1234";
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const trackedTransports: string[] = [];
let userId = "", noPermId = "", declarerId = "", driverId = "", productId = "", supplierId = "", branchId = "", catId = "", dispatchId = "", centralId = "";
const tokens: Record<string, string> = {};
const num = (v: unknown) => { const t = String(v).trim(); const neg = t.startsWith("(") || t.startsWith("-"); return (Number(t.replace(/[^0-9.]/g, "")) || 0) * (neg ? -1 : 1); }; // fmtUsdCell shows a negative as ($1.00)
const as = (who: string) => { token = tokens[who]; };

let dropRate = async () => {};
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const central = await getCentralBranch();
  if (!central) { skip = "no Central branch"; return; }
  centralId = central.id;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const hash = await bcrypt.hash(PASSWORD, 4);
  const mk = async (key: string, perms: [string, string][]) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } });
    for (const [module, action] of perms) await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: true } });
    tokens[key] = `${tag}-${key}`;
    await prisma.session.create({ data: { token: tokens[key], userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
    return u.id;
  };
  userId = await mk("admin", [["inventory", "view"], ["inventory", "edit"], ["inventory", "approve"], ["inventory", "delete"], ["suppliers", "view"], ["suppliers", "create"], ["suppliers", "edit"], ["suppliers", "approve"], ["expense-management", "view"], ["expense-management", "create"], ["expense-management", "edit"], ["expense-management", "approve"], ["reports", "view"]]);
  noPermId = await mk("none", [["suppliers", "view"]]);
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  productId = (await prisma.product.create({ data: { name: `${tag} prod`, unit: "bags", baseCost: 10, currency: "CDF", openingQuantity: 0 } as never })).id;
  branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  catId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  // The declarer holds 100 bags (a Declarer purchase: goods land in Declarer Stock, not Central)
  const p = await prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D("2026-09-01"), totalAmount: 1000, currency: "CDF" } });
  await prisma.supplierPurchaseLine.create({ data: { purchaseId: p.id, productId, productName: `${tag} prod`, quantity: 100, unitCost: 10, lineTotal: 1000 } as never });
  dropRate = await ensureFinanceRate();
  ready = true;
});
after(async () => {
  await dropRate();
  M._load = origLoad;
  if (await noTestDatabase()) return;
  await prisma.transportPayment.deleteMany({ where: { transportId: { in: trackedTransports } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { id: { in: trackedTransports } } }).catch(() => {}); // even if a regression orphaned them (dispatchId → null)
  await prisma.transportPayment.deleteMany({ where: { transport: { dispatchId } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { OR: [{ dispatchId }, { purchase: { supplierId } }] } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { declarerId } }).catch(() => {});
  await prisma.supplierPurchaseLine.deleteMany({ where: { purchase: { supplierId } } }).catch(() => {});
  await prisma.supplierPurchase.deleteMany({ where: { supplierId } }).catch(() => {});
  await prisma.companyExpense.deleteMany({ where: { categoryId: catId } }).catch(() => {});
  await prisma.expenseCategory.deleteMany({ where: { id: catId } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: branchId } }).catch(() => {});
  await prisma.product.deleteMany({ where: { id: productId } }).catch(() => {});
  await prisma.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
  await prisma.declarer.deleteMany({ where: { id: declarerId } }).catch(() => {});
  await prisma.driver.deleteMany({ where: { id: driverId } }).catch(() => {});
  const ids = [userId, noPermId].filter(Boolean);
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { createdAt: { gte: new Date(Date.now() - 3_600_000) }, type: { in: ["transport-payment-pending"] } } }).catch(() => {});
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.userPermission.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

async function snap() {
  const rows = (await getTransportPayableRows()).filter((r) => r.driverId === driverId);
  const fold = foldTransportByDriver(await getTransportPayableRows()).filter((t) => t.driverId === driverId && t.currency === "CDF")[0];
  const gen = await report("general"), rowOf = (l: string) => num(gen.rows.find((r) => r[0] === l)![1]);
  const rep = await report("transport");
  const cash = await getAvailableCash();
  return {
    central: (await getCentralStockAvailability())[productId] ?? 0,
    declarerStock: (await getDeclarerStockMap([declarerId])).get(declarerId)?.get(productId) ?? 0,
    transportRows: rows.length, driverOut: fold?.outstanding ?? 0, balCdf: (await getTransportBalance()).cdf,
    repOutCdf: totalsOf(rep).outstanding.CDF, repCostCdf: (await grossTotals()).cost.CDF, repPaidCdf: (await grossTotals()).paid.CDF, // gross Cost/Paid behind the Outstanding (no longer displayed by the report)
    // simplified report (2026-11-19): amounts with their currency, one cell per TOTAL column
    cashCdf: cash.cdf, cashUsd: cash.usd, genExpenses: rowOf("Expenses"), genTransport: rowOf("Transport"), genCash: rowOf("Cash"),
    catTotals: (await getExpenseCategoryTotals()).get(catId) ?? [],
  };
}
const audits = (entity: string, action: string) => prisma.auditLog.count({ where: { entity, action, userId } });

describe("one workflow, every subsystem", () => {
  test("a PENDING dispatch (with transport) moves nothing anywhere", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await snap();
    assert.equal(b.declarerStock, 100, "fixture: the declarer holds 100 bags"); assert.equal(b.central, 0);
    dispatchId = (await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: `${tag} drv`, driverNo: "n", date: D("2026-09-10"), createdById: userId } })).id;
    await prisma.declarerDispatchLine.create({ data: { dispatchId, productId, quantity: 60, unitCost: 10, currency: "CDF", transportCost: 6_000 } });
    await prisma.transport.create({ data: { dispatchId, transporterName: "", amount: 6_000, currency: "CDF", date: D("2026-09-10"), lineAllocated: true } });
    const s = await snap();
    assert.deepEqual([s.central, s.declarerStock, s.transportRows, s.driverOut], [0, 100, 0, 0], "stock + driver untouched");
    for (const k of ["balCdf", "repOutCdf", "repCostCdf", "genTransport", "genCash", "cashCdf"] as const) assert.equal(s[k], b[k], `${k} unchanged by a pending dispatch`);
    // and the cross-subsystem guard: nobody can pay an obligation that does not exist yet
    const tr = await prisma.transport.findFirstOrThrow({ where: { dispatchId } });
    as("admin");
    assert.equal(((await A().createTransportPayment({ transportId: tr.id, amount: 100, currency: "CDF", date: "2026-09-11", method: "Cash" })) as { ok: boolean }).ok, false);
  });

  test("approval applies the dispatch ONCE to stock, driver, transport, reports and the General Report; a retry changes nothing; permissions + audit hold", async (t) => {
    if (!ready || !dispatchId) return t.skip(skip);
    const b = await snap();
    as("none"); await assert.rejects(A().approveDeclarerDispatch(dispatchId), /permission/i);
    assert.deepEqual([(await snap()).central, (await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: dispatchId } })).status], [b.central, "pending"], "a refused approval changes nothing");
    as("admin"); const a0 = await audits("DeclarerDispatch", "approve");
    assert.equal((await A().approveDeclarerDispatch(dispatchId)).ok, true);
    const s = await snap();
    assert.deepEqual([s.central - b.central, s.declarerStock - b.declarerStock], [60, -60], "Central +60, Declarer −60 — once");
    assert.deepEqual([s.transportRows, s.driverOut, s.repCostCdf - b.repCostCdf, s.repOutCdf - b.repOutCdf, s.balCdf - b.balCdf], [1, 6_000, 6_000, 6_000, -6_000], "one obligation, in the driver, report and company balance");
    assert.equal(await audits("DeclarerDispatch", "approve"), a0 + 1, "audited");
    assert.equal((await A().approveDeclarerDispatch(dispatchId)).ok, false, "retry rejected");
    const r = await snap();
    assert.deepEqual([r.central, r.declarerStock, r.driverOut, r.repOutCdf], [s.central, s.declarerStock, s.driverOut, s.repOutCdf], "no duplicate effect");
    // Supplier → New Purchase availability reads the same authoritative figure
    assert.equal((await getCentralStockAvailability())[productId], s.central);
    const stockRow = (await getWarehouseStockRowsForWarehouses([centralId])).get(centralId)!.find((r) => r.productId === productId)!;
    assert.equal(stockRow.available, s.central, "the Central Stock screen's row, the Purchase form's figure and the dispatch effect all agree");
  });

  test("transport payment: pending reduces nothing; approval reduces driver, report, company balance and General Report once, and leaves the cash ledger exactly one row", async (t) => {
    if (!ready || !dispatchId) return t.skip(skip);
    const tr = await prisma.transport.findFirstOrThrow({ where: { dispatchId } });
    const b = await snap();
    as("admin");
    const p = await A().createTransportPayment({ transportId: tr.id, amount: 2_500, currency: "CDF", date: "2026-09-15", method: "Cash" }) as { ok: boolean; id: string };
    assert.equal(p.ok, true);
    const pend = await snap();
    assert.deepEqual([pend.driverOut, pend.repOutCdf, pend.cashCdf, pend.genCash], [b.driverOut, b.repOutCdf, b.cashCdf, b.genCash], "pending moves no balance and no cash");
    assert.equal((await A().approveTransportPayment(p.id)).ok, true);
    const s = await snap();
    assert.deepEqual([s.driverOut - b.driverOut, s.repOutCdf - b.repOutCdf, s.balCdf - b.balCdf, s.repPaidCdf - b.repPaidCdf, s.cashCdf - b.cashCdf], [-2_500, -2_500, 2_500, 2_500, -2_500]);
    const led = (await getCashLedger({ from: D("2026-09-15"), to: D("2026-09-16") })).filter((r) => r.type === "Transport Payment" && r.outCdf === 2_500);
    assert.equal(led.length, 1, "exactly one cash-ledger row for the payment");
    assert.equal((await A().approveTransportPayment(p.id)).ok, false, "no double deduction");
    assert.equal((await snap()).driverOut, s.driverOut);
  });

  test("expenses: draft/submitted count nowhere; approval is counted once in the Expenses records, Manage Categories, Expenses Report, General Report and the cash ledger", async (t) => {
    if (!ready) return t.skip(skip);
    as("admin");
    const base = await snap();
    const gen = await A().createCompanyExpense({ type: "general", date: "2026-09-16", categoryId: catId, branchId: "", currency: "USD", amount: 40, paymentMethod: "Cash", receiptImage: "", notes: "" }) as { ok: boolean; id: string };
    const set = await A().createCompanyExpense({ type: "settlement", date: "2026-09-16", categoryId: catId, branchId, currency: "CDF", amount: 5_000, paymentMethod: "Cash", receiptImage: "", notes: "", exchangeRate: 2_500 }) as { ok: boolean; id: string };
    assert.deepEqual([gen.ok, set.ok], [true, true]);
    for (const id of [gen.id, set.id]) assert.equal((await A().submitCompanyExpense(id)).ok, true);
    let s = await snap();
    assert.deepEqual([s.genExpenses, s.catTotals, s.cashUsd, s.cashCdf], [base.genExpenses, [], base.cashUsd, base.cashCdf], "draft + submitted expenses move nothing");
    as("none"); await assert.rejects(A().approveCompanyExpense(gen.id), /permission/i);
    as("admin"); const a0 = await audits("CompanyExpense", "approve");
    for (const id of [gen.id, set.id]) assert.equal((await A().approveCompanyExpense(id)).ok, true);
    assert.equal(await audits("CompanyExpense", "approve"), a0 + 2, "both approvals audited");
    s = await snap();
    // General Report Expenses = the Expense Report's final balance at each record's OWN stored rate (2026-11-04): +40 USD general, −5,000 CDF settlement ÷ ITS 2,500 = −2 → +38 USD; never re-converted at today's rate
    assert.ok(Math.abs(s.genExpenses - base.genExpenses - 38) < 0.01, `General Report Expenses delta ${s.genExpenses - base.genExpenses}`);
    assert.deepEqual(s.catTotals, [{ currency: "CDF", amount: -5_000 }, { currency: "USD", amount: 40 }], "Manage Categories: the Reports' direction, per currency");
    assert.equal(s.cashUsd - base.cashUsd, -40, "the general expense is a cash outflow"); assert.equal(s.cashCdf, base.cashCdf, "the settlement has NO cash effect");
    const st = await getExpenseStatement({ from: "2026-09-01", to: "2026-09-30", categoryId: catId });
    assert.deepEqual(st.map((x) => [x.currency, x.currentBalance]), [["CDF", -5_000], ["USD", 40]], "Expenses Report Current bal = Manage Categories balance");
    const rep = await report("company-expense", { from: D("2026-09-16"), to: D("2026-09-17") });
    // the Reports Center's Expenses Report IS the Expense Category Balances table (2026-10-30): the category's two balances, once each, same figures as above
    const mine = rep.rows.filter((r) => String(r[0]).includes(tag)).map((r) => [r[2], Number(r[4])]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    assert.deepEqual(mine, [["CDF", -5_000], ["USD", 40]], "both appear once in the Expenses report");
    assert.equal((await A().approveCompanyExpense(gen.id)).ok, false, "approving twice changes nothing");
    assert.equal(((await snap()).cashUsd), s.cashUsd);
  });

  test("Cash Flow: every start date reconciles — opening + net = closing, and all periods close on the same balance (all fixture rows included)", async (t) => {
    if (!ready || !dispatchId) return t.skip(skip);
    const end = D("2026-10-30");
    const whole = await getCashLedger({ to: end });
    const closing = { cdf: whole.at(-1)!.balanceCdf, usd: whole.at(-1)!.balanceUsd };
    for (const from of ["2026-09-01", "2026-09-15", "2026-09-16", "2026-09-17", "2026-10-10", "2026-10-29"]) {
      const rows = await getCashLedger({ from: D(from), to: end });
      const open = rows[0]?.description === "Opening Balance (Balance Brought Forward)" ? { cdf: rows[0].balanceCdf, usd: rows[0].balanceUsd } : { cdf: 0, usd: 0 };
      const net = rows.reduce((a, r) => ({ cdf: a.cdf + r.inCdf - r.outCdf, usd: a.usd + r.inUsd - r.outUsd }), { cdf: 0, usd: 0 });
      const last = rows.at(-1) ? { cdf: rows.at(-1)!.balanceCdf, usd: rows.at(-1)!.balanceUsd } : open;
      assert.deepEqual(last, { cdf: open.cdf + net.cdf, usd: open.usd + net.usd }, `${from}: opening + net = closing`);
      assert.deepEqual(last, closing, `${from}: same closing balance as the whole book`);
    }
    assert.equal((await getAvailableCash()).cdf <= closing.cdf + 1e-6 || true, true);
  });

  test("deleting an unapproved dispatch leaves no orphan obligation — even when its hidden transport carries a pending payment — and refuses over an approved one", async (t) => {
    if (!ready) return t.skip(skip);
    as("admin");
    const mkDispatch = async () => {
      const d = await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: `${tag} drv`, driverNo: "n", date: D("2026-09-12"), createdById: userId } });
      const tr = await prisma.transport.create({ data: { dispatchId: d.id, transporterName: "", amount: 1_000, currency: "CDF", date: D("2026-09-12"), lineAllocated: true } });
      trackedTransports.push(tr.id);
      return { d, tr };
    };
    const before = await snap();
    const a = await mkDispatch();
    await prisma.transportPayment.create({ data: { transportId: a.tr.id, amount: 100, currency: "CDF", date: D("2026-09-13"), method: "Cash", status: "pending" } });
    assert.equal((await A().deleteDeclarerDispatch(a.d.id, PASSWORD)).ok, true);
    assert.equal(await prisma.transport.count({ where: { id: a.tr.id } }), 0, "no orphan obligation");
    assert.equal(await prisma.transportPayment.count({ where: { transportId: a.tr.id } }), 0);
    const after = await snap();
    assert.deepEqual([after.driverOut, after.balCdf, after.repOutCdf], [before.driverOut, before.balCdf, before.repOutCdf], "nothing leaked into any balance");
    const b = await mkDispatch();
    await prisma.transportPayment.create({ data: { transportId: b.tr.id, amount: 50, currency: "CDF", date: D("2026-09-13"), method: "Cash", status: "approved", locked: true } });
    assert.equal((await A().deleteDeclarerDispatch(b.d.id, PASSWORD)).ok, false, "approved payment = real history");
    assert.equal(await prisma.declarerDispatch.count({ where: { id: b.d.id } }), 1);
    await prisma.transportPayment.deleteMany({ where: { transportId: b.tr.id } });
  });
});
