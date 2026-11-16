// 2026-11-17 S6 — payment / bank / transaction charges are booked under "Operating Expenses".
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/db";
import { PAYMENT_CHARGES_CATEGORY, LEGACY_PAYMENT_CHARGES_CATEGORY } from "../lib/paymentCharges";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const tag = `[test] chargecat ${Date.now()}`;
let ok = false; let oldId = "", newId = "", expenseId = "", otherId = "", newCreated = false;
const run = (args: string[], env: Record<string, string> = {}) => { try { return { code: 0, out: execFileSync("npx", ["tsx", "scripts/reclassifyPaymentCharges.ts", ...args], { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; } catch (e) { const x = e as { status: number; stdout: string; stderr: string }; return { code: x.status, out: `${x.stdout}${x.stderr}` }; } };

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  ok = true;
  const old = await prisma.expenseCategory.upsert({ where: { name: LEGACY_PAYMENT_CHARGES_CATEGORY }, update: {}, create: { name: LEGACY_PAYMENT_CHARGES_CATEGORY } }); oldId = old.id;
  const ex = await prisma.expenseCategory.findUnique({ where: { name: PAYMENT_CHARGES_CATEGORY } }); newCreated = !ex;
  newId = (ex ?? await prisma.expenseCategory.create({ data: { name: PAYMENT_CHARGES_CATEGORY } })).id;
  const base = { categoryId: oldId, amount: 1_234.5, currency: "USD", status: "approved", date: new Date("2026-03-01"), description: tag, paymentMethod: "Cash" };
  expenseId = (await prisma.companyExpense.create({ data: { ...base, sourceType: "supplierPayment", sourceId: tag } as never })).id;
  otherId = (await prisma.companyExpense.create({ data: { ...base, description: `${tag} manual` } as never })).id; // manual, no source: never moved
});
after(async () => {
  if (ok) {
    await prisma.auditLog.deleteMany({ where: { detail: { contains: expenseId } } });
    await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } });
    if (newCreated) await prisma.expenseCategory.deleteMany({ where: { id: newId, expenses: { none: {} } } });
  }
  await prisma.$disconnect();
});

describe("S6 — charges are Operating Expenses", () => {
  test("new charges use 'Operating Expenses'; the old name is only a legacy constant; nothing else renamed", () => {
    assert.equal(PAYMENT_CHARGES_CATEGORY, "Operating Expenses"); assert.equal(LEGACY_PAYMENT_CHARGES_CATEGORY, "Bank & Transaction Charges");
    const src = read("lib/paymentCharges.ts").replace(/\/\/.*$/gm, "");
    assert.equal((src.match(/Bank & Transaction Charges/g) ?? []).length, 1, "only the legacy constant mentions the old name");
    assert.match(src, /chargesCategoryId[\s\S]*findUnique\(\{ where: \{ name: PAYMENT_CHARGES_CATEGORY \}/, "an existing 'Operating Expenses' category is reused, not duplicated");
    for (const f of ["app/actions.ts", "lib/expenses.ts"]) { try { assert.doesNotMatch(read(f).replace(/\/\/.*$/gm, ""), /"Bank & Transaction Charges"/); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; } }
  });
  test("charge amount, currency, date, status and approval fields are written exactly as before (only the category differs)", () => {
    const src = read("lib/paymentCharges.ts");
    assert.match(src, /currency: p\.currency, amount: p\.charges/); assert.match(src, /status: "approved"/); assert.match(src, /description: `Transaction charges — \$\{p\.label\}`/); assert.match(src, /sourceType: p\.sourceType, sourceId: p\.sourceId/);
  });
  test("reclassification script: dry run by default changes nothing; --apply needs --confirm-backup; a non-local database is refused", async (t) => {
    if (!ok) return t.skip("not a local test database");
    const dry = run([]); assert.equal(dry.code, 0, dry.out); assert.match(dry.out, /DRY RUN — nothing was changed/);
    const row = await prisma.companyExpense.findUniqueOrThrow({ where: { id: expenseId } }); assert.equal(row.categoryId, oldId);
    const noBackup = run(["--apply"]); assert.notEqual(noBackup.code, 0); assert.match(noBackup.out, /REFUSED: --apply\/--rollback need --confirm-backup/);
    const remote = run(["--apply", "--confirm-backup"], { DATABASE_URL: "postgresql://u:p@db.example.com:5432/x" }); assert.notEqual(remote.code, 0); assert.match(remote.out, /REFUSED: not a local database/);
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: expenseId } })).categoryId, oldId, "still untouched");
  });
  test("apply moves ONLY the system-generated row, keeps every other field, logs the change; rollback restores it; the manual row never moves", async (t) => {
    if (!ok) return t.skip("not a local test database");
    const before = await prisma.companyExpense.findUniqueOrThrow({ where: { id: expenseId } });
    const applied = run(["--apply", "--confirm-backup"]); assert.equal(applied.code, 0, applied.out); assert.match(applied.out, /APPLIED/);
    const after_ = await prisma.companyExpense.findUniqueOrThrow({ where: { id: expenseId } });
    assert.equal(after_.categoryId, newId);
    const { categoryId: _c, version: _v, ...restBefore } = before; const { categoryId: _c2, version: _v2, ...restAfter } = after_;
    void _c; void _v; void _c2; void _v2;
    assert.deepEqual(restAfter, restBefore, "amount, currency, date, description, status, approval fields, source link: identical");
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: otherId } })).categoryId, oldId, "manual expense in the old category is left alone");
    assert.ok(await prisma.auditLog.findFirst({ where: { entity: "CompanyExpense", detail: { contains: `row ${expenseId}: Bank & Transaction Charges -> Operating Expenses` } } }), "audit entry");
    assert.equal(await prisma.companyExpense.count({ where: { sourceType: "supplierPayment", sourceId: tag } }), 1, "no duplicate");
    const again = run(["--apply", "--confirm-backup"]); assert.equal(again.code, 0); assert.equal((await prisma.auditLog.count({ where: { detail: { contains: `row ${expenseId}: Bank` } } })), 1, "idempotent: a second apply moves nothing");
    const rb = run(["--rollback", "--confirm-backup"]); assert.equal(rb.code, 0, rb.out);
    assert.equal((await prisma.companyExpense.findUniqueOrThrow({ where: { id: expenseId } })).categoryId, oldId, "rollback restores the old category");
  });
});

describe("S6 — production dry-run script is read-only and self-contained", () => {
  const src = read("scripts/paymentChargesDryRun.ts");
  test("only read operations are allowed by its guard, and no write call appears in it", () => {
    assert.match(src, /READ_OPS = new Set\(\["findMany", "findFirst", "findUnique", "groupBy", "count", "aggregate"\]\)/);
    assert.doesNotMatch(src.replace(/\/\/.*$/gm, "").replace(/"BLOCKED[^"]*"/g, ""), /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$queryRawUnsafe)\(/);
    assert.match(src, /^import \{ prisma as rawPrisma \} from "\.\.\/lib\/db";$/m); assert.equal((src.match(/^import /gm) ?? []).length, 2, "needs only lib/db and lib/format, which already exist in production");
    assert.doesNotMatch(src, /DATABASE_URL|process\.env/, "never reads or prints credentials");
  });
  test("it runs on the local database, reports every requested item and writes nothing", async (t) => {
    if (!ok) return t.skip("not a local test database");
    const before = await prisma.companyExpense.count();
    const r = (() => { try { return execFileSync("npx", ["tsx", "scripts/paymentChargesDryRun.ts"], { cwd: root, encoding: "utf8" }); } catch (e) { return String((e as { stdout?: string }).stdout ?? e); } })();
    for (const m of ["Existing categories", "Proposed destination", "would be reclassified", "EXCLUDED — manually entered", "by currency / status", "Duplicate source links", "Ambiguous look-alikes", "Invariant to compare", "Write operations blocked by the guard: 0"]) assert.ok(r.includes(m), m);
    assert.equal(await prisma.companyExpense.count(), before);
  });
});
