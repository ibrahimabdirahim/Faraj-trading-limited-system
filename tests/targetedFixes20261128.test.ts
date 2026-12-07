// "Targeted Fixes" batch (2026-11-28) — real local-database tests of the new behaviour:
//   1  Declarer balance = charge on dispatch (list, as-of, single, statement agree; no double count)
//   2  Branch-attributed Supplier / Declarer payments reduce the branch's outstanding once; cash falls once; legacy / pending / receive-cash rows
//   4  Cash at Hand rule   5  Cash Flow names the driver   6  adjustments use the last purchase price   7  movement history driver
//   8  Transport driver edit: permission, source restriction, audit, money unchanged
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getDeclarersWithBalances, getDeclarerBalancesAsOf, getDeclarerBalanceOnly, getDeclarerDetail, getDeclarerStockRows, getDeclarerProductStockDetail } from "../lib/declarers";
import { getDeclarerStatement, getBranchStatement } from "../lib/statementReport";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getBranchBalanceSnapshotter, getAvailableCash, getCashLedger, getSupplierBalanceOnly, branchRunningBalanceBefore } from "../lib/metrics";
import { buildLedger } from "../lib/branchGoodsLedger";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { cashAtHandUsd, cashAtHandLines } from "../lib/cashAtHand";
import { lastPurchasePrice } from "../lib/lastPurchasePrice";
import { buildMovementHistory } from "../lib/declarerMovementHistory";
import { getTransportDetail, getTransportPayableRows } from "../lib/transport";
import { branchKindLabel } from "../lib/branchKindLabel";

// Real server actions with a real session cookie (same harness as transportDetailsEdit.test.ts).
let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};

let ready = false, skip = "database not reachable", madeRate = "";
const tag = `[test] tf1128 ${Date.now()}`;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const made = { declarers: [] as string[], suppliers: [] as string[], products: [] as string[], branches: [] as string[], drivers: [] as string[], users: [] as string[] };
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 1e-6, `${m} ${a} vs ${b}`);

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  // The lifecycle test reads the General Report in USD, which needs a Finance rate; a freshly seeded database has none.
  if (!(await prisma.exchangeRate.findFirst())) madeRate = (await prisma.exchangeRate.create({ data: { rate: 2_000, effectiveAt: new Date("2026-01-01T00:00:00.000Z") } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (madeRate) await prisma.exchangeRate.delete({ where: { id: madeRate } }).catch(() => {});
  for (const id of made.users) { await prisma.session.deleteMany({ where: { userId: id } }); await prisma.userPermission.deleteMany({ where: { userId: id } }); await prisma.user.delete({ where: { id } }).catch(() => {}); }
  if (ready) {
    const decl = { declarerId: { in: made.declarers } };
    await prisma.transportPayment.deleteMany({ where: { transport: { dispatch: decl } } });
    await prisma.transport.deleteMany({ where: { dispatch: decl } });
    await prisma.declarerDispatch.deleteMany({ where: decl });
    await prisma.declarerStockAdjustment.deleteMany({ where: decl });
    await prisma.declarerPayment.deleteMany({ where: decl });
    await prisma.supplierPayment.deleteMany({ where: { supplierId: { in: made.suppliers } } });
    await prisma.supplierPurchase.deleteMany({ where: { supplierId: { in: made.suppliers } } });
    await prisma.declarerOpeningBalance.deleteMany({ where: decl });
    await prisma.declarer.deleteMany({ where: { id: { in: made.declarers } } });
    await prisma.supplier.deleteMany({ where: { id: { in: made.suppliers } } });
    await prisma.product.deleteMany({ where: { id: { in: made.products } } });
    await prisma.driver.deleteMany({ where: { id: { in: made.drivers } } });
    await prisma.branch.deleteMany({ where: { id: { in: made.branches } } });
  }
  await prisma.$disconnect();
});

const declarer = async (n: string) => { const d = await prisma.declarer.create({ data: { name: `${tag} ${n}` } }); made.declarers.push(d.id); return d; };
const supplier = async () => { const s = await prisma.supplier.create({ data: { name: `${tag} sup ${made.suppliers.length}` } }); made.suppliers.push(s.id); return s; };
const product = async (n: string) => { const p = await prisma.product.create({ data: { name: `${tag} ${n}`, unit: "pcs", status: "Active", currency: "CDF", baseCost: 0 } }); made.products.push(p.id); return p; };
const buy = (supplierId: string, declarerId: string | null, p: { id: string; name: string }, date: string, quantity: number, unitCost: number, declarationFee: number, rate: number | null = 2_000) =>
  prisma.supplierPurchase.create({ data: { supplierId, declarerId, date: D(date), currency: "CDF", exchangeRate: rate, totalAmount: quantity * unitCost, lines: { create: [{ productId: p.id, productName: p.name, quantity, unitCost, declarationFee, lineTotal: quantity * unitCost }] } } });
const send = (declarerId: string, productId: string, date: string, quantity: number, extra: Record<string, unknown> = {}) =>
  prisma.declarerDispatch.create({ data: { declarerId, date: D(date), status: "approved", locked: true, ...extra, lines: { create: [{ productId, quantity, unitCost: 999, currency: "CDF" }] } } });
const declPay = (declarerId: string, date: string, amountCdf: number, extra: Record<string, unknown> = {}) =>
  prisma.declarerPayment.create({ data: { declarerId, date: D(date), amountCdf, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_000, status: "approved", ...extra } });

describe("1. Declarer — charge on purchase (2026-12-04: purchases + payments only)", () => {
  test("each purchase charges its own saved declaration value once; dispatches (pending or approved) charge nothing; payment settles to 0; every screen agrees", async (t) => {
    if (!ready) return t.skip(skip);
    const s = await supplier(), d = await declarer("charge"), p = await product("charge");
    const balance = async () => (await getDeclarerBalanceOnly(d.id))!.balanceCdf;
    await buy(s.id, d.id, p, "2026-01-05", 10, 5_000, 100);
    near(await balance(), -1_000, "the purchase is the charge (10 × 100)");
    await buy(s.id, d.id, p, "2026-01-06", 10, 5_000, 300);
    near(await balance(), -4_000, "+ 10 × 300");
    await prisma.declarerDispatch.create({ data: { declarerId: d.id, date: D("2026-01-07"), status: "pending", lines: { create: [{ productId: p.id, quantity: 5, unitCost: 1, currency: "CDF" }] } } });
    near(await balance(), -4_000, "a pending dispatch charges nothing");
    await send(d.id, p.id, "2026-01-10", 15);
    near(await balance(), -4_000, "an approved dispatch charges nothing either");
    await declPay(d.id, "2026-01-11", 4_000);
    near(await balance(), 0, "purchases then payment settle to 0 (never double-counted)");
    const list = (await getDeclarersWithBalances()).find((x) => x.id === d.id)!;
    near(list.balanceCdf, 0); near(list.feesCdf, 4_000); near(list.balanceUsd, 0);
    near((await getDeclarerDetail(d.id))!.balanceCdf, 0);
    near((await getDeclarerBalancesAsOf(D("2026-01-09"), [d.id]))[0].balanceCdf, -4_000);
    near((await getDeclarerBalancesAsOf(D("2026-01-11"), [d.id]))[0].balanceCdf, -4_000, "as of the start of the payment day the payment is not yet counted");
    const st = (await getDeclarerStatement({ declarerId: d.id, from: D("2026-01-01"), to: D("2026-02-01"), currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
    near(st.closingBalance, 0); near(st.totalGoods, 4_000); near(st.totalPayments, 4_000); assert.equal(st.totalGoodsQuantity, 20);
    near(st.openingBalance - st.rows.reduce((a, r) => a + r.debit, 0) + st.rows.reduce((a, r) => a + r.credit, 0), st.closingBalance, "Total Debit and Credit reconcile with the closing balance");
    const charged = st.rows.filter((r) => r.debit > 0);
    assert.deepEqual(charged.map((r) => [r.quantity, r.unitValue, r.debit]), [[10, 1_000, 1_000], [10, 3_000, 3_000]], "the saved Declarer Total of each purchase line, never the purchase cost (5,000) or the dispatch cost (999)");
    assert.ok(st.rows.every((r) => !/Goods Received|Goods Dispatched/.test(r.description)));
  });

  test("goods already inside an opening balance are never charged again", async (t) => {
    if (!ready) return t.skip(skip);
    const s = await supplier(), d = await declarer("opening"), p = await product("opening");
    await buy(s.id, d.id, p, "2026-01-05", 10, 5_000, 100); // before the opening: its fee is inside the opening figure
    await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: -1_000, amountUsd: 0, effectiveDate: D("2026-02-01") } });
    await buy(s.id, d.id, p, "2026-02-02", 10, 5_000, 200);
    await send(d.id, p.id, "2026-02-03", 15);
    near((await getDeclarerBalanceOnly(d.id))!.balanceCdf, -3_000, "opening −1,000 + the later purchase 10 × 200 once; the earlier purchase and the dispatch add nothing");
  });
});

describe("2. Branch-paid payments", () => {
  test("approved + branch-paid reduces that branch once on every reader and moves no company cash; legacy, pending and Receive Cash rows behave as before", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } }); made.branches.push(b.id);
    await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: D("2026-01-02"), currency: "CDF", status: "approved", totalValue: 100_000, exchangeRate: 2_000, lines: { create: [{ productName: "x", quantity: 1, unitPrice: 100_000, lineTotal: 100_000 }] } } });
    const s = await supplier(), d = await declarer("branchpay");
    try {
      const cash0 = (await getAvailableCash()).cdf;
      const pay = (extra: Record<string, unknown>) => prisma.supplierPayment.create({ data: { supplierId: s.id, date: D("2026-01-03"), amountCdf: 10_000, amountUsd: 0, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_000, status: "approved", branchId: b.id, affectsBranchBalance: true, ...extra } });
      await pay({});
      await declPay(d.id, "2026-01-04", 5_000, { branchId: b.id, affectsBranchBalance: true });
      await pay({ amountCdf: 7_000, affectsBranchBalance: false });                      // saved before the rule: label only
      await pay({ amountCdf: 3_000, status: "pending" });                                // pending: nothing yet
      await pay({ amountCdf: 2_000, kind: "receive_cash", affectsBranchBalance: false }); // money in
      const expected = 100_000 - 15_000;
      near((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, expected, "single reader");
      near((await getBranchesWithGoodsBalances([b.id]))[0].balanceCdf, expected, "list");
      near((await getBranchesWithGoodsBalances([b.id], { from: D("2026-01-01"), to: D("2026-02-01") }))[0].balanceCdf, expected, "ranged");
      near((await getBranchBalanceSnapshotter([b.id]))!.balanceAsOf(b.id, D("2026-01-31")).balanceCdf, expected, "snapshotter");
      const detail = (await getBranchGoodsDetail(b.id))!; near(detail.balanceCdf, expected, "pop-up");
      const history = buildLedger(detail, "CDF"); near(history[history.length - 1].balanceAfter, expected, "pop-up history");
      const st = (await getBranchStatement({ branchId: b.id, from: D("2026-01-01"), to: D("2026-02-01"), currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      near(st.closingBalance, expected, "statement");
      assert.equal(st.rows.filter((r) => /^(Supplier|Declarer) Payment — /.test(r.description)).length, 2);
      near((await getBranchGoodsBalanceOnly(b.id)).balanceUsd, 100_000 / 2_000 - 15_000 / 2_000, "USD at each record's saved rate");
      near(cash0 - (await getAvailableCash()).cdf, 7_000 - 2_000, "cash: only the company-paid payment, receipt back in — the two branch-paid ones moved no company cash");
      const flow = (await getCashLedger({})).filter((e) => e.description.endsWith(s.name) || e.description.endsWith(d.name)).map((e) => e.outCdf - e.inCdf).sort((x, y) => x - y);
      assert.deepEqual(flow, [-2_000, 7_000], "Cash Flow lists exactly the company-cash movements");
    } finally {
      await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } }); await prisma.declarerPayment.deleteMany({ where: { declarerId: d.id } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
    }
  });
});

describe("2b. one payment, one asset: the real create → approve → unapprove → delete lifecycle", () => {
  test("with a branch: payee and branch fall, cash and other branches do not, General Report net is unchanged; without a branch: cash and payee fall, no branch moves", async (t) => {
    if (!ready) return t.skip(skip);
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
    const user = await prisma.user.create({ data: { name: `${tag} payer`, email: `${tag.replace(/[^a-z0-9]/gi, "")}payer@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } }); made.users.push(user.id);
    for (const action of ["view", "create", "edit", "approve", "delete"]) await prisma.userPermission.create({ data: { userId: user.id, module: "suppliers", action, allowed: true } });
    await prisma.session.create({ data: { token: `${tag}-payer`, userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } }); token = `${tag}-payer`;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const actions = require("../app/actions") as typeof import("../app/actions");
    const [paying, other] = await Promise.all(["paying", "other"].map((n) => prisma.branch.create({ data: { name: `${tag} ${n}`, type: "branch" } }))); made.branches.push(paying.id, other.id);
    const s = await supplier(), d = await declarer("lifecycle");
    try {
      const state = async () => { const g = await getGeneralReportUsd(await getManagementSummary()); return {
        cash: (await getAvailableCash()).cdf, branch: (await getBranchGoodsBalanceOnly(paying.id)).balanceCdf, other: (await getBranchGoodsBalanceOnly(other.id)).balanceCdf,
        supplier: (await getSupplierBalanceOnly(s.id)).balanceCdf, declarer: (await getDeclarerBalanceOnly(d.id))!.balanceCdf, net: g.suppliers + g.branches + g.declarers + g.cash }; };
      const delta = async (from: Awaited<ReturnType<typeof state>>) => { const now = await state(); return Object.fromEntries(Object.entries(now).map(([k, v]) => [k, Math.round((v - from[k as keyof typeof from]) * 100) / 100 + 0])); };
      const rate = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? 2_000;
      const input = (amountCdf: number, branchId?: string) => ({ date: "2026-01-20", amountUsd: 0, amountCdf, exchangeRate: rate, method: "Cash", referenceNumber: `${tag}-${amountCdf}`, notes: "", branchId });
      const zero = { cash: 0, branch: 0, other: 0, supplier: 0, declarer: 0, net: 0 };
      for (const kind of ["supplier", "declarer"] as const) {
        const create = (amount: number, branchId?: string) => kind === "supplier" ? actions.createSupplierPayment({ supplierId: s.id, ...input(amount, branchId) }) : actions.createDeclarerPayment({ declarerId: d.id, ...input(amount, branchId) });
        const approve = kind === "supplier" ? actions.approveSupplierPayment : actions.approveDeclarerPayment;
        const unapprove = kind === "supplier" ? actions.unapproveSupplierPayment : actions.unapproveDeclarerPayment;
        const remove = kind === "supplier" ? actions.deleteSupplierPayment : actions.deleteDeclarerPayment;
        for (const [amount, branchId] of [[41_000, paying.id], [43_000, undefined]] as const) {
          const start = await state();
          const made1 = await create(amount, branchId); assert.equal(made1.ok, true, JSON.stringify(made1)); const id = (made1 as { id: string }).id;
          assert.deepEqual(await delta(start), zero, `${kind} pending: nothing moves`);
          assert.equal((await approve(id)).ok, true);
          const expected = branchId ? { ...zero, branch: -amount, [kind]: amount } : { ...zero, cash: -amount, [kind]: amount };
          assert.deepEqual(await delta(start), expected, `${kind} ${branchId ? "branch-paid" : "company-paid"}: one asset, once; net unchanged`);
          assert.equal((await approve(id)).ok, false, "never twice");
          assert.deepEqual(await delta(start), expected);
          assert.equal((await getCashLedger({})).filter((e) => e.outCdf === amount && e.description.includes(tag)).length, branchId ? 0 : 1);
          if (branchId) assert.ok(await prisma.auditLog.findFirst({ where: { userId: user.id, action: "approve", detail: { contains: `Paid with ${paying.name} money` } } }));
          assert.equal((await unapprove(id)).ok, true);
          assert.deepEqual(await delta(start), zero, `${kind} unapproved: fully reversed`);
          assert.equal((await remove(id, "pw-test-1234")).ok, true);
          assert.deepEqual(await delta(start), zero);
        }
      }
    } finally { await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } }); await prisma.declarerPayment.deleteMany({ where: { declarerId: d.id } }); }
  });
});

describe("2c. the branch's own cash (daily branch statement)", () => {
  test("branch-paid payments leave the branch's cash, in their own currency, once approved; company-paid ones and charges do not; company cash takes only the rest", async (t) => {
    if (!ready) return t.skip(skip);
    const b = await prisma.branch.create({ data: { name: `${tag} cashbranch`, type: "branch" } }); made.branches.push(b.id);
    const s = await supplier(), d = await declarer("cashbranch");
    try {
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-03-01"), cashCdf: 100_000, cashUsd: 500, status: "approved" } });
      await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-03-02"), cashCdf: 40_000, cashUsd: 0, status: "approved" } });
      const company0 = await getAvailableCash();
      const pay = (date: string, amountCdf: number, amountUsd: number, extra: object = {}) => prisma.supplierPayment.create({ data: { supplierId: s.id, date: D(date), amountCdf, amountUsd, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_000, status: "approved", branchId: b.id, affectsBranchBalance: true, ...extra } });
      await pay("2026-03-01", 10_000, 20);
      await pay("2026-03-02", 5_000, 0, { charges: 700, chargesCurrency: "CDF" });
      await declPay(d.id, "2026-03-02", 3_000, { branchId: b.id, affectsBranchBalance: true });
      await pay("2026-03-02", 8_000, 0, { affectsBranchBalance: false });  // company cash, branch only a label
      await pay("2026-03-02", 9_999, 0, { status: "pending" });
      // loaded here, after the next/headers stub above: lib/reports pulls in the session code
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getReportTable } = require("../lib/reports") as typeof import("../lib/reports");
      const day = async (date: string) => (await getReportTable("daily", { branchId: b.id, from: D(date), to: D(`2026-03-0${Number(date.slice(-1)) + 1}`) })).branchStatement!;
      const one = await day("2026-03-01"); assert.deepEqual([one.openingCdf, one.openingUsd, one.closingCdf, one.closingUsd], [0, 0, 90_000, 480]);
      const two = await day("2026-03-02");
      assert.deepEqual([two.openingCdf, two.openingUsd], [90_000, 480], "yesterday's closing carries forward");
      assert.deepEqual([two.closingCdf, two.closingUsd], [90_000 + 40_000 - 5_000 - 3_000, 480], "branch-paid 5,000 + 3,000 once; company-paid, pending and charges not taken; USD untouched by FC payments");
      const rows = two.cashSummary.rows.map((r) => [String(r[0]), r[1]]);
      assert.deepEqual(rows.filter(([l]) => /paid by this branch/.test(String(l))).map(([, v]) => v), [-5_000, -3_000]);
      assert.deepEqual(rows.find(([l]) => l === "Supplier Payments (not in total)")![1], -8_000);
      assert.deepEqual(await branchRunningBalanceBefore(b.id, D("2026-03-03")), { cdf: 122_000, usd: 480 });
      near(company0.cdf - (await getAvailableCash()).cdf, 8_000, "company cash: only the company-paid payment (these fixtures create no approved charge expense)");
      near(company0.usd - (await getAvailableCash()).usd, 0);
    } finally { await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } }); await prisma.declarerPayment.deleteMany({ where: { declarerId: d.id } }); await prisma.dailyReport.deleteMany({ where: { branchId: b.id } }); }
  });
});

describe("3 / 4. label and Cash at Hand rule", () => {
  test("the stored kind stays; users read Cash Collection", () => { assert.equal(branchKindLabel("Branch Payment"), "Cash Collection"); assert.equal(branchKindLabel("Branch-to-Branch Payment"), "Branch-to-Branch Payment"); });
  test("native USD + CDF ÷ Finance rate; no rate → NOT CONVERTED, never a silent zero", () => {
    const c = cashAtHandUsd({ usd: 100, cdf: 460_000 }, 2_300); near(c.total, 300); near(c.convertedUsd!, 200);
    assert.deepEqual(cashAtHandLines(c).map((l) => l.label), ["Cash at Hand (USD)", "Cash at Hand (CDF)", "Finance Exchange Rate", "Converted CDF", "Total Cash at Hand"]);
    for (const bad of [null, 0, -1, NaN]) { const n = cashAtHandUsd({ usd: 100, cdf: 460_000 }, bad); assert.equal(n.convertedUsd, null); near(n.total, 100); assert.equal(cashAtHandLines(n)[3].value, "NOT CONVERTED"); }
    near(cashAtHandUsd({ usd: -5, cdf: -2_300 }, 2_300).total, -6);
  });
});

describe("6 / 7. adjustments and movement history", () => {
  test("a positive adjustment takes the last purchase on or before its date (own declarer first); no earlier purchase → no price; the charge is unaffected", async (t) => {
    if (!ready) return t.skip(skip);
    const s = await supplier(), d = await declarer("adj"), other = await declarer("adj-other"), p = await product("adj"), q = await product("adj-none");
    await buy(s.id, d.id, p, "2026-01-05", 10, 400, 40);
    await buy(s.id, other.id, p, "2026-01-08", 10, 900, 0);   // newer, but another declarer's
    await buy(s.id, d.id, p, "2026-03-01", 10, 700, 0);       // after the adjustment
    const adjust = (productId: string) => prisma.declarerStockAdjustment.create({ data: { declarerId: d.id, productId, quantity: 5, quantityBefore: 0, quantityAfter: 5, reason: "test", date: D("2026-02-01") } });
    await adjust(p.id); await adjust(q.id);
    const detail = (await getDeclarerProductStockDetail(d.id, p.id))!;
    const layer = detail.layers.find((l) => l.kind === "adjustment")!;
    assert.deepEqual([layer.costKnown, layer.unitCost, layer.declarationFee, layer.currency], [true, 400, 40, "CDF"]);
    const rows = await getDeclarerStockRows(d.id);
    assert.equal(rows.find((r) => r.productId === p.id)!.unknownCostQuantity, 0);
    assert.equal(rows.find((r) => r.productId === q.id)!.unknownCostQuantity, 5, "no purchase at all: explicit, never zero-priced or invented");
    await send(d.id, p.id, "2026-02-10", 15, { driverName: "Driver Seven" }); // 10 purchased × 40 + 5 adjusted (no charge)
    near((await getDeclarerBalanceOnly(d.id))!.balanceCdf, -400);
    const moves = buildMovementHistory((await getDeclarerProductStockDetail(d.id, p.id))!);
    assert.equal(moves.find((m) => m.type === "dispatch")!.driverName, "Driver Seven");
    assert.ok(moves.filter((m) => m.type !== "dispatch").every((m) => m.driverName === ""));
    assert.equal(lastPurchasePrice([], p.id, D("2026-02-01")), null);
  });
});

describe("5 / 8. Transport driver", () => {
  test("only dispatch transport; permissions enforced; dispatch is the source; money and payments untouched; Cash Flow names the driver; audited", async (t) => {
    if (!ready) return t.skip(skip);
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } }); const hash = await bcrypt.hash("pw-test-1234", 4);
    const login = async (n: string, perms: string[]) => {
      const u = await prisma.user.create({ data: { name: `${tag} ${n}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${n}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } }); made.users.push(u.id);
      for (const p of perms) { const [module, action] = p.split(":"); await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: true } }); }
      for (const p of ["suppliers:edit", "inventory:edit", "inventory:approve"].filter((x) => !perms.includes(x))) { const [module, action] = p.split(":"); await prisma.userPermission.create({ data: { userId: u.id, module, action, allowed: false } }); }
      const t2 = `${tag}-${n}`; await prisma.session.create({ data: { token: t2, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } }); return t2;
    };
    const full = await login("full", ["suppliers:view", "suppliers:edit", "inventory:edit", "inventory:approve"]);
    const noEdit = await login("noedit", ["suppliers:edit", "inventory:approve"]);
    const noApprove = await login("noapprove", ["suppliers:edit", "inventory:edit"]);
    const noSuppliers = await login("nosup", ["inventory:edit", "inventory:approve"]);
    {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const actions = require("../app/actions") as typeof import("../app/actions");
      const d = await declarer("driver"), p = await product("driver");
      const [one, two] = await Promise.all(["One", "Two"].map((n) => prisma.driver.create({ data: { name: `${tag} ${n}`, driverNo: n } })));
      made.drivers.push(one.id, two.id);
      const disp = await send(d.id, p.id, "2026-01-10", 1, { driverId: one.id, driverName: one.name, driverNo: one.driverNo });
      const tr = await prisma.transport.create({ data: { dispatchId: disp.id, amount: 9_000, currency: "CDF", date: D("2026-01-10"), transporterName: "" } });
      const paid = await prisma.transportPayment.create({ data: { transportId: tr.id, amount: 4_000, currency: "CDF", date: D("2026-01-11"), status: "approved" } });
      const money = async () => { const r = (await getTransportPayableRows()).find((x) => x.id === tr.id)!; return [r.amount, r.paid, r.outstanding, r.currency]; };
      const before = await money();
      const flow = async () => (await getCashLedger({})).find((e) => e.type === "Transport Payment" && e.description.includes(`TR-`) && e.description.includes(tag))!.description;
      assert.ok((await flow()).includes(one.name));
      for (const who of [noEdit, noApprove]) {
        token = who;
        assert.equal((await actions.updateTransportDetails({ id: tr.id, driverId: two.id })).ok, false);
        assert.ok((await actions.getTransportDriverOptionsAction(tr.id)).blocked);
      }
      token = noSuppliers;
      await assert.rejects(actions.updateTransportDetails({ id: tr.id, driverId: two.id }));
      assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: disp.id } })).driverId, one.id, "refusals change nothing");
      token = full;
      assert.equal((await actions.updateTransportDetails({ id: tr.id, driverId: "nope" })).ok, false);
      const res = await actions.updateTransportDetails({ id: tr.id, driverId: two.id });
      assert.equal(res.ok, true, JSON.stringify(res));
      const saved = await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: disp.id } });
      assert.deepEqual([saved.driverId, saved.driverName, saved.driverNo, saved.status], [two.id, two.name, "Two", "approved"]);
      assert.equal((await getTransportDetail(tr.id))!.driverName, two.name);
      assert.deepEqual(await money(), before);
      assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: paid.id } })).transportId, tr.id);
      assert.ok((await flow()).includes(two.name), "Cash Flow follows the dispatch's driver");
      assert.ok(await prisma.auditLog.findFirst({ where: { entity: "Transport", detail: { contains: `→ "${two.name}"` } } }));
      const loose = await prisma.transport.create({ data: { amount: 1, currency: "CDF", date: D("2026-01-10"), transporterName: tag } });
      try {
        const refused = await actions.updateTransportDetails({ id: loose.id, driverId: two.id });
        assert.equal(refused.ok, false); assert.match(refused.error ?? "", /no linked dispatch/);
      } finally { await prisma.transport.delete({ where: { id: loose.id } }); }
    }
  });
});
