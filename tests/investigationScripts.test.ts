// scripts/investigateExpenseOpenings.ts + scripts/investigateTransportRules.ts — read-only production investigation helpers (2026-11-02): expense openings vs earlier-dated
// expenses (Scenario A current rule vs B effective-date cutoff, exact category+branch+currency matching) and the transport business-rule questions. Run on [test] fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/db";

let ok = false, why = "database not reachable"; const tag = `[test] ebo ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let catId = "", branchId = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { why = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { why = "not a local test database"; return; }
  catId = (await prisma.expenseCategory.create({ data: { name: tag } })).id;
  await prisma.expenseOpeningBalance.create({ data: { categoryId: catId, currency: "USD", amount: 1_000, effectiveDate: new Date("2026-09-10T00:00:00.000Z") } as never });
  const e = (amount: number, date: string, status = "approved") => prisma.companyExpense.create({ data: { categoryId: catId, description: tag, amount, currency: "USD", status, date: new Date(`${date}T00:00:00.000Z`) } as never });
  await e(100, "2026-09-01"); await e(50, "2026-09-09");     // before the opening's effective date
  await e(200, "2026-09-10"); await e(30, "2026-09-20");     // on / after
  await e(999, "2026-09-02", "submitted");                   // never counted
  branchId = (await prisma.branch.create({ data: { name: tag, type: "branch" } })).id;
  await prisma.companyExpense.create({ data: { categoryId: catId, branchId, description: tag, amount: 77, currency: "USD", status: "approved", date: new Date("2026-09-01T00:00:00.000Z") } as never }); // a BRANCH expense: the Head Office opening does not apply to it
  ok = true;
});
after(async () => {
  await prisma.companyExpense.deleteMany({ where: { categoryId: catId } }).catch(() => {});
  await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId: catId } }).catch(() => {});
  if (branchId) await prisma.branch.delete({ where: { id: branchId } }).catch(() => {});
  if (catId) await prisma.expenseCategory.delete({ where: { id: catId } }).catch(() => {});
  await prisma.$disconnect();
});

describe("scripts/investigateExpenseOpenings.ts and scripts/investigateTransportRules.ts (read-only)", () => {
  test("expense script: exact category+branch+currency matching; lists only earlier-dated approved expenses; Scenario A (current) vs B (cutoff); changes nothing", async (t) => {
    if (!ok) return t.skip(why);
    const counts = async () => [await prisma.companyExpense.count(), await prisma.expenseOpeningBalance.count(), await prisma.auditLog.count()];
    const before = await counts();
    const out = execFileSync("npx", ["tsx", "scripts/investigateExpenseOpenings.ts"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const block = out.split("\n== ").find((b) => b.startsWith(tag))!;
    assert.ok(block, "the fixture category is listed");
    assert.match(block, /matching approved expenses: 4 \| before effective date: 2 \(signed 150\) \| on\/after: 2 \(signed 230\)/, "the submitted and the branch expense are not matched");
    assert.match(block, /Scenario A \(current rule\) ending 1,380 \| Scenario B \(cutoff\) ending 1,230 \| difference \(possible double count\) 150/);
    assert.match(block, /EXP#\d+ [\d-]+ \(recorded [\d-]+\) General 100 USD signed 100/);
    assert.deepEqual(await counts(), before);
  });
  test("transport script runs and changes nothing", async (t) => {
    if (!ok) return t.skip(why);
    const before = [await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.driverPayment.count(), await prisma.auditLog.count()];
    const out = execFileSync("npx", ["tsx", "scripts/investigateTransportRules.ts"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    assert.match(out, /B1 {2}Driver opening balances vs company opening balance vs company payable/); assert.match(out, /Interpretation 1/); assert.match(out, /B6 {2}Payment dates/);
    assert.deepEqual([await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.driverPayment.count(), await prisma.auditLog.count()], before);
  });
  test("source pin: both scripts are strictly read-only", () => {
    for (const f of ["scripts/investigateExpenseOpenings.ts", "scripts/investigateTransportRules.ts"]) {
      const code = fs.readFileSync(f, "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
      assert.doesNotMatch(code, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/, f); assert.doesNotMatch(code, /\$executeRaw|\$queryRaw|Unsafe|app\/actions/, f);
    }
  });
});
