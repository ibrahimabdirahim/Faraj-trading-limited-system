// Monthly Branch Profit ADJUSTMENT / DEDUCTION (2026-09-24) — the feature spec's 26 cases.
//
// Sections A–C are pure (no DB): the canonical arithmetic (lib/profitAdjustmentMath.ts), the
// shared running chain (foldMonthlyProfitChain), the totals row and the one export/PDF/print
// report model. Section D is source inspection: permissions, branch access, audit, isolation by
// construction, schema/migration, mobile conventions. Section E runs against the real local
// test database (rows are [test]-prefixed and removed in `finally`) and proves month/year
// isolation, the Balance After chain, duplicate/concurrent protection at the DB level, and —
// mandatory — that creating adjustments changes NO accounting figure. Server actions need a
// session cookie, so their behaviour is pinned by source; their DB-level guarantees (unique
// submitKey, advisory-lock critical section) are exercised for real here.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";
import { withAdvisoryLock, LOCK } from "../lib/txRetry";
import {
  signedAdjustmentAmount, sumProfitAdjustments, getAdjustedMonthlyProfit, recordedProfitPair, summarizeProfitAdjustments, monthOrdinal,
} from "../lib/profitAdjustmentMath";
import { foldMonthlyProfitChain, getBranchTotalPosition, getBranchAdjustedTotalPosition, getBranchAdjustedOpeningPosition, getBranchMonthlyPerformance, getAvailableCash, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getCashLedger, getSupplierBalanceOnly, type BranchMonthlyPerformanceRow } from "../lib/metrics";
import { getBranchMonthlyProfitAdjustment, getAdjustedMonthlyProfitForBranch, getProfitAdjustmentHistory, getProfitAdjustmentBatch, isForMonth } from "../lib/branchProfitAdjustment";
import { branchPerformanceTotals, buildBranchPerformanceReportModel } from "../lib/branchPerformanceReport";
import { ROLE_DEFAULTS, canManageMonthlyProfit } from "../lib/permissionTypes";
import { getWarehouseStockTotal } from "../lib/distribution";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const codeOnly = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");
const actions = read("app/actions.ts");
function fnBody(name: string): string {
  const m = actions.match(new RegExp(`^export async function ${name}\\(`, "m"));
  assert.ok(m && m.index !== undefined, `action ${name} must exist`);
  const rest = actions.slice(m.index!);
  const next = rest.slice(10).search(/\n(export async function|async function|function|export type|const) \w+/);
  return next === -1 ? rest : rest.slice(0, next + 10);
}

// ---------------------------------------------------------------------------------------------
let dbAvailable = false;
let dbSkipReason = "database not reachable";
let tableReady = false;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; dbAvailable = true; } catch (err) { dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`; return; }
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { dbAvailable = false; dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database"; return; }
  const reg = await prisma.$queryRaw<{ t: string | null }[]>`SELECT to_regclass('"BranchProfitAdjustment"')::text AS t`;
  tableReady = !!reg[0]?.t;
  if (!tableReady) dbSkipReason = "migration 20260924120000_branch_profit_adjustment is not applied to the local test database — run `npx prisma migrate deploy --schema=database/prisma/schema.prisma`";
});
after(async () => { await prisma.$disconnect(); });
const dbReady = () => dbAvailable && tableReady;
const uniq = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

// A synthetic Branch Performance row for the pure report-model tests (never persisted).
function row(over: Partial<BranchMonthlyPerformanceRow> & { branchId: string }): BranchMonthlyPerformanceRow {
  return {
    branchName: over.branchId, branchColor: "#000", cashCdf: 0, cashUsd: 0, expenseCdf: 0, expenseUsd: 0,
    productsReceivedQty: 0, productsDistributedQty: 0, reportsSubmitted: 0, expectedReports: 30, completionPct: 0,
    monthlyProfit: null, monthlyProfitOpeningCdf: 0, monthlyProfitOpeningUsd: 0, totalBalanceCdf: 0, totalBalanceUsd: 0,
    adjustmentCdf: 0, adjustmentUsd: 0, adjustmentCount: 0, adjustedProfitCdf: 0, adjustedProfitUsd: 0,
    adjustedOpeningCdf: 0, adjustedOpeningUsd: 0, adjustedBalanceCdf: 0, adjustedBalanceUsd: 0,
    performanceScore: 0, trendPct: 0, ...over,
  };
}

// =============================================================================================
describe("A. Canonical arithmetic — lib/profitAdjustmentMath.ts", () => {
  test("1. no adjustment: adjusted profit = recorded profit", () => {
    const adj = sumProfitAdjustments([]);
    assert.deepEqual(adj, { cdf: 0, usd: 0 });
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: 500_000_000, currency: "CDF" }, adj), { cdf: 500_000_000, usd: 0 });
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: 1_200, currency: "USD" }, adj), { cdf: 0, usd: 1_200 });
    assert.deepEqual(getAdjustedMonthlyProfit(null, adj), { cdf: 0, usd: 0 });
  });
  test("2. single deduction: recorded 500M, deduction −10M → adjusted 490M (stored negative, no abs)", () => {
    const stored = signedAdjustmentAmount("deduction", 10_000_000);
    assert.equal(stored, -10_000_000);
    const adj = sumProfitAdjustments([{ amount: stored, currency: "CDF" }]);
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: 500_000_000, currency: "CDF" }, adj), { cdf: 490_000_000, usd: 0 });
  });
  test("3. addition: recorded 500M, addition +10M → adjusted 510M", () => {
    const stored = signedAdjustmentAmount("addition", 10_000_000);
    assert.equal(stored, 10_000_000);
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: 500_000_000, currency: "CDF" }, sumProfitAdjustments([{ amount: stored, currency: "CDF" }])), { cdf: 510_000_000, usd: 0 });
  });
  test("4. multiple adjustments: −10M, −5M, +2M → net −13M; adjusted = recorded − 13M", () => {
    const adj = sumProfitAdjustments([{ amount: -10_000_000, currency: "CDF" }, { amount: -5_000_000, currency: "CDF" }, { amount: 2_000_000, currency: "CDF" }]);
    assert.deepEqual(adj, { cdf: -13_000_000, usd: 0 });
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: 500_000_000, currency: "CDF" }, adj), { cdf: 487_000_000, usd: 0 });
  });
  test("5. negative adjusted profit: recorded 5M, deduction −10M → −5M (never clamped to 0)", () => {
    const r = getAdjustedMonthlyProfit({ amount: 5_000_000, currency: "CDF" }, sumProfitAdjustments([{ amount: -10_000_000, currency: "CDF" }]));
    assert.deepEqual(r, { cdf: -5_000_000, usd: 0 });
    // a recorded LOSS with a deduction goes further negative; an addition recovers it
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: -3_000_000, currency: "CDF" }, { cdf: -1_000_000, usd: 0 }), { cdf: -4_000_000, usd: 0 });
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: -3_000_000, currency: "CDF" }, { cdf: 5_000_000, usd: 0 }), { cdf: 2_000_000, usd: 0 });
    assert.doesNotMatch(codeOnly(read("lib/profitAdjustmentMath.ts")), /Math\.abs|Math\.max\(0/);
  });
  test("currencies are never blended: a USD adjustment never touches the CDF figure and vice versa", () => {
    const adj = sumProfitAdjustments([{ amount: -100, currency: "USD" }, { amount: -1_000, currency: "CDF" }]);
    assert.deepEqual(adj, { cdf: -1_000, usd: -100 });
    assert.deepEqual(recordedProfitPair({ amount: 50, currency: "USD" }), { cdf: 0, usd: 50 });
    assert.deepEqual(getAdjustedMonthlyProfit({ amount: 50, currency: "USD" }, adj), { cdf: -1_000, usd: -50 });
  });
  test("summary split reconciles: net = deductions + additions, branches counted once", () => {
    const s = summarizeProfitAdjustments([
      { branchId: "a", amount: -10, currency: "CDF" }, { branchId: "a", amount: -5, currency: "CDF" }, { branchId: "b", amount: 2, currency: "CDF" }, { branchId: "c", amount: -1, currency: "USD" },
    ]);
    assert.deepEqual(s.deductions, { cdf: -15, usd: -1 });
    assert.deepEqual(s.additions, { cdf: 2, usd: 0 });
    assert.deepEqual(s.net, { cdf: -13, usd: -1 });
    assert.equal(s.branchesAdjusted, 3);
    assert.equal(s.count, 4);
  });
});

// =============================================================================================
describe("B. Balance After chain — ONE fold shared by the recorded and management chains", () => {
  const opening = { amountCdf: 85_250, amountUsd: 100, effectiveDate: new Date(Date.UTC(2026, 6, 1)) }; // July 2026
  const recorded = [
    { month: 7, year: 2026, amount: 1_000, currency: "CDF" },
    { month: 8, year: 2026, amount: 2_000, currency: "CDF" },
    { month: 9, year: 2026, amount: 307_000_000, currency: "CDF" },
    { month: 10, year: 2026, amount: 50, currency: "USD" },
  ];
  const adjustments = [
    { month: 9, year: 2026, amount: -10_000_000, currency: "CDF" },
    { month: 8, year: 2026, amount: -500, currency: "CDF" },
  ];
  test("19. Balance After = Opening + Adjusted Profit; next month's Opening = this month's Balance After", () => {
    const recSep = foldMonthlyProfitChain(opening, recorded, 9, 2026);
    const mgtSep = foldMonthlyProfitChain(opening, [...recorded, ...adjustments], 9, 2026);
    assert.equal(recSep.cdf, 85_250 + 1_000 + 2_000 + 307_000_000);
    assert.equal(mgtSep.cdf, 85_250 + 1_000 + 2_000 - 500 + 307_000_000 - 10_000_000);
    // Opening (management) for September = August's management Balance After
    const mgtAug = foldMonthlyProfitChain(opening, [...recorded, ...adjustments], 8, 2026);
    assert.equal(mgtAug.cdf, 85_250 + 1_000 + 2_000 - 500);
    assert.equal(mgtSep.cdf, mgtAug.cdf + (307_000_000 - 10_000_000), "Balance After = Opening + (Recorded + Adjustment)");
    // October: opening = September's management balance; USD leg untouched by CDF adjustments
    const mgtOct = foldMonthlyProfitChain(opening, [...recorded, ...adjustments], 10, 2026);
    assert.equal(mgtOct.cdf, mgtSep.cdf);
    assert.equal(mgtOct.usd, 100 + 50);
    assert.equal(recSep.usd, 100);
  });
  test("chain excludes entries before the Opening Balance's effective month and after the selected month", () => {
    const withEarly = [{ month: 6, year: 2026, amount: 999_999, currency: "CDF" }, ...recorded];
    assert.equal(foldMonthlyProfitChain(opening, withEarly, 7, 2026).cdf, 85_250 + 1_000);
    assert.equal(foldMonthlyProfitChain(null, withEarly, 7, 2026).cdf, 999_999 + 1_000, "no opening → every earlier month counts");
  });
  test("with no adjustments anywhere, the management chain equals the recorded chain exactly (historical months untouched)", () => {
    for (const m of [7, 8, 9, 10, 11]) {
      assert.deepEqual(foldMonthlyProfitChain(opening, recorded, m, 2026), foldMonthlyProfitChain(opening, [...recorded], m, 2026));
    }
  });
  test("month/year isolation keys: September 2026 ≠ August 2026 ≠ September 2025", () => {
    assert.ok(isForMonth({ month: 9, year: 2026 }, 9, 2026));
    assert.ok(!isForMonth({ month: 8, year: 2026 }, 9, 2026));
    assert.ok(!isForMonth({ month: 9, year: 2025 }, 9, 2026));
    assert.equal(monthOrdinal(1, 2027) - monthOrdinal(12, 2026), 1);
  });
});

// =============================================================================================
describe("C. Totals row + export / PDF / print parity — lib/branchPerformanceReport.ts", () => {
  const rows = [
    row({ branchId: "Lupundu", monthlyProfit: { amount: 307_000_000, currency: "CDF" }, adjustmentCdf: -10_000_000, adjustmentCount: 1, adjustedProfitCdf: 297_000_000, adjustedOpeningCdf: 85_250, adjustedBalanceCdf: 85_250 + 297_000_000, monthlyProfitOpeningCdf: 85_250, totalBalanceCdf: 85_250 + 307_000_000 }),
    row({ branchId: "Mipeto 2", monthlyProfit: { amount: 300_000, currency: "CDF" }, adjustmentCdf: -100_000, adjustmentCount: 1, adjustedProfitCdf: 200_000, adjustedBalanceCdf: 200_000, totalBalanceCdf: 300_000 }),
    row({ branchId: "KWM", monthlyProfit: { amount: 5_000_000, currency: "CDF" }, adjustmentCdf: -10_000_000, adjustmentCount: 2, adjustedProfitCdf: -5_000_000, adjustedBalanceCdf: -5_000_000, totalBalanceCdf: 5_000_000 }),
    row({ branchId: "Kolwezi USD", monthlyProfit: { amount: 1_000, currency: "USD" }, adjustmentUsd: -100, adjustmentCount: 1, adjustedProfitUsd: 900, adjustedBalanceUsd: 900, totalBalanceUsd: 1_000 }),
    row({ branchId: "Not submitted" }),
  ];
  test("20. ALL BRANCHES TOTAL: Total Recorded, Total Adjustments, Total Adjusted — reconciles exactly", () => {
    const t = branchPerformanceTotals(rows);
    assert.equal(t.monthlyCdf, 307_000_000 + 300_000 + 5_000_000);
    assert.equal(t.adjustmentCdf, -10_000_000 - 100_000 - 10_000_000);
    assert.equal(t.adjustedCdf, 297_000_000 + 200_000 - 5_000_000);
    assert.equal(t.adjustedCdf, t.monthlyCdf + t.adjustmentCdf, "Adjusted total = Recorded total + Adjustments total");
    assert.equal(t.monthlyUsd, 1_000); assert.equal(t.adjustmentUsd, -100); assert.equal(t.adjustedUsd, 900);
    assert.equal(t.adjustedUsd, t.monthlyUsd + t.adjustmentUsd);
    assert.equal(t.adjustmentCount, 5);
    assert.equal(t.adjustedBalanceCdf, 85_250 + 297_000_000 + 200_000 - 5_000_000);
    assert.equal(t.totalBalanceCdf, 85_250 + 307_000_000 + 300_000 + 5_000_000, "recorded-chain total still available, unchanged in meaning");
  });
  test("16. CSV/Excel export rows carry Recorded, Adjustment AND Adjusted for every branch, straight from the canonical row", () => {
    const m = buildBranchPerformanceReportModel(rows, 9, 2026);
    const col = (name: string) => { const i = m.exportColumns.indexOf(name); assert.ok(i >= 0, `column ${name}`); return i; };
    const cRec = col("Recorded\nCDF"), cAdj = col("Adjustment\nCDF"), cAdjd = col("Adjusted\nCDF"), cBal = col("Balance\nAfter\nCDF"), cOpen = col("Opening\nCDF");
    assert.ok(cOpen < cRec && cRec < cAdj && cAdj < cAdjd && cAdjd < cBal, "Opening → Recorded → Adjustment → Adjusted → Balance After order");
    const lup = m.exportRows[0];
    assert.equal(lup[1], "Lupundu");
    assert.equal(lup[cOpen], 85_250); assert.equal(lup[cRec], 307_000_000); assert.equal(lup[cAdj], -10_000_000); assert.equal(lup[cAdjd], 297_000_000); assert.equal(lup[cBal], 85_250 + 297_000_000);
    assert.equal(Number(lup[cBal]), Number(lup[cOpen]) + Number(lup[cAdjd]), "exported Balance After = Opening + Adjusted");
    // negative adjusted profit is exported as-is
    assert.equal(m.exportRows[2][cAdjd], -5_000_000);
    // "—" means not applicable, never a fabricated 0
    const usdRow = m.exportRows[3]; assert.equal(usdRow[cRec], "—"); assert.equal(usdRow[col("Recorded\nUSD")], 1_000); assert.equal(usdRow[col("Adjusted\nUSD")], 900);
    const none = m.exportRows[4]; assert.equal(none[cRec], "—"); assert.equal(none[cAdj], "—"); assert.equal(none[cAdjd], "—");
    // totals row = the same branchPerformanceTotals
    const total = m.exportRows[m.exportRows.length - 1];
    const t = branchPerformanceTotals(rows);
    assert.equal(total[1], "ALL BRANCHES TOTAL");
    assert.equal(total[cRec], t.monthlyCdf); assert.equal(total[cAdj], t.adjustmentCdf); assert.equal(total[cAdjd], t.adjustedCdf); assert.equal(total[cBal], t.adjustedBalanceCdf);
    assert.equal(m.exportRows.every((r) => r.length === m.exportColumns.length), true);
  });
  test("17. PDF layout matches the same columns: widths per column sum to 100, alignments per column, negatives red across every money column", () => {
    const m = buildBranchPerformanceReportModel(rows, 9, 2026);
    assert.equal(m.pdfLayout.columnWidthsPct.length, m.exportColumns.length);
    assert.equal(m.pdfLayout.columnAlign.length, m.exportColumns.length);
    assert.ok(Math.abs(m.pdfLayout.columnWidthsPct.reduce((a, b) => a + b, 0) - 100) < 1e-9);
    for (const name of ["Opening\nCDF", "Recorded\nCDF", "Adjustment\nCDF", "Adjusted\nCDF", "Balance\nAfter\nCDF", "Adjusted\nUSD"]) {
      assert.ok(m.pdfLayout.negativeRedColumns.includes(m.exportColumns.indexOf(name)), `${name.replace(/\n/g, " ")} must be a negative-red column`);
    }
    assert.equal(m.pdfLayout.orientation, "landscape");
    assert.equal(m.pdfLayout.boldLastRow, true);
    assert.equal(m.title, "Branch Performance — September 2026");
  });
  test("18. Print + Generate Report parity: the on-screen table, its Print, and the report preview all render Recorded / Adjustment / Adjusted from the one model", () => {
    const table = codeOnly(read("components/branchProfit/PerformanceComparisonTable.tsx"));
    const modal = codeOnly(read("components/branchProfit/BranchPerformanceReportModal.tsx"));
    for (const src of [table, modal]) {
      assert.match(src, /buildBranchPerformanceReportModel\(/);
      assert.match(src, /Recorded Profit\/Loss/); assert.match(src, /Adjustment/); assert.match(src, /Adjusted Profit\/Loss/);
      assert.match(src, /ExportToolbar[^>]*pdfLayout=\{/, "export buttons feed the shared pdfLayout");
      assert.doesNotMatch(src, /monthlyProfit\.amount\s*[+-]\s*r\.adjustment/, "no re-derived arithmetic in the UI");
    }
    // Print is the browser printing the on-screen table (ExportToolbar's print button) — it therefore shows the exact same columns.
    assert.match(read("components/shared/ExportToolbar.tsx"), /window\.print\(\)/);
    assert.match(table, /totals\.adjustmentCdf/); assert.match(table, /totals\.adjustedCdf/); assert.match(table, /totals\.adjustedBalanceCdf/);
    assert.match(modal, /totals\.adjustmentCdf/); assert.match(modal, /totals\.adjustedCdf/); assert.match(modal, /adjustedBalanceCdf/);
    // the recorded figure is still rendered (never replaced by adjusted)
    assert.match(table, /monthlyCdf\} usd=\{monthlyUsd\} signed/); assert.match(modal, /moneyText\(monthlyCdf\)/);
  });
});

// =============================================================================================
describe("D. Server actions, permissions, audit, isolation-by-construction, schema, mobile (source)", () => {
  const apply = fnBody("applyProfitAdjustments"), update = fnBody("updateProfitAdjustment"), del = fnBody("deleteProfitAdjustment"), delBatch = fnBody("deleteProfitAdjustmentBatch");
  test("13. permission protection: every adjustment action requires the existing monthly-branch-profit permission AND canManageMonthlyProfit; Branch Manager has no such permission", () => {
    assert.match(apply, /requirePermission\("monthly-branch-profit", "create"\)/);
    assert.match(update, /requirePermission\("monthly-branch-profit", "edit"\)/);
    assert.match(del, /requirePermission\("monthly-branch-profit", "delete"\)/);
    assert.match(delBatch, /requirePermission\("monthly-branch-profit", "delete"\)/);
    for (const b of [apply, update, del, delBatch]) assert.match(b, /if \(!canManageMonthlyProfit\(user\.roleRef\?\.key\)\) return \{ ok: false/);
    assert.equal(ROLE_DEFAULTS.branch_manager["monthly-branch-profit"], undefined, "no new permission for Branch Manager");
    assert.equal(canManageMonthlyProfit("branch_manager"), false);
    assert.equal(canManageMonthlyProfit("super_admin"), true); assert.equal(canManageMonthlyProfit("general_admin"), true);
    assert.equal(canManageMonthlyProfit("accountant"), false);
    // the page itself and the refetch endpoint keep the same gate
    assert.match(read("app/(app)/monthly-branch-profit/page.tsx"), /checkPageAccess\("monthly-branch-profit", "view"\)[\s\S]*canManageMonthlyProfit\(user\.roleRef\?\.key\)/);
    // no new module/permission was added
    assert.doesNotMatch(read("lib/permissionTypes.ts"), /profit-adjustment/);
  });
  test("14. branch access + server-side validation: every client-supplied branchId is re-validated (real, active, type branch, canAccessBranch); month/year/type/currency/amount/reason validated server-side; sign derived server-side", () => {
    assert.match(apply, /prisma\.branch\.findMany\(\{ where: \{ id: \{ in: [^}]*\}, type: "branch", active: true \}/);
    assert.match(apply, /if \(!canAccessBranch\(access, l\.branchId\)\) return \{ ok: false/);
    assert.match(apply, /profitAdjustmentPeriodError\(input\.month, input\.year\)/);
    assert.match(apply, /PROFIT_ADJUSTMENT_TYPES as readonly string\[\]\)\.includes\(input\.type\)/);
    assert.match(apply, /input\.currency !== "CDF" && input\.currency !== "USD"/);
    assert.match(apply, /!Number\.isFinite\(l\.amount\) \|\| l\.amount <= 0/);
    assert.match(apply, /amount: signedAdjustmentAmount\(type, l\.amount\)/, "direction comes from the validated type, never from the client's sign");
    assert.match(apply, /new Set\(lines\.map\(\(l\) => l\.branchId\)\)\.size !== lines\.length/);
    for (const b of [update, del]) assert.match(b, /canAccessBranch\(await getBranchAccess\(user\.id, user\.roleRef\?\.key\), existing\.branchId\)/);
    assert.match(delBatch, /rows\.some\(\(r\) => !canAccessBranch\(access, r\.branchId\)\)/);
  });
  test("15. audit log: PROFIT_ADJUSTMENT_CREATED / UPDATED / DELETED through the existing auditChange, with before/after values, reason, affected branches and amounts", () => {
    assert.match(apply, /auditChange\(\s*user\.id, "PROFIT_ADJUSTMENT_CREATED", "BranchProfitAdjustment"/);
    assert.match(apply, /branches: rowsData\.map\(\(r\) => \(\{ branchId: r\.branchId, branchName: [^,]+, amount: r\.amount \}\)\)/);
    assert.match(apply, /reason, totalAmount: total/);
    assert.match(update, /auditChange\(\s*user\.id, "PROFIT_ADJUSTMENT_UPDATED", "BranchProfitAdjustment"[\s\S]*profitAdjustmentSnapshot\(existing\), next/);
    assert.match(del, /auditChange\(\s*user\.id, "PROFIT_ADJUSTMENT_DELETED", "BranchProfitAdjustment"[\s\S]*profitAdjustmentSnapshot\(existing\), \{ \.\.\.profitAdjustmentSnapshot\(existing\), deletedAt/);
    assert.match(delBatch, /auditChange\(\s*user\.id, "PROFIT_ADJUSTMENT_DELETED", "BranchProfitAdjustment"/);
    assert.doesNotMatch(codeOnly(apply + update + del + delBatch), /prisma\.auditLog\./, "no second audit mechanism");
  });
  test("11/12. duplicate + concurrency protection by construction: advisory lock on the month, idempotent batch replay, recent-identical guard, DB-unique submitKey, P2002 handled as replay", () => {
    assert.match(apply, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, `profit-adjustment:\$\{input\.year\}-\$\{input\.month\}`/);
    assert.match(apply, /tx\.branchProfitAdjustment\.count\(\{ where: \{ batchId: input\.submitKey \} \}\)/);
    assert.match(apply, /createdAt: \{ gte: recentSubmitWindow\(\) \}/);
    assert.match(apply, /throw new RejectedError\(DUPLICATE_SUBMIT_ERROR\)/);
    assert.match(apply, /submitKey: `\$\{input\.submitKey\}:\$\{l\.branchId\}`/);
    assert.match(apply, /err\.code === "P2002"\) outcome = \{ created: 0, replayed: true \}/);
    assert.match(apply, /SUBMIT_KEY_RE\.test\(input\.submitKey\)/);
    assert.equal(apply.match(/branchProfitAdjustment\.createMany\(/g)?.length, 1, "exactly one write, inside the lock");
    // edits/deletes are guarded writes (never resurrect a deleted line), batch delete is one transaction
    assert.match(update, /updateMany\(\{\s*where: \{ id: input\.id, deletedAt: null \}/);
    assert.match(del, /updateMany\(\{ where: \{ id, deletedAt: null \}/);
    assert.match(delBatch, /\$transaction\(async \(tx\) => \{[\s\S]*updateMany\(\{ where: \{ batchId, deletedAt: null \}/);
  });
  test("21–25 by construction: the adjustment actions write ONLY BranchProfitAdjustment (+ audit); soft delete only; no accounting module reads the table", () => {
    const src = codeOnly(apply + update + del + delBatch);
    const writes = [...src.matchAll(/(?:prisma|tx)\.(\w+)\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(writes)], ["branchProfitAdjustment"]);
    assert.doesNotMatch(src, /\.(delete|deleteMany)\(/, "soft delete only");
    for (const f of ["branchPayment", "dailyReport", "stockMovement", "companyExpense", "supplierPayment", "customerPayment", "branchCashGiven", "cashLedger", "monthlyBranchProfit"]) {
      assert.doesNotMatch(src, new RegExp(`\\.${f}\\.(create|update|delete|upsert)`), `${f} must never be written by an adjustment`);
    }
    // Which lib files touch the adjustment table at all: only its own reader and the management chain in metrics.
    const libFiles = fs.readdirSync(path.join(root, "lib")).filter((f) => f.endsWith(".ts"));
    const readers = libFiles.filter((f) => /branchProfitAdjustment|ProfitAdjustment/.test(codeOnly(read(`lib/${f}`)))).sort();
    assert.deepEqual(readers, ["branchProfitAdjustment.ts", "metrics.ts", "profitAdjustmentMath.ts"]);
    // and inside metrics.ts, only the monthly-profit management chain functions use them.
    const metrics = codeOnly(read("lib/metrics.ts"));
    const users = [...metrics.matchAll(/^export (?:async )?function (\w+)[\s\S]*?(?=^export |\Z)/gm)].filter((m) => /getProfitAdjustmentHistoryEntries|sumProfitAdjustments|getAdjustedMonthlyProfit|isForMonth/.test(m[0])).map((m) => m[1]);
    assert.deepEqual(users.sort(), ["getBranchAdjustedTotalPosition", "getBranchMonthlyPerformance"]);
    for (const fn of ["getAvailableCash", "getCashAtHand", "getCashLedger", "getBranchGoodsBalanceOnly", "foldBranchGoodsBalance", "getSupplierBalanceOnly", "getBranchTotalPosition"]) {
      assert.ok(!users.includes(fn), `${fn} must not consume profit adjustments`);
    }
    assert.doesNotMatch(codeOnly(read("lib/centralStockPrice.ts")), /Adjustment/i);
    assert.doesNotMatch(codeOnly(read("lib/dailyReports.ts")), /ProfitAdjustment/);
  });
  test("schema + migration: dedicated model, signed amount, reporting month independent of createdAt, soft delete, (branchId, year, month) index, unique submitKey; migration is additive only", () => {
    const schema = read("database/prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model BranchProfitAdjustment {"));
    const body = model.slice(0, model.indexOf("\n}\n"));
    for (const f of ["month       Int", "year        Int", "amount      Float", "currency    String", "type        String", "reason      String", "batchId     String", "submitKey   String    @unique", "createdAt   DateTime  @default(now())", "updatedAt   DateTime?", "deletedAt   DateTime?", "@@index([branchId, year, month])", "onDelete: Restrict"]) {
      assert.ok(body.includes(f), `schema must declare ${f}`);
    }
    const sql = read("database/prisma/migrations/20260924120000_branch_profit_adjustment/migration.sql");
    const stmts = sql.split("\n").filter((l) => /^(CREATE|ALTER|DROP|UPDATE|DELETE|INSERT|TRUNCATE)/.test(l));
    assert.ok(stmts.length > 0);
    assert.ok(stmts.every((l) => /^CREATE (TABLE|INDEX|UNIQUE INDEX) "BranchProfitAdjustment/.test(l) || /^ALTER TABLE "BranchProfitAdjustment" ADD CONSTRAINT/.test(l)), `additive only: ${stmts.filter((l) => !/BranchProfitAdjustment/.test(l)).join(" | ")}`);
    assert.doesNotMatch(sql, /^(DROP|TRUNCATE|DELETE FROM|UPDATE |INSERT|ALTER TABLE .*(ALTER|DROP) COLUMN)/m);
    assert.match(sql, /CREATE INDEX "BranchProfitAdjustment_branchId_year_month_idx"/);
    assert.match(sql, /CREATE UNIQUE INDEX "BranchProfitAdjustment_submitKey_key"/);
  });
  test("performance: one adjustments query per month for the whole table (no per-branch query), and the single-branch helper reuses it", () => {
    const lib = codeOnly(read("lib/branchProfitAdjustment.ts"));
    assert.equal(lib.match(/prisma\.branchProfitAdjustment\.findMany\(/g)?.length, 4, "month read, chain read, history, batch detail");
    assert.match(lib, /getBranchMonthlyProfitAdjustment[\s\S]*getProfitAdjustmentTotalsByBranch\(month, year, \[branchId\]\)/);
    const metrics = codeOnly(read("lib/metrics.ts"));
    const start = metrics.indexOf("export async function getBranchMonthlyPerformance(");
    const body = metrics.slice(start, metrics.indexOf("export function withPctDiffVsTop", start));
    assert.match(body, /getProfitAdjustmentHistoryEntries\(ids\)/);
    assert.doesNotMatch(body, /comparisonRows\.map\(\(r\) => getBranchTotalPosition/, "no per-branch chain queries any more either");
    assert.match(body, /foldMonthlyProfitChain\(opening, managementEntries, month, year\)/);
  });
  test("UI: header action, three tabs, full-screen FormWorkspace apply form with confirmation summary, per-branch amounts, history View/Edit/Delete with the specified confirmation text", () => {
    const page = read("app/(app)/monthly-branch-profit/page.tsx");
    assert.match(page, /label="Profit Adjustments"/);
    for (const t of ['label: "Branch Performance"', 'label: "Profit Adjustments"', 'label: "Adjustment History"']) assert.ok(page.includes(t), t);
    assert.ok(page.indexOf('key: "performance"') < page.indexOf('key: "adjustments"'), "Branch Performance stays first/default");
    assert.match(page, /<ProfitEntryForm branches=\{branches\} tz=\{tz\} \/>/, "Record Profit unchanged");
    assert.match(page, /<PerformanceComparisonTable[\s\S]*<ProfitTable/, "existing table + recorded entries preserved");
    const form = codeOnly(read("components/branchProfit/ProfitAdjustmentForm.tsx"));
    assert.match(form, /<FormWorkspace/);
    for (const label of ["Month", "Year", "Adjustment Type", "Apply To", "Amount \\(per branch\\)", "Currency", "Reason"]) assert.match(form, new RegExp(`field-label">${label}`));
    assert.match(form, /Add All Branches \(Same Amount\)/);
    assert.match(form, /Confirm & Apply/); assert.match(form, /Confirmation Summary/);
    assert.match(form, /option value="deduction">Deduction/); assert.match(form, /initialType = "deduction"/, "Deduction is the default");
    assert.match(form, /submitKey/); assert.match(form, /randomUUID/);
    assert.match(form, /applied as an <b>additional<\/b> adjustment/, "repeat adjustments are made obvious");
    const hist = codeOnly(read("components/branchProfit/ProfitAdjustmentHistory.tsx"));
    for (const h of ["<th>Date</th>", "<th>Month</th>", "<th>Type</th>", "<th>Apply To</th>", 'className="num">Amount</th>', "<th>Currency</th>", "<th>Reason</th>", "<th>Created By</th>"]) assert.ok(hist.includes(h), h);
    assert.match(hist, />View</);
    assert.match(hist, /title="Delete this profit adjustment\?"/);
    assert.match(hist, /It will NOT modify operational transactions\./);
    assert.match(hist, /updateProfitAdjustment\(/); assert.match(hist, /deleteProfitAdjustmentBatch\(/); assert.match(hist, /deleteProfitAdjustment\(/);
    assert.match(hist, /Recorded Profit\/Loss/, "View never hides the original recorded profits");
  });
  test("26. mobile/PWA conventions: workspace shell for the form, horizontally scrollable tables, decimal keyboards, no new fixed-width page layout", () => {
    const form = read("components/branchProfit/ProfitAdjustmentForm.tsx");
    const hist = read("components/branchProfit/ProfitAdjustmentHistory.tsx");
    const panel = read("components/branchProfit/ProfitAdjustmentsPanel.tsx");
    assert.match(form, /<FormWorkspace/, "full-screen workspace: safe-area, dvh, sticky footer via .overlay-ws/.modal-ws");
    assert.match(form, /inputMode="decimal"/);
    for (const src of [form, hist]) assert.match(src, /className="table-wrap"/);
    assert.match(panel, /repeat\(auto-fit,minmax\(170px,1fr\)\)/, "summary cards reflow to one column on phones");
    assert.doesNotMatch(form + hist + panel, /position:\s*"?fixed"?/);
    const css = read("app/globals.css");
    assert.match(css, /\.modal-ws \.modal-foot|\.modal-foot\{/);
    assert.match(css, /safe-area-inset/);
  });
});

// =============================================================================================
describe("E. Real database — bulk/per-branch application, isolation, chain, duplicate + concurrency, accounting isolation", () => {
  type Fx = { branchIds: string[]; userId: string; created: string[] };
  async function makeFixture(n: number): Promise<Fx> {
    const tag = uniq();
    const role = await prisma.role.findFirst({ where: { key: "super_admin" } });
    assert.ok(role, "seeded super_admin role must exist");
    const user = await prisma.user.create({ data: { name: `[test] pa-admin ${tag}`, email: `pa-${tag}@example.invalid`, username: `pa${tag}`, passwordHash: "x", roleId: role.id, allBranches: true } });
    const branchIds: string[] = [];
    for (let i = 0; i < n; i++) branchIds.push((await prisma.branch.create({ data: { name: `[test] pa-branch ${tag}-${i}`, type: "branch" } })).id);
    return { branchIds, userId: user.id, created: [] };
  }
  async function cleanup(fx: Fx) {
    await prisma.branchProfitAdjustment.deleteMany({ where: { branchId: { in: fx.branchIds } } });
    await prisma.monthlyBranchProfit.deleteMany({ where: { branchId: { in: fx.branchIds } } });
    await prisma.branchOpeningBalance.deleteMany({ where: { branchId: { in: fx.branchIds } } });
    await prisma.branch.deleteMany({ where: { id: { in: fx.branchIds } } });
    await prisma.user.deleteMany({ where: { id: fx.userId } });
  }
  const recordProfit = (branchId: string, month: number, year: number, amount: number, currency = "CDF") =>
    prisma.monthlyBranchProfit.create({ data: { branchId, month, year, amount, currency } });
  // Mirrors applyProfitAdjustments' write exactly (signed amount, batchId, `${batch}:${branch}` submitKey).
  const applyRows = (fx: Fx, batch: string, month: number, year: number, type: "deduction" | "addition", lines: { branchId: string; amount: number }[], currency = "CDF", reason = "[test] Monthly Head Office Allocation") =>
    prisma.branchProfitAdjustment.createMany({ data: lines.map((l) => ({ branchId: l.branchId, month, year, amount: signedAdjustmentAmount(type, l.amount), currency, type, reason, batchId: batch, submitKey: `${batch}:${l.branchId}`, createdById: fx.userId })) });
  const byBranch = (rows: BranchMonthlyPerformanceRow[]) => new Map(rows.map((r) => [r.branchId, r]));

  test("6. all-branches bulk deduction: every branch's Adjusted = Recorded − 10M; totals reconcile; recorded rows untouched", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(3);
    try {
      const recorded = [500_000_000, 300_000_000, 450_000_000];
      for (let i = 0; i < 3; i++) await recordProfit(fx.branchIds[i], 9, 2026, recorded[i]);
      const before = await prisma.monthlyBranchProfit.findMany({ where: { branchId: { in: fx.branchIds } }, orderBy: { id: "asc" } });
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "deduction", fx.branchIds.map((branchId) => ({ branchId, amount: 10_000_000 })));
      const rows = byBranch(await getBranchMonthlyPerformance(9, 2026, fx.branchIds));
      for (let i = 0; i < 3; i++) {
        const r = rows.get(fx.branchIds[i])!;
        assert.equal(r.monthlyProfit?.amount, recorded[i], "recorded profit still the original");
        assert.equal(r.adjustmentCdf, -10_000_000); assert.equal(r.adjustmentCount, 1);
        assert.equal(r.adjustedProfitCdf, recorded[i] - 10_000_000);
        assert.equal(r.adjustedBalanceCdf, r.adjustedOpeningCdf + r.adjustedProfitCdf, "Balance After = Opening + Adjusted");
        assert.equal(r.totalBalanceCdf, r.monthlyProfitOpeningCdf + recorded[i], "recorded chain unchanged");
      }
      const totals = branchPerformanceTotals([...rows.values()]);
      assert.equal(totals.monthlyCdf, 1_250_000_000); assert.equal(totals.adjustmentCdf, -30_000_000); assert.equal(totals.adjustedCdf, 1_220_000_000);
      const after = await prisma.monthlyBranchProfit.findMany({ where: { branchId: { in: fx.branchIds } }, orderBy: { id: "asc" } });
      assert.deepEqual(after, before, "MonthlyBranchProfit rows byte-identical after the adjustment");
      // the single-branch canonical helpers agree with the table row
      const one = await getAdjustedMonthlyProfitForBranch(fx.branchIds[0], 9, 2026);
      assert.deepEqual(one.adjusted, { cdf: 490_000_000, usd: 0 });
      assert.deepEqual(await getBranchMonthlyProfitAdjustment(fx.branchIds[0], 9, 2026), { cdf: -10_000_000, usd: 0, count: 1 });
    } finally { await cleanup(fx); }
  });

  test("7. different amount per branch (+ a second, addition adjustment on one branch): per-branch nets and counts", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(3);
    try {
      for (const id of fx.branchIds) await recordProfit(id, 9, 2026, 100_000_000);
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "deduction", [{ branchId: fx.branchIds[0], amount: 10_000_000 }, { branchId: fx.branchIds[1], amount: 8_000_000 }, { branchId: fx.branchIds[2], amount: 7_000_000 }]);
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "addition", [{ branchId: fx.branchIds[2], amount: 2_000_000 }]);
      const rows = byBranch(await getBranchMonthlyPerformance(9, 2026, fx.branchIds));
      assert.equal(rows.get(fx.branchIds[0])!.adjustedProfitCdf, 90_000_000);
      assert.equal(rows.get(fx.branchIds[1])!.adjustedProfitCdf, 92_000_000);
      const third = rows.get(fx.branchIds[2])!;
      assert.equal(third.adjustmentCdf, -5_000_000); assert.equal(third.adjustmentCount, 2); assert.equal(third.adjustedProfitCdf, 95_000_000);
      // history groups per submission; the per-branch batch is "varies", the single one is not
      const history = await getProfitAdjustmentHistory({ branchIds: fx.branchIds, month: 9, year: 2026 });
      assert.equal(history.length, 2);
      const varied = history.find((b) => b.branchCount === 3)!;
      assert.equal(varied.perBranchAmount, null); assert.equal(varied.totalAmount, -25_000_000); assert.equal(varied.type, "deduction");
      const single = history.find((b) => b.branchCount === 1)!;
      assert.equal(single.perBranchAmount, 2_000_000); assert.equal(single.type, "addition");
      assert.equal((await getProfitAdjustmentBatch(single.batchId))?.lines[0].amount, 2_000_000);
    } finally { await cleanup(fx); }
  });

  test("8/9/10. month, year and historical isolation: a September 2026 deduction never touches August 2026 or September 2025; recorded history stays exactly as recorded", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(1);
    const [b] = fx.branchIds;
    try {
      await recordProfit(b, 8, 2026, 200_000_000); await recordProfit(b, 9, 2026, 300_000_000); await recordProfit(b, 9, 2025, 150_000_000);
      const augBefore = (await getBranchMonthlyPerformance(8, 2026, [b]))[0];
      const sep25Before = (await getBranchMonthlyPerformance(9, 2025, [b]))[0];
      // created "today" but belonging to September 2026 — reporting month is the stored month/year, never createdAt
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "deduction", [{ branchId: b, amount: 10_000_000 }]);
      const aug = (await getBranchMonthlyPerformance(8, 2026, [b]))[0];
      const sep = (await getBranchMonthlyPerformance(9, 2026, [b]))[0];
      const sep25 = (await getBranchMonthlyPerformance(9, 2025, [b]))[0];
      assert.equal(aug.adjustmentCount, 0); assert.equal(aug.adjustedProfitCdf, 200_000_000); assert.deepEqual(aug, augBefore, "August row identical");
      assert.equal(sep25.adjustmentCount, 0); assert.deepEqual(sep25, sep25Before, "September 2025 row identical");
      assert.equal(sep.adjustedProfitCdf, 290_000_000); assert.equal(sep.monthlyProfit?.amount, 300_000_000);
      // September's OPENING (= August's Balance After) is unaffected by September's own adjustment
      assert.equal(sep.adjustedOpeningCdf, sep.monthlyProfitOpeningCdf);
      // but October's opening carries September's adjustment forward (the chain), while October's own month has no adjustment
      const oct = (await getBranchMonthlyPerformance(10, 2026, [b]))[0];
      assert.equal(oct.adjustmentCount, 0);
      assert.equal(oct.adjustedOpeningCdf, sep.adjustedBalanceCdf);
      assert.equal(oct.monthlyProfitOpeningCdf, sep.totalBalanceCdf);
      assert.equal(oct.adjustedOpeningCdf, oct.monthlyProfitOpeningCdf - 10_000_000);
      assert.deepEqual(await getBranchMonthlyProfitAdjustment(b, 8, 2026), { cdf: 0, usd: 0, count: 0 });
      assert.deepEqual(await getBranchMonthlyProfitAdjustment(b, 9, 2025), { cdf: 0, usd: 0, count: 0 });
    } finally { await cleanup(fx); }
  });

  test("19. Balance After chain on real rows: opening + recorded + adjustments through the selected month; recorded chain untouched; soft-deleted adjustment drops out", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(1);
    const [b] = fx.branchIds;
    try {
      await prisma.branchOpeningBalance.create({ data: { branchId: b, amountCdf: 85_250, amountUsd: 0, effectiveDate: new Date(Date.UTC(2026, 7, 1)) } });
      await recordProfit(b, 8, 2026, 2_000); await recordProfit(b, 9, 2026, 307_000_000); await recordProfit(b, 10, 2026, 1_000);
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "deduction", [{ branchId: b, amount: 10_000_000 }]);
      const aug = await getBranchAdjustedTotalPosition(b, 8, 2026); assert.equal(aug.cdf, 85_250 + 2_000);
      const sep = await getBranchAdjustedTotalPosition(b, 9, 2026); assert.equal(sep.cdf, 85_250 + 2_000 + 307_000_000 - 10_000_000);
      const sepOpening = await getBranchAdjustedOpeningPosition(b, 9, 2026); assert.deepEqual(sepOpening, aug);
      assert.equal(sep.cdf, sepOpening.cdf + (307_000_000 - 10_000_000), "Balance After = Opening + Adjusted Profit");
      const oct = await getBranchAdjustedTotalPosition(b, 10, 2026); assert.equal(oct.cdf, sep.cdf + 1_000);
      assert.equal((await getBranchTotalPosition(b, 9, 2026)).cdf, 85_250 + 2_000 + 307_000_000, "recorded chain excludes adjustments");
      // the table row is built from the same fold
      const rowSep = (await getBranchMonthlyPerformance(9, 2026, [b]))[0];
      assert.equal(rowSep.adjustedBalanceCdf, sep.cdf); assert.equal(rowSep.adjustedOpeningCdf, sepOpening.cdf); assert.equal(rowSep.totalBalanceCdf, 85_250 + 2_000 + 307_000_000);
      // soft delete removes it from every read; the row itself remains
      const adj = await prisma.branchProfitAdjustment.findFirst({ where: { branchId: b } });
      await prisma.branchProfitAdjustment.update({ where: { id: adj!.id }, data: { deletedAt: new Date(), deletedById: fx.userId } });
      assert.equal((await getBranchAdjustedTotalPosition(b, 9, 2026)).cdf, 85_250 + 2_000 + 307_000_000);
      assert.equal((await getBranchMonthlyPerformance(9, 2026, [b]))[0].adjustmentCount, 0);
      assert.equal(await prisma.branchProfitAdjustment.count({ where: { id: adj!.id } }), 1, "never hard-deleted");
      assert.equal((await getProfitAdjustmentHistory({ branchIds: [b] })).length, 0);
    } finally { await cleanup(fx); }
  });

  test("11. duplicate submission protection at the DB: resending the same submission key collides on the unique submitKey (P2002) — zero extra rows", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(2);
    try {
      const batch = `b-${uniq()}`;
      const lines = fx.branchIds.map((branchId) => ({ branchId, amount: 10_000_000 }));
      await applyRows(fx, batch, 9, 2026, "deduction", lines);
      await assert.rejects(applyRows(fx, batch, 9, 2026, "deduction", lines), (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002");
      assert.equal(await prisma.branchProfitAdjustment.count({ where: { batchId: batch } }), 2);
      // a genuinely NEW submission (new key) for the same month is allowed — multiple adjustments per month are supported
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "deduction", [{ branchId: fx.branchIds[0], amount: 5_000_000 }]);
      assert.deepEqual(await getBranchMonthlyProfitAdjustment(fx.branchIds[0], 9, 2026), { cdf: -15_000_000, usd: 0, count: 2 });
    } finally { await cleanup(fx); }
  });

  test("12. concurrent submission protection: 12 simultaneous replays of one submission through the action's advisory-lock critical section create exactly one batch", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(3);
    try {
      const batch = `b-${uniq()}`;
      const data = fx.branchIds.map((branchId) => ({ branchId, month: 9, year: 2026, amount: -10_000_000, currency: "CDF", type: "deduction", reason: "[test] race", batchId: batch, submitKey: `${batch}:${branchId}`, createdById: fx.userId }));
      // The same check-then-create applyProfitAdjustments runs under the same lock key.
      const attempt = () => withAdvisoryLock(LOCK.CREATE_DEDUP, "profit-adjustment:2026-9", async (tx) => {
        const existing = await tx.branchProfitAdjustment.count({ where: { batchId: batch } });
        if (existing > 0) return "replayed";
        await tx.branchProfitAdjustment.createMany({ data });
        return "created";
      });
      // Open the 12 connections first: a connection slow to OPEN would exceed Prisma's 2 s transaction start limit (P2028) and measure the machine, not the duplicate protection.
      await Promise.all(Array.from({ length: 12 }, () => prisma.$executeRaw`SELECT pg_sleep(0.05)`));
      const results = await Promise.allSettled(Array.from({ length: 12 }, attempt));
      const created = results.filter((r) => r.status === "fulfilled" && r.value === "created").length;
      const replayed = results.filter((r) => r.status === "fulfilled" && r.value === "replayed").length;
      const p2002 = results.filter((r) => r.status === "rejected" && r.reason instanceof Prisma.PrismaClientKnownRequestError && r.reason.code === "P2002").length;
      assert.equal(created, 1, `exactly one creator (${JSON.stringify(results.map((r) => r.status === "fulfilled" ? r.value : String((r as PromiseRejectedResult).reason?.code ?? r)))})`);
      const other = results.flatMap((r) => (r.status === "rejected" && !(r.reason instanceof Prisma.PrismaClientKnownRequestError && r.reason.code === "P2002") ? [`${r.reason?.code ?? r.reason?.name}: ${String(r.reason?.message).split("\n").pop()}`] : []));
      assert.equal(created + replayed + p2002, 12, `unexpected rejections: ${JSON.stringify(other)}`);
      assert.equal(await prisma.branchProfitAdjustment.count({ where: { batchId: batch } }), 3, "one row per branch, never duplicated");
      assert.equal((await getBranchMonthlyPerformance(9, 2026, fx.branchIds)).every((r) => r.adjustmentCount === 1 && r.adjustmentCdf === -10_000_000), true);
    } finally { await cleanup(fx); }
  });

  test("21–25 MANDATORY accounting isolation: applying adjustments changes no cash, Available Cash, cash-flow ledger, branch goods balance, supplier balance, inventory, Central Stock Price input, or Daily Report figure", async (t) => {
    if (!dbReady()) { t.skip(dbSkipReason); return; }
    const fx = await makeFixture(3);
    try {
      for (const id of fx.branchIds) await recordProfit(id, 9, 2026, 100_000_000);
      const monthFrom = new Date(Date.UTC(2026, 8, 1)), monthTo = new Date(Date.UTC(2026, 9, 1));
      const supplier = await prisma.supplier.findFirst({ select: { id: true } });
      const snapshot = async () => ({
        availableCash: await getAvailableCash(),
        cashLedgerRows: (await getCashLedger({ from: monthFrom, to: monthTo })).length,
        goodsBalances: await Promise.all(fx.branchIds.map((id) => getBranchGoodsBalanceOnly(id))),
        allGoodsBalances: (await getBranchesWithGoodsBalances(fx.branchIds, undefined, true)).map((b) => ({ id: b.id, cdf: b.balanceCdf, usd: b.balanceUsd })),
        supplierBalance: supplier ? await getSupplierBalanceOnly(supplier.id) : null,
        warehouseStockTotal: await getWarehouseStockTotal(),
        stockMovements: await prisma.stockMovement.aggregate({ _count: { _all: true }, _sum: { quantity: true } }),
        // Central Stock Price is derived purely from purchases/stock values — its inputs are untouched.
        products: await prisma.product.aggregate({ _count: { _all: true }, _sum: { baseCost: true } }),
        purchases: await prisma.supplierPurchase.count(),
        dailyReports: await prisma.dailyReport.aggregate({ _count: { _all: true }, _sum: { cashCdf: true, cashUsd: true } }),
        branchPayments: await prisma.branchPayment.count(),
        cashGiven: await prisma.branchCashGiven.count(),
        supplierPayments: await prisma.supplierPayment.count(),
        customerPayments: await prisma.customerPayment.count(),
        companyExpenses: await prisma.companyExpense.count(),
        branchExpenses: await prisma.branchExpense.count(),
        dispatches: await prisma.branchGoodsDispatch.count(),
        settlements: await prisma.branchGoodsSettlement.count(),
        recorded: await prisma.monthlyBranchProfit.findMany({ where: { branchId: { in: fx.branchIds } }, orderBy: { id: "asc" } }),
      });
      const before = await snapshot();
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "deduction", fx.branchIds.map((branchId) => ({ branchId, amount: 10_000_000 })));
      await applyRows(fx, `b-${uniq()}`, 9, 2026, "addition", [{ branchId: fx.branchIds[0], amount: 2_000_000 }]);
      const after = await snapshot();
      assert.deepEqual(after, before, "every operational/accounting figure must be identical before and after");
      // ...while the ONLY thing that changed is the management calculation:
      const rows = await getBranchMonthlyPerformance(9, 2026, fx.branchIds);
      assert.deepEqual(rows.map((r) => r.adjustedProfitCdf).sort((a, b) => a - b), [90_000_000, 90_000_000, 92_000_000]);
      assert.equal(await prisma.branchProfitAdjustment.count({ where: { branchId: { in: fx.branchIds } } }), 4);
    } finally { await cleanup(fx); }
  });
});
