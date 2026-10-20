// System maintenance audit (2026-09-24) — 15 concurrent users against the LOCAL TEST database.
//
// Server actions need a session cookie and cannot be invoked from a test, so this suite drives the
// exact primitives those actions are built on — the database's own unique constraints, the
// advisory-lock dedup pattern (lib/txRetry withAdvisoryLock + lib/dedup recentSubmitWindow), the
// compare-and-swap status claim, the optimistic `version` claim — and the real read loaders
// (Branch Manager dashboard, Admin overview, balances, statements, Available Cash) under a mixed
// 15-worker storm on ONE PrismaClient with the configured connection_limit. It proves: no duplicate
// records, no lost writes, no unhandled database error, no pool exhaustion, and that a refresh
// after another user's commit reads the committed state. Every row it creates is [test]-prefixed
// and removed in `finally`. Refuses to run unless DATABASE_URL is a local test database.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";
import { withAdvisoryLock, LOCK, RejectedError } from "../lib/txRetry";
import { recentSubmitWindow, DUPLICATE_SUBMIT_ERROR } from "../lib/dedup";
import { getBranchesWithGoodsBalances, getBranchGoodsBalanceOnly, getAvailableCash, foldBranchGoodsBalance } from "../lib/metrics";
import { getBranchManagerDashboardData } from "../lib/branchManagerDashboard";
import { getDashboardOverview } from "../lib/dashboardOverview";
import { getBranchStatement } from "../lib/statementBuilders";
import { storedOpeningBalanceSign } from "../lib/accountSigns";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const D = (s: string) => new Date(s);
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg}: ${a} vs ${b}`);
const settled = <T,>(ps: Promise<T>[]) => Promise.allSettled(ps);
const isP2002 = (r: PromiseSettledResult<unknown>) => r.status === "rejected" && r.reason instanceof Prisma.PrismaClientKnownRequestError && r.reason.code === "P2002";
const isPoolTimeout = (r: PromiseSettledResult<unknown>) => r.status === "rejected" && r.reason instanceof Prisma.PrismaClientKnownRequestError && r.reason.code === "P2024";

type Fx = { branchIds: string[]; userIds: string[] };
async function makeUsers(f: Fx, roleKey: string, n: number, branchIds: string[]) {
  const role = await prisma.role.upsert({ where: { key: roleKey }, update: {}, create: { key: roleKey, name: roleKey } });
  const users = [];
  for (let i = 0; i < n; i++) {
    const u = uniq();
    users.push(await prisma.user.create({ data: { name: `[test] ${roleKey} ${u}`, email: `test-${u}@example.invalid`, username: `t${u}`, passwordHash: "x", roleId: role.id, allBranches: roleKey !== "branch_manager", branches: { create: branchIds.map((branchId) => ({ branchId })) } } }));
  }
  f.userIds.push(...users.map((u) => u.id)); return users;
}
async function cleanup(f: Fx) {
  const ids = f.branchIds;
  await prisma.branchExpense.deleteMany({ where: { report: { branchId: { in: ids } } } });
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.dailyReport.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: f.userIds } } });
  await prisma.branch.deleteMany({ where: { id: { in: ids } } });
}

describe("15 concurrent users — one PrismaClient, the configured pool, mixed reads and writes", () => {
  test("A. pool: 45 simultaneous canonical reads (dashboards, balances, statements, cash) all resolve — no P2024 pool timeout, no error", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const branches = await Promise.all([0, 1, 2].map((i) => prisma.branch.create({ data: { name: `[test] c15 branch ${i} ${uniq()}`, type: "branch" } })));
      f.branchIds.push(...branches.map((b) => b.id));
      for (const b of branches) {
        await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: storedOpeningBalanceSign() * 5_000_000, amountUsd: 0, effectiveDate: D("2026-09-01"), convention: "legacy" } });
        await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: D("2026-09-05"), totalValue: 1_000_000, currency: "CDF", status: "approved", exchangeRate: null } });
      }
      const managers: Awaited<ReturnType<typeof makeUsers>> = [];
      for (const b of branches) managers.push(...(await makeUsers(f, "branch_manager", 4, [b.id])));
      const admins = await makeUsers(f, "general_admin", 3, []);
      const started = Date.now();
      const reads: Promise<unknown>[] = [
        ...managers.map((m) => getBranchManagerDashboardData(m.id, "branch_manager")),                       // 12
        ...admins.map(() => getDashboardOverview()),                                                           // 3
        ...admins.map(() => getBranchesWithGoodsBalances(f.branchIds, undefined, true)),                       // 3
        ...branches.map((b) => getBranchStatement({ branchId: b.id, from: D("2026-09-01"), to: D("2026-10-01"), currency: "CDF" })), // 3
        ...managers.map(() => getAvailableCash()),                                                             // 12
        ...managers.map((m, i) => getBranchGoodsBalanceOnly(branches[i % 3].id)),                              // 12
      ];
      const results = await settled(reads);
      const ms = Date.now() - started;
      const failed = results.filter((r) => r.status === "rejected");
      assert.equal(results.filter(isPoolTimeout).length, 0, "no connection-pool exhaustion");
      assert.deepEqual(failed.map((r) => (r as PromiseRejectedResult).reason?.message), [], "no read failed");
      assert.equal(results.length, 45);
      // Every manager's dashboard is their OWN branch — no cross-branch leakage under load.
      results.slice(0, 12).forEach((r, i) => { const d = (r as PromiseFulfilledResult<Awaited<ReturnType<typeof getBranchManagerDashboardData>>>).value; assert.equal(d?.branch.id, branches[Math.floor(i / 4)].id); });
      t.diagnostic(`45 concurrent canonical reads completed in ${ms} ms`);
    } finally { await cleanup(f); }
  });

  test("B. duplicate Daily Report race: 15 users submit the same branch + business date at once → exactly ONE row; the other 14 hit the unique constraint (P2002), which createDailyReport turns into a clean message", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await prisma.branch.create({ data: { name: `[test] c15 dup ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id);
      const results = await settled(Array.from({ length: 15 }, () => prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-24"), cashCdf: 0, cashUsd: 0, status: "pending" } })));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "one report");
      assert.equal(results.filter(isP2002).length, 14, "fourteen unique-constraint rejections, nothing else");
      assert.equal(await prisma.dailyReport.count({ where: { branchId: b.id, date: D("2026-09-24") } }), 1);
    } finally { await cleanup(f); }
  });

  test("C. double-submit race under the advisory-lock dedup pattern (createBranchPayment / createBranchGoodsDispatch / …): 15 identical submissions at once → ONE payment, 14 clean duplicate rejections", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await prisma.branch.create({ data: { name: `[test] c15 dedup ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id);
      const submit = () => withAdvisoryLock(LOCK.CREATE_DEDUP, b.id, async (tx) => {
        // The exact check-then-act the create actions perform, now serialized per branch by the lock.
        const dup = await tx.branchPayment.findFirst({ where: { branchId: b.id, date: D("2026-09-24"), amountCdf: 750_000, amountUsd: 0, createdAt: { gte: recentSubmitWindow() } } });
        if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
        return tx.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-24"), amountCdf: 750_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "pending" } });
      });
      const results = await settled(Array.from({ length: 15 }, submit));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(results.filter((r) => r.status === "rejected" && r.reason instanceof RejectedError && r.reason.message === DUPLICATE_SUBMIT_ERROR).length, 14);
      assert.equal(await prisma.branchPayment.count({ where: { branchId: b.id } }), 1);
    } finally { await cleanup(f); }
  });

  test("D. lost-update protection: 15 users save the same record from the same version → exactly one claim succeeds (the others get the 'updated by another user' rejection path)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await prisma.branch.create({ data: { name: `[test] c15 version ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id);
      const r = await prisma.dailyReport.create({ data: { branchId: b.id, date: D("2026-09-20"), cashCdf: 0, cashUsd: 0, status: "pending" } });
      const claims = await Promise.all(Array.from({ length: 15 }, (_, i) => prisma.dailyReport.updateMany({ where: { id: r.id, version: r.version }, data: { note: `writer ${i}`, version: { increment: 1 } } })));
      assert.equal(claims.reduce((a, c) => a + c.count, 0), 1, "one writer wins, fourteen see count 0 → STALE_VERSION_ERROR");
      assert.equal((await prisma.dailyReport.findUniqueOrThrow({ where: { id: r.id } })).version, r.version + 1);
    } finally { await cleanup(f); }
  });

  test("E. approve vs approve: 15 approvers claim the same pending payment at once → one status flip, one audit-worthy winner (the compare-and-swap the approve actions use)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await prisma.branch.create({ data: { name: `[test] c15 approve ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id);
      const p = await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-21"), amountCdf: 100_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "pending" } });
      const claims = await Promise.all(Array.from({ length: 15 }, () => prisma.branchPayment.updateMany({ where: { id: p.id, status: "pending" }, data: { status: "approved", locked: true } })));
      assert.equal(claims.reduce((a, c) => a + c.count, 0), 1);
    } finally { await cleanup(f); }
  });

  test("F. refresh after another user's commit: the canonical loaders read the committed state immediately (no server-side cache in front of the database)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await prisma.branch.create({ data: { name: `[test] c15 refresh ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id);
      const bal0 = await getBranchGoodsBalanceOnly(b.id); const cash0 = await getAvailableCash();
      // User A commits an approved payment; user B refreshes at once.
      await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-22"), amountCdf: 320_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
      const [bal1, cash1, list] = await Promise.all([getBranchGoodsBalanceOnly(b.id), getAvailableCash(), getBranchesWithGoodsBalances([b.id], undefined, true)]);
      assert.equal(bal1.balanceCdf - bal0.balanceCdf, -320_000); assert.equal(cash1.cdf - cash0.cdf, 320_000); assert.equal(list[0].balanceCdf, bal1.balanceCdf);
    } finally { await cleanup(f); }
  });

  test("G. mixed storm: 15 workers × 6 rounds of interleaved reads and DISTINCT writes on the same three branches → every write lands once, balances equal the fold of what was written, no error", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const branches = await Promise.all([0, 1, 2].map((i) => prisma.branch.create({ data: { name: `[test] c15 storm ${i} ${uniq()}`, type: "branch" } })));
      f.branchIds.push(...branches.map((b) => b.id));
      const managers: Awaited<ReturnType<typeof makeUsers>> = []; for (const b of branches) managers.push(...(await makeUsers(f, "branch_manager", 5, [b.id])));
      const errors: string[] = [];
      let writes = 0;
      const worker = async (w: number) => {
        const b = branches[w % 3]; const m = managers[w];
        for (let round = 0; round < 6; round++) {
          try {
            switch ((w + round) % 4) {
              case 0: await getBranchManagerDashboardData(m.id, "branch_manager"); break;
              case 1: await getBranchStatement({ branchId: b.id, from: D("2026-09-01"), to: D("2026-10-01"), currency: "CDF" }); break;
              case 2: await getDashboardOverview(); break;
              case 3: await withAdvisoryLock(LOCK.CREATE_DEDUP, b.id, async (tx) => {
                const amount = 10_000 + w * 1_000 + round; // distinct per (worker, round) → never a dedup hit
                const dup = await tx.branchPayment.findFirst({ where: { branchId: b.id, date: D("2026-09-23"), amountCdf: amount, amountUsd: 0, createdAt: { gte: recentSubmitWindow() } } });
                if (dup) throw new RejectedError(DUPLICATE_SUBMIT_ERROR);
                await tx.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-23"), amountCdf: amount, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
                writes++;
              }); break;
            }
          } catch (err) { errors.push(`${w}/${round}: ${err instanceof Error ? err.message : String(err)}`); }
        }
      };
      await Promise.all(Array.from({ length: 15 }, (_, w) => worker(w)));
      assert.deepEqual(errors, [], "no worker hit an error");
      const rows = await prisma.branchPayment.findMany({ where: { branchId: { in: f.branchIds } } });
      assert.equal(rows.length, writes, "every write landed exactly once");
      assert.equal(new Set(rows.map((r) => `${r.branchId}:${r.amountCdf}`)).size, rows.length, "no duplicate rows");
      for (const b of branches) {
        const canon = await getBranchGoodsBalanceOnly(b.id);
        const fold = foldBranchGoodsBalance([], rows.filter((r) => r.branchId === b.id), null, [], [], [], []);
        near(canon.balanceCdf, fold.balanceCdf, `branch ${b.id} balance equals the fold of its committed rows`);
      }
    } finally { await cleanup(f); }
  });
});

describe("H. approve vs edit / approve vs delete — the precondition travels inside the write (2026-09-24 audit fix)", () => {
  test("source: every versioned edit claim and every financial delete carries its own state guard; two-step deletes are one rolled-back transaction", () => {
    const actions = fs.readFileSync(path.join(__dirname, "..", "app/actions.ts"), "utf8");
    const fn = (name: string) => { const i = actions.indexOf(`export async function ${name}(`); assert.ok(i >= 0, name); const j = actions.indexOf("\nexport async function ", i + 10); return actions.slice(i, j < 0 ? undefined : j); };
    for (const [name, guard] of [
      ["updateDailyReport", "locked: false"], ["updateDeclarerPayment", "locked: false"], ["updateSupplierPayment", "locked: false"], ["updateCustomerPayment", "locked: false"], ["updateCurrencyConversion", "locked: false"], ["updateBranchPayment", "locked: false"],
      ["updateSupplierPurchase", "voidedAt: null"], ["updateCustomerSale", "voidedAt: null"],
      ["updateSupplierGoodsSettlement", 'status: { in: ["draft", "rejected"] }'], ["updateCompanyExpense", 'status: { in: ["draft", "rejected"] }'], ["updateBranchGoodsDispatch", 'status: existing.status'], ["updateBranchGoodsSettlement", 'status: { in: ["draft", "rejected"] }'],
    ] as const) assert.ok(fn(name).includes(`version: input.version, ${guard} }`), `${name}: claim asserts ${guard}`);
    // The only claims still written as a bare `version` check are the non-financial Task/Goal ones.
    const bare = [...actions.matchAll(/version: input\.version \},/g)].length;
    const taskGoal = ["updateTask", "updateGoal", "updateGoalProgress", "updateGoalStatus"].reduce((n, name) => n + (fn(name).match(/version: input\.version \},/g) ?? []).length, 0);
    assert.equal(bare, taskGoal, "no versioned FINANCIAL claim is left without its state guard");
    for (const [name, guard] of [
      ["deleteBranchPayment", "deleteMany({ where: { id, locked: false } })"], ["deleteSupplierPayment", "deleteMany({ where: { id, locked: false } })"], ["deleteCustomerPayment", "deleteMany({ where: { id, locked: false } })"], ["deleteDeclarerPayment", "deleteMany({ where: { id, locked: false } })"],
      ["deleteSupplierGoodsSettlement", "deleteMany({ where: { id, status: existing.status } })"], ["deleteBranchToBranchPayment", 'deleteMany({ where: { id, status: { not: "approved" } } })'],
      ["deleteSupplierPurchase", "deleteMany({ where: { id, voidedAt: { not: null }, declarerPayments: { none: {} }, transports: { none: {} } } })"], ["deleteCustomerSale", "deleteMany({ where: { id, voidedAt: { not: null } } })"],
      ["deleteCompanyExpense", "deleteMany({ where: { id, status: existing.status } })"], ["deleteCurrencyConversion", "updateMany({\n    where: { id, locked: false, deletedAt: null },"],
      ["softDeleteReport", "updateMany({ where: { id, locked: false, deletedAt: null }"],
      ["deleteBranchGoodsDispatch", "deleteMany({ where: { id, status: existing.status } })"], ["deleteBranchGoodsSettlement", "deleteMany({ where: { id, status: existing.status } })"],
    ] as const) { const b = fn(name); assert.ok(b.includes(guard), `${name}: ${guard}`); assert.match(b, /STALE_VERSION_ERROR/, `${name}: clean rejection`); }
    for (const name of ["deleteBranchGoodsDispatch", "deleteBranchGoodsSettlement"]) assert.match(fn(name), /prisma\.\$transaction\(async \(tx\) => \{\s*await tx\.stockMovement\.deleteMany/, `${name}: movements + record in one transaction, sequential`);
  });
  test("database: an approval that lands between the precondition read and the write turns the edit AND the delete into no-ops; the approved record survives untouched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await prisma.branch.create({ data: { name: `[test] c15 guard ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id);
      const p = await prisma.branchPayment.create({ data: { branchId: b.id, date: D("2026-09-19"), amountCdf: 55_000, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "pending" } });
      // Editor reads: pending, unlocked, version 1 … approver commits in the gap …
      const read = await prisma.branchPayment.findUniqueOrThrow({ where: { id: p.id } });
      assert.equal(read.locked, false);
      await prisma.branchPayment.updateMany({ where: { id: p.id, status: "pending" }, data: { status: "approved", locked: true } });
      // … editor's claim (the exact guarded shape) and deleter's guarded delete both find nothing.
      const claim = await prisma.branchPayment.updateMany({ where: { id: p.id, version: read.version, locked: false }, data: { amountCdf: 1, version: { increment: 1 } } });
      const gone = await prisma.branchPayment.deleteMany({ where: { id: p.id, locked: false } });
      assert.equal(claim.count, 0); assert.equal(gone.count, 0);
      const after = await prisma.branchPayment.findUniqueOrThrow({ where: { id: p.id } });
      assert.deepEqual({ status: after.status, locked: after.locked, amountCdf: after.amountCdf, version: after.version }, { status: "approved", locked: true, amountCdf: 55_000, version: read.version });
      // Rolled-back two-step delete: movements are restored when the guarded record delete is a no-op.
      const wh = await prisma.branch.create({ data: { name: `[test] c15 wh ${uniq()}`, type: "warehouse" } }); f.branchIds.push(wh.id);
      const d = await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, warehouseId: wh.id, date: D("2026-09-19"), totalValue: 1, currency: "CDF", status: "draft", exchangeRate: null } });
      const prod = await prisma.product.create({ data: { name: `[test] c15 p ${uniq()}`, unit: "Unit", baseCost: 1, currency: "CDF", status: "Active" } });
      try {
        await prisma.stockMovement.create({ data: { dispatchId: d.id, branchId: wh.id, productId: prod.id, type: "dispatch", quantity: -3, fromName: "x", toName: "y", date: D("2026-09-19") } });
        await prisma.branchGoodsDispatch.update({ where: { id: d.id }, data: { status: "approved" } }); // approval lands
        await assert.rejects(prisma.$transaction(async (tx) => {
          await tx.stockMovement.deleteMany({ where: { dispatchId: d.id } });
          const g = await tx.branchGoodsDispatch.deleteMany({ where: { id: d.id, status: "draft" } });
          if (g.count === 0) throw new RejectedError("stale");
        }), RejectedError);
        assert.equal(await prisma.stockMovement.count({ where: { dispatchId: d.id } }), 1, "movement deletion rolled back");
        assert.equal(await prisma.branchGoodsDispatch.count({ where: { id: d.id } }), 1);
      } finally {
        await prisma.stockMovement.deleteMany({ where: { dispatchId: d.id } }); await prisma.branchGoodsDispatch.delete({ where: { id: d.id } }); await prisma.product.delete({ where: { id: prod.id } });
      }
    } finally { await cleanup(f); }
  });
});
