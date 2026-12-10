// 2026-12-10 — session history, online status, usage and security statistics. Real server actions, local test database, own fixtures.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { prisma } from "../lib/db";
import { resolveUsageRange, presenceOf, sessionDurationMs, durationText, ONLINE_WINDOW_MS } from "../lib/usageConfig";
import { getPresence, getUsageDashboard, getSecurityActivity, getUserProfile, getLoginHistory, getSessionHistory, maskIdentifier } from "../lib/usageAnalytics";
import { sessionRefOf } from "../lib/sessionLog";
import { startOfDayInZone, getConfiguredTimezone, businessDateOfInstant } from "../lib/timezone";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return {
    cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set(_n: string, v: string) { token = v; }, delete() { token = ""; }, getAll: () => [] }),
    headers: async () => new Headers({ "user-agent": "test-browser" }),
  };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const A = () => require("../app/actions") as typeof import("../app/actions");
const Auth = () => require("../app/os/actions") as typeof import("../app/os/actions");
const U = () => require("../app/usageActions") as typeof import("../app/usageActions");
const Beat = () => require("../app/api/heartbeat/route") as typeof import("../app/api/heartbeat/route");
/* eslint-enable @typescript-eslint/no-require-imports */

const tag = `usage${Date.now()}`; const PASSWORD = "Pw-usage-test-1234";
const SKIP = "not a local test database or the migration is not applied";
let ready = false, tz = "";
const users: string[] = [];
const roleId = async (key: string) => (await prisma.role.findUniqueOrThrow({ where: { key } })).id;
const makeUser = async (key: string, label: string) => {
  const u = await prisma.user.create({ data: { name: `${tag} ${label}`, email: `${tag}.${label}@test.invalid`, passwordHash: await bcrypt.hash(PASSWORD, 4), roleId: await roleId(key), allBranches: key !== "branch_manager" } });
  users.push(u.id); return u;
};
const signIn = async (email: string, password = PASSWORD) => {
  token = "";
  try { return await Auth().login(email, password, true); }
  catch (err) { if (String(err).includes("REDIRECT:/dashboard")) return { ok: true as const }; throw err; }
};
const logOf = (t: string) => prisma.userSessionLog.findUniqueOrThrow({ where: { sessionRef: sessionRefOf(t) } });
const beat = (t: string, active: boolean) => Beat().POST(new NextRequest(`http://localhost/api/heartbeat${active ? "?active=1" : ""}`, { method: "POST", headers: { cookie: `faraj_session=${t}` } }));
const ago = (ms: number) => new Date(Date.now() - ms);
const MIN = 60_000;

before(async () => {
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) return;
  try { await prisma.userSessionLog.count(); } catch { return; }
  tz = await getConfiguredTimezone();
  ready = true;
});
after(async () => {
  M._load = origLoad;
  if (ready) {
    await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: users } }, { targetUserId: { in: users } }] } });
    await prisma.loginAttempt.deleteMany({ where: { OR: [{ userId: { in: users } }, { email: { startsWith: tag } }] } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  }
  await prisma.$disconnect();
});

describe("rules (pure)", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  const s = (seenAgo: number, endedAt: Date | null = null) => ({ loginAt: new Date(now.getTime() - 3 * 60 * MIN), lastSeenAt: new Date(now.getTime() - seenAgo), lastActivityAt: new Date(now.getTime() - seenAgo), endedAt });
  test("Online needs a fresh heartbeat; Recently Active needs recent input; a disabled account is always Offline", () => {
    assert.equal(presenceOf([s(30_000)], new Date(now.getTime() - 30_000), true, now), "online");
    assert.equal(presenceOf([s(ONLINE_WINDOW_MS + 1000)], new Date(now.getTime() - 5 * MIN), true, now), "recent");
    assert.equal(presenceOf([s(20 * MIN)], new Date(now.getTime() - 20 * MIN), true, now), "offline");
    assert.equal(presenceOf([s(1000)], now, false, now), "offline");
  });
  test("duration: sign-out ends it; a closed browser ends it when last heard from; a running session has none yet", () => {
    assert.equal(sessionDurationMs(s(0, new Date(now.getTime() - 60 * MIN)), now), 120 * MIN);
    assert.equal(sessionDurationMs(s(90 * MIN), now), 90 * MIN);
    assert.equal(sessionDurationMs(s(1 * MIN), now), null);
    assert.equal(durationText(null), "Not available");
  });
  test("date ranges are calendar days, including month boundaries", () => {
    assert.deepEqual(resolveUsageRange("2026-03-01", "yesterday"), { period: "yesterday", from: "2026-02-28", to: "2026-02-28" });
    assert.deepEqual(resolveUsageRange("2026-01-10", "lastMonth"), { period: "lastMonth", from: "2025-12-01", to: "2025-12-31" });
    assert.deepEqual(resolveUsageRange("2026-03-15", "thisMonth"), { period: "thisMonth", from: "2026-03-01", to: "2026-03-15" });
    assert.deepEqual(resolveUsageRange("2026-03-15", "30d"), { period: "30d", from: "2026-02-14", to: "2026-03-15" });
    assert.equal(resolveUsageRange("2026-03-15", "custom", "2026-02-31", "2026-03-01").period, "7d", "an impossible date falls back");
  });
});

describe("session lifecycle", () => {
  test("sign-in creates a session history row without the token; heartbeat updates it without extending the idle timeout; sign-out ends it", async (t) => {
    if (!ready) return t.skip(SKIP);
    const u = await makeUser("general_admin", "life");
    assert.equal((await signIn(u.email)).ok, true);
    const mine = token, row = await logOf(mine);
    assert.equal(row.userId, u.id); assert.equal(row.endedAt, null); assert.equal(row.userAgent, "test-browser");
    assert.ok(!JSON.stringify(row).includes(mine), "the session token is never stored in the history");
    assert.equal((await getPresence()).get(u.id)!.presence, "online");

    await prisma.userSessionLog.update({ where: { id: row.id }, data: { lastSeenAt: ago(10 * MIN), lastActivityAt: ago(10 * MIN) } });
    const idleClock = (await prisma.session.findUniqueOrThrow({ where: { token: mine } })).lastActivityAt;
    assert.equal((await beat(mine, false)).status, 200);
    let after_ = await logOf(mine);
    assert.ok(Date.now() - after_.lastSeenAt.getTime() < MIN, "heartbeat marks the tab as seen");
    assert.ok(Date.now() - after_.lastActivityAt.getTime() > 9 * MIN, "a heartbeat without input is not activity");
    await beat(mine, true);
    after_ = await logOf(mine);
    assert.ok(Date.now() - after_.lastActivityAt.getTime() < MIN);
    assert.equal((await prisma.session.findUniqueOrThrow({ where: { token: mine } })).lastActivityAt.getTime(), idleClock.getTime(), "the idle timeout is untouched");

    token = mine;
    await assert.rejects(A().logout(), /REDIRECT:\/os/);
    const ended = await logOf(mine);
    assert.equal(ended.endReason, "logout"); assert.ok(ended.endedAt);
    assert.equal((await beat(mine, true)).status, 401, "a signed-out session cannot report in");
    assert.notEqual((await getPresence()).get(u.id)!.presence, "online");
  });

  test("two sessions count as one online user; a closed browser does not stay online", async (t) => {
    if (!ready) return t.skip(SKIP);
    const u = await makeUser("general_admin", "multi");
    const online = async () => [...(await getPresence()).values()].filter((p) => p.presence === "online").length;
    const base = await online();
    await signIn(u.email); const first = token; await signIn(u.email); const second = token;
    assert.notEqual(first, second);
    assert.equal(await online(), base + 1);
    assert.equal((await getPresence()).get(u.id)!.openSessions, 2);
    // Both browsers closed hours ago, no sign-out ever received.
    await prisma.userSessionLog.updateMany({ where: { userId: u.id }, data: { loginAt: ago(5 * 60 * MIN), lastSeenAt: ago(3 * 60 * MIN), lastActivityAt: ago(3 * 60 * MIN) } });
    await prisma.user.update({ where: { id: u.id }, data: { lastLoginAt: ago(5 * 60 * MIN) } });
    await prisma.auditLog.updateMany({ where: { userId: u.id }, data: { createdAt: ago(5 * 60 * MIN) } });
    assert.equal((await getPresence()).get(u.id)!.presence, "offline");
    assert.equal(await online(), base);
    const profile = (await getUserProfile(u.id, 1, tz))!;
    assert.ok(Math.abs(profile.stats.avgSessionMs! - 120 * MIN) < MIN, "each lapsed session lasted until last heard from: 2 h");
  });

  test("an expired session is ended in the history when the server rejects it; locking a user ends their sessions and is a security event", async (t) => {
    if (!ready) return t.skip(SKIP);
    const admin = await makeUser("super_admin", "boss"), victim = await makeUser("viewer", "victim");
    await signIn(victim.email); const expired = token;
    await prisma.session.update({ where: { token: expired }, data: { lastActivityAt: ago(2 * 60 * MIN) } });
    assert.equal((await A().touchSession()).ok, false);
    assert.equal((await logOf(expired)).endReason, "idle");

    await signIn(victim.email); const open = token;
    await signIn(admin.email);
    assert.equal((await A().setUserLocked(victim.id, true, "test lock")).ok, true);
    assert.equal((await logOf(open)).endReason, "revoked");
    assert.equal((await getPresence()).get(victim.id)!.presence, "offline");
    const today = resolveUsageRange(businessDateOfInstant(new Date(), tz), "today");
    const mine = (await getSecurityActivity(today, tz)).events.filter((e) => e.userId === victim.id).map((e) => e.type);
    assert.ok(mine.includes("Account locked")); assert.ok(mine.includes("Session ended by system"));
  });

  test("failed sign-ins are recorded and listed; no password or token appears anywhere in the output", async (t) => {
    if (!ready) return t.skip(SKIP);
    const u = await makeUser("viewer", "wrong"), secret = "Not-the-password-9876";
    for (let i = 0; i < 3; i++) assert.equal((await signIn(u.email, secret)).ok, false);
    assert.equal((await signIn(`${tag}.nobody@test.invalid`, secret)).ok, false);
    assert.equal(await prisma.userSessionLog.count({ where: { userId: u.id } }), 0);
    const today = resolveUsageRange(businessDateOfInstant(new Date(), tz), "today");
    const security = await getSecurityActivity(today, tz);
    assert.equal(security.events.filter((e) => e.userId === u.id && e.type === "Failed login").length, 3);
    assert.ok(security.repeated.some((r) => r.account === u.name && r.attempts === 3));
    assert.ok(security.events.some((e) => e.user === `Unknown (${maskIdentifier(`${tag}.nobody@test.invalid`)})`));
    const everything = JSON.stringify([security, await getLoginHistory(today, tz), await getSessionHistory(today, tz)]);
    for (const forbidden of [secret, PASSWORD, "passwordHash", "sessionRef", "ipAddress", `${tag}.nobody@test.invalid`]) assert.ok(!everything.includes(forbidden), forbidden);
  });
});

describe("usage statistics", () => {
  test("logins, actions, rankings, branch, role, trend days and hours — in business-timezone days", async (t) => {
    if (!ready) return t.skip(SKIP);
    const busy = await makeUser("general_admin", "busy"), frequent = await makeUser("viewer", "frequent");
    // A period nothing else in the database uses. 00:30 local on 11 March is still 10 March in UTC (Africa, UTC+1/+2).
    const at = (day: string, hour: number, minute = 0) => new Date(startOfDayInZone(day, tz).getTime() + (hour * 60 + minute) * MIN);
    const action = (userId: string, role: string, createdAt: Date, kind = "create", branchName: string | null = null) => prisma.auditLog.create({ data: { userId, role, action: kind, entity: "Test", detail: tag, branchName, createdAt } });
    const login = (userId: string, createdAt: Date, success = true) => prisma.loginAttempt.create({ data: { email: `${tag}@x`, userId, success, reason: success ? "password_ok" : "bad_password", createdAt } });
    const roleName = (await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } })).name;
    await action(busy.id, roleName, at("2001-03-10", 9), "create", `${tag} branch`);
    await action(busy.id, roleName, at("2001-03-10", 9, 5), "approve", `${tag} branch`);
    await action(busy.id, roleName, at("2001-03-11", 0, 30));
    await action(busy.id, roleName, at("2001-03-11", 9), "login"); // an access event, not work
    await action(busy.id, roleName, at("2001-03-12", 9)); // outside the range
    await login(busy.id, at("2001-03-10", 8));
    for (const h of [8, 10, 12]) await login(frequent.id, at("2001-03-11", h));
    await login(frequent.id, at("2001-03-11", 7), false);
    await prisma.userSessionLog.create({ data: { sessionRef: `${tag}-a`, userId: busy.id, loginAt: at("2001-03-10", 8), lastSeenAt: at("2001-03-10", 9), lastActivityAt: at("2001-03-10", 9), endedAt: at("2001-03-10", 9), endReason: "logout" } });

    const d = await getUsageDashboard({ period: "custom", from: "2001-03-10", to: "2001-03-11" }, tz, 30);
    const of = (id: string) => d.users.find((u) => u.id === id)!;
    assert.equal(of(busy.id).actions, 3); assert.equal(of(busy.id).logins, 1);
    assert.equal(of(frequent.id).actions, 0, "signing in often is not work"); assert.equal(of(frequent.id).logins, 3); assert.equal(of(frequent.id).failedLogins, 1);
    assert.equal(of(busy.id).avgSessionMs, 60 * MIN); assert.equal(of(frequent.id).avgSessionMs, null, "no session recorded is not a zero");
    assert.deepEqual(d.days.map((x) => [x.day, x.logins, x.activeUsers, x.actions]), [["2001-03-10", 1, 1, 2], ["2001-03-11", 3, 1, 1]]);
    assert.equal(d.days[0].avgSessionMinutes, 60); assert.equal(d.days[1].avgSessionMinutes, null);
    assert.equal(d.hours[9].actions, 2); assert.equal(d.hours[0].actions, 1);
    assert.deepEqual(d.branches.find((b) => b.branch === `${tag} branch`), { branch: `${tag} branch`, assignedUsers: 0, activeUsers: 1, actions: 2 });
    assert.equal(d.branches.find((b) => b.branch === "No branch recorded")!.actions, 1);
    assert.equal(d.roles.find((r) => r.role === roleName)!.actions, 3);
  });
});

describe("access", () => {
  test("only someone who may read the Audit Log can fetch usage histories", async (t) => {
    if (!ready) return t.skip(SKIP);
    const admin = await makeUser("general_admin", "reader"), manager = await makeUser("branch_manager", "manager"), viewer = await makeUser("viewer", "nobody");
    for (const u of [manager, viewer]) {
      await signIn(u.email);
      await assert.rejects(U().getLoginHistoryExport("2001-03-10", "2001-03-11"), /permission/);
      await assert.rejects(U().getSessionHistoryExport("2001-03-10", "2001-03-11"), /permission/);
      await assert.rejects(U().getUserActivityExport(admin.id), /permission/);
    }
    await signIn(admin.email);
    assert.ok(Array.isArray(await U().getUserActivityExport(admin.id)));
  });

  test("a role change is written into the existing audit entry, once, and shows as a security event", async (t) => {
    if (!ready) return t.skip(SKIP);
    const admin = await makeUser("super_admin", "changer"), u = await makeUser("viewer", "promoted");
    await signIn(admin.email);
    const result = await A().updateUser({ id: u.id, name: u.name, email: u.email, username: `${tag}promoted`, roleId: await roleId("accountant"), branchIds: [], allBranches: true, active: true });
    assert.equal(result.ok, true, JSON.stringify(result));
    const entries = await prisma.auditLog.findMany({ where: { targetUserId: u.id, action: "update" } });
    assert.equal(entries.length, 1); assert.match(entries[0].detail, /role changed from .+ to .+/);
  });
});
