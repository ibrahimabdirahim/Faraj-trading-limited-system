// 2026-11-19 — consolidated safety contract for every read-only diagnostic script. Static (no database needed) so it can never touch data.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const root = path.join(__dirname, "..");
const SCRIPTS = ["transportPayableReconciliation", "transportInvestigation", "transportFindings", "generalReportAudit"];
const codeOf = (n: string) => fs.readFileSync(path.join(root, `scripts/${n}.ts`), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
for (const n of SCRIPTS) {
  test(`${n}: guard installed before any app module; nine probes must all be refused or it aborts with exit 2`, () => {
    const c = codeOf(n);
    const g = c.indexOf('require("../lib/readOnlyPrisma")'), i = c.indexOf("installReadOnlyPrisma("), d = c.indexOf('require("../lib/db")');
    assert.ok(g >= 0 && i >= 0 && d >= 0 && g < d && i < d, "guard before lib/db");
    assert.match(c, /runStartupProbes\(/); assert.match(c, /probes\.length !== 9/); assert.match(c, /!p\.blockedByGuard/); assert.match(c, /process\.exitCode = 2/);
    assert.ok(c.indexOf("runStartupProbes(") < c.indexOf("prisma.$queryRaw") || !c.includes("prisma.$queryRaw"), "probes precede any data query");
  });
  test(`${n}: no write call, raw execute, migration, seed or repair; no secret or host printed`, () => {
    const c = codeOf(n);
    assert.deepEqual([...c.matchAll(/\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/g)].map((m) => m[0]), []);
    assert.doesNotMatch(c, /\$executeRaw|\$queryRawUnsafe|\$transaction|migrate|seed\(|db push|backfill\(|repair\(/);
    assert.doesNotMatch(c, /console\.(log|error)\([^)]*(DATABASE_URL|PASSWORD|SECRET|TOKEN|process\.env\.(?!RENDER_GIT_COMMIT))/);
    assert.doesNotMatch(c, /console\.(log|error)\([^)]*\b(m\[1\]|host)\b/, "database host is not printed (name only)");
    assert.doesNotMatch(c, /fs\.(write|append|unlink|rm)/, "no file writes");
  });
}
test("shared guard: only reads pass, the probe list has exactly nine entries, the runtime counter is reset after probes", () => {
  const g = fs.readFileSync(path.join(root, "lib/readOnlyPrisma.ts"), "utf8");
  assert.equal((g.match(/\{ name: "/g) ?? []).length, 9); assert.match(g, /blocked\.length = 0/); assert.match(g, /\$allOperations/);
  assert.doesNotMatch(g, /console\./); assert.doesNotMatch(g, /from "\.\/(db|reports|financialPosition)"/, "imports no app module");
});

describe("the audit script is read-only by construction", () => {
  test("guard installed before any application module, nine probes abort the run, no write call / secret printing", () => {
    const src = fs.readFileSync(path.join(root, "scripts/generalReportAudit.ts"), "utf8"); const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    assert.ok(code.indexOf('require("../lib/readOnlyPrisma")') < code.indexOf('require("../lib/db")')); assert.ok(code.indexOf("runStartupProbes(prisma, installed.blocked)") < code.indexOf('require("../lib/reports")'));
    assert.match(code, /a write probe was not blocked by the guard — nothing was read/); assert.deepEqual([...code.matchAll(/\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/g)].map((m) => m[0]), []);
    assert.doesNotMatch(code, /\$executeRaw|\$queryRaw|console\.(log|error)\([^)]*process\.env\.DATABASE_URL/);
  });
});
