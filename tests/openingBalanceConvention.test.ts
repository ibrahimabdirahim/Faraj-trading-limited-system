// Opening-balance audit tests (2026-09-21). BUSINESS MEANING, for Customer and Branch:
//   POSITIVE opening = the customer/branch owes Faraj      NEGATIVE opening = Faraj owes them
// and the balance is simply  Opening + transaction effects.
//
// STORAGE: CustomerOpeningBalance / BranchGoodsOpeningBalance rows were always WRITTEN in the older
// format (−X = owes X): the Branch form's "Branch owes us" toggle stored −amount, and the Customer
// form documented a typed "−" for a customer who owes. No row is rewritten. The business opening is
// therefore  storedOpeningBalanceSign() × stored,  applied ONCE at the input of the canonical fold
// (never at display), and the two save actions apply the same translation on the way in — so what
// a user types, what the form shows on re-edit, and what every balance uses are the same number.
//
// Below, "business opening X" is created the way the save action stores it:
// stored = storedOpeningBalanceSign() × X.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail, getSupplierBalanceOnly, foldBranchGoodsBalance } from "../lib/metrics";
import { getCustomerBalanceOnly, getCustomersWithBalances, getCustomerDetail, foldCustomerBalance } from "../lib/customers";
import { getBranchStatement, getCustomerStatement } from "../lib/statementReport";
import { buildLedger } from "../lib/branchGoodsLedger";
import { deriveBranchPaymentFlowDirection } from "../lib/currencySettlementMath";
import { storedOpeningBalanceSign, openingBalanceSign } from "../lib/accountSigns";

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

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const ALL = { from: new Date("2000-01-01"), to: new Date("2100-01-01") };
const toStored = (business: number) => storedOpeningBalanceSign() * business || 0; // a LEGACY-format row (the column default), as existing production rows are

async function customerScenario(businessOpening: number) {
  const c = await prisma.customer.create({ data: { name: `[test] opening-customer ${uniq()}` } });
  await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: toStored(businessOpening), amountUsd: 0, effectiveDate: day(1) } });
  await prisma.customerSale.create({ data: { customerId: c.id, date: day(2), currency: "CDF", amountCdf: 2_000 } });
  await prisma.customerPayment.create({ data: { customerId: c.id, date: day(3), amountCdf: 3_000, status: "approved" } });
  return { id: c.id, cleanup: async () => {
    await prisma.customerPayment.deleteMany({ where: { customerId: c.id } });
    await prisma.customerSale.deleteMany({ where: { customerId: c.id } });
    await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } });
    await prisma.customer.delete({ where: { id: c.id } });
  } };
}
async function branchScenario(businessOpening: number) {
  const b = await prisma.branch.create({ data: { name: `[test] opening-branch ${uniq()}`, type: "branch" } });
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: toStored(businessOpening), amountUsd: 0, effectiveDate: day(1) } });
  await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 2_000, status: "approved" } });
  await prisma.branchCashGiven.create({ data: { branchId: b.id, date: day(3), amountCdf: 1_000 } });
  await prisma.branchPayment.create({ data: { branchId: b.id, date: day(4), amountCdf: 3_000, amountUsd: 0, flowDirection: deriveBranchPaymentFlowDirection(), status: "approved" } });
  await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: day(5), currency: "CDF", totalValue: 2_000, amountCdf: 2_000, status: "approved" } });
  return { id: b.id, cleanup: async () => {
    await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: b.id } });
    await prisma.branchCashGiven.deleteMany({ where: { branchId: b.id } });
    await prisma.branchPayment.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
    await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } });
    await prisma.branch.delete({ where: { id: b.id } });
  } };
}

describe("§5 CUSTOMER — Opening + Sales − Payments, positive AND negative opening", () => {
  for (const [opening, expected] of [[10_000, 9_000], [-10_000, -11_000]] as const) {
    test(`opening ${opening} + sale 2,000 − payment 3,000 = ${expected} — on the balance, the list, the pop-up and the statement (opening row included)`, async (t) => {
      if (!dbAvailable) return t.skip(dbSkipReason);
      const c = await customerScenario(opening);
      try {
        assert.equal((await getCustomerBalanceOnly(c.id))!.balanceCdf, expected);
        const row = (await getCustomersWithBalances()).find((x) => x.id === c.id)!;
        assert.deepEqual([row.openingCdf, row.balanceCdf], [opening, expected], "the list returns the BUSINESS opening — this is what the edit form pre-fills");
        const detail = (await getCustomerDetail(c.id))!;
        assert.deepEqual([detail.openingCdf, detail.balanceCdf], [opening, expected], "pop-up");
        const st = (await getCustomerStatement({ customerId: c.id, ...ALL, currency: "CDF" }))!.statements.find((s) => s.currency === "CDF")!;
        assert.deepEqual([st.openingBalance, ...st.rows.map((r) => r.balance), st.closingBalance], [opening, opening + 2_000, expected, expected], "statement: opening, then + sale, then − payment");
      } finally { await c.cleanup(); }
    });
  }
});

describe("§6 BRANCH — Opening + Dispatched + Cash Given − Payments − Goods Settlements, positive AND negative opening", () => {
  for (const [opening, expected] of [[10_000, 8_000], [-10_000, -12_000]] as const) {
    test(`opening ${opening} + 2,000 + 1,000 − 3,000 − 2,000 = ${expected} — on the balance, the list, the pop-up (headline + history) and the statement`, async (t) => {
      if (!dbAvailable) return t.skip(dbSkipReason);
      const b = await branchScenario(opening);
      try {
        assert.equal((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, expected);
        const row = (await getBranchesWithGoodsBalances([b.id]))[0];
        assert.deepEqual([row.openingCdf, row.balanceCdf], [opening, expected], "the list returns the BUSINESS opening — this is what the opening-balance form loads");
        const detail = (await getBranchGoodsDetail(b.id))!, ledger = buildLedger(detail, "CDF");
        assert.deepEqual([detail.openingCdf, detail.balanceCdf], [opening, expected], "pop-up headline");
        assert.deepEqual(ledger.map((r) => r.balanceAfter), [opening, opening + 2_000, opening + 3_000, opening, expected], "pop-up history: opening row first, then each step");
        const st = (await getBranchStatement({ branchId: b.id, ...ALL, currency: "CDF" }))!.statements.find((s) => s.currency === "CDF")!;
        assert.deepEqual([st.openingBalance, st.closingBalance], [opening, expected], "statement");
      } finally { await b.cleanup(); }
    });
  }
});

describe("the storage translation — where it is applied, and only there", () => {
  test("pure folds: a STORED row is translated once at the input; a carried-forward (already business) opening is not", () => {
    assert.equal(storedOpeningBalanceSign(), -1);
    assert.deepEqual([foldCustomerBalance([], [], { amountCdf: toStored(10_000), amountUsd: 0 }).openingCdf, foldCustomerBalance([], [], { amountCdf: toStored(10_000), amountUsd: 0 }).balanceCdf], [10_000, 10_000]);
    assert.equal(foldCustomerBalance([], [], { amountCdf: toStored(-10_000), amountUsd: 0 }).balanceCdf, -10_000);
    const eff = day(1);
    assert.equal(foldBranchGoodsBalance([], [], { amountCdf: toStored(10_000), amountUsd: 0, effectiveDate: eff }).balanceCdf, 10_000);
    assert.equal(foldBranchGoodsBalance([], [], { amountCdf: toStored(-10_000), amountUsd: 0, effectiveDate: eff }).balanceCdf, -10_000);
    assert.equal(foldBranchGoodsBalance([], [], { amountCdf: 7_000, amountUsd: 0, effectiveDate: eff, carriedForward: true }).balanceCdf, 7_000, "ranged reports carry a computed balance forward — never re-translated");
    assert.equal(foldCustomerBalance([], [], null).balanceCdf, 0);
    assert.ok(Object.is(foldCustomerBalance([], [], { amountCdf: 0, amountUsd: 0 }).openingCdf, 0), "a zero opening is 0, never −0");
  });

  test("the two save actions store the BUSINESS value as typed and mark the row 'business' — no translation on the way in", () => {
    const actions = read("app/actions.ts");
    const customer = actions.slice(actions.indexOf("function parseCustomerOpeningBalanceInput("));
    assert.match(customer.slice(0, 1500), /const amountCdf = Number\(input\.openingBalanceCdf\) \|\| 0;/);
    assert.match(actions, /create: \{ customerId, amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS,/);
    assert.match(actions, /update: \{ amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS, effectiveDate, notes, updatedById: userId \},/);
    const branch = actions.slice(actions.indexOf("export async function setBranchGoodsOpeningBalance("));
    assert.match(branch.slice(0, 1500), /const amountCdf = Number\(input\.amountCdf\) \|\| 0;/);
    assert.match(branch.slice(0, 2500), /create: \{ branchId: input\.branchId, amountCdf, amountUsd, convention: OPENING_CONVENTION_BUSINESS,/);
    assert.doesNotMatch(actions, /storedOpeningBalanceSign/, "the save path no longer translates anything");
    // The legacy translation now exists ONLY behind the per-row marker (lib/accountSigns.ts) and in the migration script.
    const users: string[] = [];
    const walk = (dir: string) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel); else if (/\.(ts|tsx)$/.test(e.name) && /storedOpeningBalanceSign\(\)/.test(read(rel).replace(/^\s*\/\/.*$/gm, ""))) users.push(rel); } };
    for (const d of ["lib", "app", "components", "scripts"]) walk(d);
    assert.deepEqual(users.sort(), ["lib/accountSigns.ts", "scripts/migrate-account-balance-convention.ts"]);
    const markerUsers: string[] = [];
    const walk2 = (dir: string) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk2(rel); else if (/\.(ts|tsx)$/.test(e.name) && /openingBalanceSign\(/.test(read(rel).replace(/^\s*\/\/.*$/gm, "").replace(/storedOpeningBalanceSign\(/g, ""))) markerUsers.push(rel); } };
    for (const d of ["lib", "app", "components", "scripts"]) walk2(d);
    assert.deepEqual(markerUsers.sort(), ["lib/accountSigns.ts", "lib/customers.ts", "lib/metrics.ts", "scripts/reconcile-account-balances.ts"], "read by marker ONLY at the fold inputs (+ the independent reconciliation) — never at display time");
  });

  test("per-row marker: a 'business' row is used AS-IS, a 'legacy' row is translated — the same business opening either way", async (t) => {
    assert.equal(openingBalanceSign("business"), 1);
    assert.equal(openingBalanceSign("legacy"), -1);
    assert.equal(openingBalanceSign(undefined), -1, "no marker = legacy, the safe default");
    assert.equal(foldCustomerBalance([], [], { amountCdf: 10_000, amountUsd: 0, convention: "business" }).balanceCdf, 10_000);
    assert.equal(foldCustomerBalance([], [], { amountCdf: -10_000, amountUsd: 0, convention: "legacy" }).balanceCdf, 10_000);
    assert.equal(foldBranchGoodsBalance([], [], { amountCdf: 10_000, amountUsd: 0, effectiveDate: day(1), convention: "business" }).balanceCdf, 10_000);
    assert.equal(foldBranchGoodsBalance([], [], { amountCdf: -10_000, amountUsd: 0, effectiveDate: day(1), convention: "legacy" }).balanceCdf, 10_000);
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await prisma.branch.create({ data: { name: `[test] opening-marker ${uniq()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: 10_000, amountUsd: 0, convention: "business", effectiveDate: day(1) } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: day(2), currency: "CDF", totalValue: 2_000, status: "approved" } });
      assert.equal((await getBranchGoodsBalanceOnly(b.id)).balanceCdf, 12_000, "database opening = business opening: 10,000 + 2,000");
      const row = (await getBranchesWithGoodsBalances([b.id]))[0];
      assert.deepEqual([row.openingCdf, row.balanceCdf], [10_000, 12_000]);
      const st = (await getBranchStatement({ branchId: b.id, ...ALL, currency: "CDF" }))!.statements.find((x) => x.currency === "CDF")!;
      assert.deepEqual([st.openingBalance, st.closingBalance], [10_000, 12_000]);
    } finally {
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } });
      await prisma.branch.delete({ where: { id: b.id } });
    }
  });

  test("forms speak the business meaning: Branch 'owes' toggle = POSITIVE; Customer field says positive = owes and never asks for a '−' to mean owes", () => {
    const branchForm = read("components/branches/accounts/BranchGoodsOpeningBalanceForm.tsx");
    assert.match(branchForm, /const sign = direction === "owes" \? 1 : -1;/);
    assert.match(branchForm, /setDirection\(signedSample !== null && signedSample < 0 \? "credit" : "owes"\);/, "an existing NEGATIVE business opening loads as 'We owe branch'");
    assert.match(branchForm, /Branch owes us/);
    assert.match(branchForm, /We owe branch/);
    assert.match(branchForm, /String\(Math\.abs\(row\.amountCdf\)\)/, "the amount box shows the magnitude; the toggle carries the direction (input formatting, not a balance)");
    const customerForm = read("components/customers/CustomerForm.tsx");
    assert.match(customerForm, /a positive amount = the customer owes Faraj/);
    assert.match(customerForm, /only if Faraj owes the customer/);
  });

  test("Supplier opening balances are NOT translated — Supplier keeps its own approved convention", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await prisma.supplier.create({ data: { name: `[test] opening-supplier ${uniq()}` } });
    try {
      await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: -6_500, amountUsd: 0, effectiveDate: day(1) } });
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: day(2), totalAmount: 1_000, currency: "CDF" } });
      assert.equal((await getSupplierBalanceOnly(s.id)).balanceCdf, -7_500, "−6,500 − 1,000");
    } finally {
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
    }
  });
});
