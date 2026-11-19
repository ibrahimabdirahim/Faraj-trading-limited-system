// "Extend login session timeout to 1 hour" (2026-09-23). This is a SLIDING/INACTIVITY session:
// Session.lastActivityAt is the clock, IDLE_LOGOUT_MS (lib/idleTimeout.ts) is the ONE canonical
// threshold (now 60 minutes, was 5), and any real activity (touchSession(), or getCurrentUser()
// itself being called) resets that clock — never a fixed absolute session length. The separate,
// much longer Session.expiresAt (30 days, lib/session.ts's HARD_EXPIRY) is an unrelated absolute
// cap this ticket does not touch.
//
// getCurrentUser()/touchSession()/logout() need next/headers' cookies() — not callable from a
// plain test (same "server actions need a request context" limitation as every other server-only
// module in this codebase; see dailyReportLinkedPaymentConsistency.test.ts's header for the
// established convention). evaluateSessionValidity is the ONE pure decision getCurrentUser()
// actually calls (extracted, not re-implemented — see its own comment in lib/session.ts), so it
// is exercised directly here with fabricated timestamps instead of a real hour of wall-clock time
// or fake global timers. Real-database tests additionally prove the Session/User rows and the
// exact query getCurrentUser() runs behave the same way against Postgres.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { evaluateSessionValidity } from "../lib/session";
import { IDLE_WARNING_MS, IDLE_LOGOUT_MS } from "../lib/idleTimeout";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
// DETERMINISTIC TEST CLOCK (2026-11-19): every timestamp below — the session's expiry, its last activity — is derived from this ONE controlled instant, and evaluateSessionValidity is always given it as `now`.
// Nothing reads the real calendar, so the tests give the same answer on any day. (The 2026-09-23 fixture date used to be compared with the REAL clock in the database test: its "future" expiry, 23 Oct 2026, was already
// past, so the idle assertion saw `expired` — a fixture defect, never a production one.) The distinction between the two reasons is preserved and tested independently: idle (activity too old, expiry in the future)
// and expired (expiry in the past, activity fresh).
const NOW = new Date("2026-09-23T12:00:00.000Z");
const MIN = 60 * 1000;
const HARD_EXPIRY_MS = 60 * 60 * 24 * 30 * 1000;
const futureExpiry = new Date(NOW.getTime() + HARD_EXPIRY_MS);   // 30 days AFTER the test clock
const pastExpiry = new Date(NOW.getTime() - MIN);                // 1 minute BEFORE the test clock

function row(lastActivityMinutesAgo: number, opts: { active?: boolean; locked?: boolean; expiresAt?: Date } = {}) {
  return {
    expiresAt: opts.expiresAt ?? futureExpiry,
    lastActivityAt: new Date(NOW.getTime() - lastActivityMinutesAgo * MIN),
    user: { active: opts.active ?? true, locked: opts.locked ?? false },
  };
}

describe("§2/§3: the canonical threshold is exactly 60 minutes, and it is an inactivity (sliding) timeout, not absolute", () => {
  test("IDLE_LOGOUT_MS = 60 minutes; IDLE_WARNING_MS warns 1 minute before it — the same relative lead time as before", () => {
    assert.equal(IDLE_LOGOUT_MS, 60 * 60 * 1000);
    assert.equal(IDLE_WARNING_MS, 59 * 60 * 1000);
    assert.equal(IDLE_LOGOUT_MS - IDLE_WARNING_MS, 60 * 1000);
  });
  test("source: exactly one place defines this constant — no second hardcoded 3600/3600000 session-timeout value anywhere in the app", () => {
    const walk = (d: string): string[] => fs.readdirSync(path.join(__dirname, "..", d), { withFileTypes: true }).flatMap((e) => e.isDirectory() && !["node_modules", ".next"].includes(e.name) ? walk(`${d}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${d}/${e.name}`] : []);
    const all = ["lib", "app", "components"].flatMap(walk).filter((f) => f !== "lib/idleTimeout.ts" && f !== "tests/sessionTimeout.test.ts");
    for (const f of all) {
      const hits = read(f).split("\n").filter((line) => /\b3600000\b|\b3_600_000\b/.test(line) || /^\s*(export )?const [A-Za-z_]+ = 60 \* 60 \* 1000;/.test(line));
      assert.deepEqual(hits, [], `${f}: no second hardcoded 1-hour-in-ms session-timeout constant`);
    }
    assert.match(read("lib/idleTimeout.ts"), /export const IDLE_LOGOUT_MS = 60 \* 60 \* 1000;/);
  });
});

describe("§10.1-3, §10.10: session validity across the 60-minute threshold", () => {
  test("valid well before 60 minutes (5 min idle, matching the OLD 5-minute default — must still be valid now)", () => {
    assert.deepEqual(evaluateSessionValidity(row(5), NOW), { ok: true });
  });
  test("valid right up to the boundary (59.9 minutes idle)", () => {
    assert.deepEqual(evaluateSessionValidity(row(59.9), NOW), { ok: true });
  });
  test("invalid just past 60 minutes idle — reason 'idle'", () => {
    assert.deepEqual(evaluateSessionValidity(row(60.1), NOW), { ok: false, reason: "idle" });
  });
  test("far past the timeout (e.g. overnight, 500 minutes) is still just 'idle', never silently treated as valid", () => {
    assert.deepEqual(evaluateSessionValidity(row(500), NOW), { ok: false, reason: "idle" });
  });
});

describe("§10.11/§10.12: sliding refresh works for active users; an idle session can never resurrect itself", () => {
  test("activity 1 minute ago resets the clock — valid even though the session was originally opened long before", () => {
    assert.deepEqual(evaluateSessionValidity(row(1), NOW), { ok: true });
  });
  test("a session already past 60 minutes idle is rejected — evaluateSessionValidity never extends or 'un-expires' it; only a fresh lastActivityAt (written by real activity) can make it valid again", () => {
    const expired = row(90);
    assert.deepEqual(evaluateSessionValidity(expired, NOW), { ok: false, reason: "idle" });
    // Simulate what the ticket forbids: re-checking the SAME stale row a moment later never
    // flips it back to valid on its own — nothing here "refreshes" it.
    assert.deepEqual(evaluateSessionValidity(expired, new Date(NOW.getTime() + 1000)), { ok: false, reason: "idle" });
  });
});

describe("§10.8/§10.9: locked/deactivated accounts and hard expiry are enforced independently of the idle clock", () => {
  test("a locked account is rejected even with recent activity (1 minute ago)", () => {
    assert.deepEqual(evaluateSessionValidity(row(1, { locked: true }), NOW), { ok: false, reason: "locked" });
  });
  test("a deactivated account is rejected even with recent activity", () => {
    assert.deepEqual(evaluateSessionValidity(row(1, { active: false }), NOW), { ok: false, reason: "locked" });
  });
  test("hard expiry (Session.expiresAt, the unrelated 30-day absolute cap) is checked BEFORE the idle window and wins even with fresh activity", () => {
    assert.deepEqual(evaluateSessionValidity(row(1, { expiresAt: new Date(NOW.getTime() - 1000) }), NOW), { ok: false, reason: "expired" });
  });
});

describe("§5/§6: server-side enforcement is the same function every layer relies on — not just the cookie", () => {
  test("getCurrentUser() calls evaluateSessionValidity (not a re-implemented inline check) and deletes the row + clears the cookie on any failure — expired sessions cannot reach a page, API route, or server action", () => {
    const src = read("lib/session.ts");
    const fnStart = src.indexOf("export const getCurrentUser = cache(");
    const fnBody = src.slice(fnStart, src.indexOf("\n});", fnStart));
    assert.match(fnBody, /const validity = evaluateSessionValidity\(session, now\);/);
    assert.match(fnBody, /if \(!validity\.ok\) \{\s*\n\s*await prisma\.session\.delete\(\{ where: \{ token \} \}\);\s*\n\s*await clearSessionCookie\(jar\);\s*\n\s*return null;/);
  });
  test("proxy.ts only fast-paths on cookie presence, deferring real validity to getCurrentUser() — every protected page/action still re-validates server-side", () => {
    assert.match(read("proxy.ts"), /full validation[\s\S]*happens where it always has, in getCurrentUser/);
  });
  test("checkPageAccess/requirePermission (lib/permissions.ts) both route through getCurrentUser() — an idle-expired session gets the existing unauthenticated redirect/rejection, not a permission-specific bypass", () => {
    const perms = read("lib/permissions.ts");
    assert.match(perms, /export async function requirePermission[\s\S]*?getCurrentUser\(\)/);
    assert.match(perms, /export async function checkPageAccess[\s\S]*?getCurrentUser\(\)/);
  });
});

describe("§10.4-7: real database — protected access requires a valid Session row; a deleted/idle-expired one behaves like no session at all", () => {
  test("a Session row idled past 60 minutes: the exact getCurrentUser() query still returns it (proving cookie/DB presence alone is not enough), but evaluateSessionValidity rejects it, and deleting it (what getCurrentUser() then does) makes it invisible to that same query — an expired session cannot be resurrected by a later lookup", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const u = uniq();
    const role = await prisma.role.upsert({ where: { key: "viewer" }, update: {}, create: { key: "viewer", name: "Viewer" } });
    const user = await prisma.user.create({ data: { name: `[test] session ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id } });
    const token = `test-session-${u}`;
    try {
      await prisma.session.create({ data: { token, userId: user.id, expiresAt: futureExpiry, lastActivityAt: new Date(NOW.getTime() - 90 * MIN) } });
      const session = await prisma.session.findUnique({ where: { token }, include: { user: { include: { roleRef: true } } } });
      assert.ok(session, "the exact query getCurrentUser() runs still finds the row — presence alone doesn't mean valid");
      const validity = evaluateSessionValidity(session!, NOW);   // the controlled clock, never the real one
      assert.deepEqual(validity, { ok: false, reason: "idle" });
      // What getCurrentUser() does next on an invalid session — delete it.
      await prisma.session.delete({ where: { token } });
      const gone = await prisma.session.findUnique({ where: { token } });
      assert.equal(gone, null, "an idle-expired session cannot be replayed/resurrected — the row is gone");
    } finally {
      await prisma.session.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
  test("independently: a Session row past its HARD expiry (fresh activity) is rejected as `expired`, a fresh unexpired one is accepted, and the two reasons never blur — all on the controlled clock", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const u = uniq();
    const role = await prisma.role.upsert({ where: { key: "viewer" }, update: {}, create: { key: "viewer", name: "Viewer" } });
    const user = await prisma.user.create({ data: { name: `[test] expiry ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id } });
    try {
      const load = async (token: string) => (await prisma.session.findUnique({ where: { token }, include: { user: { include: { roleRef: true } } } }))!;
      await prisma.session.create({ data: { token: `test-exp-${u}`, userId: user.id, expiresAt: pastExpiry, lastActivityAt: new Date(NOW.getTime() - MIN) } });
      assert.deepEqual(evaluateSessionValidity(await load(`test-exp-${u}`), NOW), { ok: false, reason: "expired" }, "expiry in the past, activity fresh → expired, NOT idle");
      await prisma.session.create({ data: { token: `test-ok-${u}`, userId: user.id, expiresAt: futureExpiry, lastActivityAt: new Date(NOW.getTime() - 5 * MIN) } });
      assert.deepEqual(evaluateSessionValidity(await load(`test-ok-${u}`), NOW), { ok: true }, "unexpired and active 5 minutes ago → valid");
      await prisma.session.create({ data: { token: `test-edge-${u}`, userId: user.id, expiresAt: futureExpiry, lastActivityAt: new Date(NOW.getTime() - 60 * MIN) } });
      assert.deepEqual(evaluateSessionValidity(await load(`test-edge-${u}`), NOW), { ok: true }, "exactly 60 minutes idle is still valid (the threshold is strictly greater than)");
      await prisma.session.create({ data: { token: `test-idle-${u}`, userId: user.id, expiresAt: futureExpiry, lastActivityAt: new Date(NOW.getTime() - 60 * MIN - 1) } });
      assert.deepEqual(evaluateSessionValidity(await load(`test-idle-${u}`), NOW), { ok: false, reason: "idle" }, "one millisecond past 60 minutes → idle");
    } finally {
      await prisma.session.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
  test("§10.7 logout invalidates immediately: deleting the Session row (what destroySession() does) is exactly what makes the same token unauthenticated on the very next lookup — no idle grace period applies to an explicit logout", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const u = uniq();
    const role = await prisma.role.upsert({ where: { key: "viewer" }, update: {}, create: { key: "viewer", name: "Viewer" } });
    const user = await prisma.user.create({ data: { name: `[test] logout ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id } });
    const token = `test-logout-${u}`;
    try {
      await prisma.session.create({ data: { token, userId: user.id, expiresAt: futureExpiry, lastActivityAt: NOW } });
      assert.ok(await prisma.session.findUnique({ where: { token } }), "session exists and would currently be valid");
      await prisma.session.deleteMany({ where: { token } }); // destroySession()'s own DB-side effect
      assert.equal(await prisma.session.findUnique({ where: { token } }), null, "logout invalidates immediately, regardless of how recently active the session was");
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
