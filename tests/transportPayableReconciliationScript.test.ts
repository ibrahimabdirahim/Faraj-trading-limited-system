// 2026-11-19 — the production Transport Payable reconciliation script must be READ-ONLY by construction and must tie General Report, Dashboard and an independent recomputation.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "scripts/transportPayableReconciliation.ts"), "utf8");
const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
test("static: the shared nine-probe guard is installed BEFORE any app module loads; no write call, raw execute, migration, seed or secret printing in the script", () => {
  assert.match(code, /installReadOnlyPrisma\(/); assert.match(code, /runStartupProbes\(/); assert.match(code, /write probe\(s\) were not blocked by the guard/);
  assert.ok(code.indexOf('require("../lib/readOnlyPrisma")') < code.indexOf('require("../lib/db")'), "guard module loaded before lib/db");
  assert.ok(code.indexOf("installReadOnlyPrisma(") < code.indexOf('require("../lib/db")'), "guard installed before lib/db loads");
  const writes = [...code.matchAll(/\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/g)].map((m) => m[0]); assert.deepEqual(writes, [], "no write call in the script itself (probes live in lib/readOnlyPrisma)");
  assert.doesNotMatch(code, /\$executeRaw|\$queryRawUnsafe|migrate|seed\(|prisma db push/); assert.doesNotMatch(code, /console\.(log|error)\([^)]*process\.env\.DATABASE_URL/);
  const guard = fs.readFileSync(path.join(root, "lib/readOnlyPrisma.ts"), "utf8"); assert.match(guard, /readOnlyViolation\(operation, args\)/); assert.match(guard, /\$allOperations/);
});
test("static: every row the owner asked for, deployed commit, no-driver scenarios A/B, driver credits, payments/duplicates/audit, rate sources, exit codes", () => {
  for (const l of ["Opening Transport Balance", "Approved Transport Obligations", "Payments and Settlements", "Reversals and Adjustments", "Driver Balance Total", "No-Driver Obligations", "General Report Transport Payable", "Dashboard Transport Payable", "Difference",
    "RENDER_GIT_COMMIT", "Scenario A", "Scenario B", "DRIVER CREDITS", "Possible duplicate payments", "FINANCE-RATE FALLBACK", "NO RATE (not converted)", "EXCLUDED", "pending"]) assert.ok(src.includes(l), l);
  assert.match(src, /getTransportPayablePosition\(\)/); assert.match(src, /getGeneralReportUsd\(summary\)/); assert.match(src, /getDashboardOverview\(\)/);
  assert.match(src, /process\.exitCode = failed \? 1 : 0/); assert.match(src, /process\.exitCode = 2/);
});
test("run (local test database only): the guard is active, nothing is written, and the tie-out is reported", async (t) => {
  const envFile = fs.existsSync(path.join(root, ".env")) ? fs.readFileSync(path.join(root, ".env"), "utf8") : ""; // the same .env Prisma reads
  const url = process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(envFile)?.[1] ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return t.skip("not a local test database");
  if (await noTestDatabase()) return t.skip("database not reachable");
  const r = spawnSync("npx", ["tsx", "scripts/transportPayableReconciliation.ts"], { cwd: root, encoding: "utf8", timeout: 120_000 });
  const out = r.stdout + r.stderr; if (/Can't reach database|ECONNREFUSED/.test(out)) return t.skip("database not reachable");
  assert.match(out, /Write guard: VERIFIED/); assert.match(out, /Driver Balance Total/); assert.match(out, /Scenario B/); assert.match(out, /blocked write attempts during the run \(start-up probes are counted separately and excluded\): 0 \(expected 0\)/);
  assert.ok(r.status === 0 || r.status === 1, `exit ${r.status} must be 0 (reconciled) or 1 (difference found), never 2 (could not run)`);
  assert.ok(!out.includes(url), "the connection string is never printed");
});

import { readOnlyViolation } from "../lib/readOnlyGuard";
import { noTestDatabase } from "./testDb";
test("guard rule (pure): reads pass; every write, raw execute, write-flavoured raw query and command is refused", () => {
  for (const op of ["findMany", "findFirst", "findUnique", "count", "aggregate", "groupBy"]) assert.equal(readOnlyViolation(op, {}), null, op);
  for (const op of ["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "delete", "deleteMany", "upsert"]) assert.ok(readOnlyViolation(op, {}), op);
  assert.equal(readOnlyViolation("$queryRaw", { strings: ["SELECT 1"], values: [] }), null); assert.equal(readOnlyViolation("$queryRawUnsafe", ["WITH x AS (SELECT 1) SELECT * FROM x"]), null);
  for (const sql of ["INSERT INTO \"User\" VALUES (1)", "UPDATE \"User\" SET name='x'", "DELETE FROM \"User\"", "SELECT 1; DROP TABLE \"User\"", "WITH d AS (DELETE FROM \"User\" RETURNING *) SELECT * FROM d", "SELECT nextval('s')", "TRUNCATE \"User\""]) assert.ok(readOnlyViolation("$queryRawUnsafe", [sql]), sql);
  assert.ok(readOnlyViolation("$executeRaw", { strings: ["DELETE FROM x"] })); assert.ok(readOnlyViolation("$executeRawUnsafe", ["DELETE FROM x"])); assert.ok(readOnlyViolation("$runCommandRaw", {}));
});
test("guard behaviour (local test database): through a real guarded client EVERY write path throws and the data is unchanged — model writes, nested writes, interactive transactions, raw writes", async (t) => {
  const envFile = fs.existsSync(path.join(root, ".env")) ? fs.readFileSync(path.join(root, ".env"), "utf8") : "";
  const url = process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(envFile)?.[1] ?? ""; if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return t.skip("not a local test database");
  if (await noTestDatabase()) return t.skip("database not reachable");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaClient } = require("@prisma/client") as typeof import("@prisma/client");
  const c = new PrismaClient({ datasources: { db: { url } } }).$extends({ query: { $allOperations({ model, operation, args, query }) { const why = readOnlyViolation(operation, args); if (why) throw new Error(`READ-ONLY GUARD: blocked ${model ?? "raw"}.${operation} (${why})`); return query(args); } } });
  try {
    const before = [await c.user.count(), await c.transport.count(), await c.transportPayment.count(), await c.driverPayment.count(), await c.auditLog.count()];
    const attempts: [string, () => Promise<unknown>][] = [
      ["user.create", () => c.user.create({ data: { name: "x", email: "guard-probe@test.invalid", passwordHash: "x", roleId: "none" } })],
      ["transport.updateMany", () => c.transport.updateMany({ data: { amount: 1 } })],
      ["transportPayment.deleteMany", () => c.transportPayment.deleteMany({})],
      ["driverPayment.upsert", () => c.driverPayment.upsert({ where: { id: "none" }, create: {} as never, update: {} })],
      ["nested write in a transaction", () => c.$transaction(async (tx) => { await tx.transport.deleteMany({}); })],
      ["$executeRaw", () => c.$executeRaw`DELETE FROM "Transport"`],
      ["$executeRawUnsafe", () => c.$executeRawUnsafe('DELETE FROM "Transport"')],
      ["$queryRaw write", () => c.$queryRawUnsafe('DELETE FROM "Transport" RETURNING 1')],
      ["$queryRaw CTE write", () => c.$queryRawUnsafe('WITH d AS (DELETE FROM "Transport" RETURNING id) SELECT * FROM d')],
    ];
    for (const [name, fn] of attempts) await assert.rejects(fn, /READ-ONLY GUARD/, name);
    assert.equal(((await c.$queryRaw`SELECT 1 AS one`) as unknown[]).length, 1, "a plain SELECT still works");
    assert.deepEqual([await c.user.count(), await c.transport.count(), await c.transportPayment.count(), await c.driverPayment.count(), await c.auditLog.count()], before, "no row changed");
  } finally { await c.$disconnect(); }
});
