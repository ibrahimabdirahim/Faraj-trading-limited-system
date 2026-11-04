// "Full system integrity audit" — regression guards for what that audit checked and the five
// small gaps it closed. Mechanical, whole-codebase checks (so a NEW action/module can't quietly
// reintroduce a gap), plus a live reconciliation of the Cash Flow ledger against Available Cash.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { getAvailableCash, getOverallCashCollected, getCashLedger, getCanonicalCashWindow, addDays } from "../lib/metrics";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const actions = read("app/actions.ts");
const codeOnly = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");

// Body of each exported server action, cut at the next top-level function so helpers don't bleed in.
function exportedActions(): { name: string; body: string }[] {
  const starts = [...actions.matchAll(/^export async function (\w+)\(/gm)];
  return starts.map((m, i) => {
    const raw = actions.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index! : actions.length);
    const next = raw.slice(10).search(/\n(async function|function) \w+\(/);
    return { name: m[1], body: next === -1 ? raw : raw.slice(0, next + 10) };
  });
}
const fnBody = (name: string) => exportedActions().find((a) => a.name === name)!.body;

describe("permissions — every server action authorizes server-side", () => {
  test("every exported action in app/actions.ts performs its own auth check (or delegates to one that does)", () => {
    // requireSuperAdmin = requireUser + role === "super_admin" (the destructive reset actions).
    // requireBranchDispatchSubmitter (2026-10-23) = getCurrentUser + branches:edit, or — for a Branch Manager who may record a dispatch —
    // the narrow own-draft submit capability (the action then enforces ownership, branch access and the draft status).
    // requireBranchDispatchRecorder (2026-09-23) = getCurrentUser + branches:create/edit OR
    // daily-reports:create, for the two Goods Dispatch save actions the Daily Report's Step 2 uses.
    // requireOwnBranchForCategories (2026-10-02) = requirePermission("branches","create") +
    // getSingleAssignedBranch, for the three Branch Expense category actions.
    const AUTH = /requirePermission\(|requireUser\(|requireSuperAdmin\(|getCurrentUser\(|requireBranchDispatchRecorder\(|requireBranchTxnEditor\(|requireBranchDispatchSubmitter\(|requireOwnBranchForCategories\(/;
    assert.match(actions, /async function requireOwnBranchForCategories\(\) \{\s*const user = await requirePermission\("branches", "create"\);/, "the helper itself authorizes");
    // Thin wrappers whose ONLY statement is a call to another exported, authorized action.
    const delegates: Record<string, string> = { getBranchGoodsBalanceForSettlementForm: "getBranchGoodsBalanceForForm" };
    const all = exportedActions();
    assert.ok(all.length > 200, "scan must actually see the actions file");
    const unauthenticated = all.filter((a) => !AUTH.test(a.body) && !(delegates[a.name] && a.body.includes(`${delegates[a.name]}(`) && AUTH.test(fnBody(delegates[a.name]))));
    assert.deepEqual(unauthenticated.map((a) => a.name), []);
  });

  test("checkTaskNotifications (a public 'use server' export) now requires a signed-in user", () => {
    assert.match(fnBody("checkTaskNotifications"), /await requireUser\(\);/);
  });

  test("every mutating action writes an audit entry", () => {
    const WRITE = /\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(|withAdvisoryLock|\$transaction/;
    const silent = exportedActions().filter((a) => WRITE.test(a.body) && !/\baudit(Change)?\(/.test(a.body) && !/^(get|list|search|export|preview|check|validate|run|mark|dismiss)/.test(a.name));
    assert.deepEqual(silent.map((a) => a.name), []);
  });

  test("every data API route checks the session/permission itself", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const open = walk(path.join(root, "app/api")).filter((f) => f.endsWith("route.ts"))
      .filter((f) => !/getCurrentUser|requirePermission|checkPageAccess|hasPermission|canAccessReportExport/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f));
    assert.deepEqual(open.sort(), ["app/api/health/route.ts", "app/api/logout/route.ts"]);
  });
});

describe("branch isolation — 'branches:view' alone never exposes another branch's data", () => {
  for (const [name, idExpr] of [
    ["getBranchStockOptionsAction", "branchId"],
    ["getBranchPaymentBalanceContext", "payment.branchId"],
    ["getBranchGoodsSettlementBalanceContext", "settlement.branchId"],
  ] as const) {
    test(`${name} checks the caller's own branch access`, () => {
      assert.ok(fnBody(name).includes(`canAccessBranch(await getBranchAccess(user.id, user.roleRef?.key), ${idExpr})`));
    });
  }
});

describe("duplicate protection — every stock/financial creator has a server-side guard", () => {
  test("createStockAdjustment uses the standard CREATE_DEDUP + recentSubmitWindow guard", () => {
    const fn = fnBody("createStockAdjustment");
    assert.match(fn, /withAdvisoryLock\(LOCK\.CREATE_DEDUP, input\.branchId/);
    assert.match(fn, /date: \{ gte: recentSubmitWindow\(\) \}/);
    assert.match(fn, /DUPLICATE_SUBMIT_ERROR/);
    assert.equal(fn.match(/stockMovement\.create\(/g)?.length, 1, "exactly one stock write");
  });

  test("no financial/stock create* action is left without a duplicate or uniqueness guard", () => {
    const masterData = /^create(Product|Branch|User|Supplier|Declarer|Driver|Customer|ExpenseCategory|Task|Goal|Role)/;
    const unguarded = exportedActions().filter((a) => /^create/.test(a.name) && !masterData.test(a.name) && /\.create\(/.test(a.body)
      && !/recentSubmitWindow|DUPLICATE_SUBMIT|P2002|already exists|findUnique\(\{ where: \{ \w+_\w+/.test(a.body));
    assert.deepEqual(unguarded.map((a) => a.name), []);
  });
});

describe("currency — no hardcoded exchange rate in a calculation", () => {
  test("no numeric literal is multiplied/divided as a rate anywhere in app/, lib/ or components/", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const hits: string[] = [];
    for (const dir of ["app", "lib", "components"]) for (const f of walk(path.join(root, dir)).filter((x) => /\.tsx?$/.test(x))) {
      codeOnly(fs.readFileSync(f, "utf8")).split("\n").forEach((l) => { if (/(balanceUsd|amountUsd|Usd\b|usd\b)\s*\*\s*\d{4}\b|\/\s*(2[5-9]\d{2}|3000)\b/.test(l)) hits.push(`${path.relative(root, f)}: ${l.trim().slice(0, 90)}`); });
    }
    assert.deepEqual(hits, []);
  });

  test("the management-suggestion supplier ranking weighs USD through the canonical convertOneWay + current rate", () => {
    const fn = fnBody("getManagementSuggestions");
    assert.match(fn, /convertOneWay\(s\.balanceUsd, "USD", rankingRate\?\.rate \?\? null\)/);
  });
});

describe("read-only features never write", () => {
  test("report, statement, dashboard, costing and balance modules contain no database writes", () => {
    const WRITE = /(prisma|tx|client)\.\w+\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(/;
    const readOnly = ["lib/reports.ts", "lib/statementReport.ts", "lib/statementBuilders.ts", "lib/balanceReportTables.ts", "lib/managementSummary.ts", "lib/dashboardOverview.ts", "lib/metrics.ts", "lib/declarers.ts", "lib/customers.ts", "lib/transport.ts", "lib/stockCosting.ts", "lib/aiContext.ts", "lib/aiTransactionLookup.ts", "lib/aiDataQuality.ts"];
    assert.deepEqual(readOnly.filter((f) => WRITE.test(codeOnly(read(f)))), []);
  });

  test("no page, layout or GET route writes to the database", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const writers = walk(path.join(root, "app")).filter((f) => /(page|layout)\.tsx$/.test(f))
      .filter((f) => /prisma\.\w+\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(/.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(writers.map((f) => path.relative(root, f)), []);
  });
});

let dbAvailable = false;
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const url = process.env.DATABASE_URL ?? "";
  dbAvailable = /localhost|127\.0\.0\.1/.test(url) && /test/i.test(url);
});
after(async () => { await prisma.$disconnect(); });

describe("cash — the Cash Flow ledger and Available Cash are the same universe of transactions", () => {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  // THE canonical statement (2026-09-22): the ledger over the canonical cash window — from the
  // Opening Cash Balance to the end of today — closes at Available Cash.
  const closing = async () => { const w = await getCanonicalCashWindow(); const l = await getCashLedger({ from: w.from ?? undefined, to: w.to }); const last = l[l.length - 1]; return { cdf: last?.balanceCdf ?? 0, usd: last?.balanceUsd ?? 0, rows: l }; };
  const available = async () => getAvailableCash(await getOverallCashCollected());

  // Company-wide cash is one shared figure, and test FILES run concurrently by default — another
  // file can legitimately record a payment between two reads here. So the global invariant is read
  // until two consecutive snapshots agree (a quiet moment); assertions about THIS test's own rows
  // stay strict.
  // True once the ledger's closing balance equals Available Cash. Retried: a real defect (a cash
  // source missing from one side) can never match, a concurrent test's in-flight row clears next read.
  async function ledgerClosesAtAvailableCash(): Promise<{ ok: boolean; detail: string }> {
    let detail = "";
    for (let i = 0; i < 12; i++) {
      const a = await available(), l = await closing();
      if (near(a.cdf, l.cdf) && near(a.usd, l.usd)) return { ok: true, detail };
      detail = `ledger ${l.cdf}/${l.usd} vs available ${a.cdf}/${a.usd}`;
      await new Promise((r) => setTimeout(r, 150));
    }
    return { ok: false, detail };
  }
  const mine = (rows: Awaited<ReturnType<typeof getCashLedger>>) => rows.filter((r) => r.description.includes(TAG));
  const TAG = "[test] integrity transporter";

  test("recording a Transport moves no cash; paying it appears exactly once in the ledger, which still closes at Available Cash", async (t) => {
    if (!dbAvailable) return t.skip("no local test database");
    const r0 = await ledgerClosesAtAvailableCash();
    assert.ok(r0.ok, `ledger must close at Available Cash to begin with — ${r0.detail}`);

    // Dated inside the canonical window (yesterday / the day before) — a row dated before the
    // Opening Cash Balance is already inside that opening figure and moves no cash at all.
    const windowEnd = (await getCanonicalCashWindow()).to;
    const transport = await prisma.transport.create({ data: { transporterName: TAG, amount: 100_000, currency: "CDF", date: addDays(windowEnd, -3) } });
    try {
      assert.equal(mine((await closing()).rows).length, 0, "a Transport obligation alone is never a cash ledger row");

      await prisma.transportPayment.create({ data: { transportId: transport.id, amount: 40_000, currency: "CDF", date: addDays(windowEnd, -2) } });
      const rows = mine((await closing()).rows);
      assert.equal(rows.length, 1, "exactly one ledger row for one payment");
      assert.equal(rows[0].type, "Transport Payment");
      assert.equal(rows[0].outCdf, 40_000); assert.equal(rows[0].outUsd, 0); assert.equal(rows[0].inCdf, 0); assert.equal(rows[0].inUsd, 0);

      const r2 = await ledgerClosesAtAvailableCash();
      assert.ok(r2.ok, `ledger must STILL close at Available Cash with a Transport Payment present — ${r2.detail}`);
    } finally {
      await prisma.transport.delete({ where: { id: transport.id } }); // cascades to its payment
    }
  });
});
