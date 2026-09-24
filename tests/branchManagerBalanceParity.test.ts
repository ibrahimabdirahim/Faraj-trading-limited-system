// "Fix Branch Manager Daily Report balance parity" (2026-09-23).
//
// Admin and Branch Manager open the SAME ReportWizard; its Step 2 embeds the SAME
// RecordBranchDispatchForm and its Step 3 renders the SAME Branch Payment banner. Both read the
// live Outstanding Balance through ONE server action, getBranchGoodsBalanceForForm →
// getBranchGoodsBalanceOnly (the canonical fold), and compute the "after" figures with the ONE
// currencySettlementMath helper each. There is no Branch Manager balance code anywhere.
//
// Root cause of "…" / missing banner: that action was gated on "branches:view" only; both callers
// swallow a rejected promise (`.catch(err => { if (isNextRedirectError(err)) throw err; })`), so a
// Branch Manager account without the Branches-module grant never received a balance. The gate now
// also accepts "daily-reports:create" (the wizard's own permission — same precedent as
// requireBranchDispatchRecorder); own-branch scoping (canAccessBranch) is unchanged.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, foldBranchGoodsBalance } from "../lib/metrics";
import { getBranchAccess, canAccessBranch } from "../lib/branchAccess";
import { getEffectivePermissions } from "../lib/permissions";
import { computeBranchDispatchEffect, computeBranchPaymentEffect, applyCurrencySettlementDirection, deriveBranchPaymentFlowDirection } from "../lib/currencySettlementMath";
import { branchGoodsDispatchAccountSign, branchPaymentAccountSign, storedOpeningBalanceSign } from "../lib/accountSigns";
import { calculateLineTotal } from "../lib/calc";
import { roleDefaultMap } from "../lib/permissionTypes";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg}: ${a} vs ${b}`);
const actions = read("app/actions.ts");
const wizard = read("components/daily-reports/ReportWizard.tsx");
const form = read("components/branches/accounts/RecordBranchDispatchForm.tsx");
const between = (src: string, from: string, to: string) => { const s = src.indexOf(from); assert.ok(s >= 0, from); const e = src.indexOf(to, s + from.length); return src.slice(s, e < 0 ? undefined : e); };
const balanceAction = between(actions, "export async function getBranchGoodsBalanceForForm(", "\nexport async function ");
const helper = between(actions, "async function requireBranchDispatchRecorder(", "export async function createBranchGoodsDispatch(");

type Fx = { branchIds: string[]; userIds: string[] };
async function makeBranch(f: Fx, name: string) { const b = await prisma.branch.create({ data: { name: `[test] ${name} ${uniq()}`, type: "branch" } }); f.branchIds.push(b.id); return b; }
async function makeUser(f: Fx, roleKey: string, branchIds: string[], overrides: { module: string; action: string; allowed: boolean }[] = []) {
  const role = await prisma.role.upsert({ where: { key: roleKey }, update: {}, create: { key: roleKey, name: roleKey } });
  const u = uniq();
  const user = await prisma.user.create({ data: { name: `[test] user ${u}`, email: `test-${u}@example.invalid`, username: `test${u}`, passwordHash: "x", roleId: role.id, branches: { create: branchIds.map((branchId) => ({ branchId })) }, permissions: { create: overrides } } });
  f.userIds.push(user.id); return user;
}
async function cleanup(f: Fx) {
  await prisma.branchPayment.deleteMany({ where: { branchId: { in: f.branchIds } } });
  await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: f.branchIds } } });
  await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: f.branchIds } } });
  await prisma.user.deleteMany({ where: { id: { in: f.userIds } } });
  await prisma.branch.deleteMany({ where: { id: { in: f.branchIds } } });
}
async function seed(f: Fx, b: { id: string }) {
  await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: storedOpeningBalanceSign() * 20_000_000, amountUsd: storedOpeningBalanceSign() * 9_000, effectiveDate: new Date("2026-09-01"), convention: "legacy" } });
  await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: new Date("2026-09-05"), totalValue: 3_000_000, currency: "CDF", status: "approved", exchangeRate: null } });
  await prisma.branchPayment.create({ data: { branchId: b.id, date: new Date("2026-09-07"), amountCdf: 1_454_043, amountUsd: 0, settlementDirection: "both", flowDirection: "branch_to_us", exchangeRate: null, status: "approved", locked: true } });
}

describe("ONE data path — Admin Step 2/3 and Branch Manager Step 2/3 read the same action and the same fold", () => {
  test("Step 2 (embedded RecordBranchDispatchForm) and Step 3 (wizard banner) both call getBranchGoodsBalanceForForm(branchId); the action reads getBranchGoodsBalanceOnly (fold) + the company exchange rate", () => {
    assert.match(form, /getBranchGoodsBalanceForForm\(branchId\)/); assert.equal(form.match(/getBranchGoodsBalanceForForm\(/g)?.length, 1);
    assert.match(wizard, /getBranchGoodsBalanceForForm\(branchId\)/); assert.equal(wizard.match(/getBranchGoodsBalanceForForm\(/g)?.length, 1);
    assert.match(balanceAction, /Promise\.all\(\[getBranchGoodsBalanceOnly\(branchId\), getCurrentExchangeRate\(\)\]\)/);
    assert.doesNotMatch(wizard, /branch_manager|roleKey|isBranchManager/, "no role branching in the wizard");
    assert.doesNotMatch(read("lib/branchManagerDashboard.ts") + read("lib/branchManagerAccess.ts"), /BalanceForForm|OutstandingBalance\(|calculateBranchManager/, "no Branch Manager balance code");
  });
  test("root cause + fix: the action's gate is branches:view OR daily-reports:create (requireBranchDispatchRecorder('view')); own-branch scoping unchanged; both callers still swallow a rejection, so the gate is what must admit the wizard's user", () => {
    assert.match(balanceAction, /const \{ user \} = await requireBranchDispatchRecorder\("view"\);/);
    assert.doesNotMatch(balanceAction, /requirePermission\("branches", "view"\)/);
    assert.match(balanceAction, /if \(!canAccessBranch\(access, branchId\)\) return \{ balanceCdf: 0, balanceUsd: 0, currentRate: null \};/);
    assert.match(helper, /action: "view" \| "create" \| "edit"/); assert.match(helper, /hasPermission\(user\.id, "branches", action\)/); assert.match(helper, /hasPermission\(user\.id, "daily-reports", "create"\)/);
    assert.match(form, /\.catch\(\(err\) => \{ if \(isNextRedirectError\(err\)\) throw err; \}\);/);
    assert.match(wizard, /\.catch\(\(err\) => \{ if \(isNextRedirectError\(err\)\) throw err; \}\);/);
    assert.match(form, /const balanceLoading = open && !!branchId && !balance;/, "'…' is this loading state — it never resolves when the action rejects");
    assert.match(wizard, /\{balance && \(\s*<section className="ws-balance"/, "the Step 3 balance band renders only once the balance arrives");
  });
  test("the SAME numbers: for the same branch, getBranchGoodsBalanceOnly = getBranchesWithGoodsBalances = a raw fold (what Admin sees is what the Branch Manager sees); Branch Manager access resolves to that branch", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const f: Fx = { branchIds: [], userIds: [] };
    try {
      const b = await makeBranch(f, "parity"); await seed(f, b);
      const only = await getBranchGoodsBalanceOnly(b.id);
      const [row] = await getBranchesWithGoodsBalances([b.id], undefined, true);
      const [disp, pay, opening] = await Promise.all([prisma.branchGoodsDispatch.findMany({ where: { branchId: b.id } }), prisma.branchPayment.findMany({ where: { branchId: b.id } }), prisma.branchGoodsOpeningBalance.findFirst({ where: { branchId: b.id } })]);
      const fold = foldBranchGoodsBalance(disp, pay, opening, [], [], [], []);
      near(only.balanceCdf, row.balanceCdf, "cdf vs list"); near(only.balanceUsd, row.balanceUsd, "usd vs list");
      near(only.balanceCdf, fold.balanceCdf, "cdf vs fold"); near(only.balanceUsd, fold.balanceUsd, "usd vs fold");
      assert.notEqual(only.balanceCdf, 0); assert.notEqual(only.balanceUsd, 0);
      // Branch Manager with the role default (branches:view present) and one WITHOUT it (per-user override off): both are admitted by the new gate's two branches, both scoped to their own branch.
      const bm = await makeUser(f, "branch_manager", [b.id]);
      const bmNoBranches = await makeUser(f, "branch_manager", [b.id], [{ module: "branches", action: "view", allowed: false }]);
      const other = await makeBranch(f, "other");
      for (const u of [bm, bmNoBranches]) {
        const perms = await getEffectivePermissions(u.id);
        assert.ok(perms.branches.view || perms["daily-reports"].create, "admitted by the gate");
        assert.equal(perms["daily-reports"].create, true);
        const access = await getBranchAccess(u.id, "branch_manager");
        assert.equal(canAccessBranch(access, b.id), true); assert.equal(canAccessBranch(access, other.id), false, "another branch → the action returns zeros, never that branch's balance");
      }
      const bmNo = await getEffectivePermissions(bmNoBranches.id); assert.equal(bmNo.branches.view, false, "this is the account shape that used to get '…'");
      assert.equal(roleDefaultMap("branch_manager").branches.view, true, "role default unchanged");
    } finally { await cleanup(f); }
  });
});

describe("Step 2 — live Total Goods Dispatched / New Outstanding Balance are the form's own existing maths (computeBranchDispatchEffect), recalculated on add / edit / remove", () => {
  test("add a product, edit it, add another, remove one — each state equals the canonical helpers, CDF and USD", () => {
    const before = { cdf: 21_545_957, usd: 9_408.71 };
    const lines = (ls: [number, number][]) => ls.reduce((a, [q, p]) => a + calculateLineTotal(q, p), 0);
    const after = (total: number) => computeBranchDispatchEffect(before.cdf, before.usd, applyCurrencySettlementDirection(total, 0, "both", null));
    const s = branchGoodsDispatchAccountSign();
    let total = lines([[10, 50_000]]); let eff = after(total);
    assert.equal(total, 500_000); assert.equal(eff.afterCdf, before.cdf + s * 500_000); assert.equal(eff.afterUsd, before.usd, "a CDF-only dispatch with no rate leaves USD as is");
    total = lines([[12, 50_000]]); eff = after(total);
    assert.equal(total, 600_000); assert.equal(eff.afterCdf, before.cdf + s * 600_000);
    total = lines([[12, 50_000], [3, 100_000]]); eff = after(total);
    assert.equal(total, 900_000); assert.equal(eff.afterCdf, before.cdf + s * 900_000);
    total = lines([[3, 100_000]]); eff = after(total);
    assert.equal(total, 300_000); assert.equal(eff.afterCdf, before.cdf + s * 300_000);
    // USD dispatch with a stored rate converts through the same currencySettlementMath ("both").
    const usdEff = computeBranchDispatchEffect(before.cdf, before.usd, applyCurrencySettlementDirection(0, 100, "both", 2850));
    assert.equal(usdEff.afterUsd, before.usd + s * 100); assert.equal(usdEff.afterCdf, before.cdf + s * 285_000);
    assert.match(form, /const totalValue = validLines\.reduce\(\(a, l\) => a \+ calculateLineTotal\(parseQty\(l\.quantity\), parseNum\(l\.unitPrice\)\), 0\);/);
    assert.match(form, /const dispatchApplied = applyCurrencySettlementDirection\(currency === "CDF" \? totalValue : 0, currency === "USD" \? totalValue : 0, "both", rateNum \|\| null\);/);
    assert.match(form, /const dispatchEffect = balance \? computeBranchDispatchEffect\(balance\.balanceCdf, balance\.balanceUsd, dispatchApplied\) : null;/);
    assert.doesNotMatch(form, /Math\.abs\(/, "no sign hiding");
  });
});

describe("Step 3 — the banner and the 'Balance After Payment' preview are the wizard's own existing maths (computeBranchPaymentEffect)", () => {
  test("banner shows the fetched balance; entering CDF / USD / rate previews through the canonical payment effect; validation unchanged", () => {
    assert.match(wizard, /<span>CDF<\/span><b className="num">\{fmt\(balance\.balanceCdf\)\}<\/b>[\s\S]*<span>USD<\/span><b className="num">\$\{fmt\(balance\.balanceUsd, 2\)\}<\/b>/, "same values, design-system tiles");
    assert.match(wizard, /const effect = balance && hasPayment \? computeBranchPaymentEffect\(balance\.balanceCdf, balance\.balanceUsd, cdfVal, usdVal, rateVal \|\| null\) : null;/);
    assert.match(wizard, /Balance After Payment \(CDF\)/); assert.match(wizard, /Balance After Payment \(USD\)/);
    assert.match(wizard, /if \(rateVal <= 0\) return "Enter the exchange rate\.";/);
    const before = { cdf: 21_545_957, usd: 9_408.71 };
    const s = branchPaymentAccountSign(deriveBranchPaymentFlowDirection());
    const e1 = computeBranchPaymentEffect(before.cdf, before.usd, 1_000_000, 0, 2850);
    assert.equal(e1.afterCdf, before.cdf + s * 1_000_000); near(e1.afterUsd, before.usd + s * (1_000_000 / 2850), "CDF payment converts to USD at the entered rate");
    const e2 = computeBranchPaymentEffect(before.cdf, before.usd, 0, 100, 2850);
    near(e2.afterUsd, before.usd + s * 100, "usd"); assert.equal(e2.afterCdf, before.cdf + s * 285_000);
    assert.doesNotMatch(wizard, /Math\.abs\(/);
  });
});

describe("Branch lock and server-side branch access are unchanged", () => {
  test("Step 1 locks the single authorized branch; the embedded form disables Branch/Date; the balance action re-derives access from the session and ignores any other id", () => {
    assert.match(wizard, /value=\{branchId\} disabled=\{branches\.length <= 1\}/);
    assert.match(form, /<select className="field" value=\{branchId\} disabled=\{!!embedded\}/);
    assert.match(balanceAction, /const access = await getBranchAccess\(user\.id, user\.roleRef\?\.key\);/);
    assert.match(read("app/(app)/layout.tsx"), /prisma\.branch\.findMany\(\{ where: \{ type: "branch", active: true, \.\.\.branchIdWhere\(access\) \}/);
    for (const name of ["createBranchGoodsDispatch", "createDailyReport"]) assert.match(between(actions, `export async function ${name}(`, "\nexport async function "), /checkBranchAccess\(/, name);
  });
});
