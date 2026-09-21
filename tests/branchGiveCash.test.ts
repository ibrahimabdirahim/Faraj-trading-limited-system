// Regression tests for "Branch Payment — add Give Cash" (2026-09-21).
//
// Give Cash = Faraj handing cash TO a branch (BranchCashGiven), the exact opposite of a Branch
// Payment:
//   | Action         | Branch outstanding | Faraj Available Cash |
//   | Branch Payment | DECREASES          | INCREASES            |
//   | Give Cash      | INCREASES          | DECREASES            |
// Outstanding = opening + goods dispatched + cash given − payments. Balances are stored signed
// (negative = owes), so `owed(x) = 0 − x` is the business figure.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { foldBranchGoodsBalance, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getCashLedger, foldOpeningBalance } from "../lib/metrics";
import { foldCustomerBalance } from "../lib/customers";
import { computeBranchCashGivenEffect, computeBranchPaymentEffect, deriveBranchPaymentFlowDirection, applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { getBranchStatement } from "../lib/statementReport";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

// 2026-09-21: the Branch/Customer account IS the amount owed (positive = owes Faraj —
// lib/accountSigns.ts), so this is the identity; kept so each assertion still reads "owed(...)".
const owed = (balance: number) => balance;
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const OPENING_DATE = new Date("2026-01-01T00:00:00.000Z");
const RATE = 2850;

async function makeBranch(name: string, openingCdf = -10_000_000, openingUsd = 0) {
  const b = await prisma.branch.create({ data: { name: `[test] givecash-${name} ${uniq()}`, type: "branch" } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: openingCdf, amountUsd: openingUsd, effectiveDate: OPENING_DATE } });
  return b;
}
async function cleanup(ids: string[]) {
  await prisma.branchCashGiven.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branch.deleteMany({ where: { id: { in: ids } } });
}
// Net cash position according to the Cash Flow ledger for one branch's own view (in − out).
async function ledgerNet(branchId: string) {
  const rows = await getCashLedger({ branchId });
  return { cdf: rows.reduce((a, r) => a + r.inCdf - r.outCdf, 0), usd: rows.reduce((a, r) => a + r.inUsd - r.outUsd, 0), rows };
}

describe("Give Cash increases what the branch owes; Branch Payment decreases it (real database)", () => {
  test("1/2/8/9/11/12/13: §14 sequence reconciles — 10,000,000 +2,000,000 dispatch +1,000,000 cash −3,000,000 payment = 10,000,000 — and only the selected branch moves", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b] = [await makeBranch("A"), await makeBranch("B", -4_000_000)];
    try {
      const outstanding = async (id: string) => owed((await getBranchGoodsBalanceOnly(id)).balanceCdf);
      const give = (n: number, amountCdf: number) => prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(n), amountCdf, amountUsd: 0 } });

      // 11: the form preview, computed BEFORE saving, equals the server balance after.
      const before = await getBranchGoodsBalanceOnly(a.id);
      const preview = computeBranchCashGivenEffect(before.balanceCdf, before.balanceUsd, 2_000_000, 0, null);
      await give(2, 2_000_000);
      assert.equal(await outstanding(a.id), 12_000_000, "1: §4 — 10,000,000 + 2,000,000 = 12,000,000");
      assert.equal((await getBranchGoodsBalanceOnly(a.id)).balanceCdf, preview.afterCdf, "11: Balance After Give Cash = saved balance");

      await give(3, 500_000); await give(4, 500_000);
      assert.equal(await outstanding(a.id), 13_000_000, "12: multiple Give Cash accumulate");
      assert.equal(await outstanding(b.id), 4_000_000, "9: the other branch is untouched");
      await prisma.branchCashGiven.deleteMany({ where: { branchId: a.id } });

      // §14
      await prisma.branchGoodsDispatch.create({ data: { branchId: a.id, date: day(5), currency: "CDF", totalValue: 2_000_000, status: "approved" } });
      await give(6, 1_000_000);
      assert.equal(await outstanding(a.id), 13_000_000);
      await prisma.branchPayment.create({ data: { branchId: a.id, date: day(7), amountCdf: 3_000_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      assert.equal(await outstanding(a.id), 10_000_000, "13: opening + dispatched + cash given − payments");

      // The list/report source and the detail pop-up agree with the canonical balance.
      const listed = (await getBranchesWithGoodsBalances([a.id]))[0];
      assert.deepEqual([owed(listed.balanceCdf), listed.dispatchedCdf, listed.givenCdf, listed.paidCdf], [10_000_000, 2_000_000, 1_000_000, 3_000_000]);
      assert.equal(owed(listed.openingCdf) + listed.dispatchedCdf + listed.givenCdf - listed.paidCdf, owed(listed.balanceCdf), "the Branch Accounts columns reconcile");
      const detail = await getBranchGoodsDetail(a.id);
      assert.equal(owed(detail!.balanceCdf), 10_000_000);
      assert.equal(detail!.cashGiven.length, 1);
    } finally {
      await cleanup([a.id, b.id]);
    }
  });

  test("5/6/7: CDF, USD and both — the OUTSTANDING effect cross-converts through the canonical 'both' rule at the record's own rate", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const a = await makeBranch("USD", -10_000_000, -5_000);
    try {
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(2), amountCdf: 0, amountUsd: 1_000, exchangeRate: RATE } });
      let bal = await getBranchGoodsBalanceOnly(a.id);
      assert.equal(owed(bal.balanceUsd), 6_000, "§5 — $5,000 + $1,000 = $6,000");
      assert.equal(owed(bal.balanceCdf), 10_000_000 + 1_000 * RATE, "…and its FC equivalent, exactly like a dispatch/payment");
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(3), amountCdf: 2_850_000, amountUsd: 500, exchangeRate: RATE } });
      bal = await getBranchGoodsBalanceOnly(a.id);
      const applied = applyCurrencySettlementDirection(2_850_000, 500, "both", RATE);
      assert.equal(owed(bal.balanceUsd), 6_000 + applied.usd);
      assert.equal(applied.usd, 1_500, "2,850,000 FC ÷ 2,850 + $500");
    } finally {
      await cleanup([a.id]);
    }
  });

  test("the two previews are exact opposites, with no sign branching and no clamping", () => {
    // Positive = the branch owes Faraj (2026-09-21): Give Cash +, Branch Payment −.
    assert.equal(computeBranchCashGivenEffect(10_000_000, 0, 2_000_000, 0, null).afterCdf, 12_000_000);
    assert.equal(computeBranchPaymentEffect(10_000_000, 0, 2_000_000, 0, null).afterCdf, 8_000_000, "§9 — 10,000,000 − 2,000,000 = 8,000,000");
    assert.equal(computeBranchCashGivenEffect(27_574_635, 0, 1_000_000, 0, null).afterCdf, 28_574_635, "§7 — moves in the 'more owed' direction");
    assert.equal(computeBranchCashGivenEffect(-500, 0, 2_000, 0, null).afterCdf, 1_500, "a branch in credit (−500) simply crosses zero");
    const g = (v: number) => ({ amountCdf: v, amountUsd: 0, date: day(2) });
    assert.equal(owed(foldBranchGoodsBalance([], [], null, [], [g(1_000), g(2_000)]).balanceCdf), 3_000);
    assert.equal(foldBranchGoodsBalance([], [], null).givenCdf, 0, "callers that pass no cash given are unaffected");
  });
});

describe("company cash: Give Cash is an outflow, Branch Payment an inflow", () => {
  test("3/4: the Cash Flow ledger shows Give Cash as OUT (real amounts, both currencies) and it telescopes; a supplier view never shows it", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const a = await makeBranch("cash");
    try {
      const start = await ledgerNet(a.id);
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(2), amountCdf: 5_000_000, amountUsd: 200, exchangeRate: RATE } });
      const after = await ledgerNet(a.id);
      assert.equal(after.cdf - start.cdf, -5_000_000, "§8 — 100,000,000 − 5,000,000: cash goes DOWN by the CDF handed over");
      assert.equal(after.usd - start.usd, -200, "…and by the real USD handed over — never a converted figure");
      const row = after.rows.find((r) => r.type === "Give Cash");
      assert.ok(row && row.outCdf === 5_000_000 && row.inCdf === 0 && /Cash Given to Branch/.test(row.description));
      const last = after.rows[after.rows.length - 1];
      assert.equal(last.balanceCdf, after.cdf, "the running balance still telescopes to the ledger's own net");
      assert.ok(!(await getCashLedger({ supplierId: "none" })).some((r) => r.type === "Give Cash"));
    } finally {
      await cleanup([a.id]);
    }
  });

  test("Available Cash subtracts the same rows the ledger lists (one universe), and a Branch Payment is still added", () => {
    const metrics = read("lib/metrics.ts");
    // 2026-09-22: Available Cash IS the canonical ledger's closing balance (getCashAtHand) — one
    // universe by construction. In that ledger Give Cash is an OUT row and a Branch Payment an IN row.
    assert.match(metrics, /const \{ cdf, usd \} = await getCashAtHand\(\);/);
    assert.match(metrics, /type: "Give Cash", description: `Cash Given to Branch — \$\{g\.branch\.name\}`,\n\s+inCdf: 0, outCdf: g\.amountCdf, inUsd: 0, outUsd: g\.amountUsd,/);
    assert.match(metrics, /type: "Branch Payment", description: `Cash from Branch — \$\{bp\.branch\.name\}`,\n\s+inCdf: bp\.amountCdf, outCdf: 0, inUsd: bp\.amountUsd, outUsd: 0,/, "Branch Payments are still an inflow");
    const total = metrics.slice(metrics.indexOf("export const getBranchCashGivenTotal"));
    assert.match(total.slice(0, total.indexOf("\n});")), /prisma\.branchCashGiven\.aggregate\(\{ _sum: \{ amountCdf: true, amountUsd: true \} \}\)/);
  });
});

describe("10: the Branch Statement shows Give Cash as its own transaction", () => {
  // The Branch Statement shows the canonical signed balance directly (2026-09-21 — the old
  // display mirroring is removed): Give Cash is NEGATIVE, the same direction and column as Goods
  // Dispatched and opposite to a Branch Payment, and the closing equals the canonical fold.
  test("Goods Dispatched 2,000,000 → Give Cash 1,000,000 → Branch Payment 500,000: Give Cash moves the statement exactly like a dispatch, opposite to a payment", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const a = await makeBranch("stmt");
    try {
      await prisma.branchGoodsDispatch.create({ data: { branchId: a.id, date: day(2), currency: "CDF", totalValue: 2_000_000, status: "approved" } });
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(3), amountCdf: 1_000_000, amountUsd: 0 } });
      await prisma.branchPayment.create({ data: { branchId: a.id, date: day(4), amountCdf: 500_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      const statement = await getBranchStatement({ branchId: a.id, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      const giveRow = cdf.rows.find((r) => r.description === "Give Cash");
      assert.ok(giveRow, "a row literally described 'Give Cash'");
      assert.match(giveRow!.reference, /^GC-/, "its own reference series, never BP-");
      assert.equal(giveRow!.debit, 1_000_000);
      assert.equal(giveRow!.credit, 0);
      assert.ok(!cdf.rows.some((r) => /payment/i.test(r.description) && r.reference === giveRow!.reference), "never described as a payment");
      const [dispatchRow, cashRow, paymentRow] = cdf.rows.slice(-3);
      const step = (row: typeof cashRow, prev: number) => row.balance - prev;
      const dispatchStep = step(dispatchRow, cdf.openingBalance), cashStep = step(cashRow, dispatchRow.balance), paymentStep = step(paymentRow, cashRow.balance);
      assert.equal(Math.abs(cashStep), 1_000_000);
      assert.equal(Math.sign(cashStep), Math.sign(dispatchStep), "same direction as Goods Dispatched");
      assert.equal(Math.sign(cashStep), -Math.sign(paymentStep), "opposite direction to Branch Payment");
      const canonical = (await getBranchGoodsBalanceOnly(a.id)).balanceCdf;
      assert.equal(owed(canonical), 12_500_000, "canonical: 10,000,000 + 2,000,000 + 1,000,000 − 500,000");
      assert.ok(cashStep > 0 && dispatchStep > 0 && paymentStep < 0, "Goods Dispatched = +, Give Cash = +, Branch Payment = − (positive = owes Faraj)");
      assert.equal(cdf.closingBalance, canonical, "the statement closes on the canonical branch balance");
      assert.equal(cdf.totalGoods, 3_000_000, "counted with the debits, so the statement's own summary still adds up");
    } finally {
      await cleanup([a.id]);
    }
  });
});

describe("14/15/16: server action — duplicate guard, permission, audit", () => {
  const actions = read("app/actions.ts");
  const fn = (name: string) => { const s = actions.slice(actions.indexOf(`export async function ${name}(`)); return s.slice(0, s.indexOf("\n}\n")); };

  test("createBranchCashGiven reuses the Branch Payment validation, branch-access check and advisory-lock duplicate guard", () => {
    const create = fn("createBranchCashGiven");
    assert.match(create, /requirePermission\("branches", "create"\)/);
    assert.match(create, /validateBothCurrencyPaymentAmounts\(amountCdf, amountUsd, exchangeRate\)/);
    assert.match(create, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, input\.branchId\)/);
    assert.match(create, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, input\.branchId,/);
    assert.match(create, /tx\.branchCashGiven\.findFirst\(\{ where: \{ branchId: input\.branchId, date, amountCdf, amountUsd, createdAt: \{ gte: recentSubmitWindow\(\) \} \} \}\)/);
    assert.match(create, /if \(dup\) throw new RejectedError\(DUPLICATE_SUBMIT_ERROR\);/);
    assert.doesNotMatch(create, /branchPayment\.|dailyReport\.|resolveBranchPaymentLink/, "never touches Branch Payments or Daily Reports");
  });

  test("14 (real database): the duplicate guard's own query finds an identical just-saved record", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const a = await makeBranch("dup");
    try {
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(2), amountCdf: 750_000, amountUsd: 0 } });
      const dup = await prisma.branchCashGiven.findFirst({ where: { branchId: a.id, date: day(2), amountCdf: 750_000, amountUsd: 0, createdAt: { gte: new Date(Date.now() - 60_000) } } });
      assert.ok(dup, "a second identical submit would be rejected");
      assert.equal(await prisma.branchCashGiven.count({ where: { branchId: a.id } }), 1);
    } finally {
      await cleanup([a.id]);
    }
  });

  test("audit entries say Give Cash (branch, amounts, date, reference) and never 'Branch Payment'; delete needs branches:delete + password", () => {
    const create = fn("createBranchCashGiven"), del = fn("deleteBranchCashGiven");
    assert.match(create, /audit\(user\.id, "create", "BranchCashGiven", `Give Cash \$\{branchCashGivenNumber\(g\.seq\)\}: \$\{branch\.name\} · \$\{describeBranchPaymentAmounts\(amountCdf, amountUsd\)\} · \$\{fmtDate\(g\.date\)\}/);
    assert.match(create, /ref \$\{g\.referenceNumber\}/);
    assert.doesNotMatch(create + del, /"BranchPayment"|Branch Payment/);
    assert.match(del, /requirePermission\("branches", "delete"\)/);
    assert.match(del, /verifyOwnPassword\(user, password\)/);
    assert.match(del, /audit\(user\.id, "delete", "BranchCashGiven",/);
  });
});

describe("UI: one form, two modes; Branch Payment unchanged", () => {
  const form = read("components/branches/accounts/RecordBranchPaymentForm.tsx");
  const page = read("app/(app)/branches/accounts/payments/page.tsx");

  test("the page shows both actions, gated by the same create permission, and lists Give Cash in its own card", () => {
    assert.match(page, /\{canCreate && <RecordBranchPaymentForm branches=\{branches\} tz=\{tz\} \/>\}\{canCreate && <RecordBranchPaymentForm branches=\{branches\} tz=\{tz\} mode="give-cash" \/>\}/);
    assert.match(page, /<BranchCashGivenTable rows=\{cashGivenRows\} canDelete=\{canDelete\} \/>/);
    assert.match(page, /prisma\.branchCashGiven\.findMany\(\{ where: branchWhere\(access\),/, "branch-scoped like the payments");
  });

  test("Give Cash mode: its own title, button, labels, preview and action; payment mode is exactly what it was", () => {
    assert.match(form, /mode = "payment"/);
    assert.match(form, /<h3>\{giveCash \? "Give Cash" : editing \? "Edit Payment" : "Receive Payment"\}<\/h3>/);
    assert.match(form, /\{saving \? "Saving…" : giveCash \? "Give Cash" : editing \? "Save changes" : "Receive Payment"\}/);
    assert.match(form, /giveCash \? "Balance After Give Cash \(CDF\)" : "Balance After Payment \(CDF\)"/);
    assert.match(form, /giveCash \? "Amount Given \(CDF\)" : "Amount Received \(CDF\)"/);
    assert.match(form, /giveCash \? computeBranchCashGivenEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\)/);
    assert.match(form, /: computeBranchPaymentEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\);/);
    assert.match(form, /giveCash \? await createBranchCashGiven\(input\)/);
    assert.match(form, /await createBranchPayment\(input\)/);
  });
});

describe("17/18: nothing else moved", () => {
  test("Branch Payment direction, Supplier and Customer folds are unchanged", () => {
    assert.equal(deriveBranchPaymentFlowDirection(), "branch_to_us");
    assert.equal(foldOpeningBalance([{ totalAmount: 1_000, currency: "CDF", date: day(2), exchangeRate: null }], [], [], null).balanceCdf, -1_000);
    assert.equal(foldCustomerBalance([{ amountCdf: 1_000, amountUsd: 0, date: day(2) }], []).balanceCdf, 1_000, "Customer Sale = + since 2026-09-21");
    for (const f of ["lib/customers.ts", "lib/declarers.ts", "lib/transport.ts", "lib/stockCosting.ts"]) assert.doesNotMatch(read(f), /branchCashGiven|BranchCashGiven/i, f);
  });

  test("the schema change is one new table — BranchPayment itself is untouched", () => {
    const sql = read("database/prisma/migrations/20260921150000_branch_cash_given/migration.sql");
    assert.match(sql, /CREATE TABLE "BranchCashGiven"/);
    assert.doesNotMatch(sql, /ALTER TABLE "(?!BranchCashGiven")|DROP /);
  });
});
