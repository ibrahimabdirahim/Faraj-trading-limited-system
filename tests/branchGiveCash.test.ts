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
import { branchCashGivenWhere } from "../lib/listFilters";
import { branchWhere, type BranchAccess } from "../lib/branchAccess";
import { branchPaymentAccountSign, branchGiveCashAccountSign } from "../lib/accountSigns";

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
    assert.match(metrics, /type: "Branch Payment", description: `Cash Collection — \$\{bp\.branch\.name\}`,\n\s+inCdf: bp\.amountCdf, outCdf: 0, inUsd: bp\.amountUsd, outUsd: 0,/, "Branch Payments are still an inflow");
    const total = metrics.slice(metrics.indexOf("export const getBranchCashGivenTotal"));
    assert.match(total.slice(0, total.indexOf("\n});")), /prisma\.branchCashGiven\.aggregate\(\{ where: \{ status: "approved" \}, _sum: \{ amountCdf: true, amountUsd: true \} \}\)/);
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
    // 2026-11-05: branches:delete for everyone who holds it; a Branch Manager may delete only their OWN pending record (requireBranchTxnEditor, ownership + status re-checked).
    assert.match(del, /requireBranchTxnEditor\("delete"\)/);
    assert.match(del, /verifyOwnPassword\(user, password\)/);
    assert.match(del, /audit\(user\.id, "delete", "BranchCashGiven",/);
  });
});

describe("UI: one form, two modes; Branch Payment unchanged", () => {
  const form = read("components/branches/accounts/RecordBranchPaymentForm.tsx");
  const page = read("app/(app)/branches/accounts/payments/page.tsx");

  test("the page shows both actions, gated by the same create permission, and lists Give Cash in its own tab", () => {
    // 2026-09-22: Branch Payment | Give Cash are two switchable tabs (PaymentsTypeSwitch), each
    // owning its own action button — no longer two buttons in the head and two stacked tables.
    assert.match(page, /key: "branch-payment", label: "Cash Collection",\n\s+action: canCreate \? <RecordBranchPaymentForm branches=\{branches\} tz=\{tz\} \/> : null,/);
    assert.match(page, /key: "give-cash", label: "Give Cash",\n\s+action: canCreate \? <RecordBranchPaymentForm branches=\{branches\} tz=\{tz\} mode="give-cash" \/> : null,/);
    // 2026-09-22 "Branch Payment vs Give Cash — completely separate lists": BranchCashGivenTable
    // now gets the same branches/canExport it needs for its own Branch filter and export toolbar
    // (previously it had neither) — still its own card, still never merged into BranchPaymentsTable.
    assert.match(page, /<BranchCashGivenTable rows=\{cashGivenRows\} branches=\{branches\} tz=\{tz\} canEdit=\{canEdit\} canApprove=\{canApprove\} canDelete=\{canDelete\} canExport=\{canExport\} \/>/);
    assert.match(page, /prisma\.branchCashGiven\.findMany\(\{ where: branchWhere\(access\),/, "branch-scoped like the payments");
  });

  test("Give Cash mode: its own title, button, labels, preview and action; payment mode is exactly what it was", () => {
    assert.match(form, /mode = "payment"/);
    // 2026-10-02: the non-Give-Cash label is the context's `submitLabel` (default "Receive Payment" — Admin unchanged; Branch Manager passes "Make Payment").
    assert.match(form, /submitLabel = "Cash Collection"/);
    assert.match(form, /title=\{giveCash \? \(editing \? "Edit Give Cash" : "Give Cash"\) : editing \? "Edit Cash Collection" : submitLabel\}/); // the workspace header (FormWorkspace) carries the title, 2026-10-07
    assert.match(form, /\{saving \? "Saving…" : giveCash \? \(editing \? "Save changes" : "Give Cash"\) : editing \? "Save changes" : submitLabel\}/);
    assert.match(form, /giveCash \? "Balance After Give Cash \(CDF\)" : "Balance After Payment \(CDF\)"/);
    assert.match(form, /giveCash \? "Amount Given \(CDF\)" : "Amount Received \(CDF\)"/);
    assert.match(form, /giveCash \? computeBranchCashGivenEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\)/);
    assert.match(form, /: computeBranchPaymentEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\);/);
    assert.match(form, /giveCash \? \(editing \? await updateBranchCashGiven\(\{ id: payment\.id, version: payment\.version, \.\.\.input \}\) : await createBranchCashGiven\(input\)\)/);
    assert.match(form, /await createBranchPayment\(input\)/);
  });
});

// Regression tests for "Fix the Branch transaction UI so Branch Payment and Give Cash are
// completely separated across the entire system" (2026-09-22) — the same separation standard
// applied to Pay Supplier/Receive Cash (tests/supplierReceiveCash.test.ts), but here Branch
// Payment and Give Cash were ALREADY two physically separate Prisma models (BranchPayment vs
// BranchCashGiven — never a shared `kind` column the way SupplierPayment has), so items A–L below
// hold BY CONSTRUCTION: neither getBranchPaymentsPage/getBranchPaymentsExportData nor
// getBranchCashGivenPage/getBranchCashGivenExportData ever query the other model. The real gap
// this ticket closes is that Give Cash previously had NO server-side search/date/branch filtering,
// no "Load more" past its capped initial 300, and no export at all — brought up to parity here.
describe("2026-09-22: Branch Payment and Give Cash — completely separate lists, filters, totals and exports", () => {
  test("A–D (real database, two branches): a Branch Payment is found ONLY by the Branch Payment query; a Give Cash is found ONLY by the Give Cash query", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b] = [await makeBranch("split-A"), await makeBranch("split-B")];
    try {
      const payment = await prisma.branchPayment.create({ data: { branchId: a.id, date: day(2), amountCdf: 1_000_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      const given = await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(2), amountCdf: 1_000_000, amountUsd: 0 } });
      const access: BranchAccess = { allBranches: true };

      // A/D: the Branch Payment query (mirrors fetchMergedBranchPayments' own real-source half).
      const payments = await prisma.branchPayment.findMany({ where: branchWhere(access) });
      assert.ok(payments.some((p) => p.id === payment.id), "A: the Branch Payment is found");
      assert.ok(!payments.some((p) => p.id === given.id), "D: a Give Cash id never appears — different table entirely");

      // C/B: the canonical Give Cash builder this ticket adds.
      const givenRows = await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({}, access) });
      assert.ok(givenRows.some((g) => g.id === given.id), "C: the Give Cash is found");
      assert.ok(!givenRows.some((g) => g.id === payment.id), "B: a Branch Payment id never appears — different table entirely");
    } finally {
      await cleanup([a.id, b.id]);
    }
  });

  test("branchCashGivenWhere: search, date range and branch filter all combine (AND), scoped by access, across multiple branches", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b] = [await makeBranch("filter-A"), await makeBranch("filter-B")];
    try {
      const inRange = await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(5), amountCdf: 500_000, amountUsd: 0, referenceNumber: "GC-MATCH" } });
      const otherDate = await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(20), amountCdf: 500_000, amountUsd: 0, referenceNumber: "GC-OTHERDATE" } });
      const otherBranch = await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(5), amountCdf: 500_000, amountUsd: 0, referenceNumber: "GC-OTHERBRANCH" } });
      const access: BranchAccess = { allBranches: true };

      const byBranch = await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({ branchId: a.id }, access) });
      assert.deepEqual(byBranch.map((g) => g.id).sort(), [inRange.id, otherDate.id].sort(), "branch filter scopes to exactly that branch");

      const byDate = await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({ from: "2026-09-05", to: "2026-09-05" }, access) });
      assert.deepEqual(byDate.map((g) => g.id).sort(), [inRange.id, otherBranch.id].sort(), "date range is inclusive and independent of branch");

      const byBoth = await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({ branchId: a.id, from: "2026-09-05", to: "2026-09-05" }, access) });
      assert.deepEqual(byBoth.map((g) => g.id), [inRange.id], "branch + date range combine (AND)");

      const byQ = await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({ q: "gc-match" }, access) });
      assert.deepEqual(byQ.map((g) => g.id), [inRange.id], "search matches reference number, case-insensitively");

      const restricted: BranchAccess = { allBranches: false, branchIds: [a.id] };
      const scoped = await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({}, restricted) });
      assert.ok(scoped.every((g) => g.branchId === a.id), "a branch-restricted user never sees another branch's Give Cash, even unfiltered");
    } finally {
      await cleanup([a.id, b.id]);
    }
  });

  test("E/F (real database, two branches): totals are computed independently per list — Give Cash never appears in the Branch Payment total, and vice versa", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const [a, b] = [await makeBranch("totals-A"), await makeBranch("totals-B")];
    try {
      await prisma.branchPayment.create({ data: { branchId: a.id, date: day(2), amountCdf: 3_000_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(2), amountCdf: 7_000_000, amountUsd: 0 } });
      // Scoped to this test's own two branches — the shared test database also holds real seeded
      // branches with their own payments, which must never leak into these sums.
      const access: BranchAccess = { allBranches: false, branchIds: [a.id, b.id] };

      // Same aggregation getBranchCashGivenExportData does — a plain sum, nothing from the other model.
      const givenTotal = (await prisma.branchCashGiven.findMany({ where: branchCashGivenWhere({}, access) })).reduce((sum, g) => sum + g.amountCdf, 0);
      assert.equal(givenTotal, 7_000_000, "F: Give Cash total is exactly the Give Cash amount, never +3,000,000 from the Branch Payment");

      const paymentTotal = (await prisma.branchPayment.findMany({ where: branchWhere(access) })).reduce((sum, p) => sum + p.amountCdf, 0);
      assert.equal(paymentTotal, 3_000_000, "E: Branch Payment total is exactly the Branch Payment amount, never +7,000,000 from Give Cash");
    } finally {
      await cleanup([a.id, b.id]);
    }
  });

  test("G–L (source inspection): the SAME canonical action powers the on-screen total, CSV, Excel, PDF and Print for each list — never a second, divergent filter", () => {
    const paymentsTable = read("components/branches/accounts/BranchPaymentsTable.tsx");
    const cashGivenTable = read("components/branches/accounts/BranchCashGivenTable.tsx");
    // ExportToolbar (components/shared/ExportToolbar.tsx) drives CSV/Excel/PDF from ONE `fetchRows`
    // callback and Print from the on-screen DOM — so a table only needs ONE server call wired into
    // ONE ExportToolbar to guarantee all four formats agree with the screen and with each other.
    assert.match(paymentsTable, /fetchAllExportRows = \(\) => getBranchPaymentsExportData\(/, "Branch Payment export re-reads via the canonical action, not the loaded page(s)");
    assert.match(paymentsTable, /<ExportToolbar filename="cash-collections" title="Cash Collections" columns=\{exportColumns\} rows=\{exportRows\} fetchRows=\{fetchAllExportRows\} \/>/);
    assert.match(cashGivenTable, /fetchAllExportRows = \(\) => getBranchCashGivenExportData\(/, "Give Cash export re-reads via its own canonical action, not the loaded page(s)");
    assert.match(cashGivenTable, /<ExportToolbar filename="branch-cash-given" title="Cash Given to Branches" columns=\{exportColumns\} rows=\{exportRows\} fetchRows=\{fetchAllExportRows\} \/>/);
    // The two exports can never accidentally read each other's data — different action names,
    // different Prisma models underneath (getBranchPaymentsExportData -> fetchMergedBranchPayments
    // -> branchPayment/dailyReport only; getBranchCashGivenExportData -> branchCashGiven only).
    assert.doesNotMatch(cashGivenTable, /getBranchPaymentsExportData|getBranchPaymentsPage/);
    assert.doesNotMatch(paymentsTable, /getBranchCashGivenExportData|getBranchCashGivenPage/);
    const actions = read("app/actions.ts");
    const givenPage = actions.slice(actions.indexOf("export async function getBranchCashGivenPage("));
    assert.doesNotMatch(givenPage.slice(0, givenPage.indexOf("\n}\n")), /branchPayment\.|dailyReport\./, "getBranchCashGivenPage never touches Branch Payment or Daily Report tables");
    const givenExport = actions.slice(actions.indexOf("export async function getBranchCashGivenExportData("));
    assert.doesNotMatch(givenExport.slice(0, givenExport.indexOf("\n}\n")), /branchPayment\.|dailyReport\./, "getBranchCashGivenExportData never touches Branch Payment or Daily Report tables");
  });

  test("§6/§9: both lists filter by Search, Start/End date and Branch — the Branch Payment list also keeps its existing Status filter (Give Cash gained an approval step on 2026-11-02: it has a Status COLUMN but still no Status filter)", () => {
    const paymentsTable = read("components/branches/accounts/BranchPaymentsTable.tsx");
    const cashGivenTable = read("components/branches/accounts/BranchCashGivenTable.tsx");
    for (const table of [paymentsTable, cashGivenTable]) {
      assert.match(table, /<label className="field-label">Search<\/label>/);
      assert.match(table, /<label className="field-label">Start date<\/label>/);
      assert.match(table, /<label className="field-label">End date<\/label>/);
      assert.match(table, /<label className="field-label">Branch<\/label>/);
      assert.match(table, /<EntityFilter value=\{branchId\} onChange=\{\(v\) => setFilter\("branchId", v\)\} allLabel="All branches" options=\{branches\.map/);
    }
    assert.match(paymentsTable, /<label className="field-label">Status<\/label>/);
    assert.doesNotMatch(cashGivenTable, /<label className="field-label">Status<\/label>/, "no Status FILTER invented for Give Cash (it has a Status column since 2026-11-02)");
  });

  test("M: the Branch Statement still includes both a Branch Payment and a Give Cash, each with its correct existing sign — this task is presentation/filter separation only", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const a = await makeBranch("stmt-both");
    try {
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(2), amountCdf: 1_000_000, amountUsd: 0 } });
      await prisma.branchPayment.create({ data: { branchId: a.id, date: day(3), amountCdf: 400_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      const statement = await getBranchStatement({ branchId: a.id, from: OPENING_DATE, to: new Date("2026-12-31T00:00:00.000Z"), currency: "CDF" });
      const cdf = statement!.statements.find((s) => s.currency === "CDF")!;
      assert.ok(cdf.rows.some((r) => r.description === "Give Cash"), "Give Cash still appears in the canonical statement");
      assert.ok(cdf.rows.some((r) => /payment/i.test(r.description)), "Branch Payment still appears in the canonical statement");
      assert.equal(cdf.closingBalance, (await getBranchGoodsBalanceOnly(a.id)).balanceCdf, "closing balance is still the one canonical fold, reflecting both");
    } finally {
      await cleanup([a.id]);
    }
  });

  test("N: the Branch Balance formula is unchanged — Opening + Goods Dispatched + Cash Given − Branch Payments − Goods Settlements", () => {
    // Same identity the schema/accountSigns comments state; this test exists so a future change to
    // the formula's sign wiring (never its list/filter presentation) fails loudly here too.
    assert.equal(branchGiveCashAccountSign(), 1, "Give Cash = +");
    assert.equal(branchPaymentAccountSign("branch_to_us"), -1, "Branch Payment = − (current/standard rows)");
    const g = (v: number) => ({ amountCdf: v, amountUsd: 0, date: day(2) });
    const p = (v: number) => ({ amountCdf: v, amountUsd: 0, date: day(3), flowDirection: "branch_to_us", settlementDirection: "none" as const, exchangeRate: null });
    const folded = foldBranchGoodsBalance([{ totalValue: 2_000_000, currency: "CDF", date: day(1), exchangeRate: null }], [p(500_000)], null, [], [g(1_000_000)]);
    assert.equal(folded.balanceCdf, 2_000_000 + 1_000_000 - 500_000, "opening(0) + dispatched + given − paid, settlements(0)");
  });

  test("O: Cash Flow is unchanged — Give Cash is still an outflow and Branch Payment is still an inflow, read from the same one ledger", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const a = await makeBranch("cashflow-unchanged");
    try {
      const start = await ledgerNet(a.id);
      await prisma.branchCashGiven.create({ data: { branchId: a.id, date: day(2), amountCdf: 2_000_000, amountUsd: 0 } });
      await prisma.branchPayment.create({ data: { branchId: a.id, date: day(3), amountCdf: 800_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
      const end = await ledgerNet(a.id);
      assert.equal(end.cdf - start.cdf, -2_000_000 + 800_000, "Give Cash OUT, Branch Payment IN — the exact same ledger as before this ticket");
    } finally {
      await cleanup([a.id]);
    }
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
