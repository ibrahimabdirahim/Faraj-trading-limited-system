// 2026-10-30 — getExpenseCategoryDetailAction (the Category Details dialog's read): returns the SELECTED category's complete saved description — long, multi-paragraph,
// with line breaks, untouched — plus status / balance / creator / date, needs the expense-management view permission, and writes nothing. Real action, local test DB.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/db";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } };
  return origLoad.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let ready = false, skip = "database not reachable";
const tag = `[test] ecd ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const LONG = `Head Office rent and related charges.\n\nParagraph two: paid monthly in advance, ${"detail ".repeat(120)}\n\n  • indented line\nFinal line — end.`;
const userIds: string[] = [];
let catA = "", catB = "";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "viewer" } });
  const mk = async (key: string, view: boolean) => {
    const u = await prisma.user.create({ data: { name: `${tag} ${key}`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-${key}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } });
    userIds.push(u.id);
    await prisma.userPermission.create({ data: { userId: u.id, module: "expense-management", action: "view", allowed: view } });
    await prisma.session.create({ data: { token: `${tag}-${key}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  };
  await mk("yes", true); await mk("no", false);
  catA = (await prisma.expenseCategory.create({ data: { name: `${tag} A`, code: "RENT", description: LONG, createdById: userIds[0] } })).id;
  catB = (await prisma.expenseCategory.create({ data: { name: `${tag} B`, description: "Short B" } })).id;
  ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.expenseCategory.deleteMany({ where: { id: { in: [catA, catB].filter(Boolean) } } }).catch(() => {});
  if (userIds.length) { await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } }); await prisma.session.deleteMany({ where: { userId: { in: userIds } } }); await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } }); await prisma.user.deleteMany({ where: { id: { in: userIds } } }); }
  await prisma.$disconnect();
});

describe("getExpenseCategoryDetailAction", () => {
  test("returns the selected category's complete description byte-for-byte (paragraphs, indentation, length) and its other fields; another category gets its own", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-yes`;
    const a = await A().getExpenseCategoryDetailAction(catA);
    assert.ok(a); assert.equal(a.description, LONG, "nothing trimmed, summarised or re-wrapped"); assert.ok(a.description.length > 800);
    assert.deepEqual([a.name, a.code, a.status, a.createdByName, a.balances], [`${tag} A`, "RENT", "Active", `${tag} yes`, []]);
    assert.ok(a.createdAt instanceof Date);
    const b = await A().getExpenseCategoryDetailAction(catB);
    assert.equal(b!.description, "Short B"); assert.equal(b!.code, null);
    assert.equal(await A().getExpenseCategoryDetailAction("no-such-category"), null);
  });
  test("a later edit is visible on the next open (fresh read, not the page's stale row); needs view permission; writes nothing", async (t) => {
    if (!ready) return t.skip(skip);
    token = `${tag}-yes`;
    await prisma.expenseCategory.update({ where: { id: catB }, data: { description: "Edited elsewhere\nsecond line" } });
    assert.equal((await A().getExpenseCategoryDetailAction(catB))!.description, "Edited elsewhere\nsecond line");
    const before = { c: await prisma.expenseCategory.count(), a: await prisma.auditLog.count(), e: await prisma.companyExpense.count() };
    await A().getExpenseCategoryDetailAction(catA);
    assert.deepEqual({ c: await prisma.expenseCategory.count(), a: await prisma.auditLog.count(), e: await prisma.companyExpense.count() }, before);
    token = `${tag}-no`;
    await assert.rejects(A().getExpenseCategoryDetailAction(catA), /permission/i);
  });
});
