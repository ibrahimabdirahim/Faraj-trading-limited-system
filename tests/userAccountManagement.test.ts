// 2026-10-17 — User Management: email uniqueness, account creation + password, own-account details,
// permissions. Real database, real users/sessions, server actions called directly (same harness as
// tests/branchManagerWorkflowIntegration.test.ts). Fixture emails use a unique tag domain and are
// removed in after(); nothing here reads or depends on real accounts.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";
import { getCurrentUser } from "../lib/session";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = () => require("../app/os/actions") as typeof import("../app/os/actions");
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

let dbAvailable = false; let skipReason = "database not reachable";
const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const tag = `[test] uam ${stamp}`;
const domain = `uam${stamp}.invalid`;
const started = new Date();
type Fx = { adminId: string; managerId: string; branchId: string; bmRoleId: string; adminRoleId: string };
let fx: Fx | null = null;
const mail = (local: string) => `${local}@${domain}`;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
  const bmRole = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: mail("admin"), username: `uam${stamp}admin`, passwordHash: await bcrypt.hash("Adm1n-pass-ok", 4), roleId: adminRole.id, allBranches: true } });
  const manager = await prisma.user.create({ data: { name: `${tag} manager`, email: mail("manager"), username: `uam${stamp}mgr`, passwordHash: "x", roleId: bmRole.id, allBranches: false, branches: { create: [{ branchId: branch.id }] } } });
  for (const u of [admin, manager]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  fx = { adminId: admin.id, managerId: manager.id, branchId: branch.id, bmRoleId: bmRole.id, adminRoleId: adminRole.id };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    const users = await prisma.user.findMany({ where: { email: { endsWith: `@${domain}`, mode: "insensitive" } }, select: { id: true } });
    const ids = users.map((u) => u.id);
    await prisma.loginAttempt.deleteMany({ where: { email: { contains: domain, mode: "insensitive" } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: ids } }, { targetUserId: { in: ids } }] } });
    await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, userId: { in: ids } } });
    await prisma.session.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.branch.deleteMany({ where: { id: fx.branchId } });
  }
  await prisma.$disconnect();
});
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);
const asManager = () => setSessionToken(`${tag}-${fx!.managerId}`);
const input = (local: string, over: Partial<import("../app/actions").UserInput> = {}) => ({ name: `${tag} ${local}`, email: mail(local), username: `uam${stamp}${local}`, password: "Temp-pass-1234", roleId: fx!.bmRoleId, branchIds: [fx!.branchId], allBranches: false, ...over });
const byEmail = (e: string) => prisma.user.findFirst({ where: { email: { equals: e, mode: "insensitive" } } });

describe("email uniqueness", () => {
  test("1 + 3 + 9: a genuinely unused email is accepted; email and username are normalized (trimmed, lowercased); the password is bcrypt-hashed, never stored as typed; the creation is audited", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().createUser(input("kabongo", { email: `  ${mail("Kabongo").replace(domain, domain.toUpperCase())}  `, username: `  UAM${stamp}Kabongo ` }));
    assert.equal(r.ok, true, (r as { error?: string }).error);
    const u = await byEmail(mail("kabongo"));
    assert.ok(u); assert.equal(u.email, mail("kabongo")); assert.equal(u.username, `uam${stamp}kabongo`);
    assert.match(u.passwordHash, /^\$2[aby]\$/); assert.notEqual(u.passwordHash, "Temp-pass-1234"); assert.equal(await bcrypt.compare("Temp-pass-1234", u.passwordHash), true);
    assert.deepEqual([u.active, u.locked, u.roleId], [true, false, fx!.bmRoleId]);
    assert.equal(await prisma.userBranch.count({ where: { userId: u.id, branchId: fx!.branchId } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { userId: fx!.adminId, action: "create", entity: "User", targetUserId: u.id } }), 1, "audited");
  });
  test("2 + 3: the same email again — in any letter case — is rejected with a message that NAMES the account holding it and its status; no second account", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const before = await prisma.user.count({ where: { email: { endsWith: `@${domain}`, mode: "insensitive" } } });
    const r = await A().createUser(input("kabongo2", { email: mail("KABONGO") }));
    assert.deepEqual(r, { ok: false, error: `That email is already used by ${tag} kabongo (active account). Use a different email, or open that user to update it.` });
    assert.equal(await prisma.user.count({ where: { email: { endsWith: `@${domain}`, mode: "insensitive" } } }), before);
    const r2 = await A().createUser(input("kabongo3", { username: `uam${stamp}kabongo` }));
    assert.deepEqual(r2, { ok: false, error: `That username is already used by ${tag} kabongo (active account). Choose another username.` });
  });
  test("4: an INACTIVE (deactivated) account still owns its email — rejected, and the message says the account is inactive (the thing an admin who 'knows the email is new' needs to see)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().createUser(input("dormant")); assert.equal(r.ok, true, (r as { error?: string }).error);
    const dormant = (await byEmail(mail("dormant")))!;
    assert.equal((await A().setUserActive(dormant.id, false)).ok, true);
    const dup = await A().createUser(input("dormant2", { email: mail("dormant") }));
    assert.deepEqual(dup, { ok: false, error: `That email is already used by ${tag} dormant (inactive account). Use a different email, or open that user to update it.` });
  });
  test("3b: a legacy row saved with uppercase letters (before normalization) still blocks the lowercase spelling — the login lookup lowercases, so two case-variants would be one unreachable account", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    await prisma.user.create({ data: { name: `${tag} legacy`, email: mail("Legacy.Row").replace(domain, domain.toUpperCase()), username: `uam${stamp}legacy`, passwordHash: "x", roleId: fx!.bmRoleId } });
    const r = await A().createUser(input("legacy2", { email: mail("legacy.row") }));
    assert.equal(r.ok, false); assert.match((r as { error: string }).error, new RegExp(`^That email is already used by \\[test\\] uam ${stamp} legacy \\(active account\\)`));
  });
  test("5: two simultaneous creations of the same email yield exactly ONE account; the loser gets the same clear message (database unique index + handled unique violation), never a crash", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const results = await Promise.all([A().createUser(input("race", { username: `uam${stamp}race1` })), A().createUser(input("race", { username: `uam${stamp}race2` }))]);
    const oks = results.filter((r) => r.ok); const fails = results.filter((r) => !r.ok) as { ok: false; error: string }[];
    assert.equal(oks.length, 1, JSON.stringify(results)); assert.equal(fails.length, 1);
    assert.match(fails[0].error, /^That email is already used by /);
    assert.equal(await prisma.user.count({ where: { email: mail("race") } }), 1);
  });
  test("8: a failed creation (unknown role) leaves no partial user, branch link or audit row", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().createUser(input("ghost", { roleId: "no-such-role" }));
    assert.deepEqual(r, { ok: false, error: "Unknown role." });
    assert.equal(await byEmail(mail("ghost")), null);
    assert.equal(await prisma.auditLog.count({ where: { userId: fx!.adminId, action: "create", entity: "User", detail: { contains: "ghost" } } }), 0);
  });
});

describe("password setup and authentication", () => {
  test("6 + 7 + 10: the admin-set temporary password IS the established flow — the new account signs in with it (by email AND by username, any case) through the real login action; a wrong password is refused", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().createUser(input("newbie", { password: "Welcome-2026!" })); assert.equal(r.ok, true, (r as { error?: string }).error);
    // login() ends in redirect("/dashboard") on success — the request stub turns that into a thrown REDIRECT marker.
    await assert.rejects(L().login(mail("Newbie").toUpperCase(), "Welcome-2026!", false), /REDIRECT:\/dashboard/, "signs in by email");
    await assert.rejects(L().login(`UAM${stamp}newbie`, "Welcome-2026!", true), /REDIRECT:\/dashboard/, "signs in by username");
    assert.deepEqual(await L().login(mail("newbie"), "wrong-password", false), { ok: false, error: "Incorrect username/email or password." });
    const u = (await byEmail(mail("newbie")))!;
    assert.equal(await prisma.session.count({ where: { userId: u.id } }), 2, "one real session per successful login");
    assert.equal(await prisma.loginAttempt.count({ where: { userId: u.id, success: true } }), 2);
    assert.ok(u.lastLoginAt && u.lastLoginAt >= started);
  });
  test("admin 'Reset password' flows: a generated temporary password and an admin-set password both hash, invalidate the user's sessions and are audited; the user signs in with the new one", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const u = (await byEmail(mail("newbie")))!;
    const gen = await A().resetUserPassword(u.id);
    assert.equal(gen.ok, true); assert.ok(gen.tempPassword && gen.tempPassword.length >= 10);
    assert.equal(await prisma.session.count({ where: { userId: u.id } }), 0, "old sessions revoked");
    await assert.rejects(L().login(mail("newbie"), gen.tempPassword!, false), /REDIRECT:\/dashboard/);
    const set = await A().setUserPassword(u.id, "Chosen-pass-99"); assert.equal(set.ok, true);
    await assert.rejects(L().login(mail("newbie"), "Chosen-pass-99", false), /REDIRECT:\/dashboard/);
    assert.deepEqual(await L().login(mail("newbie"), gen.tempPassword!, false), { ok: false, error: "Incorrect username/email or password." }, "the superseded temporary password no longer works");
    assert.deepEqual(await A().setUserPassword(u.id, "short"), { ok: false, error: "Password must be at least 8 characters." });
    assert.equal(await prisma.auditLog.count({ where: { targetUserId: u.id, action: { in: ["reset-password", "set-password"] } } }), 2);
  });
});

describe("own account details and permissions", () => {
  test("11: the signed-in user is resolved from the SESSION — the manager's session yields the manager's own name/email/role/branch, never another account's", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const me = await getCurrentUser();
    assert.ok(me); assert.deepEqual([me.id, me.email, me.roleRef.key], [fx!.managerId, mail("manager"), "branch_manager"]);
    asAdmin();
    const admin = await getCurrentUser(); assert.equal(admin?.id, fx!.adminId);
  });
  test("12: the My Account card takes its id from checkPageAccess (the session) only — no query string, param or client id reaches it; it never selects the password hash or sessions", () => {
    const page = read("app/(app)/settings/page.tsx"), card = read("components/settings/MyAccountCard.tsx");
    assert.match(page, /const \{ user, allowed: canViewSettings \} = await checkPageAccess\("settings", "view"\);/);
    assert.match(page, /<MyAccountCard userId=\{user\.id\} \/>/);
    assert.doesNotMatch(page, /searchParams[^\n]*userId|params\.userId/);
    assert.match(card, /prisma\.user\.findUnique\(\{\s*where: \{ id: userId \},/);
    const select = card.slice(card.indexOf("select: {"), card.indexOf("});", card.indexOf("select: {")));
    assert.doesNotMatch(select, /passwordHash|sessions|permissions|failedLoginAttempts/, "the query selects display fields only");
    for (const label of ["Name", "Username", "Email", "Role", "Branch access", "Status", "Last sign-in"]) assert.match(card, new RegExp(`\\["${label}"`));
    // User Management's own-row detail comes from the server-rendered row for that user (page.tsx), not a client id either.
    assert.match(read("app/(app)/users/page.tsx"), /currentUserId=\{currentUser\.id\}/);
  });
  test("13 + 14: unauthorized account management is rejected server-side — a Branch Manager cannot create, edit, reset or delete users; an admin cannot change their own role, deactivate, lock or delete themselves", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    await assert.rejects(A().createUser(input("intruder")), /permission/);
    await assert.rejects(A().resetUserPassword(fx!.adminId), /permission/);
    await assert.rejects(A().setUserActive(fx!.adminId, false), /permission/);
    await assert.rejects(A().deleteUser(fx!.adminId, "x"), /permission/);
    assert.equal(await byEmail(mail("intruder")), null);
    asAdmin();
    assert.deepEqual(await A().updateUser({ id: fx!.adminId, name: `${tag} admin`, email: mail("admin"), username: `uam${stamp}admin`, roleId: fx!.bmRoleId, branchIds: [], allBranches: true, active: true }), { ok: false, error: "You can't change your own role — ask another administrator." });
    assert.deepEqual(await A().setUserActive(fx!.adminId, false), { ok: false, error: "You can't deactivate your own account." });
    assert.deepEqual(await A().setUserLocked(fx!.adminId, true), { ok: false, error: "You can't lock your own account." });
    assert.deepEqual(await A().deleteUser(fx!.adminId, "Adm1n-pass-ok"), { ok: false, error: "You can't delete your own account." });
    const u = (await byEmail(mail("kabongo")))!;
    const esc = await A().createUser(input("escalate", { roleId: fx!.adminRoleId }));
    assert.equal(esc.ok, true, "an admin-tier caller may create an admin-tier account"); void u;
  });
  test("source: every user-management action requires the module permission on the server and the self-guards are in place", () => {
    const actions = read("app/actions.ts");
    const body = (fn: string) => { const a = actions.indexOf(`export async function ${fn}`); return actions.slice(a, actions.indexOf("\n}\n", a)); };
    for (const [fn, perm] of [["createUser", "create"], ["updateUser", "edit"], ["deleteUser", "delete"], ["setUserLocked", "edit"], ["setUserActive", "edit"], ["resetUserPassword", "edit"], ["setUserPassword", "edit"], ["updateUserPermissions", "edit"]] as const) {
      assert.match(body(fn), new RegExp(`requirePermission\\("user-management", "${perm}"\\)`), fn);
    }
    assert.match(body("createUser"), /findUserByIdentity\("email", email\)[\s\S]*findUserByIdentity\("username", username\)[\s\S]*uniqueViolationIdentity\(err\)/);
    assert.match(body("updateUser"), /findUserByIdentity\("email", email\)[\s\S]*uniqueViolationIdentity\(err\)/);
    assert.match(actions, /where: \{ \[field\]: \{ equals: value, mode: "insensitive" \} \}/);
    assert.match(body("changeOwnPassword"), /await requireUser\(\);[\s\S]*bcrypt\.compare\(currentPassword, user\.passwordHash\)/);
    assert.match(read("app/os/actions.ts"), /identifier = identifier\.trim\(\)\.toLowerCase\(\);[\s\S]*where: \{ OR: \[\{ email: identifier \}, \{ username: identifier \}\] \}/);
  });
});
