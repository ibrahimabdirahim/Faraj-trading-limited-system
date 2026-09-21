// Regression tests for "apply the accounting rules to ALL existing and new data" (2026-09-21).
//
// Balances are never stored: every figure is computed from the transaction rows on each read, so
// a row written years ago goes through the identical calculation as one written today. These
// tests pin that with rows shaped the way OLD data really is — pre-`kind` supplier payments,
// legacy one-way settlement flags, legacy goods settlements that carry only totalValue/currency,
// Branch Payments with settlementDirection "none", rows dated long before any of these rules —
// and check them against scripts/reconcile-account-balances.ts, whose expected figures are
// re-derived from the raw rows independently of the app's folds.
//
// The ONE stored per-row direction is BranchPayment.flowDirection; its repair
// (scripts/fix-branch-payment-flow-direction.ts) is tested here for scope, field preservation,
// no duplication and idempotency.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getBranchGoodsBalanceOnly, getBranchPaymentsTotal, getAvailableCash, getOverallCashCollected, getCashLedger } from "../lib/metrics";
import { getCustomerBalanceOnly } from "../lib/customers";
import { getCustomerStatement, getBranchStatement } from "../lib/statementReport";
import { buildCrossCurrencyLedgerRows } from "../lib/statementExportRows";
import { reconcileSuppliers, reconcileBranches, reconcileCustomers, inventory } from "../scripts/reconcile-account-balances";
import { planRepair, applyRepair, rollbackRepair, ERA_B_START, ERA_C_START } from "../scripts/fix-branch-payment-flow-direction";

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
const FROM = new Date("2000-01-01"), TO = new Date("2100-01-01");
const cash = async () => getAvailableCash(await getOverallCashCollected());

async function cleanupBranch(id: string) {
  await prisma.supplierGoodsSettlement.deleteMany({ where: { branchId: id } });
  await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: id } });
  await prisma.branchCashGiven.deleteMany({ where: { branchId: id } });
  await prisma.branchPayment.deleteMany({ where: { branchId: id } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: id } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: id } });
  await prisma.branch.delete({ where: { id } });
}
async function cleanupSupplier(id: string) {
  await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: id } });
  await prisma.supplierPayment.deleteMany({ where: { supplierId: id } });
  await prisma.supplierPurchase.deleteMany({ where: { supplierId: id } });
  await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: id } });
  await prisma.supplier.delete({ where: { id } });
}
async function cleanupCustomer(id: string) {
  await prisma.customerPayment.deleteMany({ where: { customerId: id } });
  await prisma.customerSale.deleteMany({ where: { customerId: id } });
  await prisma.customerOpeningBalance.deleteMany({ where: { customerId: id } });
  await prisma.customer.delete({ where: { id } });
}

// The ticket's own example, with every row dated `year` — 2024 = "historical", 2026 = "new".
async function supplierExample(year: number, branchId: string) {
  const s = await prisma.supplier.create({ data: { name: `[test] hist-supplier-${year} ${uniq()}` } });
  const d = (m: number) => new Date(Date.UTC(year, m, 5));
  await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: d(1), totalAmount: 10_000_000, currency: "CDF" } });
  // No `kind` given: exactly what a row written before the column existed looks like (DB default).
  await prisma.supplierPayment.create({ data: { supplierId: s.id, date: d(2), amountCdf: 3_000_000, status: "approved", locked: true } });
  await prisma.supplierPayment.create({ data: { supplierId: s.id, kind: "receive_cash", date: d(3), amountCdf: 2_000_000, status: "approved", locked: true } });
  // Legacy goods settlement: only totalValue/currency, amountCdf/amountUsd left at 0.
  await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId, date: d(4), currency: "CDF", totalValue: 1_000_000, status: "approved" } });
  return s.id;
}
async function branchExample(year: number) {
  const b = await prisma.branch.create({ data: { name: `[test] hist-branch-${year} ${uniq()}`, type: "branch" } });
  const d = (m: number) => new Date(Date.UTC(year, m, 5));
  await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: d(1), currency: "CDF", totalValue: 10_000_000, status: "approved" } });
  await prisma.branchCashGiven.create({ data: { branchId: b.id, date: d(2), amountCdf: 2_000_000 } });
  // settlementDirection/flowDirection omitted: the historical defaults ("none" / "branch_to_us").
  await prisma.branchPayment.create({ data: { branchId: b.id, date: d(3), amountCdf: 3_000_000, status: "approved", locked: true } });
  await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: d(4), currency: "CDF", totalValue: 1_000_000, status: "approved" } });
  return b.id;
}
async function customerExample(year: number) {
  const c = await prisma.customer.create({ data: { name: `[test] hist-customer-${year} ${uniq()}` } });
  const d = (m: number) => new Date(Date.UTC(year, m, 5));
  await prisma.customerSale.create({ data: { customerId: c.id, date: d(1), currency: "CDF", amountCdf: 10_000_000 } });
  await prisma.customerPayment.create({ data: { customerId: c.id, date: d(2), amountCdf: 3_000_000, status: "approved" } });
  return c.id;
}

describe("1–4: existing (historical) records and new records produce the identical signed balance", () => {
  test("Supplier −8,000,000, Branch +8,000,000, Customer +7,000,000 — for rows dated 2024 and rows dated 2026 alike, legacy row shapes included", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const oldBranch = await branchExample(2024), newBranch = await branchExample(2026);
    const oldSupplier = await supplierExample(2024, oldBranch), newSupplier = await supplierExample(2026, newBranch);
    const oldCustomer = await customerExample(2024), newCustomer = await customerExample(2026);
    try {
      for (const id of [oldSupplier, newSupplier]) assert.equal((await getSupplierBalanceOnly(id)).balanceCdf, -8_000_000, "−10M + 3M − 2M + 1M");
      for (const id of [oldBranch, newBranch]) assert.equal((await getBranchGoodsBalanceOnly(id)).balanceCdf, 8_000_000, "Branch (positive = owes): +10M + 2M − 3M − 1M");
      for (const id of [oldCustomer, newCustomer]) assert.equal((await getCustomerBalanceOnly(id))!.balanceCdf, 7_000_000, "Customer (positive = owes): +10M − 3M");
    } finally {
      await cleanupSupplier(oldSupplier); await cleanupSupplier(newSupplier);
      await cleanupCustomer(oldCustomer); await cleanupCustomer(newCustomer);
      await cleanupBranch(oldBranch); await cleanupBranch(newBranch);
    }
  });

  test("source: no balance calculation branches on a record's age, and no balance column is stored", () => {
    for (const f of ["lib/metrics.ts", "lib/customers.ts", "lib/statementBuilders.ts"]) {
      const body = read(f);
      assert.doesNotMatch(body, /createdAt\s*[<>]=?\s*(new Date|ERA_|CUTOFF)/, `${f}: no formula switches on when a row was created`);
    }
    const schema = read("database/prisma/schema.prisma");
    for (const model of ["Supplier", "Branch", "Customer"]) {
      const block = schema.slice(schema.indexOf(`model ${model} {`), schema.indexOf("\n}", schema.indexOf(`model ${model} {`)));
      assert.doesNotMatch(block, /^\s+(balance|outstanding)\w*\s+(Float|Decimal|Int)/im, `${model} stores no derived balance — it is always computed from the rows`);
    }
  });
});

describe("6 + 13: EVERY account reconciles — raw rows = list = reader = statement = report (= pop-up)", () => {
  test("with historical-shaped, cross-currency and legacy-direction rows seeded, all suppliers, branches and customers in the database reconcile", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branchId = await branchExample(2024), supplierId = await supplierExample(2024, branchId), customerId = await customerExample(2024);
    try {
      // Cross-currency history at each row's OWN rate — three different rates on purpose.
      await prisma.branchGoodsDispatch.create({ data: { branchId, date: new Date("2024-06-01"), currency: "USD", totalValue: 1_000, exchangeRate: 2_500, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId, date: new Date("2024-06-02"), amountUsd: 100, amountCdf: 0, settlementDirection: "usd_to_cdf", exchangeRate: 2_600, status: "approved" } });
      await prisma.branchPayment.create({ data: { branchId, date: new Date("2024-06-03"), amountUsd: 50, amountCdf: 140_000, settlementDirection: "both", exchangeRate: 2_800, status: "approved" } });
      await prisma.supplierPurchase.create({ data: { supplierId, date: new Date("2024-06-01"), totalAmount: 2_000, currency: "USD", exchangeRate: 2_450 } });
      await prisma.supplierPayment.create({ data: { supplierId, date: new Date("2024-06-02"), amountUsd: 500, usdSettlesCdf: true, cdfSettlesUsd: false, exchangeRate: 2_700, status: "approved" } });
      await prisma.customerSale.create({ data: { customerId, date: new Date("2024-06-01"), currency: "USD", amountUsd: 400, exchangeRate: 2_550 } });
      await prisma.customerPayment.create({ data: { customerId, date: new Date("2024-06-02"), amountUsd: 100, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: 2_900, status: "approved" } });

      const [suppliers, branches, customers] = [await reconcileSuppliers(), await reconcileBranches(), await reconcileCustomers()];
      for (const c of [...suppliers, ...branches, ...customers]) assert.deepEqual(c.mismatches, [], `${c.kind} ${c.name} must reconcile`);
      const mine = (rows: typeof suppliers, id: string) => rows.find((r) => r.id === id)!;
      assert.ok(mine(suppliers, supplierId).sources["report (Outstanding Balance)"], "the supplier report cell was really compared");
      assert.ok(mine(branches, branchId).sources["report (Branch Settlement)"], "the branch report cell was really compared");
      assert.ok(mine(branches, branchId).sources["account pop-up history"], "the pop-up history was really compared");
      assert.ok(mine(customers, customerId).sources["report (Customer Balance)"], "the customer report cell was really compared");

      // 8: the historical $1,000 dispatch is worth 2,500,000 CDF — its own rate, not any other row's.
      const expectedBranchCdf = 10_000_000 + 2_000_000 - 3_000_000 - 1_000_000 + 1_000 * 2_500 - 100 * 2_600 - (140_000 + 50 * 2_800);
      assert.equal(mine(branches, branchId).expected.cdf, expectedBranchCdf);
      assert.equal((await getBranchGoodsBalanceOnly(branchId)).balanceCdf, expectedBranchCdf);
    } finally {
      await cleanupSupplier(supplierId); await cleanupCustomer(customerId); await cleanupBranch(branchId);
    }
  });

  test("the inventory reports every stored direction field and flags an unknown SupplierPayment.kind", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const inv = await inventory();
    assert.deepEqual(inv.unknownSupplierPaymentKinds, [], "only 'payment' and 'receive_cash' exist");
    assert.ok("branchPaymentFlowDirectionByEra" in inv && "savedStatements" in inv && "rowsWithNoStoredRate" in inv);
  });
});

describe("7 + 11: the Customer Statement and its export rows carry the SIGNED balance — never an absolute value", () => {
  test("+7,000,000 (the customer owes Faraj) on the statement, on every running-balance export row and on the closing export row", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const customerId = await customerExample(2024);
    try {
      const data = (await getCustomerStatement({ customerId, from: FROM, to: TO, currency: "CDF" }))!;
      assert.equal(data.statements.find((s) => s.currency === "CDF")!.closingBalance, 7_000_000);
      const rows = buildCrossCurrencyLedgerRows([{ name: "c", statements: data.statements }], "CDF");
      const closingRow = rows.find((r) => r.kind === "closing");
      assert.ok(closingRow && closingRow.kind === "closing");
      assert.equal(closingRow.byCurrency[0].closingValue, 7_000_000, "PDF/Excel/CSV closing figure is the signed canonical balance (+ = the customer owes Faraj)");
      const balances = rows.filter((r) => r.kind === "data").map((r) => (r.kind === "data" ? r.balanceValue : null));
      assert.ok(balances.includes(10_000_000) && balances.includes(7_000_000), "running balances are signed too");
      assert.doesNotMatch(read("app/api/statement/export/route.ts"), /Math\.abs\(/, "the export route applies no absolute-value transform");
      assert.doesNotMatch(read("components/customers/CustomerDetailModal.tsx"), /Math\.abs\(detail\.balanceCdf\)/, "nor does the customer detail pop-up");
    } finally { await cleanupCustomer(customerId); }
  });
});

describe("12 + 13: the Branch Payment flowDirection repair — scoped, field-preserving, duplicate-free, idempotent", () => {
  const db = new PrismaClient();
  after(async () => { await db.$disconnect(); });

  test("corrects ONLY mechanically-written (Era C) rows; a second run changes 0 rows and writes nothing", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await prisma.branch.create({ data: { name: `[test] hist-repair ${uniq()}`, type: "branch" } });
    const scope = { branchIds: [branch.id] };
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: branch.id, amountCdf: -12_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") } });
      const mk = (createdAt: Date, flowDirection: string, amountCdf: number, status = "approved") =>
        prisma.branchPayment.create({ data: { branchId: branch.id, date: new Date("2026-09-15"), amountCdf, amountUsd: 0, exchangeRate: 2_850, settlementDirection: "both", flowDirection, status, referenceNumber: `REF-${amountCdf}`, notes: "keep me", createdAt } });
      const eraC = await mk(new Date(ERA_C_START.getTime() + 60_000), "us_to_branch", 3_000_000);
      const eraCPending = await mk(new Date(ERA_C_START.getTime() + 120_000), "us_to_branch", 700_000, "pending");
      const eraB = await mk(new Date(ERA_B_START.getTime() + 60_000), "us_to_branch", 500_000);
      const eraAEdited = await mk(new Date(ERA_B_START.getTime() - 86_400_000), "us_to_branch", 400_000);
      const correct = await mk(new Date(ERA_C_START.getTime() + 180_000), "branch_to_us", 1_000_000);
      const snapshot = async () => (await prisma.branchPayment.findMany({ where: { branchId: branch.id }, orderBy: { seq: "asc" } })).map((r) => ({ ...r, flowDirection: "(ignored)" }));
      const fieldsBefore = await snapshot();
      const cashBefore = await cash(), inflowBefore = await getBranchPaymentsTotal(null), ledgerBefore = (await getCashLedger({})).length;
      const auditBefore = await prisma.auditLog.count(), rowsBefore = await prisma.branchPayment.count();

      // ---- dry run: the before/after safety report, nothing written ----
      const plan = await planRepair(db, scope);
      assert.equal(plan.total, 5);
      assert.equal(plan.alreadyCorrect, 1);
      assert.deepEqual(plan.toCorrect.map((r) => r.id).sort(), [eraC.id, eraCPending.id].sort(), "only Era C rows");
      assert.deepEqual(plan.manualReview.map((r) => r.id).sort(), [eraB.id, eraAEdited.id].sort(), "Era B (genuine choice) and Era-A-edited rows are review-only");
      const row = plan.toCorrect.find((r) => r.id === eraC.id)!;
      assert.deepEqual([row.currentDirection, row.proposedDirection, row.currentEffectCdf, row.proposedEffectCdf, row.currency, row.reference], ["us_to_branch", "branch_to_us", 3_000_000, -3_000_000, "CDF", "REF-3000000"]);
      assert.equal(plan.toCorrect.find((r) => r.id === eraCPending.id)!.proposedEffectCdf, 0, "a pending payment has no account effect either way");
      // Positive = owes. Stored opening −12M reads +12M; +3M (eraC, wrong) +0.5M (B) +0.4M (A) −1M = +14.9M
      // now; eraC corrected (−3M instead of +3M): +8.9M.
      assert.deepEqual(plan.branchImpact.map((b) => [b.beforeCdf, b.afterCdf]), [[14_900_000, 8_900_000]]);
      assert.equal((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf, 14_900_000, "the dry run changed nothing");

      // ---- first apply ----
      assert.equal(await applyRepair(plan, db), 2);
      assert.equal((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf, 8_900_000, "the balance now matches the plan's 'after'");
      const stmt = (await getBranchStatement({ branchId: branch.id, from: FROM, to: TO, currency: "CDF" }))!.statements.find((s) => s.currency === "CDF")!;
      assert.equal(stmt.closingBalance, 8_900_000, "and so does the statement");
      assert.deepEqual(await snapshot(), fieldsBefore, "ids, seq, dates, amounts, rates, references, notes, status, createdAt — every other field untouched");
      assert.equal((await prisma.branchPayment.findUnique({ where: { id: eraB.id } }))!.flowDirection, "us_to_branch", "Era B untouched");
      assert.equal((await prisma.branchPayment.findUnique({ where: { id: eraAEdited.id } }))!.flowDirection, "us_to_branch", "Era-A-edited untouched");
      assert.equal(await prisma.branchPayment.count(), rowsBefore, "no Branch Payment created or deleted");
      assert.equal(await prisma.auditLog.count(), auditBefore + 2, "one audit entry PER changed payment (2) — the complete rollback trail");
      assert.deepEqual(await cash(), cashBefore, "Available Cash unchanged — cash never reads flowDirection");
      assert.deepEqual(await getBranchPaymentsTotal(null), inflowBefore, "Branch Payment cash inflow unchanged");
      assert.equal((await getCashLedger({})).length, ledgerBefore, "no cash-flow row added");

      // ---- second run: 0 additional changes ----
      const again = await planRepair(db, scope);
      assert.equal(again.toCorrect.length, 0);
      assert.equal(await applyRepair(again, db), 0);
      assert.equal(await applyRepair(plan, db), 0, "even replaying the ORIGINAL plan matches nothing — the us_to_branch guard");
      assert.equal(await prisma.auditLog.count(), auditBefore + 2, "and no further audit entries");
      // Rollback: exactly the two repaired rows go back; a second rollback changes nothing.
      assert.equal(await rollbackRepair(db, scope), 2);
      assert.equal((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf, 14_900_000, "rolled back to the pre-repair balance");
      assert.equal(await rollbackRepair(db, scope), 0);
      assert.equal((await planRepair(db, scope)).toCorrect.length, 2, "and the plan sees them as Era C rows again");
      assert.equal(await applyRepair(await planRepair(db, scope), db), 2, "re-applying after a rollback works");
      assert.equal((await getBranchGoodsBalanceOnly(branch.id)).balanceCdf, 8_900_000);
      void correct;
    } finally {
      // The repair's own audit entry for this throwaway branch (local test database only — see `before`).
      await prisma.auditLog.deleteMany({ where: { entity: "BranchPayment", detail: { contains: "ACCOUNT-CONVENTION-MIGRATION branch-payment" }, createdAt: { gte: new Date(Date.now() - 600_000) } } });
      await cleanupBranch(branch.id);
    }
  });
});
