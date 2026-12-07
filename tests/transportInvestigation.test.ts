// 2026-11-19 — the SECOND production diagnostic (scripts/transportInvestigation.ts): read-only by construction, verified guard, and it finds what it is meant to find.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { prisma } from "../lib/db";
import { installReadOnlyPrisma, verifyGuardBlocksWrites } from "../lib/readOnlyPrisma";
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "scripts/transportInvestigation.ts"), "utf8");
const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");

test("static: the guard is installed before lib/db and every other app module; startup probes abort the run; no write call, migration, seed, repair or secret printing exists", () => {
  assert.ok(code.indexOf('require("../lib/readOnlyPrisma")') < code.indexOf('require("../lib/db")'));
  for (const mod of ["transport", "rateResolution", "format"]) assert.ok(code.indexOf('require("../lib/readOnlyPrisma")') < code.indexOf(`require("../lib/${mod}")`), mod);
  assert.match(code, /runStartupProbes\(prisma, installed\.blocked\)/); assert.match(code, /write probe\(s\) were not blocked by the guard/); assert.match(code, /process\.exitCode = 2/);
  assert.deepEqual([...code.matchAll(/\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/g)].map((m) => m[0]), [], "this script performs no write call at all (the probes live in lib/readOnlyPrisma.ts)");
  assert.doesNotMatch(code, /\$executeRaw|\$queryRaw|migrate|seed\(|db push/); assert.doesNotMatch(code, /console\.(log|error)\([^)]*process\.env\.DATABASE_URL/);
});
test("static: every section the request asked for is in the report, with confirmed vs possible kept apart", () => {
  for (const l of ["A. USD-DENOMINATED", "B. PAYMENT COMPARISON", "C. UNLINKED OBLIGATIONS", "D. PURCHASE-SOURCED", "E. AUDIT EVIDENCE", "F. UNRESOLVED QUESTIONS", "G. SUMMARY", "CONFIRMED (read directly from the data)", "POSSIBLE EXPLANATIONS", "linked to the SAME obligation", "complete payment history", "saved rate", "Finance fallback", "FALLBACK", "INDEPENDENT RECONCILIATION", "purchase is VOIDED", "look-alike obligations", "ON DELETE SET NULL", "RENDER_GIT_COMMIT"]) assert.ok(src.includes(l), l);
  assert.doesNotMatch(src, /Scenario B/, "no accounting decision is made or implemented here");
});
test("the shared guard installer: every probe kind is refused through a real client, a plain read still works, and the app's own calculation files are not part of this change", async (t) => {
  const url = process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(root, ".env")) ? fs.readFileSync(path.join(root, ".env"), "utf8") : "")?.[1] ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return t.skip("not a local test database");
  if (await noTestDatabase()) return t.skip("database not reachable");
  const { client } = installReadOnlyPrisma(url);
  try {
    assert.deepEqual(await verifyGuardBlocksWrites(client), [], "all probes blocked");
    assert.equal(((await client.$queryRaw`SELECT 1 AS one`) as unknown[]).length, 1);
    assert.ok(typeof (await client.transport.count()) === "number");
  } finally { await client.$disconnect(); delete (globalThis as { prisma?: unknown }).prisma; }
});

// ---- run the real script against tagged fixtures on the local test database
const tag = `[test] inv ${Date.now()}`;
let ready = false; const ids: Record<string, string> = {}; const seqs: Record<string, number> = {};
const urlOf = () => process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(root, ".env")) ? fs.readFileSync(path.join(root, ".env"), "utf8") : "")?.[1] ?? "";
before(async () => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return;
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const decl = await prisma.declarer.create({ data: { name: `${tag} decl` } }); ids.decl = decl.id;
  const drv = await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `INV-${Date.now()}` } }); ids.drv = drv.id;
  const prod = await prisma.product.create({ data: { name: `${tag} prod`, currency: "CDF", baseCost: 1, unit: "u", status: "Active" } }); ids.prod = prod.id;
  const sup = await prisma.supplier.create({ data: { name: `${tag} sup` } }); ids.sup = sup.id;
  // an approved dispatch whose lines carry 913,000 of transport COST IN CDF, while the obligation row says USD (the pattern the investigation looks for)
  const dd = await prisma.declarerDispatch.create({ data: { declarerId: decl.id, driverId: drv.id, driverName: drv.name, driverNo: drv.driverNo, date: new Date("2026-11-01"), status: "approved", locked: true, exchangeRate: 2300, lines: { create: [{ productId: prod.id, quantity: 1, unitCost: 1, currency: "CDF", transportCost: 913_000 }] } } as never }); ids.dd = dd.id;
  const usd = await prisma.transport.create({ data: { dispatchId: dd.id, transporterName: "x", amount: 913_000, currency: "USD", date: new Date("2026-11-01"), lineAllocated: false } }); ids.usd = usd.id; seqs.usd = usd.seq;
  await prisma.transportPayment.create({ data: { transportId: usd.id, amount: 913_000, currency: "USD", date: new Date("2026-11-02"), status: "approved", approvedAt: new Date() } });
  const cdf = await prisma.transport.create({ data: { dispatchId: dd.id, transporterName: "x", amount: 2_480_000, currency: "CDF", date: new Date("2026-11-03"), lineAllocated: false } }); ids.cdf = cdf.id;
  const p1 = await prisma.transportPayment.create({ data: { transportId: cdf.id, amount: 1_240_000, currency: "CDF", date: new Date("2026-11-16"), status: "approved", approvedAt: new Date() } }); const p2 = await prisma.transportPayment.create({ data: { transportId: cdf.id, amount: 1_240_000, currency: "CDF", date: new Date("2026-11-16"), status: "approved", approvedAt: new Date() } });
  seqs.p1 = p1.seq; seqs.p2 = p2.seq;
  const orphan = await prisma.transport.create({ data: { transporterName: "orphan carrier", amount: 4_000_000, currency: "CDF", date: new Date("2026-10-01"), notes: tag } }); ids.orphan = orphan.id; seqs.orphan = orphan.seq;
  const pur = await prisma.supplierPurchase.create({ data: { supplierId: sup.id, date: new Date("2026-10-02"), currency: "CDF", totalAmount: 100_000, exchangeRate: 2300, notes: tag, voidedAt: new Date("2026-10-05"), voidReason: "test void", lines: { create: [{ productId: prod.id, productName: prod.name, quantity: 1, unitCost: 100_000, transportCost: 50_000, lineTotal: 100_000 }] } } as never }); ids.pur = pur.id;
  const vt = await prisma.transport.create({ data: { purchaseId: pur.id, transporterName: "", amount: 50_000, currency: "CDF", date: new Date("2026-10-02"), lineAllocated: true } }); ids.vt = vt.id;
  ready = true;
});
after(async () => {
  if (ids.cdf || ids.usd) await prisma.transportPayment.deleteMany({ where: { transportId: { in: [ids.usd, ids.cdf, ids.orphan, ids.vt].filter(Boolean) } } }).catch(() => {});
  await prisma.transport.deleteMany({ where: { id: { in: [ids.usd, ids.cdf, ids.orphan, ids.vt].filter(Boolean) } } }).catch(() => {});
  if (ids.dd) await prisma.declarerDispatch.deleteMany({ where: { id: ids.dd } }).catch(() => {});
  if (ids.pur) { await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: ids.pur } }).catch(() => {}); await prisma.supplierPurchase.deleteMany({ where: { id: ids.pur } }).catch(() => {}); }
  for (const [m, id] of [["product", ids.prod], ["driver", ids.drv], ["declarer", ids.decl], ["supplier", ids.sup]] as const) if (id) await (prisma[m] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany({ where: { id } }).catch(() => {});
  await prisma.$disconnect();
});
test("run on tagged fixtures: USD-recorded-CDF indicator, same-obligation duplicate comparison (settles exactly), unlinked obligation, voided-purchase obligation — exit 0, nothing written", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const countsBefore = [await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.auditLog.count(), await prisma.declarerDispatch.count()];
  const r = spawnSync("npx", ["tsx", "scripts/transportInvestigation.ts", `--pairs=${seqs.p1}+${seqs.p2}`, `--unlinked=${seqs.orphan}`], { cwd: root, encoding: "utf8", timeout: 180_000 });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out.slice(-600));
  assert.match(out, /Write guard: VERIFIED/); assert.match(out, /blocked write attempts during the report \(start-up probes are counted separately and excluded\): 0/);
  assert.match(out, new RegExp(`TR-${1000 + seqs.usd}[\\s\\S]*AMOUNT \\$913,000\\.00`)); assert.match(out, /CORRECTION \(2026-11-19\)[^\n]*NOT evidence that the transport was entered in CDF/); assert.doesNotMatch(out, /POSSIBLE INDICATOR \(CDF recorded as USD\)|may have been saved as USD/, "the unsound indicator is gone");
  assert.match(out, /linked to the SAME obligation: YES; same amount YES; same date YES/); assert.match(out, /settle the obligation EXACTLY with both counted/); assert.match(out, /removing either would leave/);
  assert.match(out, new RegExp(`TR-${1000 + seqs.orphan}[^\\n]*4,000,000 FC[\\s\\S]*remaining balance 4,000,000 FC`)); assert.match(out, /saved exchange rate: NONE/);
  assert.match(out, /purchase is VOIDED but its transport obligation is still outstanding 50,000 FC/);
  assert.match(out, /INDEPENDENT RECONCILIATION[^\n]*difference 0 ✔/);
  assert.ok(!out.includes(urlOf()) || urlOf() === "", "the connection string is never printed");
  assert.deepEqual([await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.auditLog.count(), await prisma.declarerDispatch.count()], countsBefore, "no row was created, changed or deleted by the run");
});

// ======================================================================================================================================
// Safety verification (2026-11-19): probe-by-probe results, the runtime counter, abort-before-any-data-query, one guarded client only, row counts unchanged.
import { runStartupProbes } from "../lib/readOnlyPrisma";
import { noTestDatabase } from "./testDb";
const watched = async () => [await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.driverPayment.count(), await prisma.auditLog.count(), await prisma.user.count(), await prisma.declarerDispatch.count()];
test("the nine start-up probes, one by one: each is refused BY THE GUARD (and recorded exactly once), none changes a row; the runtime counter then starts at 0 and counts only later attempts", async (t) => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return t.skip("not a local test database");
  if (await noTestDatabase()) return t.skip("database not reachable");
  const { client, blocked } = installReadOnlyPrisma(url);
  try {
    const before = [await client.transport.count(), await client.transportPayment.count(), await client.driverPayment.count(), await client.auditLog.count(), await client.user.count(), await client.declarerDispatch.count()];
    const results = await runStartupProbes(client, blocked);
    assert.equal(results.length, 9, "exactly nine probes");
    assert.deepEqual(results.map((r) => r.name), ["model create", "model update", "model delete", "model upsert", "write inside an interactive transaction", "raw execute (tagged template)", "raw execute (unsafe string)", "raw DELETE through a query", "raw CTE write through a query"]);
    assert.deepEqual(results.map((r) => r.operation), ["auditLog.create", "transport.updateMany", "transportPayment.deleteMany", "driverPayment.upsert", "transport.deleteMany (in $transaction)", "$executeRaw", "$executeRawUnsafe", "$queryRawUnsafe", "$queryRawUnsafe"]);
    for (const r of results) { assert.equal(r.blockedByGuard, true, `${r.n} ${r.name}: ${r.actual}`); assert.match(r.actual, /refused by the guard/); }
    assert.equal(blocked.length, 0, "the probes are NOT in the runtime counter: it is emptied after the check");
    await assert.rejects(() => client.transport.deleteMany({ where: { id: "later-attempt" } }), /READ-ONLY GUARD/); assert.deepEqual(blocked, ["Transport.deleteMany"], "a later attempt is counted (1), once");
    assert.deepEqual([await client.transport.count(), await client.transportPayment.count(), await client.driverPayment.count(), await client.auditLog.count(), await client.user.count(), await client.declarerDispatch.count()], before, "no record changed by any probe");
  } finally { await client.$disconnect(); delete (globalThis as { prisma?: unknown }).prisma; }
});
const spyRun = (mode: "healthy" | "broken") => {
  const log = path.join(root, `.tmp-guardspy-${process.pid}-${mode}.log`); fs.writeFileSync(log, "");
  const r = spawnSync(process.execPath, ["--require", path.join(root, "tests/fixtures/guardSpy.cjs"), "--import", "tsx", "scripts/transportInvestigation.ts"], { cwd: root, encoding: "utf8", timeout: 180_000, env: { ...process.env, GUARD_SPY_LOG: log, ...(mode === "broken" ? { GUARD_SPY_BREAK: "1" } : {}) } });
  const lines = fs.readFileSync(log, "utf8").split("\n").filter(Boolean); fs.rmSync(log, { force: true });
  return { status: r.status, out: r.stdout + r.stderr, lines };
};
const isDataSelect = (l: string) => /^QUERY SELECT .* FROM "public"\."(Transport|TransportPayment|DriverPayment|AuditLog|User|DeclarerDispatch|SupplierPurchase|Driver|ExchangeRate|Setting)/.test(l);
test("healthy run, observed: ONE Prisma client exists (the guarded one), the safety check finishes BEFORE the first data query, the runtime counter is 0, and no row changed", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const before = await watched(); const r = spyRun("healthy");
  assert.equal(r.status, 0, r.out.slice(-500));
  assert.equal(r.lines.filter((l) => l === "CLIENT_CONSTRUCTED").length, 1, "exactly one PrismaClient was constructed in the whole process — no alternate client, no direct connection");
  const verified = r.lines.findIndex((l) => l.startsWith("STDOUT Write guard: VERIFIED")); assert.ok(verified >= 0, "the safety check passed");
  assert.equal(r.lines.slice(0, verified).filter(isDataSelect).length, 0, "no application data query ran before every probe was blocked");
  assert.ok(r.lines.slice(verified).some(isDataSelect), "data queries do run afterwards (the report)");
  assert.ok(r.lines.findIndex((l) => l.startsWith("STDOUT Shared client:")) < verified, "the shared-client identity check ran first");
  assert.match(r.out, /blocked write attempts during the report \(start-up probes are counted separately and excluded\): 0 \(expected 0\)/);
  assert.equal(r.lines.filter((l) => /^QUERY (INSERT|UPDATE|DELETE)/.test(l)).length, 0, "no INSERT / UPDATE / DELETE statement reached the database in the whole run");
  assert.deepEqual(await watched(), before, "row counts unchanged");
});
test("failed probe, observed: one probe is deliberately NOT blocked → exit code 2, an ABORT message, NO report section, NO application data query, and the run cannot continue with an unguarded client", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const before = await watched(); const r = spyRun("broken");
  assert.equal(r.status, 2, r.out.slice(-500));
  assert.match(r.out, /probe 2\/9 +model update[^\n]*NOT BLOCKED/); assert.match(r.out, /ABORT: 1 write probe\(s\) were not blocked by the guard — nothing was read, no report was produced/);
  for (const h of ["Write guard: VERIFIED", "Loaded:", "A. USD-DENOMINATED", "B. PAYMENT COMPARISON", "G. SUMMARY"]) assert.ok(!r.out.includes(h), `${h} must not appear after a failed safety check`);
  assert.equal(r.lines.filter(isDataSelect).length, 0, "no application data query ran");
  assert.equal(r.lines.filter((l) => l === "CLIENT_CONSTRUCTED").length, 1);
  assert.deepEqual(await watched(), before, "the single harmless probe (an UPDATE matching no row) changed nothing");
});
test("static: the app modules that read data are loaded only after the probes pass; lib/db and readOnlyPrisma are the only places that construct a Prisma client in anything this script imports", () => {
  const iProbe = code.indexOf("runStartupProbes(prisma, installed.blocked)"), iAbort = code.indexOf("process.exitCode = 2; return; }\n  console.log(\"Write guard: VERIFIED"), iLoad = code.indexOf('transport = require("../lib/transport")');
  assert.ok(iProbe > 0 && iAbort > iProbe && iLoad > iAbort, "probes → abort check → only then the application modules");
  assert.match(code, /prisma as unknown\) !== installed\.client/);
  const lib = fs.readdirSync(path.join(root, "lib")).filter((f) => f.endsWith(".ts")).filter((f) => /new PrismaClient/.test(fs.readFileSync(path.join(root, "lib", f), "utf8")));
  assert.deepEqual(lib.sort(), ["db.ts", "readOnlyPrisma.ts"], "no other module in lib/ constructs a client");
  const direct = fs.readdirSync(path.join(root, "lib")).filter((f) => f.endsWith(".ts") && /from "pg"|require\("pg"\)|@prisma\/adapter/.test(fs.readFileSync(path.join(root, "lib", f), "utf8")));
  assert.deepEqual(direct, [], "no direct database driver connection in lib/");
});
