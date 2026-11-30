// 2026-11-19 — stage-3 production diagnostic (scripts/transportFindings.ts): read-only by construction, aborts before any data query when a probe is not blocked, and reports each finding from tagged fixtures.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { prisma } from "../lib/db";
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "scripts/transportFindings.ts"), "utf8");
const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
const urlOf = () => process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(root, ".env")) ? fs.readFileSync(path.join(root, ".env"), "utf8") : "")?.[1] ?? "";

test("static: guard first, nine probes abort the run, application modules load only afterwards, no write call / migration / seed / secret printing", () => {
  assert.ok(code.indexOf('require("../lib/readOnlyPrisma")') < code.indexOf('require("../lib/db")'));
  const iProbe = code.indexOf("runStartupProbes(prisma, installed.blocked)"), iLoad = code.indexOf('transport = require("../lib/transport")'), iMetrics = code.indexOf('require("../lib/metrics")');
  assert.ok(iProbe > 0 && iLoad > iProbe && iMetrics > iProbe, "probes first, then the application modules");
  assert.match(code, /write probe\(s\) were not blocked by the guard — nothing was read, no report was produced/); assert.match(code, /process\.exitCode = 2/);
  assert.deepEqual([...code.matchAll(/\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/g)].map((m) => m[0]), [], "no write call at all");
  assert.doesNotMatch(code, /\$executeRaw|\$queryRaw|migrate|seed\(|db push/); assert.doesNotMatch(code, /console\.(log|error)\([^)]*process\.env\.DATABASE_URL/);
});
test("static: the report states the code facts it relies on and refuses to over-claim (transport line currency, duplicate guard window, void does not cancel transport)", () => {
  for (const l of ["A. TR-1141", "B. TP-1204", "C. UNLINKED", "D. TR-1085", "E. PURCHASE-SOURCED", "F. STATUS SUMMARY", "CONFIRMED", "LIKELY", "UNRESOLVED", "NO ISSUE FOUND", "SIDE BY SIDE", "CASH LEDGER", "NOT a double-click", "DOCUMENTS THE BUSINESS MUST SUPPLY", "does NOT cancel", "NOT proof", "POSSIBLE association", "the line cannot show whether the transport was entered in CDF or USD"]) assert.ok(src.includes(l), l);
  assert.match(src, /DUP_WINDOW_S = 15/); assert.match(src, /GUARD_DATE = "2026-10-29"/);
});

const tag = `[test] fnd ${Date.now()}`; const ids: Record<string, string> = {}; const seqs: Record<string, number> = {}; let ready = false;
before(async () => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return; try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const decl = await prisma.declarer.create({ data: { name: `${tag} decl` } }); ids.decl = decl.id;
  const drv = await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `FND-${Date.now()}` } }); ids.drv = drv.id;
  const prod = await prisma.product.create({ data: { name: `${tag} prod`, currency: "CDF", baseCost: 1, unit: "u", status: "Active" } }); ids.prod = prod.id;
  const sup = await prisma.supplier.create({ data: { name: `${tag} sup` } }); ids.sup = sup.id;
  const dd = await prisma.declarerDispatch.create({ data: { declarerId: decl.id, driverId: drv.id, driverName: drv.name, driverNo: drv.driverNo, date: new Date("2026-11-10"), status: "approved", locked: true, exchangeRate: 2350, lines: { create: [{ productId: prod.id, quantity: 10, unitCost: 1, currency: "CDF", transportCost: 913_000 }] } } as never }); ids.dd = dd.id;
  // A creation instant of its own (2026-11-29): the report finds the "original" entry as any Transport audit event within 5 s of the row, so a just-run test's entries must not fall in that window.
  const usd = await prisma.transport.create({ data: { dispatchId: dd.id, transporterName: "", amount: 913_000, currency: "USD", date: new Date("2026-11-10"), lineAllocated: true, createdAt: new Date("2020-01-01T00:00:00.000Z") } }); ids.usd = usd.id; seqs.usd = usd.seq;
  await prisma.auditLog.create({ data: { action: "create", entity: "Transport", detail: `Transport cost recorded (from product lines) — no transporter · $913,000.00 ${tag}`, createdAt: new Date(usd.createdAt.getTime() + 40) } });
  await prisma.transportPayment.create({ data: { transportId: usd.id, amount: 913_000, currency: "USD", date: new Date("2026-11-11"), status: "approved", approvedAt: new Date() } });
  await prisma.auditLog.create({ data: { action: "approve", entity: "TransportPayment", detail: `Transport payment approved — ${drv.name} (TR-${1000 + usd.seq}) · $913,000.00 · 11 Nov 2026 ${tag}` } });
  const cdf = await prisma.transport.create({ data: { dispatchId: dd.id, transporterName: "", amount: 2_480_000, currency: "CDF", date: new Date("2026-11-12"), lineAllocated: false } }); ids.cdf = cdf.id; seqs.cdf = cdf.seq;
  const t0 = Date.now();
  const p1 = await prisma.transportPayment.create({ data: { transportId: cdf.id, amount: 1_240_000, currency: "CDF", date: new Date("2026-11-16"), status: "approved", approvedAt: new Date(), referenceNumber: "L2", createdAt: new Date(t0) } });
  const p2 = await prisma.transportPayment.create({ data: { transportId: cdf.id, amount: 1_240_000, currency: "CDF", date: new Date("2026-11-16"), status: "approved", approvedAt: new Date(), createdAt: new Date(t0 + 4 * 60_000) } }); seqs.p1 = p1.seq; seqs.p2 = p2.seq;
  const orphan = await prisma.transport.create({ data: { transporterName: "", amount: 4_000_000, currency: "CDF", date: new Date("2026-10-01"), notes: tag } }); ids.orphan = orphan.id; seqs.orphan = orphan.seq;
  const desc = `${tag} decl → ${tag} drv — 10 × ${tag} prod`;
  await prisma.auditLog.create({ data: { action: "create", entity: "DeclarerDispatch", detail: desc, createdAt: new Date(orphan.createdAt.getTime() - 300) } });
  await prisma.auditLog.create({ data: { action: "delete", entity: "DeclarerDispatch", detail: desc, createdAt: new Date(orphan.createdAt.getTime() + 86_400_000) } });
  const pur = await prisma.supplierPurchase.create({ data: { supplierId: sup.id, date: new Date("2026-10-02"), currency: "CDF", totalAmount: 100_000, exchangeRate: 2300, notes: tag, voidedAt: new Date("2026-10-05"), voidReason: "wrong goods", lines: { create: [{ productId: prod.id, productName: prod.name, quantity: 1, unitCost: 100_000, transportCost: 10_000, lineTotal: 100_000 }] } } as never }); ids.pur = pur.id;
  const vt = await prisma.transport.create({ data: { purchaseId: pur.id, transporterName: "", amount: 10_000, currency: "CDF", date: new Date("2026-10-02"), lineAllocated: true } }); ids.vt = vt.id; seqs.vt = vt.seq;
  ready = true;
});
after(async () => {
  const tids = [ids.usd, ids.cdf, ids.orphan, ids.vt].filter(Boolean);
  await prisma.transportPayment.deleteMany({ where: { transportId: { in: tids } } }).catch(() => {}); await prisma.transport.deleteMany({ where: { id: { in: tids } } }).catch(() => {});
  if (ids.dd) await prisma.declarerDispatch.deleteMany({ where: { id: ids.dd } }).catch(() => {});
  if (ids.pur) { await prisma.supplierPurchaseLine.deleteMany({ where: { purchaseId: ids.pur } }).catch(() => {}); await prisma.supplierPurchase.deleteMany({ where: { id: ids.pur } }).catch(() => {}); }
  await prisma.auditLog.deleteMany({ where: { detail: { contains: tag } } }).catch(() => {});
  for (const [m, id] of [["product", ids.prod], ["driver", ids.drv], ["declarer", ids.decl], ["supplier", ids.sup]] as const) if (id) await (prisma[m] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany({ where: { id } }).catch(() => {});
  await prisma.$disconnect();
});
const watched = async () => [await prisma.transport.count(), await prisma.transportPayment.count(), await prisma.driverPayment.count(), await prisma.auditLog.count(), await prisma.supplierPurchase.count(), await prisma.declarerDispatch.count()];

test("fixture run: every finding is reported with the right evidence and status, nothing is written, exit 0", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const before = await watched();
  const r = spawnSync("npx", ["tsx", "scripts/transportFindings.ts", `--tr=${seqs.usd}`, `--pairs=${seqs.p1}+${seqs.p2}`, `--unlinked=${seqs.orphan}`, `--voided=${seqs.vt}`], { cwd: root, encoding: "utf8", timeout: 240_000 }); const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out.slice(-700)); assert.match(out, /Write guard: VERIFIED/); assert.match(out, /blocked write attempts during the report[^\n]*: 0 \(expected 0\)/);
  // A — original vs current, the caveat about line currency, the cash ledger effect
  assert.match(out, /SIDE BY SIDE[\s\S]*original: no transporter · \$913,000\.00/); assert.match(out, /current: \$913,000\.00 {2}\[USD\]/);
  assert.match(out, /the line cannot show whether the transport was entered in CDF or USD/); assert.match(out, /CASH LEDGER — rows for this obligation's payments: 1/); assert.match(out, /out 0 FC \/ \$913,000\.00/);
  assert.match(out, /\[CONFIRMED +\] A\.1[^\n]*payment currency is forced equal/); assert.match(out, /\[UNRESOLVED +\] A\.2/);
  // B — same obligation, 4 minutes apart, beyond the 15 s guard, references differ, cash rows, LIKELY not CONFIRMED
  assert.match(out, /same obligation YES; created 240\.0 s \(4\.0 min\) apart[^\n]*this was NOT a double-click/); assert.match(out, /references: "L2" vs \(none\)/); assert.match(out, /CASH LEDGER rows for this obligation: 2/);
  assert.match(out, /\[LIKELY +\] B[^\n]*beyond the 15s double-submit guard[^\n]*not provable from the data/); assert.match(out, /reference "L2": used on 1 payment/);
  // C — same-second creation event + identical-description delete: a POSSIBLE association, labelled as not proof
  assert.match(out, /SAME-SECOND source creation event: DeclarerDispatch/); assert.match(out, /DELETE events with the IDENTICAL description: 1/); assert.match(out, /← after the 2026-10-29 guard/); assert.match(out, /\[LIKELY +\] C[^\n]*POSSIBLE association \(identical wording is not proof/);
  // D — voided purchase, code fact, status
  assert.match(out, /VOIDED 2026-10-05[^\n]*reason "wrong goods"/); assert.match(out, /CODE FACT: voidSupplierPurchase[\s\S]*does NOT cancel/); assert.match(out, /\[CONFIRMED +\] D\.state[^\n]*VOIDED[^\n]*still outstanding/);
  // E and F
  assert.match(out, /PURCHASE VOIDED/); assert.match(out, /DOCUMENTS THE BUSINESS MUST SUPPLY/);
  assert.deepEqual(await watched(), before, "no row created, changed or deleted by the run");
});

test("failed probe, observed: exit 2, ABORT, no report section — no data query before the safety check passes", async (t) => {
  if (!ready) return t.skip("not a local test database");
  const log = path.join(root, `.tmp-findspy-${process.pid}.log`); fs.writeFileSync(log, "");
  const r = spawnSync(process.execPath, ["--require", path.join(root, "tests/fixtures/guardSpy.cjs"), "--import", "tsx", "scripts/transportFindings.ts"], { cwd: root, encoding: "utf8", timeout: 240_000, env: { ...process.env, GUARD_SPY_LOG: log, GUARD_SPY_BREAK: "1" } });
  const lines = fs.readFileSync(log, "utf8").split("\n").filter(Boolean); fs.rmSync(log, { force: true }); const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out.slice(-400)); assert.match(out, /ABORT: 1 write probe\(s\) were not blocked by the guard — nothing was read, no report was produced/);
  for (const h of ["Write guard: VERIFIED", "Loaded", "A. TR-1141", "F. STATUS SUMMARY"]) assert.ok(!out.includes(h), h);
  assert.equal(lines.filter((l) => /^QUERY SELECT .* FROM "public"\."(Transport|TransportPayment|AuditLog|User|DeclarerDispatch|SupplierPurchase)/.test(l)).length, 0, "no application data query ran");
});
