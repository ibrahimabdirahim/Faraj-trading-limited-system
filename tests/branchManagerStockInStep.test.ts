// "Branch Manager Daily Report — Stock In step UI correction" (2026-09-23).
//
// Before: Daily Report Step 2 showed the Goods Dispatched form only to "branches:create" holders and
// the "Goods dispatched to this branch / Confirm Received" list to everyone else — i.e. to every
// Branch Manager (ROLE_DEFAULTS gives that role daily-reports:create but no branches:create).
// After: the SAME RecordBranchDispatchForm (Branches → Goods Dispatched) is what a Branch Manager
// sees on Step 2, saving through the SAME createBranchGoodsDispatch/updateBranchGoodsDispatch,
// because those two actions' gate (requireBranchDispatchRecorder) now also accepts
// "daily-reports:create" — the permission the manager already holds — followed by the unchanged
// own-branch check. Nothing else moved: no role default, no wizard step, no form field, no model.
// Server actions need a session, so the gate is proven by source inspection; the data facts
// (draft dispatches never enter the balance, products are real, the maths are the canonical
// helpers) are proven against a real database / the real pure functions.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances } from "../lib/metrics";
import { getDispatchProductOptions } from "../lib/distribution";
import { calculateLineTotal } from "../lib/calc";
import { computeBranchDispatchEffect, applyCurrencySettlementDirection } from "../lib/currencySettlementMath";
import { branchGoodsDispatchAccountSign, storedOpeningBalanceSign } from "../lib/accountSigns";
import { roleDefaultMap, ROLE_DEFAULTS } from "../lib/permissionTypes";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; }
});
after(async () => { await prisma.$disconnect(); });

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const actions = read("app/actions.ts");
const wizard = read("components/daily-reports/ReportWizard.tsx");
const form = read("components/branches/accounts/RecordBranchDispatchForm.tsx");
const between = (src: string, from: string, to: string) => { const s = src.indexOf(from); assert.ok(s >= 0, from); const e = src.indexOf(to, s + from.length); return src.slice(s, e < 0 ? undefined : e); };
const helper = between(actions, "async function requireBranchDispatchRecorder(", "export async function createBranchGoodsDispatch(");
const createFn = between(actions, "export async function createBranchGoodsDispatch(", "function branchGoodsDispatchSnapshot");
const updateFn = between(actions, "export async function updateBranchGoodsDispatch(", "\nexport async function ");
const ctxFn = between(actions, "export async function getDailyReportDispatchFormContext(", "// Daily Report Step 2 (\"Stock Receipts\")");

describe("1-3: a Branch Manager's Step 2 is the existing Goods Dispatched form, not the Confirm Received list", () => {
  test("1: the Branch Manager opens the one existing wizard (daily-reports:create by role default; NewReportButton → openReportWizard; ReportWizard mounted in the layout)", () => {
    const bm = roleDefaultMap("branch_manager");
    assert.equal(bm["daily-reports"].create, true);
    assert.deepEqual([...(ROLE_DEFAULTS.branch_manager.branches ?? [])], ["view"], "no branches:create was granted — ROLE_DEFAULTS untouched");
    assert.match(read("components/daily-reports/NewReportButton.tsx"), /openReportWizard\(branchId\)/);
    assert.match(read("app/(app)/layout.tsx"), /<ReportWizard branches=\{branches\} tz=\{tz\} \/>/);
    assert.match(read("components/branch-manager/BranchDailyReportsTable.tsx"), /openReportWizard\(branchId\)/);
  });
  test("2: getDailyReportDispatchFormContext returns canDispatch for a daily-reports:create user on their own branch — the wizard then mounts RecordBranchDispatchForm", () => {
    assert.match(ctxFn, /requirePermission\("daily-reports", "create"\)/);
    assert.doesNotMatch(ctxFn, /hasPermission\(user\.id, "branches", "create"\)/, "the old branches:create denial is gone");
    assert.match(ctxFn, /if \(await checkBranchAccess\(user\.id, user\.roleRef\?\.key, branchId\)\) return denied;/, "foreign branch still denied");
    assert.match(ctxFn, /return \{ canDispatch: true as const, products, canCreateProduct, existing \};/);
    assert.match(wizard, /dispatchContext\.canDispatch\) \{\s*setAdvancing\(true\);\s*const ok = await dispatchFormRef\.current\?\.submit\(\)/, "Continue saves through the embedded form");
    assert.match(wizard, /<RecordBranchDispatchForm\s+key=\{dispatchKey\} ref=\{dispatchFormRef\}/);
  });
  test("3: the Confirm Received list is only reachable when canDispatch is false — which for the manager's own branch no longer happens; the component and its actions are untouched", () => {
    assert.match(wizard, /!dispatchContext\.canDispatch \? \(\s*<DispatchReceiptConfirm/);
    const denials = ctxFn.match(/return denied;/g) ?? [];
    assert.equal(denials.length, 2, "only missing branch/date and a foreign branch deny the form");
    const confirmUi = read("components/daily-reports/DispatchReceiptConfirm.tsx");
    assert.match(confirmUi, /Goods dispatched to this branch/); assert.match(confirmUi, /Confirm Received/);
    assert.match(between(actions, "export async function confirmBranchGoodsDispatchReceipt(", "\nexport async function "), /requirePermission\("daily-reports", "create"\)/);
  });
});

describe("4-5: the branch is the manager's own — pre-selected, locked, and enforced server-side", () => {
  test("4: the wizard pre-selects the single authorized branch and the embedded form's Branch/Date fields are disabled", () => {
    assert.match(wizard, /<select className="field" style=\{\{ marginBottom: 16 \}\} value=\{branchId\} disabled=\{branches\.length <= 1\}/);
    assert.match(form, /<select className="field" value=\{branchId\} disabled=\{!!embedded\}/);
    assert.match(form, /<input type="date" className="field num" value=\{date\} disabled=\{!!embedded\}/);
    assert.match(wizard, /embedded=\{\{ branchId, date, onSaved: setDispatchSummary \}\}/);
    assert.match(read("app/(app)/layout.tsx"), /prisma\.branch\.findMany\(\{ where: \{ type: "branch", active: true, \.\.\.branchIdWhere\(access\) \}/, "the wizard's branch list is already scoped to the user's access");
  });
  test("5: another branch cannot be targeted — create/update/context all run checkBranchAccess on the server; a daily-reports-only recorder may edit only their own draft", () => {
    assert.match(createFn, /requireBranchDispatchRecorder\("create"\)/); assert.match(createFn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, v\.branch\.id\)/);
    assert.match(updateFn, /requireBranchDispatchRecorder\("edit"\)/); assert.match(updateFn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, existing\.branchId\)/); assert.match(updateFn, /checkBranchAccess\(user\.id, user\.roleRef\?\.key, v\.branch\.id\)/);
    assert.match(updateFn, /if \(viaDailyReport && existing\.createdById !== user\.id\) return \{ ok: false/);
    assert.match(updateFn, /if \(!\["draft", "rejected"\]\.includes\(existing\.status\)\) return \{ ok: false/, "approved dispatches still cannot be edited");
    assert.match(helper, /if \(await hasPermission\(user\.id, "branches", action\)\) return \{ user, viaDailyReport: false \};/);
    assert.match(helper, /if \(await hasPermission\(user\.id, "daily-reports", "create"\)\) return \{ user, viaDailyReport: true \};/);
    assert.match(helper, /throw new Error\("You do not have permission to do this\."\);/, "anyone else is rejected exactly as before");
    assert.match(ctxFn, /where: \{ branchId, date: parseBusinessDate\(date\), status: "draft", createdById: user\.id \}/, "reopen finds only the user's OWN draft");
  });
});

describe("6-12: real balance, real products, canonical maths, currency and notes — all the existing form's own", () => {
  test("6: CURRENT OUTSTANDING BALANCE comes from getBranchGoodsBalanceForForm → getBranchGoodsBalanceOnly (canonical fold); a DRAFT dispatch never changes it", async (t) => {
    assert.match(form, /getBranchGoodsBalanceForForm/);
    assert.match(between(actions, "export async function getBranchGoodsBalanceForForm(", "\nexport async function "), /getBranchGoodsBalanceOnly\(branchId\)/);
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await prisma.branch.create({ data: { name: `[test] stock-in ${uniq()}`, type: "branch" } });
    try {
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: storedOpeningBalanceSign() * 1_000_000, amountUsd: 0, effectiveDate: new Date("2026-09-01"), convention: "legacy" } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: new Date("2026-09-05"), totalValue: 2_000_000, currency: "CDF", status: "approved", exchangeRate: null } });
      const before = await getBranchGoodsBalanceOnly(b.id);
      // What a Branch Manager's Step 2 creates: a DRAFT — visible to Admin under Goods Dispatched, no accounting effect yet.
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: new Date("2026-09-06"), totalValue: 999_999, currency: "CDF", status: "draft", exchangeRate: null } });
      const afterDraft = await getBranchGoodsBalanceOnly(b.id);
      assert.equal(afterDraft.balanceCdf, before.balanceCdf, "draft excluded from the fold");
      const [row] = await getBranchesWithGoodsBalances([b.id], undefined, true);
      assert.equal(row.balanceCdf, before.balanceCdf, "same figure the Branch list / statement / dashboard show");
      assert.notEqual(before.balanceCdf, 0);
    } finally {
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: b.id } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: b.id } });
      await prisma.branch.delete({ where: { id: b.id } });
    }
  });
  test("7: product lookup is the real product table (getDispatchProductOptions, via the wizard context) — no mock list", async (t) => {
    assert.match(ctxFn, /getDispatchProductOptions\(\)/);
    assert.match(wizard, /products=\{dispatchContext\.products\}/);
    assert.match(form, /<ProductQuickEntry\s+products=\{productList\}/);
    if (!dbAvailable) return t.skip(dbSkipReason);
    const p = await prisma.product.create({ data: { name: `[test] product ${uniq()}`, unit: "Unit", baseCost: 1234, currency: "CDF", status: "Active" } });
    try {
      const opts = await getDispatchProductOptions();
      const mine = opts.find((o) => o.id === p.id);
      assert.ok(mine); assert.equal(mine.name, p.name); assert.equal(mine.baseCost, 1234);
    } finally { await prisma.product.delete({ where: { id: p.id } }); }
  });
  test("8-9: Qty × Unit Price per row and Total Goods Dispatched both use lib/calc's calculateLineTotal (client) and the action re-derives the same total (server)", () => {
    assert.equal(calculateLineTotal(40, 50_000), 2_000_000);
    assert.equal(calculateLineTotal(2.5, 1_000), 2_500);
    assert.match(form, /const rowTotal = calculateLineTotal\(parseQty\(l\.quantity\), parseNum\(l\.unitPrice\)\);/);
    assert.match(form, /const totalValue = validLines\.reduce\(\(a, l\) => a \+ calculateLineTotal\(parseQty\(l\.quantity\), parseNum\(l\.unitPrice\)\), 0\);/);
    assert.match(actions, /const totalValue = lines\.reduce\(\(a, l\) => a \+ calculateLineTotal\(l\.quantity, l\.unitPrice\), 0\);/, "server-side total, the sole authoritative calculation");
  });
  test("10: New Outstanding Balance (CDF/USD) = computeBranchDispatchEffect over the canonical sign — the form's existing preview, updated live", () => {
    const before = { cdf: 10_000_000, usd: 100 };
    const applied = applyCurrencySettlementDirection(2_000_000, 0, "both", null);
    const eff = computeBranchDispatchEffect(before.cdf, before.usd, applied);
    assert.equal(eff.afterCdf, before.cdf + branchGoodsDispatchAccountSign() * 2_000_000);
    assert.equal(eff.afterUsd, before.usd);
    assert.match(form, /const dispatchEffect = balance \? computeBranchDispatchEffect\(balance\.balanceCdf, balance\.balanceUsd, dispatchApplied\) : null;/);
    assert.match(form, /New Outstanding Balance \(CDF\)/); assert.match(form, /New Outstanding Balance \(USD\)/);
  });
  test("11-12: currency select (CDF/USD) with the existing convertOneWay rate handling; Notes textarea saved as the dispatch's notes", () => {
    assert.match(form, /<select className="field" value=\{currency\} onChange=\{\(e\) => handleCurrencyChange\(e\.target\.value\)\}><option>CDF<\/option><option>USD<\/option><\/select>/);
    assert.match(form, /convertOneWay\(totalValue, currency as "CDF" \| "USD", rateNum \|\| null\)/);
    assert.match(form, /<textarea className="field" rows=\{2\} value=\{notes\} onChange=\{\(e\) => setNotes\(e\.target\.value\)\} \/>/);
    assert.match(createFn, /notes: input\.notes \|\| ""/);
  });
});

describe("13-17: wizard flow, existing action, existing screens", () => {
  test("13-14: Back returns to the previous step; Continue on Step 2 saves the dispatch then advances to Step 3 'Branch Payment'", () => {
    assert.match(wizard, /<button className="btn" onClick=\{\(\) => setStep\(\(s\) => Math\.max\(0, s - 1\)\)\}/);
    assert.match(wizard, /const STEP_LABELS = \["Setup", "Stock In", "Branch Payment", "Expenses", "Review"\];/);
    assert.match(wizard, /if \(!ok\) return;\s*\}\s*\}\s*if \(step === 2\)/);
    assert.match(wizard, /setStep\(\(s\) => Math\.min\(4, s \+ 1\)\)/);
    assert.match(wizard, /Step \{step \+ 1\} of 5/);
  });
  test("15: the existing BranchGoodsDispatch model and actions are the only creation path — no Branch Manager dispatch model, action or form", () => {
    assert.match(form, /const res = target \? await updateBranchGoodsDispatch\(\{ id: target\.id, version: target\.version, \.\.\.input \}\) : await createBranchGoodsDispatch\(input\);/);
    const schema = read("database/prisma/schema.prisma");
    assert.doesNotMatch(schema, /model BranchManagerGoodsDispatch|model DailyReportGoodsDispatch/);
    assert.doesNotMatch(actions, /export async function createBranchManager|export async function createDailyReportGoodsDispatch/);
    assert.ok(!fs.existsSync(path.join(__dirname, "..", "components/branch-manager")) || !fs.readdirSync(path.join(__dirname, "..", "components/branch-manager")).some((f) => /Dispatch|Wizard/i.test(f)));
    assert.match(createFn, /recentSubmitWindow\(\)/); assert.match(createFn, /DUPLICATE_SUBMIT_ERROR/);
  });
  test("16: the standalone Branches → Goods Dispatched screen is unchanged — its Record button is still gated by branches:create and the form's own trigger/footer markup is intact", () => {
    const page = read("app/(app)/branches/accounts/dispatch/page.tsx");
    assert.match(page, /hasPermission\(user\.id, "branches", "create"\)/);
    assert.match(form, /<button className="btn btn-primary" onClick=\{\(\) => setOpen\(true\)\}><Icon name="plus" className="ico" size=\{16\} \/>Goods Dispatch<\/button>/);
    assert.match(form, /\{saving \? "Saving…" : editing \? "Save changes" : "Save as draft"\}/);
    assert.match(form, /const title = <><Icon name="truck" size=\{20\} stroke=\{2\} \/><h3>\{editing && !embedded \? "Edit Goods Dispatch" : "Goods Dispatched"\}<\/h3><\/>;/);
  });
  test("17: Admin path is exactly as before — branches:create/edit is checked FIRST and an admin is never restricted to their own drafts", () => {
    assert.ok(helper.indexOf('hasPermission(user.id, "branches", action)') < helper.indexOf('hasPermission(user.id, "daily-reports", "create")'));
    assert.match(helper, /return \{ user, viaDailyReport: false \};/);
    const wizardCode = code("components/daily-reports/ReportWizard.tsx");
    assert.doesNotMatch(wizardCode, /createBranchGoodsDispatch|branch_manager|roleKey/, "the wizard itself is role-agnostic and untouched");
  });
});
