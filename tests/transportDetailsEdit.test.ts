// 2026-11-23 — editing a Transport's NAME and REFERENCE. The TR-number is system-generated and immutable; the transporter name is editable only where it is what screens show and nothing re-writes it;
// the reference is always editable. Nothing financial may move. Real server action against the local test DB (own fixtures, removed after); skipped otherwise.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { transportNameEditable, normalizeTransportText, TRANSPORT_TEXT_MAX } from "../lib/transportEdit";
import { getTransportPayableRows, getTransportDetail, transportNumber } from "../lib/transport";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("rules (pure)", () => {
  test("the name is editable only for a Transport with no driver that is not per-line-allocated", () => {
    assert.equal(transportNameEditable({ lineAllocated: false, driverName: null }), true); assert.equal(transportNameEditable({ lineAllocated: false, driverName: "  " }), true);
    assert.equal(transportNameEditable({ lineAllocated: false, driverName: "Eric" }), false); assert.equal(transportNameEditable({ lineAllocated: true, driverName: null }), false);
  });
  test("validation: trimmed, whitespace collapsed, control characters and over-long text refused, non-text refused", () => {
    assert.deepEqual(normalizeTransportText("  Kambale   Transport ", "Name"), { ok: true, value: "Kambale Transport" }); assert.deepEqual(normalizeTransportText("", "Name"), { ok: true, value: "" });
    assert.equal(normalizeTransportText("x".repeat(TRANSPORT_TEXT_MAX + 1), "Name").ok, false); assert.equal(normalizeTransportText("a\u0000b", "Name").ok, false); assert.equal(normalizeTransportText(12 as never, "Name").ok, false);
  });
  test("source: the action writes ONLY transporterName / reference and is gated on suppliers:edit; the form sends only those fields; the immutable TR-number is never in the form", () => {
    const a = read("app/actions.ts"); const fn = a.slice(a.indexOf("export async function updateTransportDetails"), a.indexOf("export type TransportPaymentInput"));
    assert.match(fn, /requirePermission\("suppliers", "edit"\)/); assert.match(fn, /const data: \{ transporterName\?: string; reference\?: string \} = \{\};/); assert.match(fn, /tx\.transport\.update\(\{ where: \{ id: t\.id \}, data \}\)/); assert.match(fn, /await audit\(/);
    assert.doesNotMatch(fn.slice(fn.indexOf("tx.transport.update")), /amount:|currency:|date:|purchaseId:|dispatchId:|payments?:/, "the update data carries no financial or link field");
    const ui = read("components/suppliers/TransportDetailModal.tsx"); assert.match(ui, /updateTransportDetails\(\{ id: detail\.id, \.\.\.\(detail\.nameEditable \? \{ transporterName: nameDraft \} : \{\}\), reference: refDraft, \.\.\.\(driverOptions && !driverOptions\.blocked && driverDraft && driverDraft !== \(detail\.driverId \?\? ""\) \? \{ driverId: driverDraft \} : \{\}\) \}\)/);
  });
});

const tag = `[test] tde ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let ready = false, skip = "database not reachable"; let editorId = "", viewerId = "", declarerId = "", driverId = "";
const ids = { dispatch: [] as string[], transport: [] as string[], payment: [] as string[] };
let tFree = "", tDriver = "", tLine = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } }); const hash = await bcrypt.hash("pw-test-1234", 4);
  const mk = async (n: string, perms: string[]) => { const u = await prisma.user.create({ data: { name: `${tag} ${n}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}${n}@test.invalid`, passwordHash: hash, roleId: role.id, allBranches: true } }); for (const a of perms) await prisma.userPermission.create({ data: { userId: u.id, module: "suppliers", action: a, allowed: true } }); await prisma.session.create({ data: { token: `${tag}-${n}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } }); return u.id; };
  editorId = await mk("editor", ["view", "edit"]); viewerId = await mk("viewer", ["view"]);
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id; driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
  const free = await prisma.declarerDispatch.create({ data: { declarerId, driverName: "", driverNo: "", date: new Date("2026-08-01"), status: "approved", locked: true } as never });
  const withDriver = await prisma.declarerDispatch.create({ data: { declarerId, driverId, driverName: `${tag} drv`, driverNo: "n", date: new Date("2026-08-01"), status: "approved", locked: true } as never }); ids.dispatch.push(free.id, withDriver.id);
  const t1 = await prisma.transport.create({ data: { dispatchId: free.id, transporterName: `${tag} Old Name`, amount: 10_000, currency: "CDF", date: new Date("2026-08-02"), reference: "OLD-REF" } });
  const t2 = await prisma.transport.create({ data: { dispatchId: withDriver.id, transporterName: "recorded", amount: 5_000, currency: "CDF", date: new Date("2026-08-02") } });
  const t3 = await prisma.transport.create({ data: { dispatchId: free.id, lineAllocated: true, transporterName: `${tag} Line Name`, amount: 2_000, currency: "CDF", date: new Date("2026-08-02") } });
  ids.transport.push(t1.id, t2.id, t3.id); tFree = t1.id; tDriver = t2.id; tLine = t3.id;
  const p = await prisma.transportPayment.create({ data: { transportId: t1.id, amount: 3_000, currency: "CDF", date: new Date("2026-08-05"), status: "approved", locked: true, approvedAt: new Date(), method: "Cash", referenceNumber: "P1" } }); ids.payment.push(p.id);
  ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.transportPayment.deleteMany({ where: { transportId: { in: ids.transport } } }).catch(() => {}); await prisma.transport.deleteMany({ where: { id: { in: ids.transport } } }).catch(() => {});
  await prisma.declarerDispatch.deleteMany({ where: { id: { in: ids.dispatch } } }).catch(() => {}); if (declarerId) await prisma.declarer.delete({ where: { id: declarerId } }).catch(() => {}); if (driverId) await prisma.driver.delete({ where: { id: driverId } }).catch(() => {});
  for (const u of [editorId, viewerId]) if (u) { await prisma.auditLog.deleteMany({ where: { userId: u } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId: u } }); await prisma.userPermission.deleteMany({ where: { userId: u } }); await prisma.user.delete({ where: { id: u } }).catch(() => {}); }
  await prisma.$disconnect();
});
const financial = async (id: string) => { const t = await prisma.transport.findUniqueOrThrow({ where: { id }, include: { payments: true } }); return JSON.stringify({ amount: t.amount, currency: t.currency, date: t.date, seq: t.seq, purchaseId: t.purchaseId, dispatchId: t.dispatchId, lineAllocated: t.lineAllocated, createdAt: t.createdAt, payments: t.payments.map((p) => [p.id, p.amount, p.currency, p.status, p.locked, p.referenceNumber]) }); };

describe("the edit (real action, local test database)", () => {
  test("an authorised user edits the name and reference; they persist and show in the detail, the Transport list and the Transport Report / its exports' source table; every financial figure is unchanged; the audit log records old → new", async (t) => {
    if (!ready) return t.skip(skip); token = `${tag}-editor`;
    const before = await financial(tFree); const rowBefore = (await getTransportPayableRows()).find((r) => r.id === tFree)!;
    const res = await A().updateTransportDetails({ id: tFree, transporterName: `  ${tag} New   Name `, reference: "NEW-REF-9" }); assert.deepEqual(res, { ok: true, id: tFree, changed: true });
    assert.equal(await financial(tFree), before, "amount, currency, date, TR-number, links, payments and approval are untouched");
    const d = (await getTransportDetail(tFree))!; assert.equal(d.transporterName, `${tag} New Name`); assert.equal(d.reference, "NEW-REF-9"); assert.equal(d.seq, rowBefore.seq); assert.equal(d.outstanding, 7_000); assert.equal(d.paid, 3_000);
    const row = (await getTransportPayableRows()).find((r) => r.id === tFree)!; assert.equal(row.transporterName, `${tag} New Name`); assert.equal(row.reference, "NEW-REF-9"); assert.equal(row.outstanding, rowBefore.outstanding);
    const { getReportTable } = await import("../lib/reports"); const rep = await getReportTable("transport", {}); const ti = rep.columns.indexOf("Transporter"), ri = rep.columns.indexOf("Transport Ref");
    const line = rep.rows.find((r) => r[ri] === transportNumber(rowBefore.seq))!; assert.equal(line[ti], `${tag} New Name`, "the Transport Report (and so its PDF / Excel / CSV / print) shows the new name");
    const log = await prisma.auditLog.findFirst({ where: { userId: editorId, entity: "Transport" } as never, orderBy: { createdAt: "desc" } }); assert.ok(log && log.detail.includes(`"${tag} Old Name" → "${tag} New Name"`) && log.detail.includes(`"OLD-REF" → "NEW-REF-9"`) && log.detail.includes(transportNumber(rowBefore.seq)), log?.detail);
  });
  test("an unchanged save is a no-op (no write, no audit entry)", async (t) => {
    if (!ready) return t.skip(skip); token = `${tag}-editor`;
    const n = await prisma.auditLog.count({ where: { userId: editorId } }); const res = await A().updateTransportDetails({ id: tFree, transporterName: `${tag} New Name`, reference: "NEW-REF-9" });
    assert.deepEqual(res, { ok: true, id: tFree, changed: false }); assert.equal(await prisma.auditLog.count({ where: { userId: editorId } }), n);
  });
  test("a driver-linked Transport's name and a per-line-allocated Transport's name are refused with an explanation; their reference can still be edited; nothing financial moves", async (t) => {
    if (!ready) return t.skip(skip); token = `${tag}-editor`;
    for (const id of [tDriver, tLine]) {
      const before = await financial(id); const bad = await A().updateTransportDetails({ id, transporterName: "Changed" }); assert.equal(bad.ok, false); assert.match(String((bad as { error?: string }).error), /driver|form/i);
      assert.equal((await prisma.transport.findUniqueOrThrow({ where: { id } })).transporterName, id === tDriver ? "recorded" : `${tag} Line Name`);
      assert.equal((await A().updateTransportDetails({ id, reference: "R-OK" })).ok, true); assert.equal((await prisma.transport.findUniqueOrThrow({ where: { id } })).reference, "R-OK"); assert.equal(await financial(id), before);
    }
    assert.equal((await getTransportDetail(tDriver))!.nameEditable, false); assert.equal((await getTransportDetail(tFree))!.nameEditable, true);
  });
  test("validation is server-side: over-long, control-character and non-text values are refused and nothing is written", async (t) => {
    if (!ready) return t.skip(skip); token = `${tag}-editor`; const before = await prisma.transport.findUniqueOrThrow({ where: { id: tFree } });
    for (const bad of [{ transporterName: "x".repeat(200) }, { reference: "a\u0007b" }, { reference: 5 as never }]) assert.equal((await A().updateTransportDetails({ id: tFree, ...bad })).ok, false);
    assert.equal((await A().updateTransportDetails({ id: "nope", reference: "x" })).ok, false);
    const after = await prisma.transport.findUniqueOrThrow({ where: { id: tFree } }); assert.deepEqual([after.transporterName, after.reference], [before.transporterName, before.reference]);
  });
  test("a user without suppliers:edit cannot edit (the permission check refuses); the record is unchanged", async (t) => {
    if (!ready) return t.skip(skip); token = `${tag}-viewer`; const before = await prisma.transport.findUniqueOrThrow({ where: { id: tFree } });
    await assert.rejects(() => A().updateTransportDetails({ id: tFree, reference: "HACK" }), /REDIRECT:|do not have permission/);
    assert.equal((await prisma.transport.findUniqueOrThrow({ where: { id: tFree } })).reference, before.reference); token = "";
    await assert.rejects(() => A().updateTransportDetails({ id: tFree, reference: "HACK" }), /REDIRECT:|permission|sign/i, "not signed in");
  });
});
