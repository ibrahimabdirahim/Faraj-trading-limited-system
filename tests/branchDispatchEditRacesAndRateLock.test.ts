// 2026-10-17 audit fixes, proven against the REAL database (same harness as
// tests/branchManagerWorkflowIntegration.test.ts: real users/sessions, server actions called directly).
//  Defect A — status races on updateBranchGoodsDispatch: the claim matches the exact observed status +
//             version, and every lifecycle action bumps the version, so a stale form can never undo a
//             submission, clear a rejection, or touch an approved/cancelled record.
//  Defect B — the Branch Manager's protected prices convert at the COMPANY exchange rate, which is also
//             snapshotted onto the record; the client's rate is never an input. Same for the settlement path.
import { setSessionToken, restoreNextStub } from "./nextRequestStub";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getCentralStockPrices } from "../lib/distribution";
import { defaultCentralPriceIn } from "../lib/productDefaultPrice";
import { unitCostInCurrency } from "../lib/goodsSettlementTotals";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const A = () => require("../app/actions") as typeof import("../app/actions");

let dbAvailable = false; let skipReason = "database not reachable";
const tag = `[test] races ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const started = new Date();
const COMPANY_RATE = 2_500; // FC per $ — deliberately unlike anything a client sends below
type Fx = { branch: { id: string; name: string }; managerId: string; adminId: string; productId: string; productName: string; rateId: string; hq: number };
let fx: Fx | null = null;
const STALE = "This record was updated by another user. Please refresh and review the latest changes before saving.";

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skipReason = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { skipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  dbAvailable = true;
  const branch = await prisma.branch.create({ data: { name: `${tag} branch`, type: "branch" } });
  const bmRole = await prisma.role.findUniqueOrThrow({ where: { key: "branch_manager" } });
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { key: "general_admin" } });
  const manager = await prisma.user.create({ data: { name: `${tag} manager`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-m@test.invalid`, passwordHash: "x", roleId: bmRole.id, allBranches: false, branches: { create: [{ branchId: branch.id }] } } });
  const admin = await prisma.user.create({ data: { name: `${tag} admin`, email: `${tag.replace(/[^a-z0-9]/gi, "")}-a@test.invalid`, passwordHash: "x", roleId: adminRole.id, allBranches: true } });
  for (const u of [manager, admin]) await prisma.session.create({ data: { token: `${tag}-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const central = await prisma.branch.findFirstOrThrow({ where: { type: "warehouse", active: true }, orderBy: { sortOrder: "asc" } });
  const product = await prisma.product.create({ data: { name: `${tag} cement`, baseCost: 24_000, currency: "CDF", unit: "bags", status: "Active" } });
  await prisma.stockReceipt.create({ data: { branchId: central.id, productId: product.id, quantity: 60, date: new Date("2026-09-20T00:00:00.000Z") } });
  // The company's current rate — the latest row of the append-only timeline (removed again in after()).
  const rate = await prisma.exchangeRate.create({ data: { rate: COMPANY_RATE, effectiveAt: new Date(), notes: `${tag}`, createdById: admin.id } });
  const hq = (await getCentralStockPrices()).get(product.id)?.unitCost;
  assert.ok(hq && hq > 0, "fixture product carries a Central price");
  fx = { branch, managerId: manager.id, adminId: admin.id, productId: product.id, productName: product.name, rateId: rate.id, hq: hq! };
});
after(async () => {
  restoreNextStub();
  if (fx) {
    await prisma.branchGoodsSettlement.deleteMany({ where: { branchId: fx.branch.id } });
    await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: fx.branch.id } });
    await prisma.stockMovement.deleteMany({ where: { productId: fx.productId } });
    await prisma.stockReceipt.deleteMany({ where: { productId: fx.productId } });
    await prisma.product.deleteMany({ where: { id: fx.productId } });
    await prisma.exchangeRate.deleteMany({ where: { id: fx.rateId } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [fx.managerId, fx.adminId] } } });
    await prisma.notification.deleteMany({ where: { createdAt: { gte: started }, OR: [{ userId: fx.managerId }, { userId: fx.adminId }] } });
    await prisma.session.deleteMany({ where: { userId: { in: [fx.managerId, fx.adminId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [fx.managerId, fx.adminId] } } });
    await prisma.branch.deleteMany({ where: { id: fx.branch.id } });
  }
  await prisma.$disconnect();
});
const asManager = () => setSessionToken(`${tag}-${fx!.managerId}`);
const asAdmin = () => setSessionToken(`${tag}-${fx!.adminId}`);
const load = (id: string) => prisma.branchGoodsDispatch.findUniqueOrThrow({ where: { id }, include: { lines: true } });
// Each test creates its dispatch with a DISTINCT quantity: the create action's duplicate-submit window keys
// on branch/date/currency/totalValue, so identical totals within a few seconds would be refused as a double submit.
const draftInput = (qty: number, note: string) => ({ branchId: fx!.branch.id, date: "2026-09-23", currency: "CDF", notes: `${tag} ${note}`, exchangeRate: COMPANY_RATE, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: qty, unitPrice: 1_000 }] });
const edit = (id: string, version: number, qty: number, note: string) => A().updateBranchGoodsDispatch({ ...draftInput(qty, note), id, version });
const err = (r: unknown) => (r as { error?: string }).error ?? "";
const idOf = (r: { ok: boolean; id?: string; error?: string }) => { assert.equal(r.ok, true, r.error); return r.id!; };

describe("Defect A — status races: the claim matches the observed status + version; every lifecycle action bumps the version", () => {
  test("1–3: draft, submitted and rejected dispatches are editable in place; a submitted one stays submitted; a knowingly edited rejected one returns to draft (the designed resubmit path)", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const created = await A().createBranchGoodsDispatch(draftInput(2, "a"));
    assert.equal(created.ok, true, err(created)); const id = (created as { id: string }).id;
    let d = await load(id); assert.deepEqual([d.status, d.version], ["draft", 1]);
    assert.equal((await edit(id, 1, 3, "a")).ok, true); d = await load(id); assert.deepEqual([d.status, d.version, d.lines[0].quantity], ["draft", 2, 3], "1: draft edited in place");
    assert.equal((await A().submitBranchGoodsDispatch(id)).ok, true); d = await load(id); assert.deepEqual([d.status, d.version], ["submitted", 3], "submit bumps the version");
    assert.equal((await edit(id, 3, 4, "a")).ok, true); d = await load(id); assert.deepEqual([d.status, d.version, d.lines[0].quantity, d.submittedAt !== null], ["submitted", 4, 4, true], "2: edited while pending — still pending, no silent status change");
    assert.equal((await A().rejectBranchGoodsDispatch(id, "wrong qty")).ok, true); d = await load(id); assert.deepEqual([d.status, d.version, d.rejectionReason], ["rejected", 5, "wrong qty"], "reject bumps the version");
    assert.equal((await edit(id, 5, 5, "a")).ok, true); d = await load(id);
    assert.deepEqual([d.status, d.version, d.lines[0].quantity, d.rejectedById, d.rejectionReason], ["draft", 6, 5, null, ""], "3: a rejected record edited BY A FORM THAT SAW THE REJECTION returns to draft for resubmission (pre-existing designed transition, never silent)");
    assert.equal(await prisma.branchGoodsDispatch.count({ where: { notes: `${tag} a` } }), 1, "always the same record");
  });
  test("4: a draft submitted after the form was opened — the stale save is refused and the submission stands", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = idOf(await A().createBranchGoodsDispatch(draftInput(6, "b")));
    const formVersion = (await load(id)).version; // the editor's form holds this
    assert.equal((await A().submitBranchGoodsDispatch(id)).ok, true); // someone else submits
    const stale = await edit(id, formVersion, 9, "b");
    assert.deepEqual(stale, { ok: false, error: STALE });
    const d = await load(id); assert.deepEqual([d.status, d.lines[0].quantity], ["submitted", 6], "the submission is NOT undone to draft, the stale content is NOT written");
  });
  test("5: a submitted dispatch rejected after the form was opened — the stale save is refused and the rejection stands", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = idOf(await A().createBranchGoodsDispatch(draftInput(7, "c")));
    assert.equal((await A().submitBranchGoodsDispatch(id)).ok, true);
    const formVersion = (await load(id)).version; // form opened on the submitted record
    assert.equal((await A().rejectBranchGoodsDispatch(id, "no")).ok, true); // approver rejects meanwhile
    const stale = await edit(id, formVersion, 9, "c");
    assert.deepEqual(stale, { ok: false, error: STALE });
    const d = await load(id); assert.deepEqual([d.status, d.rejectionReason, d.lines[0].quantity], ["rejected", "no", 7], "the rejection is NOT cleared, the record does NOT re-enter the queue");
  });
  test("6: a plain version mismatch (someone else's edit) still refuses the older form", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = idOf(await A().createBranchGoodsDispatch(draftInput(8, "d")));
    assert.equal((await edit(id, 1, 10, "d")).ok, true); // version → 2
    assert.deepEqual(await edit(id, 1, 11, "d"), { ok: false, error: STALE });
    assert.equal((await load(id)).lines[0].quantity, 10);
  });
  test("7: approved and cancelled records can't be reopened or overwritten through the update action; approve/unapprove/cancel bump the version too", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const id = idOf(await A().createBranchGoodsDispatch(draftInput(9, "e")));
    assert.equal((await A().submitBranchGoodsDispatch(id)).ok, true);
    const ap = await A().approveBranchGoodsDispatch(id); assert.equal(ap.ok, true, err(ap));
    let d = await load(id); assert.deepEqual([d.status, d.version], ["approved", 3]);
    assert.deepEqual(await edit(id, d.version, 9, "e"), { ok: false, error: "This dispatch is approved and locked. Unapprove it first to make changes." });
    assert.deepEqual(await edit(id, d.version - 1, 9, "e"), { ok: false, error: "This dispatch is approved and locked. Unapprove it first to make changes." });
    assert.equal((await A().unapproveBranchGoodsDispatch(id)).ok, true); d = await load(id); assert.deepEqual([d.status, d.version], ["submitted", 4]);
    assert.equal((await A().cancelBranchGoodsDispatch(id, "stop")).ok, true); d = await load(id); assert.deepEqual([d.status, d.version], ["cancelled", 5]);
    assert.deepEqual(await edit(id, d.version, 9, "e"), { ok: false, error: "Only draft, submitted or rejected dispatches can be edited." });
    assert.deepEqual([(await load(id)).status, (await load(id)).lines[0].quantity], ["cancelled", 9]);
  });
});

describe("Defect B — a Branch Manager's protected prices use the COMPANY exchange rate, which is snapshotted; the client's rate is never an input", () => {
  test("1–2: cross-currency dispatch — client rate 1 (and a client price) are ignored; stored price = Central price at the company rate, stored exchangeRate = company rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const r = await A().createBranchGoodsDispatch({ branchId: fx!.branch.id, date: "2026-09-23", currency: "USD", notes: `${tag} usd`, exchangeRate: 1, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 2, unitPrice: 1 }] });
    assert.equal(r.ok, true, err(r));
    const d = await load((r as { id: string }).id);
    const expected = defaultCentralPriceIn({ centralUnitCost: fx!.hq, centralCostCurrency: "CDF" }, "USD", COMPANY_RATE)!;
    assert.ok(expected > 0 && expected < fx!.hq, "sanity: a USD price derived from a CDF Central price");
    assert.equal(d.lines[0].unitPrice, expected, "CDF → USD at the company rate, with the shared rounding");
    assert.equal(d.exchangeRate, COMPANY_RATE, "the authoritative rate is snapshotted on the record — never the client's 1");
    assert.equal(d.totalValue, 2 * expected);
    assert.notEqual(d.lines[0].unitPrice, defaultCentralPriceIn({ centralUnitCost: fx!.hq, centralCostCurrency: "CDF" }, "USD", 1), "a manipulated rate of 1 would have inflated the price to the whole CDF figure");
  });
  test("6 + edit: same-currency price is the Central price exactly whatever rate/price the client sends; a manager's quantity edit keeps the stored price and the company rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const r = await A().createBranchGoodsDispatch({ branchId: fx!.branch.id, date: "2026-09-23", currency: "CDF", notes: `${tag} cdf`, exchangeRate: 7, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 3, unitPrice: 1 }] });
    assert.equal(r.ok, true, err(r)); let d = await load((r as { id: string }).id);
    assert.deepEqual([d.lines[0].unitPrice, d.exchangeRate, d.totalValue], [fx!.hq, COMPANY_RATE, 3 * fx!.hq]);
    const e = await A().updateBranchGoodsDispatch({ id: d.id, version: d.version, branchId: fx!.branch.id, date: "2026-09-23", currency: "CDF", notes: `${tag} cdf`, exchangeRate: 999_999, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 4, unitPrice: 123_456 }] });
    assert.equal(e.ok, true, err(e)); d = await load(d.id);
    assert.deepEqual([d.lines[0].quantity, d.lines[0].unitPrice, d.exchangeRate, d.totalValue], [4, fx!.hq, COMPANY_RATE, 4 * fx!.hq], "quantity is the manager's; price and rate are Head Office's");
    // Re-expressing the dispatch in the other currency: the stored CDF figure is NOT carried over as a USD
    // number — every line is priced afresh from Central at the company rate.
    const c = await A().updateBranchGoodsDispatch({ id: d.id, version: d.version, branchId: fx!.branch.id, date: "2026-09-23", currency: "USD", notes: `${tag} cdf`, exchangeRate: 1, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 4, unitPrice: 1 }] });
    assert.equal(c.ok, true, err(c)); d = await load(d.id);
    const usd = defaultCentralPriceIn({ centralUnitCost: fx!.hq, centralCostCurrency: "CDF" }, "USD", COMPANY_RATE)!;
    assert.deepEqual([d.currency, d.lines[0].unitPrice, d.exchangeRate, d.totalValue], ["USD", usd, COMPANY_RATE, 4 * usd], "currency change → repriced from Central at the company rate, never the CDF number under $");
  });
  test("5: settlement — the manager's unit value AND rate are discarded; stored unit value = Central price at the company rate, stored exchangeRate = company rate", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asManager();
    const r = await A().createBranchGoodsSettlement({ branchId: fx!.branch.id, date: "2026-09-24", currency: "USD", notes: `${tag} stl`, amountCdf: 0, amountUsd: 0, exchangeRate: 1, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 2, unitCost: 1 }] });
    assert.equal(r.ok, true, err(r));
    const s = await prisma.branchGoodsSettlement.findUniqueOrThrow({ where: { id: (r as { id: string }).id }, include: { lines: true } });
    const expected = unitCostInCurrency(fx!.hq, "CDF", "USD", COMPANY_RATE)!;
    assert.equal(s.lines[0].unitCost, expected, "server default at the company rate, not the client's 1 or rate 1");
    assert.equal(s.exchangeRate, COMPANY_RATE);
    assert.notEqual(s.lines[0].unitCost, 1); assert.notEqual(s.lines[0].unitCost, fx!.hq);
  });
  test("7: Admin-side behaviour unchanged — an admin's own price and own rate are stored exactly as entered", async (t) => {
    if (!dbAvailable) return t.skip(skipReason);
    asAdmin();
    const r = await A().createBranchGoodsDispatch({ branchId: fx!.branch.id, date: "2026-09-23", currency: "USD", notes: `${tag} admin`, exchangeRate: 1, lines: [{ productId: fx!.productId, productName: fx!.productName, quantity: 1, unitPrice: 7 }] });
    assert.equal(r.ok, true, err(r)); const d = await load((r as { id: string }).id);
    assert.deepEqual([d.lines[0].unitPrice, d.exchangeRate, d.totalValue], [7, 1, 7]);
  });
});
