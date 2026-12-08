// 2026-12-08 — Transport and "Other" driver payments save the exchange rate (CDF per 1 USD) with the transaction: prefilled from Finance → Exchange Rate, never recalculated afterwards.
// Rows saved without a rate are never converted at a later one. Real server actions, local test database, own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getAvailableCash, getCashLedger, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementReport";
import { getTransportPayableRows, getDriverOtherPayments, getTransportDetail, buildTransporterStatement, splitSavedTransportPayments, driverPaymentNumber, getTransportOutstandingHistorical } from "../lib/transport";
import { getDriversOutstandingHistorical } from "../lib/drivers";
import { transportPaymentEquivalent, transportRateCells, rateText, usdEquivalentText, NO_FINANCE_RATE_ERROR, INVALID_RATE_ERROR, RATE_NOT_RECORDED, EQUIVALENT_NOT_AVAILABLE } from "../lib/transportRate";
import { chargeFundingFor } from "../lib/paymentCharges";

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
const tag = `[test] tpr ${Date.now()}`; const PASSWORD = "pw-test-1234";
const FINANCE = 2_320, LATER = 2_400;
let ready = false, userId = "";
const made = { rates: [] as string[], branches: [] as string[], drivers: [] as string[], transports: [] as string[] };

// A Finance rate newer than anything else in the table, removed afterwards.
const setFinance = async (rate: number) => { const last = await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }); const at = new Date(Math.max(Date.now(), (last?.effectiveAt.getTime() ?? 0) + 1000)); made.rates.push((await prisma.exchangeRate.create({ data: { rate, effectiveAt: at, notes: tag } })).id); };

before(async () => {
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const col = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM information_schema.columns WHERE table_name IN ('TransportPayment','DriverPayment') AND column_name = 'exchangeRate'`;
  if (Number(col[0]?.n ?? 0) !== 2) return;
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const u = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: role.id, allBranches: true } }); userId = u.id;
  await prisma.session.create({ data: { token: tag, userId, expiresAt: new Date(Date.now() + 3_600_000) } }); token = tag;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    const payments = [...await prisma.transportPayment.findMany({ where: { transportId: { in: made.transports } }, select: { id: true } }), ...await prisma.driverPayment.findMany({ where: { driverId: { in: made.drivers } }, select: { id: true } })];
    await prisma.companyExpense.deleteMany({ where: { sourceId: { in: payments.map((p) => p.id) } } });
    await prisma.transportPayment.deleteMany({ where: { transportId: { in: made.transports } } });
    await prisma.driverPayment.deleteMany({ where: { driverId: { in: made.drivers } } });
    await prisma.transport.deleteMany({ where: { id: { in: made.transports } } });
    await prisma.driver.deleteMany({ where: { id: { in: made.drivers } } });
    await prisma.branch.deleteMany({ where: { id: { in: made.branches } } });
    await prisma.exchangeRate.deleteMany({ where: { id: { in: made.rates } } });
    await prisma.session.deleteMany({ where: { userId } }); await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

type Res = { ok: boolean; error?: string; id: string };
const ok = async (p: Promise<unknown>) => { const r = (await p) as Res; assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const refused = async (p: Promise<unknown>, message: string) => { const r = (await p) as Res; assert.equal(r.ok, false); assert.equal(r.error, message); };
let n = 0; const name = (k: string) => `${tag} ${k} ${++n}`;
const branch = async () => { const b = await prisma.branch.create({ data: { name: name("branch"), type: "branch" } }); made.branches.push(b.id); return b; };
const driver = async () => { const d = await prisma.driver.create({ data: { name: name("driver") } }); made.drivers.push(d.id); return d; };
const obligation = async (amount = 5_000_000, currency = "CDF") => { const t = await prisma.transport.create({ data: { amount, currency, date: D("2026-03-01"), transporterName: name("carrier") } }); made.transports.push(t.id); return t; };
const tp = (id: string) => prisma.transportPayment.findUniqueOrThrow({ where: { id } });
const dp = (id: string) => prisma.driverPayment.findUniqueOrThrow({ where: { id } });
const near = (a: number, b: number, msg = "") => assert.ok(Math.abs(a - b) < 1e-6, `${msg} expected ${b}, got ${a}`);
const SKIP = "not a local test database or the migration is not applied";
const date = "2026-03-02";

describe("pure rules", () => {
  test("equivalents use only the rate on the payment; none = not recorded / not available, never a guess", () => {
    near(transportPaymentEquivalent({ amount: 2_863_000, currency: "CDF", exchangeRate: 2_320 }).usd!, 2_863_000 / 2_320);
    assert.deepEqual(transportPaymentEquivalent({ amount: 100, currency: "USD", exchangeRate: 2_320 }), { rate: 2_320, usd: 100, cdf: 232_000 });
    for (const exchangeRate of [null, undefined, 0, -5]) {
      const p = { amount: 2_863_000, currency: "CDF", exchangeRate };
      assert.equal(rateText(exchangeRate), RATE_NOT_RECORDED); assert.equal(usdEquivalentText(p), EQUIVALENT_NOT_AVAILABLE);
      assert.deepEqual(transportRateCells(p), [RATE_NOT_RECORDED, EQUIVALENT_NOT_AVAILABLE]);
    }
    assert.deepEqual(transportRateCells({ amount: 2_863_000, currency: "CDF", exchangeRate: 2_320 }), [2_320, 1_234.05]);
  });
  test("a payment charge carries its payment's rate; a payment without one keeps a rate-less charge", () => {
    for (const type of ["transportPayment", "driverPayment"] as const) {
      assert.equal(chargeFundingFor(type, { branchId: "b", affectsBranchBalance: true, exchangeRate: 2_320 })!.exchangeRate, 2_320);
      assert.equal(chargeFundingFor(type, { branchId: null, affectsBranchBalance: false, exchangeRate: 2_320 })!.paidByBranchId, null);
      assert.equal(chargeFundingFor(type, { branchId: "b", affectsBranchBalance: true })!.exchangeRate, null);
    }
  });
  test("every transport payment form renders the shared Finance-rate field and sends it", () => {
    for (const f of ["RecordTransportPaymentForm", "PayTransportButton", "EditDriverPaymentButton"]) {
      const s = readFileSync(`components/suppliers/${f}.tsx`, "utf8");
      assert.match(s, /<TransportRateField /, f); assert.match(s, /exchangeRate, branchId/, f);
    }
    assert.match(readFileSync("components/suppliers/TransportRateField.tsx", "utf8"), /getCurrentExchangeRateForForm/);
  });
});

describe("rate saved on the payment", () => {
  test("CDF and USD obligation payments take the Finance rate when none is sent; an entered rate is saved as entered; an invalid one is refused", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const cdfT = await obligation(), usdT = await obligation(1_000, "USD");
    const a = await ok(A().createTransportPayment({ transportId: cdfT.id, amount: 2_863_000, currency: "CDF", date }));
    const u = await ok(A().createTransportPayment({ transportId: usdT.id, amount: 100, currency: "USD", date }));
    const o = await ok(A().createTransportPayment({ transportId: cdfT.id, amount: 1_000, currency: "CDF", date, exchangeRate: 2_350 }));
    assert.equal((await tp(a.id)).exchangeRate, FINANCE); assert.equal((await tp(a.id)).amount, 2_863_000);
    assert.equal((await tp(u.id)).exchangeRate, FINANCE); assert.equal((await tp(u.id)).amount, 100); assert.equal((await tp(u.id)).currency, "USD");
    assert.equal((await tp(o.id)).exchangeRate, 2_350);
    const log = await prisma.auditLog.findFirst({ where: { userId, entity: "TransportPayment", detail: { contains: "entered on the payment" } } });
    assert.ok(log, "an entered rate that differs from Finance is named in the audit log");
    for (const exchangeRate of [0, -1, Number.NaN]) await refused(A().createTransportPayment({ transportId: cdfT.id, amount: 2_000, currency: "CDF", date, exchangeRate }), INVALID_RATE_ERROR);
  });

  test("driver (Other) payments save it too", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const d = await driver();
    const a = await ok(A().createDriverPayment({ driverId: d.id, amount: 464_000, currency: "CDF", date, notes: "advance" }));
    assert.equal((await dp(a.id)).exchangeRate, FINANCE);
    await refused(A().createDriverPayment({ driverId: d.id, amount: 1, currency: "CDF", date, notes: "x", exchangeRate: 0 }), INVALID_RATE_ERROR);
  });

  test("edits keep the saved rate unless a new one is entered — for obligation and driver payments, through approve and unapprove", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const tr = await obligation(), d = await driver();
    const a = await ok(A().createTransportPayment({ transportId: tr.id, amount: 100_000, currency: "CDF", date }));
    const b = await ok(A().createDriverPayment({ driverId: d.id, amount: 50_000, currency: "CDF", date, notes: "n" }));
    await setFinance(LATER);
    await ok(A().updateTransportPayment({ id: a.id, version: (await tp(a.id)).version, amount: 120_000, date }));
    await ok(A().updateDriverPayment({ id: b.id, version: (await dp(b.id)).version, amount: 60_000, currency: "CDF", date, notes: "n" }));
    assert.equal((await tp(a.id)).exchangeRate, FINANCE); assert.equal((await dp(b.id)).exchangeRate, FINANCE);
    await ok(A().approveTransportPayment(a.id)); await ok(A().approveDriverPayment(b.id));
    await setFinance(LATER + 100);
    assert.equal((await tp(a.id)).exchangeRate, FINANCE); assert.equal((await dp(b.id)).exchangeRate, FINANCE);
    await ok(A().unapproveTransportPayment(a.id)); await ok(A().unapproveDriverPayment(b.id));
    assert.equal((await tp(a.id)).exchangeRate, FINANCE); assert.equal((await dp(b.id)).exchangeRate, FINANCE);
    await ok(A().updateTransportPayment({ id: a.id, version: (await tp(a.id)).version, amount: 120_000, date, exchangeRate: 2_330 }));
    await ok(A().updateDriverPayment({ id: b.id, version: (await dp(b.id)).version, amount: 60_000, currency: "CDF", date, notes: "n", exchangeRate: 2_340 }));
    assert.equal((await tp(a.id)).exchangeRate, 2_330); assert.equal((await dp(b.id)).exchangeRate, 2_340);
    await ok(A().deleteTransportPayment(a.id, PASSWORD)); await ok(A().deleteDriverPayment(b.id, PASSWORD));
  });

  test("the audit log records an overridden rate on a new payment and the old and new rate on an edit", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const tr = await obligation(), d = await driver();
    const a = await ok(A().createTransportPayment({ transportId: tr.id, amount: 100_000, currency: "CDF", date, exchangeRate: 2_330 }));
    const b = await ok(A().createDriverPayment({ driverId: d.id, amount: 50_000, currency: "CDF", date, notes: "n", exchangeRate: 2_340 }));
    const logged = (entity: string, action: string) => prisma.auditLog.findFirstOrThrow({ where: { userId, entity, action }, orderBy: { createdAt: "desc" } });
    for (const [entity, rate] of [["TransportPayment", 2_330], ["DriverPayment", 2_340]] as const) {
      assert.ok((await logged(entity, "create")).detail.includes(`rate ${rate} FC/$ (Finance rate ${FINANCE}; entered on the payment)`), entity);
    }
    await ok(A().updateTransportPayment({ id: a.id, version: (await tp(a.id)).version, amount: 100_000, date, exchangeRate: 2_360 }));
    await ok(A().updateDriverPayment({ id: b.id, version: (await dp(b.id)).version, amount: 50_000, currency: "CDF", date, notes: "n", exchangeRate: 2_370 }));
    for (const [entity, before, after] of [["TransportPayment", 2_330, 2_360], ["DriverPayment", 2_340, 2_370]] as const) {
      const entry = await logged(entity, "update");
      assert.equal(JSON.parse(entry.previousValues ?? "{}").exchangeRate, before, entity);
      assert.equal(JSON.parse(entry.newValues ?? "{}").exchangeRate, after, entity);
    }
    await ok(A().deleteTransportPayment(a.id, PASSWORD)); await ok(A().deleteDriverPayment(b.id, PASSWORD));
  });
});

describe("funding: the saved rate decides both currency views of a branch; company cash moves only the recorded currency", () => {
  test("branch-funded CDF payment with a charge: CDF and USD views fall at the saved rate, cash unmoved, a later Finance rate changes nothing, unapproval restores", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const b = await branch(), tr = await obligation();
    const cash = await getAvailableCash(), before = await getBranchGoodsBalanceOnly(b.id);
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: 2_320_000, currency: "CDF", date, branchId: b.id, charges: 23_200 }));
    await ok(A().approveTransportPayment(p.id));
    await setFinance(LATER);
    const after = await getBranchGoodsBalanceOnly(b.id);
    near(after.balanceCdf, before.balanceCdf - 2_343_200, "CDF");
    near(after.balanceUsd, before.balanceUsd - 1_010, "USD at 2,320");
    const cashAfter = await getAvailableCash(); near(cashAfter.cdf, cash.cdf); near(cashAfter.usd, cash.usd);
    const listed = (await getBranchesWithGoodsBalances()).find((x) => x.id === b.id)!;
    near(listed.balanceCdf, after.balanceCdf); near(listed.balanceUsd, after.balanceUsd);
    const detail = (await getBranchGoodsDetail(b.id))!;
    near(detail.balanceUsd, after.balanceUsd);
    const row = detail.attributedPayments.find((x) => x.id === p.id)!;
    assert.equal(row.exchangeRate, FINANCE); assert.match(row.description, new RegExp(`\\(TR-${1000 + tr.seq}\\)`));
    const stmt = (await getBranchStatement({ branchId: b.id, from: D("2026-01-01"), to: D("2026-12-31") }))!;
    const usdLine = stmt.statements.find((s) => s.currency === "USD")!.rows.find((r) => /Transport Payment/.test(r.description))!;
    near(usdLine.credit, 1_000); assert.equal(usdLine.exchangeRate, FINANCE);
    const charge = await prisma.companyExpense.findFirstOrThrow({ where: { sourceType: "transportPayment", sourceId: p.id } });
    assert.equal(charge.exchangeRate, FINANCE); assert.equal(charge.paidByBranchId, b.id);
    await ok(A().unapproveTransportPayment(p.id));
    const restored = await getBranchGoodsBalanceOnly(b.id);
    near(restored.balanceCdf, before.balanceCdf); near(restored.balanceUsd, before.balanceUsd);
  });

  test("branch-funded USD driver payment: the CDF view uses the saved rate", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const b = await branch(), d = await driver(), before = await getBranchGoodsBalanceOnly(b.id);
    const p = await ok(A().createDriverPayment({ driverId: d.id, amount: 10, currency: "USD", date, notes: "n", branchId: b.id }));
    await ok(A().approveDriverPayment(p.id));
    const after = await getBranchGoodsBalanceOnly(b.id);
    near(after.balanceUsd, before.balanceUsd - 10); near(after.balanceCdf, before.balanceCdf - 10 * FINANCE);
  });

  test("company-funded: only the recorded currency leaves Available Cash, and the cash ledger row carries the saved rate", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const tr = await obligation(), before = await getAvailableCash();
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: 232_000, currency: "CDF", date }));
    await ok(A().approveTransportPayment(p.id));
    const after = await getAvailableCash(); near(after.cdf, before.cdf - 232_000); near(after.usd, before.usd);
    const line = (await getCashLedger({})).find((r) => r.type === "Transport Payment" && r.description.includes(tr.transporterName))!;
    assert.equal(line.rate, FINANCE);
  });
});

describe("history, valuation and records saved without a rate", () => {
  test("history, statement and detail show the saved rate; a row without one stays without it, even after an edit that sends none", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const tr = await obligation();
    const old = await prisma.transportPayment.create({ data: { transportId: tr.id, amount: 2_863_000, currency: "CDF", date: D(date), status: "pending", locked: false } });
    const fresh = await ok(A().createTransportPayment({ transportId: tr.id, amount: 1_000, currency: "CDF", date }));
    await ok(A().updateTransportPayment({ id: old.id, version: old.version, amount: 2_863_000, date, notes: "checked" }));
    assert.equal((await tp(old.id)).exchangeRate, null, "never given today's rate");
    await ok(A().approveTransportPayment(old.id)); await ok(A().approveTransportPayment(fresh.id));
    assert.equal((await tp(old.id)).exchangeRate, null);
    const rows = await getTransportPayableRows();
    const saved = splitSavedTransportPayments(rows).all;
    assert.equal(saved.find((x) => x.id === old.id)!.exchangeRate, null); assert.equal(saved.find((x) => x.id === fresh.id)!.exchangeRate, FINANCE);
    assert.equal((await getTransportDetail(tr.id))!.payments.find((x) => x.id === fresh.id)!.exchangeRate, FINANCE);
    const lines = buildTransporterStatement(tr.transporterName, rows)[0].lines.filter((l) => l.description === "Transport Payment");
    assert.deepEqual(lines.map((l) => l.exchangeRate).sort(), [FINANCE, null].sort());
  });

  test("Other driver payments are valued in USD at their saved rate, so a Finance change moves only the rate-less ones", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(FINANCE);
    const d = await driver();
    const p = await ok(A().createDriverPayment({ driverId: d.id, amount: 232_000, currency: "CDF", date, notes: "n" }));
    await ok(A().approveDriverPayment(p.id));
    assert.equal((await getDriverOtherPayments()).find((x) => x.id === p.id)!.exchangeRate, FINANCE);
    const ref = driverPaymentNumber((await dp(p.id)).seq);
    for (const read of [getDriversOutstandingHistorical, getTransportOutstandingHistorical]) {
      const h = await read();
      assert.ok(!h.fallback.some((f) => f.ref === ref), "not on the Finance fallback");
      assert.ok(h.rateUsage.transaction.count >= 1);
      near(h.convertedCdf + h.unconvertedCdf, h.outstanding.CDF, "tie-out");
    }
    const at1 = (await getDriversOutstandingHistorical()).usdEquivalent;
    await setFinance(LATER);
    const h2 = await getDriversOutstandingHistorical();
    const fallbackCdf = h2.fallback.reduce((a, f) => a + f.cdf, 0);
    near(h2.usdEquivalent - at1, fallbackCdf / LATER - fallbackCdf / FINANCE, "only fallback amounts moved");
  });

  test("with no Finance rate at all a new payment needs an entered rate", async (t) => {
    if (!ready) return t.skip(SKIP);
    if (await prisma.exchangeRate.count({ where: { notes: { not: tag } } })) return t.skip("this database has its own Finance rates; they are not deleted for a test");
    await prisma.exchangeRate.deleteMany({ where: { notes: tag } });
    const tr = await obligation();
    await refused(A().createTransportPayment({ transportId: tr.id, amount: 1_000, currency: "CDF", date }), NO_FINANCE_RATE_ERROR);
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: 1_000, currency: "CDF", date, exchangeRate: 2_300 }));
    assert.equal((await tp(p.id)).exchangeRate, 2_300);
  });
});
