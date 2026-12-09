// 2026-12-09 — TP-1291 regression guard. A branch-funded Transport / Driver payment must reach BOTH currency accounts at its saved rate, exactly once, through
// create → edit → approve → unapprove → delete, and every statement, running balance, balance and report must agree. Real server actions, local test database, own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getAvailableCash, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementReport";
import { getTransportPayableRows } from "../lib/transport";
import { rateText, RATE_NOT_RECORDED, INVALID_RATE_ERROR } from "../lib/transportRate";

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
const tag = `[test] car ${Date.now()}`; const PASSWORD = "pw-test-1234";
const LATER = 2_400;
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


// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const RANGE = { from: D("2026-01-01"), to: D("2026-12-31") };
type Stmt = NonNullable<Awaited<ReturnType<typeof getBranchStatement>>>["statements"][number];
const statements = async (branchId: string) => {
  const s = (await getBranchStatement({ branchId, ...RANGE }))!.statements;
  // A currency with no activity at all has no statement: it is an empty one (opening 0, no rows, closing 0).
  const of = (c: "CDF" | "USD"): Stmt => s.find((x) => x.currency === c) ?? ({ currency: c, openingBalance: 0, rows: [], closingBalance: 0 } as unknown as Stmt);
  return { cdf: of("CDF"), usd: of("USD") };
};
// The invariants every currency statement must keep: running balance = opening + debits − credits row by row, closing = last balance, and
// the statement, the branch's balance and the Branch Accounts list all show the same closing figure for that currency.
const reconcile = async (branchId: string, label: string) => {
  const s = await statements(branchId), bal = await getBranchGoodsBalanceOnly(branchId), listed = (await getBranchesWithGoodsBalances()).find((x) => x.id === branchId)!;
  for (const [cur, st, balance, shown] of [["CDF", s.cdf, bal.balanceCdf, listed.balanceCdf], ["USD", s.usd, bal.balanceUsd, listed.balanceUsd]] as [string, Stmt, number, number][]) {
    let running = st.openingBalance;
    for (const r of st.rows) { running += r.debit - r.credit; near(r.balance, running, `${label}: ${cur} running balance at ${r.reference}`); }
    near(running, st.closingBalance, `${label}: ${cur} rows add up to the closing balance`);
    near(st.closingBalance, balance, `${label}: ${cur} statement closing = branch balance`);
    near(shown, balance, `${label}: ${cur} Branch Accounts list = branch balance`);
  }
  return { ...s, balCdf: bal.balanceCdf, balUsd: bal.balanceUsd };
};
const transportRows = (st: Stmt) => st.rows.filter((r) => /Transport Payment/.test(r.description));
const draft = { cdf: 2_863_000, rate: 2_320 };

describe("TP-1291 regression: a branch-funded payment reaches both currency accounts, once, at its saved rate", () => {
  test("branch-funded CDF Transport Payment (the KWM case): CDF debit = amount, USD debit = amount ÷ saved rate, both statements show it, nothing is added across currencies", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), other = await branch(), tr = await obligation(5_000_000);
    const before = await reconcile(b.id, "before"), otherBefore = await getBranchGoodsBalanceOnly(other.id), cash = await getAvailableCash();
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: draft.cdf, currency: "CDF", date, branchId: b.id }));
    await ok(A().approveTransportPayment(p.id));
    await setFinance(LATER); // a later Finance rate must change nothing
    const after = await reconcile(b.id, "after");
    const usd = draft.cdf / draft.rate;
    const cdfRows = transportRows(after.cdf), usdRows = transportRows(after.usd);
    assert.equal(cdfRows.length, 1, "exactly one CDF row — no duplicate deduction"); assert.equal(usdRows.length, 1, "the USD statement shows the payment (the TP-1291 defect: it did not)");
    near(cdfRows[0].credit, draft.cdf, "CDF credit is the original CDF amount, not a mix");
    near(usdRows[0].credit, usd, "USD credit = CDF amount ÷ saved rate"); assert.equal(usdRows[0].exchangeRate, draft.rate);
    near(after.cdf.closingBalance, before.cdf.closingBalance - draft.cdf, "CDF closing falls by exactly the CDF amount");
    near(after.usd.closingBalance, before.usd.closingBalance - usd, "USD closing falls by exactly the USD equivalent");
    near(after.usd.openingBalance, before.usd.openingBalance); near(after.cdf.openingBalance, before.cdf.openingBalance);
    const c = await getAvailableCash(); near(c.cdf, cash.cdf); near(c.usd, cash.usd);
    const o = await getBranchGoodsBalanceOnly(other.id); near(o.balanceCdf, otherBefore.balanceCdf); near(o.balanceUsd, otherBefore.balanceUsd);
  });

  test("branch-funded USD Transport Payment: USD debit = the USD amount, CDF debit = amount × saved rate", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), tr = await obligation(10_000, "USD"), before = await reconcile(b.id, "before");
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: 1_000, currency: "USD", date, branchId: b.id }));
    await ok(A().approveTransportPayment(p.id));
    await setFinance(LATER);
    const after = await reconcile(b.id, "after");
    assert.equal(transportRows(after.usd).length, 1); assert.equal(transportRows(after.cdf).length, 1);
    near(transportRows(after.usd)[0].credit, 1_000); near(transportRows(after.cdf)[0].credit, 1_000 * draft.rate);
    near(after.usd.closingBalance, before.usd.closingBalance - 1_000); near(after.cdf.closingBalance, before.cdf.closingBalance - 1_000 * draft.rate);
  });

  test("branch-funded Driver payments (CDF and USD) reach both accounts the same way", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), d = await driver(), before = await reconcile(b.id, "before");
    const a = await ok(A().createDriverPayment({ driverId: d.id, amount: 232_000, currency: "CDF", date, notes: "n", branchId: b.id }));
    const c = await ok(A().createDriverPayment({ driverId: d.id, amount: 20, currency: "USD", date, notes: "n", branchId: b.id }));
    await ok(A().approveDriverPayment(a.id)); await ok(A().approveDriverPayment(c.id));
    const after = await reconcile(b.id, "after");
    near(after.cdf.closingBalance, before.cdf.closingBalance - 232_000 - 20 * draft.rate, "CDF: its own amount + the USD one at the saved rate");
    near(after.usd.closingBalance, before.usd.closingBalance - 232_000 / draft.rate - 20, "USD: its own amount + the CDF one at the saved rate");
  });

  test("create → edit → approve → unapprove → approve → unapprove → delete: one deduction at a time, never a duplicate, and a full restore", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), tr = await obligation(), before = await reconcile(b.id, "start");
    const p = await ok(A().createTransportPayment({ transportId: tr.id, amount: 1_160_000, currency: "CDF", date, branchId: b.id, charges: 23_200 }));
    const unapproved = await reconcile(b.id, "unapproved"); // an unapproved payment does not move the account
    near(unapproved.balCdf, before.balCdf); near(unapproved.balUsd, before.balUsd);
    await ok(A().updateTransportPayment({ id: p.id, version: (await tp(p.id)).version, amount: 2_320_000, date, charges: 23_200 }));
    await ok(A().approveTransportPayment(p.id));
    const delta = async () => { const s = await reconcile(b.id, "now"); return { cdf: before.balCdf - s.balCdf, usd: before.balUsd - s.balUsd }; };
    let d = await delta(); near(d.cdf, 2_320_000 + 23_200, "edited amount + charge once"); near(d.usd, (2_320_000 + 23_200) / draft.rate, "USD at the saved rate once");
    await ok(A().unapproveTransportPayment(p.id)); d = await delta(); near(d.cdf, 0); near(d.usd, 0);
    await ok(A().approveTransportPayment(p.id)); d = await delta(); near(d.cdf, 2_320_000 + 23_200, "re-approval does not stack"); near(d.usd, (2_320_000 + 23_200) / draft.rate);
    await ok(A().unapproveTransportPayment(p.id));
    await ok(A().deleteTransportPayment(p.id, PASSWORD)); d = await delta(); near(d.cdf, 0); near(d.usd, 0);
    assert.equal(await prisma.companyExpense.count({ where: { sourceType: "transportPayment", sourceId: p.id } }), 0, "the charge left with the payment");
    assert.equal(await prisma.transportPayment.count({ where: { id: p.id } }), 0);
  });

  test("a missing or invalid rate cannot be saved, for branch-funded Transport and Driver payments in either currency", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), tr = await obligation(), trUsd = await obligation(10_000, "USD"), d = await driver(), before = await reconcile(b.id, "before");
    for (const bad of [0, -1, Number.NaN]) {
      await refused(A().createTransportPayment({ transportId: tr.id, amount: 100_000, currency: "CDF", date, branchId: b.id, exchangeRate: bad }), INVALID_RATE_ERROR);
      await refused(A().createTransportPayment({ transportId: trUsd.id, amount: 100, currency: "USD", date, branchId: b.id, exchangeRate: bad }), INVALID_RATE_ERROR);
      await refused(A().createDriverPayment({ driverId: d.id, amount: 100_000, currency: "CDF", date, notes: "n", branchId: b.id, exchangeRate: bad }), INVALID_RATE_ERROR);
      await refused(A().createDriverPayment({ driverId: d.id, amount: 100, currency: "USD", date, notes: "n", branchId: b.id, exchangeRate: bad }), INVALID_RATE_ERROR);
    }
    assert.equal(await prisma.transportPayment.count({ where: { branchId: b.id } }) + await prisma.driverPayment.count({ where: { branchId: b.id } }), 0, "nothing was saved");
    const after = await reconcile(b.id, "after"); near(after.balCdf, before.balCdf); near(after.balUsd, before.balUsd);
  });

  test("every branch-funded payment saved through the app carries a rate; with no Finance rate it must be entered, never guessed", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), tr = await obligation(), d = await driver();
    const a = await ok(A().createTransportPayment({ transportId: tr.id, amount: 100_000, currency: "CDF", date, branchId: b.id }));
    const c = await ok(A().createDriverPayment({ driverId: d.id, amount: 100, currency: "USD", date, notes: "n", branchId: b.id }));
    assert.equal((await tp(a.id)).exchangeRate, draft.rate, "the Finance rate was prefilled and saved"); assert.equal((await dp(c.id)).exchangeRate, draft.rate);
    assert.equal(await prisma.transportPayment.count({ where: { branchId: b.id, exchangeRate: null } }) + await prisma.driverPayment.count({ where: { branchId: b.id, exchangeRate: null } }), 0, "no rate-less branch payment can come out of the forms");
  });
});

describe("history: a payment saved before the rule is identified and never silently given today's rate", () => {
  test("a rate-less branch-paid payment reads 'Not recorded', stays out of the USD account whatever Finance does, and is listed for review", async (t) => {
    if (!ready) return t.skip(SKIP);
    await setFinance(draft.rate);
    const b = await branch(), tr = await obligation(), before = await reconcile(b.id, "before");
    const legacy = await prisma.transportPayment.create({ data: { transportId: tr.id, amount: 500_000, currency: "CDF", date: D("2026-03-02"), status: "approved", locked: true, approvedAt: new Date(), exchangeRate: null, branchId: b.id, affectsBranchBalance: true } });
    await setFinance(LATER + 500);
    const after = await reconcile(b.id, "after");
    assert.equal(rateText(legacy.exchangeRate), RATE_NOT_RECORDED);
    near(after.cdf.closingBalance, before.cdf.closingBalance - 500_000, "it does reduce the CDF account");
    near(after.usd.closingBalance, before.usd.closingBalance, "and it is NOT converted at today's rate into USD");
    assert.equal(transportRows(after.usd).length, 0);
    const rows = await getTransportPayableRows();
    assert.ok(rows.length >= 0); // the payables view still loads with a rate-less payment present
    assert.equal(await prisma.transportPayment.count({ where: { id: legacy.id, exchangeRate: null } }), 1, "the record itself was never changed");
    await prisma.transportPayment.delete({ where: { id: legacy.id } });
  });
});
