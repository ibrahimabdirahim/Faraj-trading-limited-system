// 2026-12-03 DEFINITIVE DECLARER WORKFLOW — PURCHASE = DECLARATION CHARGE, DISPATCH = INVENTORY MOVEMENT ONLY, APPROVED PAYMENT = REDUCES THE BALANCE.
// The Declarer Statement is a purchase-and-payment ledger. Real server actions, local test database, own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { Prisma } from "@prisma/client";
import { declarationAllocationFor, getDeclarerBalanceOnly, getDeclarerCharges } from "../lib/declarers";
import { getDeclarerStatement } from "../lib/statementReport";
import { buildCrossCurrencyEntityLedgerRows, type LedgerRow } from "../lib/statementExportRows";
import { summarizeStatement } from "../lib/statementSummary";
import ExcelJS from "exceljs";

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
const ROUTE = () => require("../app/api/statement/export/route") as typeof import("../app/api/statement/export/route");
/* eslint-enable @typescript-eslint/no-require-imports */

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] pur ${Date.now()}`; const PASSWORD = "pw-test-1234";
let ready = false, userId = "", madeCentral = "", madeRate = "";
const made = { drivers: [] as string[], declarers: [] as string[], suppliers: [] as string[], products: [] as string[] };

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
    await prisma.declarerDispatch.deleteMany({ where: decl }); await prisma.driver.deleteMany({ where: { id: { in: made.drivers } } }); await prisma.declarerPayment.deleteMany({ where: decl }); await prisma.declarerOpeningBalance.deleteMany({ where: decl });
    await prisma.supplierPurchase.deleteMany({ where: sup }); await prisma.supplierPayment.deleteMany({ where: sup });
    await prisma.declarer.deleteMany({ where: { id: { in: made.declarers } } }); await prisma.supplier.deleteMany({ where: { id: { in: made.suppliers } } });
    await prisma.product.deleteMany({ where: { id: { in: made.products } } });
    if (madeCentral) await prisma.branch.delete({ where: { id: madeCentral } });
    if (madeRate) await prisma.exchangeRate.delete({ where: { id: madeRate } }).catch(() => {});
    await prisma.session.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

type Res = { ok: boolean; error?: string; id: string };
const ok = async (p: Promise<unknown>) => { const r = (await p) as Res; assert.equal(r.ok, true, JSON.stringify(r)); return r; };
let n = 0; const name = (k: string) => `${tag} ${k} ${++n}`;
const supplier = async () => { const s = await prisma.supplier.create({ data: { name: name("azim") } }); made.suppliers.push(s.id); return s; };
const declarer = async () => { const d = await prisma.declarer.create({ data: { name: name("decl") } }); made.declarers.push(d.id); return d; };
const product = async (nm = "sukari") => { const p = await prisma.product.create({ data: { name: name(nm), unit: "bag", status: "Active", currency: "CDF", baseCost: 0 } }); made.products.push(p.id); return p; };
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);
const buy = (sId: string, dId: string, lines: { p: { id: string; name: string }; quantity: number; unitCost: number; fee: number }[], date: string, currency = "CDF", rate: number | undefined = 2_000) =>
  ok(A().createSupplierPurchase({ supplierId: sId, declarerId: dId, date, currency, exchangeRate: rate, totalAmount: lines.reduce((a, l) => a + l.quantity * l.unitCost, 0), invoiceNumber: "", notes: "", lines: lines.map((l) => ({ productId: l.p.id, productName: l.p.name, quantity: l.quantity, unitCost: l.unitCost, declarationFee: l.fee })) }));
const owed = async (id: string) => (await getDeclarerBalanceOnly(id))!;
const statement = async (id: string) => (await getDeclarerStatement({ declarerId: id, from: D("2026-01-01"), to: D("2026-12-31") }))!;
const dispatch = async (dId: string, p: { id: string }, quantity: number, date: string) => { const d = await prisma.declarerDispatch.create({ data: { declarerId: dId, date: D(date), status: "pending", exchangeRate: 2_350, lines: { create: [{ productId: p.id, quantity, unitCost: 1_500, currency: "CDF" }] } } }); return d; };
const pay = async (dId: string, amountCdf: number, date: string) => { const r = await ok(A().createDeclarerPayment({ declarerId: dId, date, amountUsd: 0, amountCdf, exchangeRate: 2_350, method: "Cash", referenceNumber: "", notes: "" })); return r.id; };
type Sts = Awaited<ReturnType<typeof statement>>["statements"];
// The ledger exactly as the screen / exports build it: BOTH currency statements, the selected one primary (the other currency's rows appear as reference rows).
const ledgerFor = (d: { name: string }, sts: Sts, primary: "CDF" | "USD", view: "detailed" | "summary" = "detailed") =>
  buildCrossCurrencyEntityLedgerRows(d.name, sts.map((q) => (view === "summary" ? summarizeStatement(q) : q)), primary).filter((r): r is Extract<LedgerRow, { kind: "data" }> => r.kind === "data");


const driverFor = async () => { const d = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(d.id); return d; };
const lines = (r: LedgerRow[]) => r.filter((x): x is Extract<LedgerRow, { kind: "data" }> => x.kind === "data");
const clean = (x: string) => x.replace(/\[test\] pur \d+ [a-z]+ \d+/g, "").replace(/\s+/g, " ").trim();

describe("purchase creates the charge; dispatch never does", () => {
  test("PRINCE: opening −9,600 → purchase 100 × 100 = 10,000 → −19,600; dispatches 40 + 60 change nothing; payments 5,000 and 4,000 → −14,600, −10,600", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: -9_600, amountUsd: 0, effectiveDate: D("2026-01-01") } });
    near((await owed(d.id)).balanceCdf, -9_600);
    await buy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-03-02", "CDF", 2_350); // supplier total 150,000 — never used
    near((await owed(d.id)).balanceCdf, -19_600, "the purchase charges at once (saved Declarer Total, not the supplier total)");
    assert.equal(((await prisma.supplierPurchase.findFirstOrThrow({ where: { declarerId: d.id } })).declarationOnPurchase), true);
    const before = JSON.stringify((await statement(d.id)).statements);
    // Dispatch 40, approve; dispatch the remaining 60, approve: no row, no charge, no balance change.
    const d40 = await dispatch(d.id, p, 40, "2026-03-05"); near((await owed(d.id)).balanceCdf, -19_600, "pending dispatch");
    await ok(A().approveDeclarerDispatch(d40.id)); near((await owed(d.id)).balanceCdf, -19_600, "approved 40");
    const d60 = await dispatch(d.id, p, 60, "2026-03-06"); await ok(A().approveDeclarerDispatch(d60.id)); near((await owed(d.id)).balanceCdf, -19_600, "approved remaining 60");
    assert.equal(JSON.stringify((await statement(d.id)).statements), before, "dispatches add no statement row and change no figure");
    // unapprove / reapprove / edit / delete: still nothing.
    const driver = await driverFor();
    await ok(A().unapproveDeclarerDispatch(d60.id)); near((await owed(d.id)).balanceCdf, -19_600, "unapproved");
    await ok(A().approveDeclarerDispatch(d60.id)); near((await owed(d.id)).balanceCdf, -19_600, "reapproved");
    await ok(A().updateDeclarerDispatch({ id: d40.id, declarerId: d.id, driverId: driver.id, date: "2026-03-05", lines: [{ productId: p.id, quantity: 30 }], notes: "" } as never)); near((await owed(d.id)).balanceCdf, -19_600, "edited smaller");
    await ok(A().updateDeclarerDispatch({ id: d40.id, declarerId: d.id, driverId: driver.id, date: "2026-03-05", lines: [{ productId: p.id, quantity: 40 }], notes: "" } as never)); near((await owed(d.id)).balanceCdf, -19_600, "edited back");
    await ok(A().unapproveDeclarerDispatch(d40.id)); await ok(A().deleteDeclarerDispatch(d40.id, PASSWORD)); near((await owed(d.id)).balanceCdf, -19_600, "deleted");
    assert.equal(((await getDeclarerCharges([d.id])).get(d.id) ?? []).length, 1, "exactly one declaration charge, whatever was dispatched");
    assert.deepEqual((await prisma.declarerDispatch.findMany({ where: { id: d60.id } })).map((x) => x.declarationAllocation), [[]], "an approved dispatch stores no charge");
    // Payments.
    const p1 = await pay(d.id, 5_000, "2026-03-08"); near((await owed(d.id)).balanceCdf, -19_600, "pending payment moves nothing");
    await ok(A().approveDeclarerPayment(p1)); near((await owed(d.id)).balanceCdf, -14_600);
    const p2 = await pay(d.id, 4_000, "2026-03-09"); await ok(A().approveDeclarerPayment(p2)); near((await owed(d.id)).balanceCdf, -10_600);
    const sts = (await statement(d.id)).statements;
    for (const view of ["detailed", "summary"] as const) {
      const rows = lines(ledgerFor(d, sts, "CDF", view)).filter((r) => r.description !== "Opening Balance" && r.balanceValue !== null);
      assert.deepEqual(rows.map((r) => r.balanceValue), [-19_600, -14_600, -10_600], `${view}: running balance`);
      assert.deepEqual(rows.map((r) => [r.debitValue, r.creditValue]), [[10_000, 0], [0, 5_000], [0, 4_000]], `${view}: debit / credit`);
      assert.match(clean(rows[0].description), /^Purchase/, view); assert.deepEqual([rows[0].qtyValue, rows[0].unitValueValue], [100, 10_000], "Declaration Value = the saved Declarer Total");
      assert.ok(rows.every((r) => !/Dispatch|Goods Received/i.test(r.description)), `${view}: no dispatch / goods received rows`);
    }
    const cdf = sts.find((q) => q.currency === "CDF")!; near(cdf.closingBalance, -10_600); near(cdf.closingBalance, (await owed(d.id)).balanceCdf, "closing = canonical");
    // USD statement: the Declaration Value is $4.26 at the purchase's saved rate; same position.
    for (const view of ["detailed", "summary"] as const) {
      const g = lines(ledgerFor(d, sts, "USD", view)).find((r) => /^Purchase/.test(clean(r.description)))!;
      assert.equal(g.unitValue, "$4.26", view); near(g.unitValueValue!, 10_000 / 2_350); near(g.debitValue, 10_000 / 2_350, `${view}: USD debit`);
    }
    near(sts.find((q) => q.currency === "USD")!.closingBalance, (await owed(d.id)).balanceUsd);
    // Exports: CSV / Excel / PDF carry the same closing balance and no dispatch.
    const exp = async (format: string, view = "detailed") => ROUTE().POST(new Request("http://localhost/api/statement/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "declarer", format, entityId: d.id, preset: "custom", customFrom: "2026-01-01", customTo: "2026-12-31", currency: "CDF", view }) }));
    for (const view of ["detailed", "summary"]) {
      const csv = await (await exp("csv", view)).text();
      assert.doesNotMatch(csv, /Dispatch/i, `${view} csv`); assert.match(csv, /Purchase/); assert.match(csv, /10,600|10600/); assert.match(csv, /19,600|19600/);
    }
    for (const f of ["excel", "pdf"]) { const r = await exp(f); assert.equal(r.status, 200, f); assert.ok((await r.arrayBuffer()).byteLength > 500, f); }
  });

  test("multi-line purchase, two declarers, USD and CDF purchases, different quantities and rates: each line charges its own declarer once", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d1 = await declarer(), d2 = await declarer(), a = await product("rice"), b = await product("oil");
    await buy(s.id, d1.id, [{ p: a, quantity: 10, unitCost: 5, fee: 3 }, { p: b, quantity: 20, unitCost: 5, fee: 2 }], "2026-03-02", "USD", 2_350);
    await buy(s.id, d2.id, [{ p: a, quantity: 7, unitCost: 5, fee: 400 }], "2026-03-03", "CDF", 2_000);
    const c1 = (await getDeclarerCharges([d1.id])).get(d1.id) ?? [];
    assert.deepEqual(c1.map((c) => [c.amount, c.currency, c.exchangeRate]).sort(), [[30, "USD", 2_350], [40, "USD", 2_350]].sort());
    near((await owed(d1.id)).balanceUsd, -70); near((await owed(d1.id)).balanceCdf, -70 * 2_350, "the FC view of a USD charge is its equivalent at the purchase's own saved rate");
    near((await owed(d2.id)).balanceCdf, -2_800); near((await owed(d2.id)).balanceUsd, -2_800 / 2_000, "and the USD view of an FC charge likewise (rate 2,000)");
    const sts = (await statement(d1.id)).statements;
    const cdfView = lines(ledgerFor(d1, sts, "CDF")).filter((r) => /^Purchase/.test(clean(r.description)));
    assert.deepEqual(cdfView.map((r) => r.unitValue).sort(), ["94,000 FC", "70,500 FC"].sort(), "USD declaration values seen in FC at the purchase's saved rate");
    near(sts.find((q) => q.currency === "USD")!.closingBalance, -70);
    // USD payment (and a mixed one) reduce the matching balance once, only when approved.
    const usdPay = await ok(A().createDeclarerPayment({ declarerId: d1.id, date: "2026-03-09", amountUsd: 20, amountCdf: 0, exchangeRate: 2_350, method: "Cash", referenceNumber: "", notes: "" }));
    near((await owed(d1.id)).balanceUsd, -70, "pending"); await ok(A().approveDeclarerPayment(usdPay.id)); near((await owed(d1.id)).balanceUsd, -50);
    await ok(A().unapproveDeclarerPayment(usdPay.id)); near((await owed(d1.id)).balanceUsd, -70, "unapprove once");
    await ok(A().deleteDeclarerPayment(usdPay.id, PASSWORD)); near((await owed(d1.id)).balanceUsd, -70, "delete");
    const after2 = (await statement(d1.id)).statements.find((q) => q.currency === "USD")!; near(after2.closingBalance, (await owed(d1.id)).balanceUsd);
  });

  test("editing, voiding and deleting a purchase reconcile its charge exactly once; a duplicate submit does not charge twice", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    const first = await buy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-03-02", "CDF", 2_350);
    const dup = (await A().createSupplierPurchase({ supplierId: s.id, declarerId: d.id, date: "2026-03-02", currency: "CDF", exchangeRate: 2_350, totalAmount: 150_000, invoiceNumber: "", notes: "", lines: [{ productId: p.id, productName: p.name, quantity: 100, unitCost: 1_500, declarationFee: 100 }] } as never)) as Res;
    assert.equal(dup.ok, false, "duplicate submission refused"); near((await owed(d.id)).balanceCdf, -10_000, "still one charge");
    const row = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: first.id }, include: { lines: true } });
    const edit = (quantity: number, fee: number) => A().updateSupplierPurchase({ id: first.id, version: undefined as never, supplierId: s.id, declarerId: d.id, date: "2026-03-02", currency: "CDF", exchangeRate: 2_350, totalAmount: quantity * 1_500, invoiceNumber: "", notes: "", lines: [{ productId: p.id, productName: p.name, quantity, unitCost: 1_500, declarationFee: fee }] } as never) as Promise<Res>;
    const ed = async (quantity: number, fee: number) => { const cur = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: first.id } }); return (await A().updateSupplierPurchase({ id: first.id, version: cur.version, supplierId: s.id, declarerId: d.id, date: "2026-03-02", currency: "CDF", exchangeRate: 2_350, totalAmount: quantity * 1_500, invoiceNumber: "", notes: "", lines: [{ productId: p.id, productName: p.name, quantity, unitCost: 1_500, declarationFee: fee }] } as never)) as Res; };
    void row; void edit;
    assert.equal((await ed(150, 100)).ok, true); near((await owed(d.id)).balanceCdf, -15_000, "quantity change reconciles");
    assert.equal((await ed(150, 120)).ok, true); near((await owed(d.id)).balanceCdf, -18_000, "declaration value change reconciles");
    assert.equal((await ed(100, 100)).ok, true); near((await owed(d.id)).balanceCdf, -10_000, "back: no stacking");
    assert.equal(((await getDeclarerCharges([d.id])).get(d.id) ?? []).length, 1, "no duplicate / orphan charge");
    const cur = await prisma.supplierPurchase.findUniqueOrThrow({ where: { id: first.id } });
    await ok(A().voidSupplierPurchase(first.id, "test", PASSWORD)); near((await owed(d.id)).balanceCdf, 0, "void reverses the charge");
    assert.equal(((await getDeclarerCharges([d.id])).get(d.id) ?? []).length, 0); void cur;
    const second = await buy(s.id, d.id, [{ p, quantity: 5, unitCost: 1_500, fee: 100 }], "2026-03-04", "CDF", 2_350); near((await owed(d.id)).balanceCdf, -500);
    const del = (await A().deleteSupplierPurchase(second.id, PASSWORD)) as Res; assert.equal(del.ok, false, "delete is refused by the existing supplier-history rule (void instead)"); near((await owed(d.id)).balanceCdf, -500, "a refused delete changes nothing");
    await ok(A().voidSupplierPurchase(second.id, "test", PASSWORD)); near((await owed(d.id)).balanceCdf, 0, "void reverses the charge");
  });

  test("a purchase recorded BEFORE the flag existed is charged by the purchase itself; a dispatch (even one with an old stored charge) adds and removes nothing; opening balance and history are untouched", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: -1_000, amountUsd: 0, effectiveDate: D("2026-01-01") } });
    const old = await buy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-03-02", "CDF", 2_350);
    await prisma.supplierPurchase.update({ where: { id: old.id }, data: { declarationOnPurchase: false } }); // recorded before the rule: the flag is ignored
    near((await owed(d.id)).balanceCdf, -11_000, "-1,000 opening − 100 × 100 purchase charge, whatever the flag says");
    const first = await dispatch(d.id, p, 30, "2026-03-05"); await ok(A().approveDeclarerDispatch(first.id));
    // A dispatch approved before the rule holds a stored charge snapshot: it stays in the database as history but is never read as a charge.
    await prisma.declarerDispatch.update({ where: { id: first.id }, data: { declarationAllocation: Prisma.DbNull } });
    near((await owed(d.id)).balanceCdf, -11_000, "a dispatch (stored or derived) never moves the balance");
    const second = await dispatch(d.id, p, 20, "2026-03-06"); await ok(A().approveDeclarerDispatch(second.id));
    near((await owed(d.id)).balanceCdf, -11_000, "a later dispatch of the same goods adds nothing");
    const sts = (await statement(d.id)).statements;
    const rows = lines(ledgerFor(d, sts, "CDF")).filter((r) => r.description !== "Opening Balance" && r.balanceValue !== null);
    assert.deepEqual(rows.map((r) => r.balanceValue), [-11_000], "one Purchase row only"); assert.match(clean(rows[0].description), /^Purchase/);
    near(sts.find((q) => q.currency === "CDF")!.closingBalance, -11_000);
  });

  // THE SCREENSHOT (Prince) under the final rule: opening −9,600; two purchases (1,000 × 1,000 on 16 Nov and 100 × 100 on 3 Dec) charged once each; payment 50,000; a 100-unit dispatch changes nothing.
  test("every purchase is charged once and the dispatch never: −9,600 − 1,000,000 − 10,000 + 50,000 = −969,600, identical in every figure", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: -9_600, amountUsd: 0, effectiveDate: D("2026-01-01") } });
    const layer = await buy(s.id, d.id, [{ p, quantity: 1_000, unitCost: 1_500, fee: 1_000 }], "2026-11-16", "CDF", 2_350);
    const bought = await buy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-12-03", "CDF", 2_350);
    await prisma.supplierPurchase.updateMany({ where: { id: { in: [layer.id, bought.id] } }, data: { declarationOnPurchase: false } }); // both recorded before the rule
    const disp = await dispatch(d.id, p, 100, "2026-12-03"); await ok(A().approveDeclarerDispatch(disp.id));
    await prisma.declarerDispatch.update({ where: { id: disp.id }, data: { declarationAllocation: (await declarationAllocationFor(prisma, d.id, disp.id)) as never } }); // as the pre-rule approval stored it
    const p1 = await pay(d.id, 50_000, "2026-12-03"); await ok(A().approveDeclarerPayment(p1));
    near((await owed(d.id)).balanceCdf, -969_600, "canonical balance");
    assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: disp.id } })).status, "approved", "the dispatch keeps its inventory effect");
    const sts = (await statement(d.id)).statements; const cdf = sts.find((q) => q.currency === "CDF")!;
    near(cdf.totalGoods, 1_010_000, "Declaration Charges card = both purchases, once"); near(cdf.totalPayments, 50_000, "Total Payments card"); near(cdf.closingBalance, -969_600, "closing = canonical");
    for (const view of ["detailed", "summary"] as const) {
      const all = lines(ledgerFor(d, sts, "CDF", view)).filter((r) => r.description !== "Opening Balance" && r.balanceValue !== null);
      assert.ok(all.every((r) => !/Dispatch|Goods Received/i.test(r.description)), `${view}: no dispatch or Goods Received row`);
      assert.deepEqual(all.map((r) => [r.debitValue, r.creditValue, r.balanceValue]), [[1_000_000, 0, -1_009_600], [10_000, 0, -1_019_600], [0, 50_000, -969_600]], view);
      assert.ok(all.slice(0, 2).every((r) => /^Purchase/.test(clean(r.description))));
    }
  });

  test("Declaration Value shows ONE currency (the selected statement's); the other lives only in Equivalent — every view, both currencies, exports; balances unchanged", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product(), q = await product("rice");
    await buy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-03-02", "CDF", 2_350);
    await buy(s.id, d.id, [{ p: q, quantity: 10, unitCost: 4, fee: 3 }], "2026-03-03", "USD", 2_350);
    const noRate = await buy(s.id, d.id, [{ p, quantity: 5, unitCost: 4, fee: 2 }], "2026-03-04", "USD", undefined);
    await prisma.supplierPurchase.update({ where: { id: noRate.id }, data: { exchangeRate: null } });
    await ok(A().approveDeclarerPayment(await pay(d.id, 3_000, "2026-03-06")));
    const balances = JSON.stringify(await owed(d.id)); const sts = (await statement(d.id)).statements;
    const only = (text: string, cur: "CDF" | "USD") => (cur === "CDF" ? !/\$|USD/.test(text) : !/FC|CDF/.test(text));
    for (const primary of ["CDF", "USD"] as const) for (const view of ["detailed", "summary"] as const) {
      const rows = lines(ledgerFor(d, sts, primary, view)).filter((r) => r.description !== "Opening Balance");
      for (const r of rows) {
        assert.equal(r.noUnitEquivalent, true, `${primary} ${view} ${r.description}: no secondary-currency annotation under Declaration Value`);
        assert.ok(only(r.unitValue, primary), `${primary} ${view} ${r.description}: Declaration Value "${r.unitValue}" is the statement currency only`);
      }
      const buyRow = rows.find((r) => r.qtyValue === 100 && /^Purchase/.test(clean(r.description)))!;
      assert.deepEqual([buyRow.unitValue, buyRow.equivalent], primary === "CDF" ? ["10,000 FC", "USD 4.26"] : ["$4.26", "CDF 10,000"], `${primary} ${view}`);
      const missing = rows.find((r) => r.qtyValue === 5 && /^Purchase/.test(clean(r.description)));
      if (primary === "CDF") { assert.ok(missing, `${view}: the no-rate purchase is listed`); assert.deepEqual([missing!.unitValue, missing!.equivalent], ["—", "USD 10.00"], `${view}: no saved rate = a dash, original kept in Equivalent`); }
    }
    // Exports: the Declaration Value column carries the same single-currency text.
    const exp = async (format: string, view: string, currency: string) => ROUTE().POST(new Request("http://localhost/api/statement/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "declarer", format, entityId: d.id, preset: "custom", customFrom: "2026-01-01", customTo: "2026-12-31", currency, view }) }));
    for (const cur of ["CDF", "USD"] as const) for (const view of ["detailed", "summary"]) {
      const csv = await (await exp("csv", view, cur)).text();
      const row = csv.split("\r\n").find((l) => /Purchase/.test(l) && /(^|,)100,/.test(l))!;
      assert.ok(row, `${cur} ${view} csv purchase row`);
      assert.match(row, cur === "CDF" ? /,"?10,000 FC"?,/ : /,\$4\.26,/);
    }
    for (const f of ["excel", "pdf"]) assert.equal((await exp(f, "detailed", "USD")).status, 200, f);
    assert.equal(JSON.stringify(await owed(d.id)), balances, "balances identical");
  });
  // 2026-12-04: a Declarer's USD figures are mostly converted cents, so the Excel USD cells carry two decimals; the VALUES stay real numbers; CDF and every other statement type are unchanged.
  test("Excel export: Declarer USD cells show two decimals (negative sign kept, still numbers); CDF unchanged; a Supplier statement keeps whole dollars; only Purchase and Payment rows", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product();
    await buy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-03-02", "CDF", 2_290); // 10,000 FC = $4.3668 at its own rate
    await ok(A().approveDeclarerPayment(await pay(d.id, 5_000, "2026-03-05"))); // 5,000 FC at 2,350 = $2.1277
    const disp = await dispatch(d.id, p, 40, "2026-03-04"); await ok(A().approveDeclarerDispatch(disp.id));
    const book = async (kind: string, entityId: string, currency: string) => {
      const res = await ROUTE().POST(new Request("http://localhost/api/statement/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, format: "excel", entityId, preset: "custom", customFrom: "2026-01-01", customTo: "2026-12-31", currency, view: "detailed" }) }));
      assert.equal(res.status, 200); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await res.arrayBuffer()); return wb.worksheets[0];
    };
    const dataRows = (ws: ExcelJS.Worksheet) => { const out: ExcelJS.Row[] = []; ws.eachRow((r) => { const text = String(r.getCell(3).value ?? ""); if (/^(Purchase|Payment)/.test(text)) out.push(r); }); return out; };
    const usd = await book("declarer", d.id, "USD"), rows = dataRows(usd);
    assert.equal(rows.length, 2, "one Purchase and one Payment row; no dispatch row");
    let all = ""; usd.eachRow((r) => { all += String(r.getCell(3).value ?? "") + "|"; }); assert.doesNotMatch(all, /Dispatch|Goods Received/i);
    const expectBalance = (await owed(d.id)).balanceUsd;
    for (const [i, row] of rows.entries()) {
      for (const col of i === 0 ? [5, 6, 10] : [7, 10]) { // Declaration Value / Debit / Balance of the purchase; Credit / Balance of the payment
        const c = row.getCell(col); assert.equal(typeof c.value, "number", `col ${col} stays a number`);
        assert.match(String(c.numFmt), /"\$"#,##0\.00;\[Red\]-"\$"#,##0\.00/, `col ${col} USD two decimals, negative sign kept`);
      }
    }
    assert.ok(Math.abs((rows[0].getCell(6).value as number) - 10_000 / 2_290) < 1e-9, "the exact value is untouched (4.3668…)");
    let closing: ExcelJS.Cell | undefined; usd.eachRow((r) => { if (String(r.getCell(1).value) === "CLOSING BALANCE") closing = r.getCell(10); });
    near(closing!.value as number, expectBalance, "closing equals the canonical USD balance"); assert.match(String(closing!.numFmt), /0\.00/);
    const cdf = await book("declarer", d.id, "CDF");
    for (const row of dataRows(cdf)) for (const col of [5, 6, 7, 10]) assert.doesNotMatch(String(row.getCell(col).numFmt), /\$|0\.00/, "CDF cells keep the FC whole-number format");
    // another statement type keeps whole dollars (the cents format is opt-in for Declarer only)
    await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: D("2026-03-06"), invoiceNumber: "XL-USD", currency: "USD", exchangeRate: 2_000, totalAmount: 12.5, lines: { create: [{ productName: "x", quantity: 1, unitCost: 12.5, lineTotal: 12.5 }] } } });
    const sup = await book("supplier", s.id, "USD"); let supFmt = "";
    sup.eachRow((r) => { if (String(r.getCell(2).value) === "XL-USD") supFmt = String(r.getCell(6).numFmt) + String(r.getCell(7).numFmt); });
    assert.ok(supFmt.includes('"$"#,##0;') && !supFmt.includes("0.00"), `supplier USD cells unchanged: ${supFmt}`);
  });
});
