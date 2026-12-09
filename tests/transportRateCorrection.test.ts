// The live KWM case: an approved, branch-funded Transport Payment in CDF saved BEFORE payments carried a rate. The branch's CDF account was debited; the USD account and its running balance
// never saw it. The approved correction stores the rate Finance had when it was recorded; these tests prove it reconciles everywhere, touches nothing else, and reverts exactly.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { noTestDatabase } from "./testDb";
import { getBranchStatement } from "../lib/statementBuilders";
import { getBranchesWithGoodsBalances, getAvailableCash } from "../lib/metrics";
import { branchSettlementTable } from "../lib/balanceReportTables";
import { getManagementSummary } from "../lib/managementSummary";
import { rateEvidence } from "../lib/transportRateEvidence";
import { planCorrections, applyCorrections, confirmationCode } from "../lib/transportRateCorrection";
import { getConfiguredTimezone } from "../lib/timezone";
import { parseBusinessDate } from "../lib/format";

const tag = `[test] kwm ${Date.now()}`;
const made = { branch: "", category: "", rates: [] as string[], transports: [] as string[], payments: [] as string[], expenses: [] as string[] };
let ready = false;
const SKIP = "database not reachable";
const FINANCE = 2_300, OTHER = 2_400, AMOUNT = 2_863_000, LATER = 2_400_000, CHARGE = 1_000;
const D = (s: string) => parseBusinessDate(s);
const near = (a: number, b: number, m: string, eps = 0.005) => assert.ok(Math.abs(a - b) < eps, `${m}: ${a} vs ${b}`);

let A = "", B = "", C = "", expenseId = "", refA = "";

before(async () => {
  if (await noTestDatabase()) return;
  // A Finance rate history far in the past, so no other rate is in force at the payment's recording time.
  for (const [rate, at] of [[2_200, "2025-02-01T08:00:00.000Z"], [FINANCE, "2025-03-01T08:00:00.000Z"]] as const) made.rates.push((await prisma.exchangeRate.create({ data: { rate, effectiveAt: new Date(at), createdAt: new Date(at) } })).id);
  const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } }); made.branch = branch.id;
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: 5_000_000, amountUsd: 2_000, convention: "business", effectiveDate: D("2025-01-01") } });
  made.category = (await prisma.expenseCategory.create({ data: { name: `${tag} category` } })).id;
  const transport = async (amount: number) => { const t = await prisma.transport.create({ data: { amount, currency: "CDF", date: D("2025-03-01"), transporterName: `${tag} carrier` } }); made.transports.push(t.id); return t; };
  const pay = async (data: { transportId: string; amount: number; date: string; createdAt: string; exchangeRate: number | null; branch: boolean }) => {
    const p = await prisma.transportPayment.create({ data: { transportId: data.transportId, amount: data.amount, currency: "CDF", date: D(data.date), createdAt: new Date(data.createdAt), status: "approved", locked: true, approvedAt: new Date(data.createdAt), exchangeRate: data.exchangeRate, branchId: data.branch ? branch.id : null, affectsBranchBalance: data.branch } });
    made.payments.push(p.id); return p;
  };
  // A: the KWM payment — branch-funded, CDF, no rate, recorded on its own date (10 Mar 2025). B: a later payment that DOES carry a rate. C: a company-funded payment without a rate.
  const a = await pay({ transportId: (await transport(AMOUNT)).id, amount: AMOUNT, date: "2025-03-10", createdAt: "2025-03-10T10:00:00.000Z", exchangeRate: null, branch: true });
  const b = await pay({ transportId: (await transport(LATER)).id, amount: LATER, date: "2025-03-15", createdAt: "2025-03-15T10:00:00.000Z", exchangeRate: OTHER, branch: true });
  const c = await pay({ transportId: (await transport(10_000)).id, amount: 10_000, date: "2025-03-12", createdAt: "2025-03-12T10:00:00.000Z", exchangeRate: null, branch: false });
  [A, B, C] = [a.id, b.id, c.id]; refA = `#${1000 + a.seq}`;
  const e = await prisma.companyExpense.create({ data: { date: D("2025-03-10"), categoryId: made.category, description: `${tag} charge`, currency: "CDF", amount: CHARGE, status: "approved", sourceType: "transportPayment", sourceId: a.id, paidByBranchId: branch.id, affectsBranchBalance: false, exchangeRate: null } });
  expenseId = e.id; made.expenses.push(e.id);
  ready = true;
});
after(async () => {
  await prisma.auditLog.deleteMany({ where: { role: "approved correction", branchName: `${tag} branch` } });
  await prisma.companyExpense.deleteMany({ where: { id: { in: made.expenses } } });
  await prisma.transportPayment.deleteMany({ where: { id: { in: made.payments } } });
  await prisma.transport.deleteMany({ where: { id: { in: made.transports } } });
  if (made.category) await prisma.expenseCategory.delete({ where: { id: made.category } }).catch(() => {});
  if (made.branch) { await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: made.branch } }); await prisma.branch.delete({ where: { id: made.branch } }).catch(() => {}); }
  await prisma.exchangeRate.deleteMany({ where: { id: { in: made.rates } } });
  await prisma.$disconnect();
});

const window = () => ({ from: D("2025-01-01"), to: D("2025-04-01") });
async function snapshot() {
  const { from, to } = window();
  const st = await getBranchStatement({ branchId: made.branch, from, to });
  const cdf = st!.statements.find((s) => s.currency === "CDF")!, usd = st!.statements.find((s) => s.currency === "USD")!;
  const bal = (await getBranchesWithGoodsBalances(undefined, undefined, true)).find((b) => b.id === made.branch)!;
  const settlement = await branchSettlementTable({});
  const general = (await getManagementSummary()).branches.usd;
  const cash = await getAvailableCash();
  const e = await prisma.companyExpense.findUniqueOrThrow({ where: { id: expenseId } });
  return { cdf, usd, bal, settlementRow: settlement.rows.find((r) => String(r[0]).startsWith(tag)), general, cash, expenseRate: e.exchangeRate };
}
type Line = { reference: string; debit: number; credit: number; balance: number; exchangeRate: number | null };
const rowFor = (s: { rows: Line[] }) => s.rows.find((r) => r.reference === refA);

describe("a branch-funded Transport Payment saved without a rate (the live KWM case)", () => {
  let before_: Awaited<ReturnType<typeof snapshot>>;
  test("reproduced: the CDF account was debited, the USD account and its running balance never saw it", async (t) => {
    if (!ready) return t.skip(SKIP);
    before_ = await snapshot();
    const row = rowFor(before_.cdf)!;
    assert.ok(row, "the CDF statement lists the payment");
    assert.equal(row.credit, AMOUNT);
    assert.equal(row.exchangeRate, null, "no rate recorded");
    assert.equal(rowFor(before_.usd), undefined, "the USD statement has no deduction for it");
    // USD opening 2,000 owed; only payment B (2,400,000 at 2,400 = $1,000) reached the USD account.
    near(before_.usd.closingBalance, 2_000 - 1_000, "USD closing misses payment A");
    near(before_.cdf.closingBalance, 5_000_000 - AMOUNT - LATER - CHARGE, "CDF closing has A, B and A's charge");
    near(before_.bal.balanceUsd, before_.usd.closingBalance, "branch account agrees with its statement");
  });

  test("the rate evidence is the Finance rate in force when it was recorded; no other rate is guessed", async (t) => {
    if (!ready) return t.skip(SKIP);
    const rates = await prisma.exchangeRate.findMany({ orderBy: { effectiveAt: "asc" }, select: { rate: true, effectiveAt: true, createdAt: true } });
    const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id: A } });
    const ev = rateEvidence(p, rates, await getConfiguredTimezone());
    assert.equal(ev.finding, "CANDIDATE"); assert.equal(ev.rate, FINANCE);
    // Recorded two days after the rate changed to FINANCE, on its own date: still the single rate.
    const back = rateEvidence({ date: D("2025-03-10"), createdAt: new Date("2025-03-20T10:00:00.000Z") }, rates, await getConfiguredTimezone());
    assert.equal(back.finding, "REVIEW", "recorded later than its date: a person must choose");
    const none = rateEvidence({ date: D("2025-01-10"), createdAt: new Date("2025-01-10T10:00:00.000Z") }, rates, await getConfiguredTimezone());
    assert.equal(none.finding, "NONE"); assert.equal(none.rate, null);
  });

  test("the plan refuses anything not approved: wrong rate without a basis, a payment that already has a rate, an empty or unknown id", async (t) => {
    if (!ready) return t.skip(SKIP);
    const tz = await getConfiguredTimezone();
    const [a, b, c, d] = await planCorrections(prisma, [{ id: A, rate: OTHER }, { id: B, rate: FINANCE }, { id: A, rate: 0 }, { id: "nope", rate: FINANCE }], tz);
    assert.match(a.problem ?? "", /a different rate needs the owner's written basis/);
    assert.match(b.problem ?? "", /already has a saved rate/);
    assert.match(c.problem ?? "", /listed twice|greater than zero/);
    assert.equal(d.problem, "no such payment");
    const ok = await planCorrections(prisma, [{ id: A, rate: OTHER, note: "owner: rate agreed with the carrier" }], tz);
    assert.equal(ok[0].problem, null, "a different rate is allowed only with the owner's written basis");
    const [good] = await planCorrections(prisma, [{ id: A, rate: FINANCE }], tz);
    assert.equal(good.problem, null);
    assert.equal(good.branch, `${tag} branch`); assert.equal(good.chargeExpense?.id, expenseId);
    await assert.rejects(() => applyCorrections(prisma, [good], { revert: false, confirm: "wrong", reason: "x" }), /confirmation code does not match/);
    await assert.rejects(() => applyCorrections(prisma, [{ ...good, problem: "x" }], { revert: false, confirm: confirmationCode([good], false), reason: "x" }), /Not applying/);
    assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: A } })).exchangeRate, null, "nothing was written");
  });

  test("applied: USD gains exactly amount ÷ rate; CDF, company cash and every other branch are untouched; statements, balances and reports agree; the charge carries the rate", async (t) => {
    if (!ready) return t.skip(SKIP);
    const tz = await getConfiguredTimezone();
    const plans = await planCorrections(prisma, [{ id: A, rate: FINANCE }], tz);
    const done = await applyCorrections(prisma, plans, { revert: false, confirm: confirmationCode(plans, false), reason: "test: owner approval" });
    assert.deepEqual(done, { payments: 1, expenses: 1 });
    const x = AMOUNT / FINANCE; // 1,244.78…
    const xc = CHARGE / FINANCE; // the payment's own branch-paid charge follows it into USD: 0.43
    const after_ = await snapshot();
    // CDF: identical.
    assert.deepEqual(after_.cdf.rows.map((r) => [r.reference, r.debit, r.credit, r.balance]), before_.cdf.rows.map((r) => [r.reference, r.debit, r.credit, r.balance]), "CDF statement unchanged");
    near(after_.cdf.closingBalance, before_.cdf.closingBalance, "CDF closing");
    // USD: the row exists with the saved rate and the equivalent; opening unchanged; closing and every later balance fall by x.
    const row = rowFor(after_.usd)!;
    assert.ok(row, "the USD statement now shows the payment");
    near(row.credit, x, "USD credit = CDF amount / saved rate"); assert.equal(row.exchangeRate, FINANCE);
    near(after_.usd.openingBalance, before_.usd.openingBalance, "USD opening");
    near(after_.usd.closingBalance, before_.usd.closingBalance - x - xc, "USD closing = before - payment/rate - charge/rate");
    assert.ok(after_.usd.rows.some((r) => r.credit > 0 && Math.abs(r.credit - xc) < 0.005 && r.exchangeRate === FINANCE), "the charge shows in USD at the same rate");
    // Running balance: opening + debits − credits, row by row, in order.
    let running = after_.usd.openingBalance;
    for (const r of after_.usd.rows) { running += r.debit - r.credit; near(r.balance, running, `USD running balance at ${r.reference}`); }
    near(running, after_.usd.closingBalance, "USD rows add up to the closing balance");
    // The same figure in the Branch Accounts balance, the Branch Settlement report and the General Report.
    near(after_.bal.balanceUsd, before_.bal.balanceUsd - x - xc, "branch account USD"); near(after_.bal.balanceCdf, before_.bal.balanceCdf, "branch account CDF");
    assert.notEqual(after_.settlementRow, before_.settlementRow, "the Branch Settlement report moved");
    near(after_.general - before_.general, -(x + xc), "General Report Branches total moves by exactly the same USD");
    // Company cash did not move: a branch-funded payment never touches it.
    assert.deepEqual(after_.cash, before_.cash, "company cash unchanged");
    assert.equal(after_.expenseRate, FINANCE, "its branch-paid charge carries the same rate");
    // Nothing else on the payment changed.
    const p = await prisma.transportPayment.findUniqueOrThrow({ where: { id: A } });
    assert.equal(p.amount, AMOUNT); assert.equal(p.status, "approved"); assert.equal(p.locked, true); assert.equal(p.branchId, made.branch); assert.equal(p.date.getTime(), D("2025-03-10").getTime());
    // The company-funded and the already-rated payments were not touched.
    assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: C } })).exchangeRate, null);
    assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: B } })).exchangeRate, OTHER);
    // One audit entry with the previous and new value.
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "correction", branchName: `${tag} branch` }, orderBy: { createdAt: "desc" } });
    assert.equal(JSON.parse(log.previousValues!).exchangeRate, null); assert.equal(JSON.parse(log.newValues!).exchangeRate, FINANCE); assert.match(log.detail, /owner approval/);
  });

  test("not repeatable: a second apply is refused and writes nothing", async (t) => {
    if (!ready) return t.skip(SKIP);
    const [again] = await planCorrections(prisma, [{ id: A, rate: FINANCE }], await getConfiguredTimezone());
    assert.match(again.problem ?? "", /already has a saved rate/);
    await assert.rejects(() => applyCorrections(prisma, [again], { revert: false, confirm: confirmationCode([again], false), reason: "x" }), /Not applying/);
  });

  test("reverted: exactly those rows go back to no rate and every figure returns to its starting value", async (t) => {
    if (!ready) return t.skip(SKIP);
    const plans = await planCorrections(prisma, [{ id: A, rate: FINANCE }], await getConfiguredTimezone(), true);
    assert.equal(plans[0].problem, null);
    const done = await applyCorrections(prisma, plans, { revert: true, confirm: confirmationCode(plans, true), reason: "test: revert" });
    assert.deepEqual(done, { payments: 1, expenses: 1 });
    const back = await snapshot();
    assert.equal(rowFor(back.usd), undefined);
    near(back.usd.closingBalance, before_.usd.closingBalance, "USD closing back"); near(back.bal.balanceUsd, before_.bal.balanceUsd, "branch USD back");
    near(back.general, before_.general, "General Report back"); assert.equal(back.expenseRate, null);
    assert.equal((await prisma.transportPayment.findUniqueOrThrow({ where: { id: A } })).exchangeRate, null);
  });
});
