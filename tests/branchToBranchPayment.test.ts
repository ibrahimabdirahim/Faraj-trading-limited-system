// Regression tests for "Branch to Branch Payment" (2026-09-23). ONE canonical BranchToBranchPayment
// per transfer; the accounting layer derives BOTH branch effects from that single row through the
// existing canonical fold (foldBranchGoodsBalance's transfersOut/transfersIn terms) and the one
// shared effect function (computeBranchToBranchEffect): FROM balance − transfer, TO balance +
// transfer, at the transfer's own stored rate, applied exactly once (on approval), never a Faraj
// cash movement, never a Branch Payment or Give Cash.
//
// createBranchToBranchPayment/approveBranchToBranchPayment need a real session — not callable from
// a plain test (see dailyReportLinkedPaymentConsistency.test.ts's header). These tests create the
// exact rows those actions create and exercise the real loaders/folds/statements against them.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getCashLedger, foldBranchGoodsBalance } from "../lib/metrics";
import { getBranchStatement } from "../lib/statementBuilders";
import { fetchBranchTransfers, getBranchTransferById } from "../lib/branchTransfers";
import { computeBranchToBranchEffect, applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { branchTransferOutAccountSign, branchTransferInAccountSign } from "../lib/accountSigns";
import { branchToBranchNumber } from "../lib/format";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const DATE = new Date("2026-09-22");
const ALL = { allBranches: true } as const;

async function makeBranch(name: string) { return prisma.branch.create({ data: { name: `[test] ${name} ${uniq()}`, type: "branch" } }); }
// The ticket's worked example: Luilu 1 owes 11,000,000 CDF (an approved dispatch), Luilu 2 is at
// −2,500,000 CDF (an approved payment with nothing dispatched — a credit).
async function seedExample() {
  const from = await makeBranch("Luilu 1"), to = await makeBranch("Luilu 2");
  await prisma.branchGoodsDispatch.create({ data: { branchId: from.id, date: new Date("2026-09-01"), totalValue: 11_000_000, currency: "CDF", status: "approved", exchangeRate: null } });
  await prisma.branchPayment.create({ data: { branchId: to.id, date: new Date("2026-09-01"), amountCdf: 2_500_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
  return { from, to };
}
async function cleanup(...branchIds: string[]) {
  await prisma.branchToBranchPayment.deleteMany({ where: { OR: [{ fromBranchId: { in: branchIds } }, { toBranchId: { in: branchIds } }] } });
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: branchIds } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: branchIds } } });
  await prisma.branch.deleteMany({ where: { id: { in: branchIds } } });
}
const transferData = (fromId: string, toId: string, extra: Partial<{ status: string; locked: boolean }> = {}) => ({
  fromBranchId: fromId, toBranchId: toId, date: DATE, amountCdf: 0, amountUsd: 1_000, exchangeRate: 2850, method: "Cash", referenceNumber: "B2B-TEST", ...extra,
});

describe("§9/§10: the ONE shared effect — FROM −, TO +, through the stored rate", () => {
  test("Luilu 1 11,000,000 − 2,850,000 = 8,150,000; Luilu 2 −2,500,000 + 2,850,000 = 350,000 (1,000 USD @ 2,850)", () => {
    const e = computeBranchToBranchEffect({ cdf: 11_000_000, usd: 0 }, { cdf: -2_500_000, usd: 0 }, 0, 1_000, 2850);
    assert.equal(e.applied.cdf, 2_850_000);
    assert.equal(e.fromAfterCdf, 8_150_000);
    assert.equal(e.toAfterCdf, 350_000);
    assert.equal(e.fromAfterUsd, -1_000); assert.equal(e.toAfterUsd, 1_000);
    assert.equal(branchTransferOutAccountSign(), -1); assert.equal(branchTransferInAccountSign(), 1);
  });
  test("the fold's transfer terms use the exact same conversion and signs — and a pending transfer is never passed to it", () => {
    const t = { amountCdf: 0, amountUsd: 1_000, date: DATE, exchangeRate: 2850 };
    const fromSide = foldBranchGoodsBalance([{ totalValue: 11_000_000, currency: "CDF", date: new Date("2026-09-01") }], [], null, [], [], [t], []);
    const toSide = foldBranchGoodsBalance([], [{ amountCdf: 2_500_000, amountUsd: 0, date: new Date("2026-09-01"), settlementDirection: "both", flowDirection: "branch_to_us" }], null, [], [], [], [t]);
    assert.equal(fromSide.balanceCdf, 8_150_000); assert.equal(toSide.balanceCdf, 350_000);
    assert.deepEqual([fromSide.transferredOutCdf, toSide.transferredInCdf], [2_850_000, 2_850_000]);
    assert.deepEqual(applyCurrencySettlementDirection(0, 1_000, "both", 2850), { cdf: 2_850_000, usd: 1_000 });
    assert.match(read("lib/metrics.ts"), /transfersOut: \{ where: \{ status: "approved" \}/, "the balance folds read approved transfers only");
    assert.match(read("lib/metrics.ts"), /branchToBranchPayment\.findMany\(\{ where: \{ fromBranchId: branchId, status: "approved" \}/);
    assert.match(read("lib/statementBuilders.ts"), /transfersOut: \{ where: \{ status: "approved" \}/, "statements read approved transfers only");
    assert.match(read("lib/metrics.ts"), /branchToBranchPayment\.findMany\(\{ where: \{ status: "approved", OR:/, "the balance snapshotter (metrics) reads approved transfers only");
    assert.doesNotMatch(read("lib/branchTransfers.ts"), /prisma\.(branchGoodsDispatch|branchPayment|branchGoodsSettlement|branchCashGiven|branchGoodsOpeningBalance)\./, "the list loader reads no ledger table itself — balances come only from lib/metrics.ts");
    assert.match(read("lib/branchTransfers.ts"), /getBranchBalanceSnapshotter\(/);
  });
});

describe("§11/§13/§14: ONE transaction, ONE row, effect applied exactly once on approval", () => {
  test("a pending transfer moves neither balance; approving moves both by the same amount; the list shows exactly one row with both balance-after figures", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const { from, to } = await seedExample();
    try {
      const before = { from: await getBranchGoodsBalanceOnly(from.id), to: await getBranchGoodsBalanceOnly(to.id) };
      assert.deepEqual([before.from.balanceCdf, before.to.balanceCdf], [11_000_000, -2_500_000]);
      const row = await prisma.branchToBranchPayment.create({ data: transferData(from.id, to.id) });
      assert.equal(await prisma.branchPayment.count({ where: { branchId: { in: [from.id, to.id] } } }), 1, "no BranchPayment was created for either side (only the seed one)");
      assert.equal(await prisma.branchCashGiven.count({ where: { branchId: { in: [from.id, to.id] } } }), 0, "no Give Cash either");
      const pending = { from: await getBranchGoodsBalanceOnly(from.id), to: await getBranchGoodsBalanceOnly(to.id) };
      assert.deepEqual(pending, before, "§14: pending = no accounting effect");

      const list = await fetchBranchTransfers({ branchId: from.id }, ALL, { take: 50 });
      assert.equal(list.length, 1, "§13: ONE row");
      assert.deepEqual([list[0].number, list[0].fromBranchName, list[0].toBranchName, list[0].amountCdf, list[0].amountUsd, list[0].exchangeRate, list[0].status], [branchToBranchNumber(row.seq), from.name, to.name, 0, 1_000, 2850, "pending"]);
      assert.deepEqual([list[0].fromAfterCdf, list[0].toAfterCdf], [8_150_000, 350_000], "the preview on the row is what approval will do");

      await prisma.branchToBranchPayment.update({ where: { id: row.id }, data: { status: "approved", locked: true } });
      const after = { from: await getBranchGoodsBalanceOnly(from.id), to: await getBranchGoodsBalanceOnly(to.id) };
      assert.deepEqual([after.from.balanceCdf, after.to.balanceCdf], [8_150_000, 350_000], "§10: applied once, both sides");
      const listAfter = await fetchBranchTransfers({ branchId: to.id }, ALL, { take: 50 });
      assert.equal(listAfter.length, 1, "still ONE row after approval (seen from the TO branch's filter too)");
      assert.deepEqual([listAfter[0].fromAfterCdf, listAfter[0].toAfterCdf], [8_150_000, 350_000], "the row's balance-after figures are unchanged once real");
      const summary = await getBranchesWithGoodsBalances([from.id, to.id]);
      assert.deepEqual(summary.map((b) => b.balanceCdf).sort((a, b) => a - b), [350_000, 8_150_000], "the Branch List / General Report / Dashboard source agrees");
      const one = await getBranchTransferById(row.id, ALL);
      assert.equal(one?.number, branchToBranchNumber(row.seq));
    } finally { await cleanup(from.id, to.id); }
  });
});

describe("§16/§18: both Branch Statements carry the SAME transaction; Cash Flow never does", () => {
  test("FROM statement: Credit 2,850,000 '→ Luilu 2'; TO statement: Debit 2,850,000 '← Luilu 1'; identical reference; no Cash Ledger row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const { from, to } = await seedExample();
    try {
      const row = await prisma.branchToBranchPayment.create({ data: transferData(from.id, to.id, { status: "approved", locked: true }) });
      const range = { from: new Date("2026-09-01"), to: new Date("2026-10-01") };
      const fromStmt = (await getBranchStatement({ branchId: from.id, ...range, currency: "CDF" }))!.statements[0];
      const toStmt = (await getBranchStatement({ branchId: to.id, ...range, currency: "CDF" }))!.statements[0];
      const fromLine = fromStmt.rows.find((e) => e.description.includes("Branch-to-Branch Payment"))!;
      const toLine = toStmt.rows.find((e) => e.description.includes("Branch-to-Branch Payment"))!;
      assert.ok(fromLine && toLine, "the transfer appears on both statements");
      assert.equal(fromLine.reference, toLine.reference, "§16: the same transaction id on both");
      assert.equal(fromLine.reference, "B2B-TEST");
      assert.ok(fromLine.description.includes(`→ ${to.name}`), `FROM side names the TO branch: ${fromLine.description}`);
      assert.ok(toLine.description.includes(`← ${from.name}`), `TO side names the FROM branch: ${toLine.description}`);
      assert.deepEqual([fromLine.credit, fromLine.debit, toLine.debit, toLine.credit], [2_850_000, 0, 2_850_000, 0]);
      assert.equal(fromStmt.closingBalance, 8_150_000); assert.equal(toStmt.closingBalance, 350_000);
      const ledger = await getCashLedger({ from: DATE, to: new Date("2026-09-23") });
      assert.ok(!ledger.some((r) => r.description.includes(from.name) || r.description.includes(to.name) || r.description.includes(branchToBranchNumber(row.seq))), "§18: no Cash Flow row — value moved between branch accounts, not through Faraj cash");
    } finally { await cleanup(from.id, to.id); }
  });
});

describe("§2/§12/§19/§20: form, tabs and printed document are wired to the one source", () => {
  test("form: two selectors, both live balances, live preview through computeBranchToBranchEffect, same-branch blocked, no accounting of its own", () => {
    const form = read("components/branches/accounts/RecordBranchToBranchPaymentForm.tsx");
    assert.match(form, /getBranchGoodsBalanceForForm\(id\)/, "both balances come from the canonical fold's own form action");
    assert.match(form, /computeBranchToBranchEffect\(/); assert.doesNotMatch(form, /computeBranchPaymentEffect|computeBranchCashGivenEffect|createBranchPayment\(|createBranchCashGiven\(/, "does not reuse Receive Payment / Give Cash logic");
    assert.match(form, /The two branches must be different/);
    assert.match(form, /Balance After Payment \(Preview\)/); assert.match(form, /Transfer Amount<\/span><span className="rv num" style=\{\{ color: "var\(--crit\)" \}\}>−/); assert.match(form, /style=\{\{ color: "var\(--good\)" \}\}>\+/);
    assert.match(form, /Record Branch to Branch Payment/);
  });
  test("actions: create rejects same-branch and stores the rate; approve/unapprove/delete exist; no BranchPayment/BranchCashGiven write anywhere in the block", () => {
    const actions = read("app/actions.ts");
    const block = actions.slice(actions.indexOf("// ---- Branch-to-Branch Payment (2026-09-23) ----"));
    assert.match(block, /input\.fromBranchId === input\.toBranchId\) return \{ ok: false, error: "The two branches must be different\." \}/);
    assert.match(block, /tx\.branchToBranchPayment\.create\(/); assert.doesNotMatch(block, /branchPayment\.create|branchCashGiven\.create/);
    for (const fn of ["approveBranchToBranchPayment", "unapproveBranchToBranchPayment", "deleteBranchToBranchPayment", "getBranchToBranchPage", "getBranchToBranchExportData"]) assert.match(block, new RegExp(`export async function ${fn}\\(`));
    assert.match(block, /LOCK\.BRANCH_GOODS_BALANCE/);
  });
  test("print: the document reads the ONE row via getBranchTransferById and prints the real figures — nothing hard-coded", () => {
    const doc = read("app/print/branch-transfer/[id]/page.tsx");
    assert.match(doc, /getBranchTransferById\(id, access\)/);
    assert.match(doc, /bal after payment/); assert.match(doc, /\{signed\(t\.fromAfterCdf\)\}/); assert.match(doc, /\{signed\(t\.toAfterUsd, 2\)\}/);
    assert.doesNotMatch(doc, /1,000\.00|2,290|LUILU/, "no example numbers or names typed in");
  });
});
