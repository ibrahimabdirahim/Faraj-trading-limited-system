// 2026-12-04 GLOBAL DECLARER RECONCILIATION — every existing purchase moves onto the purchase-charge rule, every dispatch charge is reversed, in one transaction per declarer, with a report first.
// Real server actions, local test database, own fixtures (scoped by declarerIds so nothing else is touched).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { declarationAllocationFor, getDeclarerBalanceOnly } from "../lib/declarers";
import { getDeclarerStatement } from "../lib/statementReport";
import { buildCrossCurrencyEntityLedgerRows, type LedgerRow } from "../lib/statementExportRows";
import { planGlobalReconciliation, applyGlobalReconciliation } from "../lib/declarerGlobalReconcile";
import { summarizeStatement } from "../lib/statementSummary";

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
const tag = `[test] glb ${Date.now()}`; const PASSWORD = "pw-test-1234";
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


const lines = (r: LedgerRow[]) => r.filter((x): x is Extract<LedgerRow, { kind: "data" }> => x.kind === "data");
const clean = (x: string) => x.replace(/\[test\] glb \d+ [a-z]+ \d+/g, "").replace(/\s+/g, " ").trim();


// A purchase recorded BEFORE the 2026-12-03 rule, and a dispatch approved before it (the snapshot the old rule stored).
const legacyBuy = async (sId: string, dId: string, l: { p: { id: string; name: string }; quantity: number; unitCost: number; fee: number }[], date: string, currency = "CDF", rate: number | undefined = 2_350) => {
  const r = await buy(sId, dId, l, date, currency, rate); await prisma.supplierPurchase.update({ where: { id: r.id }, data: { declarationOnPurchase: false } }); return r;
};
const legacyDispatch = async (dId: string, p: { id: string }, qty: number, date: string) => {
  const x = await dispatch(dId, p, qty, date); await ok(A().approveDeclarerDispatch(x.id));
  await prisma.declarerDispatch.update({ where: { id: x.id }, data: { declarationAllocation: (await declarationAllocationFor(prisma, dId, x.id)) as never } }); return x;
};

describe("global reconciliation of historical declarer purchases", () => {
  test("report → hash-gated apply: purchase debits replace dispatch charges, balances equal the report's promise, history intact, idempotent, rollback exact", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), d = await declarer(), p = await product("sugar"), q = await product("rice");
    await prisma.declarerOpeningBalance.create({ data: { declarerId: d.id, amountCdf: -9_600, amountUsd: 0, effectiveDate: D("2026-01-01") } });
    await legacyBuy(s.id, d.id, [{ p, quantity: 200, unitCost: 1_000, fee: 10 }], "2026-02-01");                       // older layer: 2,000
    await legacyBuy(s.id, d.id, [{ p, quantity: 100, unitCost: 1_500, fee: 100 }], "2026-03-02");            // 10,000
    const P2 = await legacyBuy(s.id, d.id, [{ p: q, quantity: 10, unitCost: 4, fee: 3 }], "2026-03-03", "USD");         // $30 at 2,350
    await legacyBuy(s.id, d.id, [{ p, quantity: 5, unitCost: 1_000, fee: 155 }], "2025-12-01");                         // before the opening's effective date: carried by the opening balance
    const split = await legacyDispatch(d.id, p, 250, "2026-03-05");                                                      // FIFO, oldest first: the 5 pre-opening units, then 200 × 10, then 45 × 100
    await ok(A().approveDeclarerPayment(await pay(d.id, 5_000, "2026-03-06")));
    near((await owed(d.id)).balanceCdf, -9_600 - 6_500 + 5_000, "BEFORE: opening − dispatch charges (FIFO: 5 pre-opening units carry no charge, 200 × 10, 45 × 100) + payment");

    const plan = await planGlobalReconciliation({ declarerIds: [d.id] }); const dp = plan.declarers[0];
    assert.deepEqual(dp.blockers, []); assert.equal(dp.purchases.length, 4); assert.equal(dp.dispatches.length, 1);
    assert.equal(dp.dispatches[0].note, "FIFO split across several purchases"); assert.equal(dp.dispatches[0].drawsFrom.length, 3, "drawn from the pre-opening layer, the older layer and the later one");
    assert.deepEqual(dp.purchases.map((x) => x.proposedDebit).sort((a, b) => a - b), [0, 30, 2_000, 10_000], "the pre-opening purchase proposes no debit; every other one its declaration value");
    assert.match(dp.purchases.find((x) => x.proposedDebit === 0)!.note, /opening balance/);
    const sum = JSON.stringify(dp); near(dp.current.cdf, (await owed(d.id)).balanceCdf, "the report's current = the canonical balance");
    // The gate: a stale / wrong hash refuses and changes nothing.
    await assert.rejects(() => applyGlobalReconciliation("0000000000000000", { declarerIds: [d.id] }), /plan changed since it was reviewed/);
    near((await owed(d.id)).balanceCdf, dp.current.cdf, "a refused apply changes nothing");
    assert.equal(JSON.stringify((await planGlobalReconciliation({ declarerIds: [d.id] })).declarers[0]), sum, "the report is read-only and repeatable");

    const before = { purchases: await prisma.supplierPurchaseLine.findMany({ where: { purchase: { declarerId: d.id } }, orderBy: { id: "asc" } }), dispatchLines: await prisma.declarerDispatchLine.findMany({ where: { dispatchId: split.id } }), pays: await prisma.declarerPayment.count({ where: { declarerId: d.id } }) };
    const res = await applyGlobalReconciliation(plan.planHash, { declarerIds: [d.id] });
    assert.deepEqual(res.map((r) => r.status), ["applied"]);
    const after = await owed(d.id);
    near(after.balanceCdf, dp.expected.cdf, "AFTER (CDF) = the report's promise"); near(after.balanceUsd, dp.expected.usd, "AFTER (USD) = the report's promise");
    near(after.balanceCdf, -9_600 - 2_000 - 10_000 - 30 * 2_350 + 5_000, "hand-checked: opening, the three purchase debits (the USD one at its saved rate), the payment");
    // History intact: no purchase line, dispatch line, status, payment or reference changed.
    assert.deepEqual(await prisma.supplierPurchaseLine.findMany({ where: { purchase: { declarerId: d.id } }, orderBy: { id: "asc" } }), before.purchases);
    assert.deepEqual(await prisma.declarerDispatchLine.findMany({ where: { dispatchId: split.id } }), before.dispatchLines);
    assert.equal((await prisma.declarerDispatch.findUniqueOrThrow({ where: { id: split.id } })).status, "approved"); assert.equal(await prisma.declarerPayment.count({ where: { declarerId: d.id } }), before.pays);
    assert.equal(await prisma.auditLog.count({ where: { entity: "Declarer", action: "reconcile", detail: { contains: dp.declarer } } }), 1, "audited with the rollback");
    // Statements: Purchase debits, no dispatch or Goods Received rows, closings = canonical in BOTH currencies, Detailed = Summary.
    const sts = (await statement(d.id)).statements;
    for (const view of ["detailed", "summary"] as const) {
      const rows = lines(ledgerFor(d, sts, "CDF", view)).filter((r) => r.description !== "Opening Balance" && r.balanceValue !== null);
      assert.ok(rows.every((r) => !/Dispatch|Goods Received/i.test(r.description)), `${view}: no dispatch / goods received rows`);
      assert.equal(rows.filter((r) => /^Purchase/.test(clean(r.description))).length >= 2, true, `${view}: purchase debit rows`);
    }
    near(sts.find((x) => x.currency === "CDF")!.closingBalance, after.balanceCdf); near(sts.find((x) => x.currency === "USD")!.closingBalance, after.balanceUsd);
    // The USD purchase shows $30 in the USD statement and its FC equivalent in the CDF one (the purchase's own rate).
    assert.equal(P2.id.length > 0 && lines(ledgerFor(d, sts, "USD")).some((r) => r.debitValue === 30), true);
    // Idempotent: a second report proposes nothing and a second apply changes nothing.
    const again = await planGlobalReconciliation({ declarerIds: [d.id] }); assert.equal(again.declarers[0].purchases.length, 0); assert.equal(again.declarers[0].alreadyNewRule, 4);
    near(again.declarers[0].expected.cdf, after.balanceCdf, "nothing left to change");
    await applyGlobalReconciliation(again.planHash, { declarerIds: [d.id] }); near((await owed(d.id)).balanceCdf, after.balanceCdf, "a second apply is a no-op");
    // New dispatches still charge nothing; a new purchase still charges once.
    const later = await dispatch(d.id, p, 10, "2026-04-01"); await ok(A().approveDeclarerDispatch(later.id)); near((await owed(d.id)).balanceCdf, after.balanceCdf, "a later dispatch adds nothing");
    // Rollback restores the exact earlier state.
    for (const x of dp.rollback.dispatches) await prisma.declarerDispatch.update({ where: { id: x.id }, data: { declarationAllocation: x.declarationAllocation as never } });
    await prisma.supplierPurchase.updateMany({ where: { id: { in: dp.rollback.purchaseIds } }, data: { declarationOnPurchase: false } });
    near((await owed(d.id)).balanceCdf, dp.current.cdf, "ROLLBACK: the exact earlier balance"); near((await owed(d.id)).balanceUsd, dp.current.usd);
  });

  test("a declarer already on the new rule is untouched; a purchase charged at purchase AND by a dispatch is a BLOCKER and is never applied", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const s = await supplier(), fine = await declarer(), dup = await declarer(), p = await product("oil");
    await buy(s.id, fine.id, [{ p, quantity: 10, unitCost: 100, fee: 50 }], "2026-03-02");                              // created under the new rule
    const mixed = await legacyBuy(s.id, dup.id, [{ p, quantity: 10, unitCost: 100, fee: 70 }], "2026-03-02");
    await legacyDispatch(dup.id, p, 10, "2026-03-05"); await prisma.supplierPurchase.update({ where: { id: mixed.id }, data: { declarationOnPurchase: true } }); // charged both ways
    const plan = await planGlobalReconciliation({ declarerIds: [fine.id, dup.id] });
    const f = plan.declarers.find((x) => x.declarerId === fine.id)!, b = plan.declarers.find((x) => x.declarerId === dup.id)!;
    assert.equal(f.purchases.length, 0); near(f.expected.cdf, f.current.cdf, "nothing to change for a declarer already on the new rule");
    assert.ok(b.blockers.some((x) => /DUPLICATE/.test(x)), "the double charge is detected");
    const before = (await owed(dup.id)).balanceCdf;
    const res = await applyGlobalReconciliation(plan.planHash, { declarerIds: [fine.id, dup.id] });
    assert.equal(res.find((r) => r.declarerId === dup.id)!.status, "skipped"); near((await owed(dup.id)).balanceCdf, before, "a blocked declarer is left exactly as it was");
    assert.equal(res.find((r) => r.declarerId === fine.id)!.status, "applied"); near((await owed(fine.id)).balanceCdf, f.current.cdf);
  });
});
