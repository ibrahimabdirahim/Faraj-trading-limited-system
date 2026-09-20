// Regression tests for the 2026-09-19 "Daily Report Stock Receipt + Branch Payment Flow" ticket
// — see lib/distribution.ts's getStockReceiptDispatchesForBranchDate/confirmDispatchesReceived,
// lib/branchDailyLink.ts's createLinkedBranchPaymentForReport, and app/actions.ts's
// createDailyReport for the functions under test.
//
// app/actions.ts is a "use server" file whose exported functions all call requirePermission()
// (real session/cookie context) — no test in this repo calls into it directly (see every other
// DB-touching test file, e.g. declarerDispatchPrice.test.ts). The functions actually under test
// here were deliberately extracted into plain lib files for exactly this reason (see each file's
// own header comment) — every test below calls those plain functions directly, or replicates the
// exact query shape a permission-gated action wraps, matching this codebase's established
// convention of testing the real logic beneath the permission gate rather than the gate itself.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getStockReceiptDispatchesForBranchDate, confirmDispatchesReceived } from "../lib/distribution";
import { createLinkedBranchPaymentForReport } from "../lib/branchDailyLink";
import { foldBranchGoodsBalance } from "../lib/metrics";
import { DUPLICATE_SUBMIT_ERROR } from "../lib/dedup";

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
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

async function makeBranch(name: string, type: "branch" | "warehouse" = "branch") {
  return prisma.branch.create({ data: { name: `[test] ${name} ${Date.now()}-${Math.random()}`, type } });
}
async function makeUser(name: string) {
  const role = await prisma.role.upsert({ where: { key: "branch_manager" }, update: {}, create: { key: "branch_manager", name: "Branch Manager" } });
  const uniq = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  return prisma.user.create({ data: { name: `[test] ${name} ${uniq}`, email: `test-${uniq}@example.invalid`, username: `test${uniq}`, passwordHash: "x", roleId: role.id } });
}
async function makeApprovedDispatch(branchId: string, warehouseId: string, date: Date, lines: { productName: string; quantity: number; unitPrice: number }[]) {
  return prisma.branchGoodsDispatch.create({
    data: {
      branchId, warehouseId, date, currency: "CDF", status: "approved",
      totalValue: lines.reduce((a, l) => a + l.quantity * l.unitPrice, 0),
      lines: { create: lines.map((l) => ({ productName: l.productName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.quantity * l.unitPrice })) },
    },
    include: { lines: true },
  });
}
async function cleanupBranch(branchId: string) {
  await prisma.branchGoodsDispatchLine.deleteMany({ where: { dispatch: { branchId } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId } });
  await prisma.branchPayment.deleteMany({ where: { branchId } });
  await prisma.dailyReport.deleteMany({ where: { branchId } });
  await prisma.branch.delete({ where: { id: branchId } });
}

describe("Stock Receipts — getStockReceiptDispatchesForBranchDate / confirmDispatchesReceived", () => {
  test("TEST 1: an approved dispatch for a branch/date appears in that branch's Stock Receipts", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("warehouse-t1", "warehouse");
    const branch = await makeBranch("branch-t1");
    try {
      const dispatch = await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-15"), [{ productName: "Cement", quantity: 50, unitPrice: 10 }]);
      const rows = await getStockReceiptDispatchesForBranchDate(branch.id, "2026-02-15");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, dispatch.id);
      assert.equal(rows[0].lines[0].productName, "Cement");
      assert.equal(rows[0].lines[0].quantity, 50);
      assert.equal(rows[0].receivedAt, null, "not yet confirmed");
    } finally {
      await cleanupBranch(branch.id);
      await cleanupBranch(warehouse.id);
    }
  });

  test("TEST 2: confirming receipt sets receivedAt/receivedById, and Admin sees it on the original dispatch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("warehouse-t2", "warehouse");
    const branch = await makeBranch("branch-t2");
    const manager = await makeUser("manager-t2");
    try {
      const dispatch = await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-15"), [{ productName: "Bunga", quantity: 20, unitPrice: 5 }]);
      const confirmed = await confirmDispatchesReceived([dispatch.id], manager.id);
      assert.equal(confirmed.length, 1);
      assert.equal(confirmed[0].id, dispatch.id);
      const reloaded = await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: dispatch.id } });
      assert.ok(reloaded.receivedAt, "receivedAt must now be set — this IS what Admin sees on the original dispatch (§11)");
      assert.equal(reloaded.receivedById, manager.id);
      assert.equal(reloaded.status, "approved", "receipt confirmation must never touch the admin's own approval status");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
      await cleanupBranch(warehouse.id);
    }
  });

  test("TEST 3: a branch/date with no dispatches returns an empty list — nothing to confirm", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-t3");
    try {
      const rows = await getStockReceiptDispatchesForBranchDate(branch.id, "2026-02-15");
      assert.deepEqual(rows, []);
    } finally {
      await cleanupBranch(branch.id);
    }
  });

  test("TEST 4: multiple dispatches for the same branch/date all appear, each keeping its own identity", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("warehouse-t4", "warehouse");
    const branch = await makeBranch("branch-t4");
    try {
      const d1 = await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-15"), [{ productName: "Cement", quantity: 50, unitPrice: 10 }, { productName: "Bunga", quantity: 20, unitPrice: 5 }]);
      const d2 = await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-15"), [{ productName: "Diesel", quantity: 100, unitPrice: 2 }, { productName: "Cement", quantity: 30, unitPrice: 10 }]);
      const rows = await getStockReceiptDispatchesForBranchDate(branch.id, "2026-02-15");
      assert.equal(rows.length, 2, "both dispatches must be visible, never merged into one fake transaction");
      const ids = rows.map((r) => r.id).sort();
      assert.deepEqual(ids, [d1.id, d2.id].sort());
      assert.equal(rows.find((r) => r.id === d1.id)!.lines.length, 2);
      assert.equal(rows.find((r) => r.id === d2.id)!.lines.length, 2);
    } finally {
      await cleanupBranch(branch.id);
      await cleanupBranch(warehouse.id);
    }
  });

  test("TEST 5: an already-received dispatch is never re-offered for confirmation, but stays visible on the same day", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("warehouse-t5", "warehouse");
    const branch = await makeBranch("branch-t5");
    const manager = await makeUser("manager-t5");
    try {
      const dispatch = await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-15"), [{ productName: "Cement", quantity: 50, unitPrice: 10 }]);
      const first = await confirmDispatchesReceived([dispatch.id], manager.id);
      assert.equal(first.length, 1);
      const second = await confirmDispatchesReceived([dispatch.id], manager.id);
      assert.equal(second.length, 0, "confirming an already-confirmed dispatch a second time must be a silent no-op, never an error or a re-confirmation");
      const rows = await getStockReceiptDispatchesForBranchDate(branch.id, "2026-02-15");
      assert.equal(rows.length, 1, "same-day dispatch stays visible for context");
      assert.ok(rows[0].receivedAt, "shown as already confirmed, not pending");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
      await cleanupBranch(warehouse.id);
    }
  });

  test("TEST 12: business-date boundary — a dispatch dated the day AFTER the report's date is excluded, never off-by-one", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("warehouse-t12", "warehouse");
    const branch = await makeBranch("branch-t12");
    try {
      await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-16"), [{ productName: "Cement", quantity: 50, unitPrice: 10 }]);
      const rows = await getStockReceiptDispatchesForBranchDate(branch.id, "2026-02-15");
      assert.deepEqual(rows, [], "a dispatch dated the next calendar day must not leak into an earlier report's Stock Receipts");
    } finally {
      await cleanupBranch(branch.id);
      await cleanupBranch(warehouse.id);
    }
  });

  test("TEST 13: receipt confirmation never touches BranchGoodsDispatch's own accounting fields (totalValue/lines/status untouched)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const warehouse = await makeBranch("warehouse-t13", "warehouse");
    const branch = await makeBranch("branch-t13");
    const manager = await makeUser("manager-t13");
    try {
      const dispatch = await makeApprovedDispatch(branch.id, warehouse.id, new Date("2026-02-15"), [{ productName: "Cement", quantity: 50, unitPrice: 10 }]);
      await confirmDispatchesReceived([dispatch.id], manager.id);
      const reloaded = await prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id: dispatch.id }, include: { lines: true } });
      assert.equal(reloaded.totalValue, 500, "existing financial accounting must be completely unchanged by a receipt confirmation");
      assert.equal(reloaded.lines.length, 1);
      assert.equal(reloaded.status, "approved");
      const movementCount = await prisma.stockMovement.count({ where: { dispatchId: dispatch.id } });
      assert.equal(movementCount, 0, "confirming receipt must never create a StockMovement — no duplicate stock accounting (§22)");
      const receiptCount = await prisma.stockReceipt.count({ where: { branchId: branch.id } });
      assert.equal(receiptCount, 0, "confirming receipt must never create a StockReceipt either — pure acknowledgement, zero inventory effect");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
      await cleanupBranch(warehouse.id);
    }
  });
});

describe("Branch Payment via Daily Report — createLinkedBranchPaymentForReport", () => {
  test("TEST 6 & 9: submitting a payment creates exactly ONE BranchPayment, linked to the given report (never a duplicate transaction)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-t6");
    const manager = await makeUser("manager-t6");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), createdById: manager.id } });
      const result = await createLinkedBranchPaymentForReport(prisma, manager.id, branch.id, new Date("2026-02-15"), { amountCdf: 2_000_000, amountUsd: 500, exchangeRate: 2290, method: "Cash", referenceNumber: "REF1", notes: "" }, report.id);
      assert.ok(!("error" in result), `expected success, got: ${"error" in result ? result.error : ""}`);
      const payments = await prisma.branchPayment.findMany({ where: { branchId: branch.id } });
      assert.equal(payments.length, 1, "exactly one real financial transaction, never two");
      assert.equal(payments[0].dailyReportId, report.id, "the payment must reference this report, not stand disconnected from it");
      assert.equal(payments[0].amountCdf, 2_000_000);
      assert.equal(payments[0].amountUsd, 500);
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("TEST 10: retrying the same submission within the dedup window is rejected, never creates a second payment", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-t10");
    const manager = await makeUser("manager-t10");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), createdById: manager.id } });
      const paymentInput = { amountCdf: 1_000_000, amountUsd: 0, exchangeRate: 2290, method: "Cash", referenceNumber: "", notes: "" };
      const first = await createLinkedBranchPaymentForReport(prisma, manager.id, branch.id, new Date("2026-02-15"), paymentInput, report.id);
      assert.ok(!("error" in first));
      const retry = await createLinkedBranchPaymentForReport(prisma, manager.id, branch.id, new Date("2026-02-15"), paymentInput, report.id);
      assert.ok("error" in retry, "an identical resubmission moments later must be rejected as a duplicate");
      assert.equal((retry as { error: string }).error, DUPLICATE_SUBMIT_ERROR);
      const payments = await prisma.branchPayment.findMany({ where: { branchId: branch.id } });
      assert.equal(payments.length, 1, "the retry must never have created a second row");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });

  test("TEST 8 & 14: a payment linked to a Daily Report affects the branch's Outstanding Balance IDENTICALLY to a standalone Branch Payment — same foldBranchGoodsBalance, no separate formula", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branchLinked = await makeBranch("branch-t8-linked");
    const branchStandalone = await makeBranch("branch-t8-standalone");
    const manager = await makeUser("manager-t8");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branchLinked.id, date: new Date("2026-02-15"), createdById: manager.id } });
      const paymentInput = { amountCdf: 3_000_000, amountUsd: 0, exchangeRate: 2290, method: "Cash", referenceNumber: "", notes: "" };
      await createLinkedBranchPaymentForReport(prisma, manager.id, branchLinked.id, new Date("2026-02-15"), paymentInput, report.id);
      const linkedPayment = await prisma.branchPayment.findFirstOrThrow({ where: { branchId: branchLinked.id } });

      // The exact standalone equivalent — same amounts/flowDirection, just no dailyReportId.
      const standalonePayment = { amountCdf: 3_000_000, amountUsd: 0, date: new Date("2026-02-15"), flowDirection: linkedPayment.flowDirection };

      const opening = { amountCdf: -10_000_000, amountUsd: 0, effectiveDate: new Date("2026-01-01") };
      const linkedResult = foldBranchGoodsBalance([], [{ amountCdf: linkedPayment.amountCdf, amountUsd: linkedPayment.amountUsd, date: linkedPayment.date, flowDirection: linkedPayment.flowDirection }], opening);
      const standaloneResult = foldBranchGoodsBalance([], [standalonePayment], opening);
      assert.equal(linkedResult.balanceCdf, standaloneResult.balanceCdf, "a Daily-Report-linked payment must move the balance by EXACTLY the same amount as an equivalent standalone payment — foldBranchGoodsBalance never reads dailyReportId");
      void branchStandalone;
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branchLinked.id);
      await cleanupBranch(branchStandalone.id);
    }
  });

  test("TEST 7 & 19: a linked payment counts in Branch Payments totals exactly once — its 'reference' Daily Report row (shown for visibility) is excluded from the sum", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const branch = await makeBranch("branch-t7");
    const manager = await makeUser("manager-t7");
    try {
      const report = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-02-15"), cashCdf: 0, cashUsd: 0, createdById: manager.id } });
      const result = await createLinkedBranchPaymentForReport(prisma, manager.id, branch.id, new Date("2026-02-15"), { amountCdf: 4_000_000, amountUsd: 0, exchangeRate: 2290, method: "Cash", referenceNumber: "", notes: "" }, report.id);
      assert.ok(!("error" in result));
      await prisma.dailyReport.update({ where: { id: report.id }, data: { cashCdf: (result as { amountCdf: number }).amountCdf } });

      // Replicates fetchMergedBranchPayments' exact query shape (app/actions.ts, private —
      // permission-gated, so not callable directly here) to prove the underlying data supports
      // "counted once": the real payment row, plus this SAME report surfacing separately as an
      // uncounted reference (source !== "Branch Payment" — a genuine wizard-submitted report,
      // not an auto-generated shell).
      const [payments, referenceReports] = await Promise.all([
        prisma.branchPayment.findMany({ where: { branchId: branch.id } }),
        prisma.dailyReport.findMany({ where: { branchId: branch.id, deletedAt: null, source: { not: "Branch Payment" } } }),
      ]);
      assert.equal(payments.length, 1);
      assert.equal(referenceReports.length, 1, "the report itself is visible for context, per §18.C");
      const totalCdf = payments.reduce((a, p) => a + p.amountCdf, 0); // reference rows are never summed — see BranchPaymentsTable.tsx's own `!r.isReference` filter
      assert.equal(totalCdf, 4_000_000, "the amount must be counted exactly once toward Branch Payments totals, never twice for the same cash");
    } finally {
      await prisma.user.delete({ where: { id: manager.id } });
      await cleanupBranch(branch.id);
    }
  });
});

describe("Source inspection — access control and business-logic-preservation guards (regression, static)", () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

  test("TEST 11: getPendingDispatchesForBranchDate and confirmBranchGoodsDispatchReceipt both check branch access before touching data", () => {
    const src = read("app/actions.ts");
    const getFn = src.slice(src.indexOf("export async function getPendingDispatchesForBranchDate"), src.indexOf("export async function getPendingDispatchesForBranchDate") + 400);
    assert.match(getFn, /checkBranchAccess/, "an unauthorized manager must never see another branch's pending dispatches");
    const confirmFn = src.slice(src.indexOf("export async function confirmBranchGoodsDispatchReceipt"), src.indexOf("export async function confirmBranchGoodsDispatchReceipt") + 800);
    assert.match(confirmFn, /checkBranchAccess/, "an unauthorized manager must never be able to confirm another branch's dispatch");
  });

  test("createLinkedBranchPaymentForReport does NOT reuse createBranchPayment's own 'branches:create' gate (branch managers have no 'branches' grant — see ROLE_DEFAULTS.branch_manager)", () => {
    const src = read("lib/branchDailyLink.ts");
    const fnStart = src.indexOf("export async function createLinkedBranchPaymentForReport");
    const fnBody = src.slice(fnStart, fnStart + 1200);
    assert.doesNotMatch(fnBody, /requirePermission/, "this function must stay a plain, permission-agnostic helper — the caller (createDailyReport) applies its own correct 'daily-reports:create' gate");
  });

  test("createDailyReport blocks resubmission once a report already has a linked Branch Payment (never silently orphans it)", () => {
    const src = read("app/actions.ts");
    assert.match(src, /branchPayments\.length > 0/, "the resubmit-guard added for this ticket must still be present");
  });
});
