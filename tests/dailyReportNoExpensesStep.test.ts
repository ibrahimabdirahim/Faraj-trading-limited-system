// "Completely remove Expenses from Daily Reports" (2026-09-27).
//
// The Daily Report wizard is Setup → Stock In → Branch Payment → Review; it collects, validates and
// submits NO expenses. Nothing else moved: the standalone Expenses module, the BranchExpense table
// and every historical row stay exactly as they were, and a resubmit of a pending report that
// already carries historical Branch Expenses keeps them (createDailyReport re-attaches them).
// Server actions need a session, so their wiring is proven by source inspection; the data rules are
// proven against the local test database (write tests refuse to run anywhere else).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { mapDailyReportRow, DAILY_REPORT_INCLUDE } from "../lib/dailyReports";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const fnBody = (src: string, name: string) => { const a = src.indexOf(`export async function ${name}`); return src.slice(a, src.indexOf("\n}\n", a)); };

let dbAvailable = false;
let skipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { skipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });


describe("server actions: no expense input, historical expenses untouched", () => {
  const actions = read("app/actions.ts");
  const create = fnBody(actions, "createDailyReport"), update = fnBody(actions, "updateDailyReport");
  test("neither action accepts, validates or writes expense lines; the input types have no `expenses`", () => {
    assert.doesNotMatch(actions.slice(actions.indexOf("export type ReportInput"), actions.indexOf("export async function createDailyReport")).replace(/\/\/.*$/gm, ""), /expenses/);
    assert.doesNotMatch(actions.slice(actions.indexOf("export type UpdateReportInput"), actions.indexOf("export async function updateDailyReport")).replace(/\/\/.*$/gm, ""), /expenses/);
    for (const f of [create, update]) assert.doesNotMatch(f.replace(/\/\/.*$/gm, ""), /input\.expenses|normalizeBranchExpenseLines|expenseLines/);
    assert.doesNotMatch(update.replace(/\/\/.*$/gm, ""), /branchExpense\./, "editing a report never deletes/recreates its expense rows");
    assert.doesNotMatch(actions, /import \{ normalizeBranchExpenseLines \}/);
  });
  test("a resubmit re-attaches the replaced report's expenses (same seq, category, description, amount, currency, receiptUrl) before the cascade delete", () => {
    const body = create.replace(/\/\/.*$/gm, "");
    assert.ok(body.indexOf("carriedExpenses = existing") < body.indexOf("tx.dailyReport.delete"), "read before the delete");
    assert.match(body, /expenses: \{ create: carriedExpenses\.map\(\(e\) => \(\{ seq: e\.seq, category: e\.category, description: e\.description, amount: e\.amount, currency: e\.currency, receiptUrl: e\.receiptUrl \}\)\) \}/);
  });
  test("the cash/payment/dedup/lock path of createDailyReport is untouched", () => {
    for (const s of ['requirePermission("daily-reports", "create")', "checkBranchAccess(user.id", "withAdvisoryLock(LOCK.CREATE_DEDUP, input.branchId", "createLinkedBranchPaymentForReport(tx, user.id", 'status: "pending"', 'await audit(user.id, "create", "DailyReport"', 'code === "P2002"']) assert.ok(create.includes(s), s);
    for (const s of ['requirePermission("daily-reports", "edit")', "dailyReportCashUpdateData(hasLinkedPayment", "version: input.version", "STALE_VERSION_ERROR"]) assert.ok(update.includes(s), s);
  });
});

describe("the standalone Expenses module", () => {
  test("the standalone Expenses module, BranchExpense table and reporting readers are untouched", () => {
    assert.ok(fs.existsSync(path.join(__dirname, "../app/(app)/finance/expenses/page.tsx")));
    assert.match(read("lib/branchExpenses.ts"), /export function normalizeBranchExpenseLines/);
    const schema = read("database/prisma/schema.prisma");
    assert.match(schema.slice(schema.indexOf("model BranchExpense {")), /model BranchExpense \{[\s\S]*?report\s+DailyReport @relation\(fields: \[reportId\], references: \[id\], onDelete: Cascade\)/);
    assert.match(schema, /expenses\s+BranchExpense\[\]/);
    assert.doesNotMatch(code("lib/metrics.ts"), /branchExpense\.|BranchExpense\b/, "no balance/cash code reads Branch Expenses");
  });
});

describe("data: reports without expenses, and historical reports with them", () => {
  test("a report created with no expense rows maps cleanly (0 totals, empty list); a historical report keeps every expense line and total", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const branch = await prisma.branch.create({ data: { name: `[test] no-exp ${tag}`, type: "branch" } });
    try {
      // What createDailyReport now writes: a pending report, no expenses.
      const fresh = await prisma.dailyReport.create({ data: { branchId: branch.id, date: new Date("2026-03-01T00:00:00.000Z"), cashCdf: 0, cashUsd: 0, note: "", status: "pending" }, include: DAILY_REPORT_INCLUDE });
      const freshRow = mapDailyReportRow(fresh);
      assert.deepEqual(freshRow.expenses, []); assert.equal(freshRow.expCdf, 0); assert.equal(freshRow.expUsd, 0);

      // A historical report saved before the removal.
      const hist = await prisma.dailyReport.create({
        data: {
          branchId: branch.id, date: new Date("2026-03-02T00:00:00.000Z"), cashCdf: 1000, cashUsd: 0, note: "old", status: "pending",
          expenses: { create: [{ category: "Transport", description: "Transport", amount: 500, currency: "CDF" }, { category: "Food", description: "lunch", amount: 3, currency: "USD" }] },
        },
        include: DAILY_REPORT_INCLUDE,
      });
      const histRow = mapDailyReportRow(hist);
      assert.equal(histRow.expenses.length, 2); assert.equal(histRow.expCdf, 500); assert.equal(histRow.expUsd, 3);

      // The resubmit path's carry-over, exactly as createDailyReport performs it: read → delete → recreate.
      const carried = await prisma.branchExpense.findMany({ where: { reportId: hist.id }, orderBy: { seq: "asc" } });
      await prisma.$transaction(async (tx) => {
        await tx.dailyReport.delete({ where: { id: hist.id } });
        await tx.dailyReport.create({
          data: {
            branchId: branch.id, date: new Date("2026-03-02T00:00:00.000Z"), cashCdf: 0, cashUsd: 0, note: "resubmitted", status: "pending",
            expenses: { create: carried.map((e) => ({ seq: e.seq, category: e.category, description: e.description, amount: e.amount, currency: e.currency, receiptUrl: e.receiptUrl })) },
          },
        });
      });
      const after = await prisma.branchExpense.findMany({ where: { report: { branchId: branch.id, date: new Date("2026-03-02T00:00:00.000Z") } }, orderBy: { seq: "asc" } });
      assert.deepEqual(after.map((e) => [e.seq, e.category, e.description, e.amount, e.currency, e.receiptUrl]), carried.map((e) => [e.seq, e.category, e.description, e.amount, e.currency, e.receiptUrl]), "same lines, same BE numbers");
    } finally {
      await prisma.dailyReport.deleteMany({ where: { branchId: branch.id } });
      await prisma.branch.delete({ where: { id: branch.id } });
    }
  });
});
