// Tests for PHASE 1 of the account-balance convention migration (2026-09-21): the dry run.
//   • §21 — EXISTING (historical, pre-deployment-shaped) data gives the business formulas' result on
//     every surface; nothing "starts from zero".
//   • The opening-balance plan classifies every stored row: reliable vs MANUAL REVIEW.
//   • The script is read-only and refuses --apply in this phase.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/db";
import { getSupplierBalanceOnly, getSuppliersWithBalances, getSupplierDetail, getBranchGoodsBalanceOnly, getBranchesWithGoodsBalances, getBranchGoodsDetail } from "../lib/metrics";
import { getCustomerBalanceOnly, getCustomersWithBalances, getCustomerDetail } from "../lib/customers";
import { getManagementSummary } from "../lib/managementSummary";
import { getSupplierStatement, getBranchStatement, getCustomerStatement } from "../lib/statementReport";
import { buildCrossCurrencyLedgerRows } from "../lib/statementExportRows";
import { getReportTable } from "../lib/reports";
import { buildLedger } from "../lib/branchGoodsLedger";
import { storedOpeningBalanceSign } from "../lib/accountSigns";
import { PrismaClient } from "@prisma/client";
import { planOpeningBalances, applyOpeningMigration, rollbackOpeningMigration, accountComparison, transactionInventory, snapshotInventory, MIGRATION_TAG } from "../scripts/migrate-account-balance-convention";
import { ERA_B_START } from "../scripts/fix-branch-payment-flow-direction";

let dbAvailable = false;
let dbSkipReason = "database not reachable";
before(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch (err) {
    dbSkipReason = `database not reachable: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl))) {
    dbAvailable = false;
    dbSkipReason = "refusing to run write tests — DATABASE_URL doesn't look like a local test database";
  }
});
after(async () => {
  await prisma.$disconnect();
});

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const root = path.join(__dirname, "..");
const old = (m: number, d: number) => new Date(Date.UTC(2025, m, d)); // a year before any of these rules
const ALL = { from: new Date("2000-01-01"), to: new Date("2100-01-01") };
const toStored = (business: number) => storedOpeningBalanceSign() * business || 0;
const cell = (v: unknown) => (typeof v === "number" ? v : ((s: string) => (s.startsWith("(") || s.startsWith("-") ? -1 : 1) * Math.abs(Number(s.replace(/[^0-9.]/g, "")) || 0))(String(v).trim()));
type St = { currency: string; closingBalance: number }[];
const closingCdf = (st: St) => st.find((s) => s.currency === "CDF")!.closingBalance;
const exported = (st: St) => { const r = buildCrossCurrencyLedgerRows([{ name: "x", statements: st as never }], "CDF").find((x) => x.kind === "closing"); return r && r.kind === "closing" ? r.byCurrency.find((c) => c.currency === "CDF")!.closingValue : NaN; };

describe("§21 — EXISTING historical data gives the business result on every surface", () => {
  test("Branch: opening 10,000 + dispatch 20,000 + cash 5,000 − payment 15,000 − settlement 3,000 = 17,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const b = await prisma.branch.create({ data: { name: `[test] mig-branch ${uniq()}`, type: "branch" } });
    try {
      const dash = (await getManagementSummary()).branches.cdf;
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: b.id, amountCdf: toStored(10_000), amountUsd: 0, effectiveDate: old(0, 1) } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: b.id, date: old(1, 5), currency: "CDF", totalValue: 20_000, status: "approved" } });
      await prisma.branchCashGiven.create({ data: { branchId: b.id, date: old(2, 5), amountCdf: 5_000 } });
      await prisma.branchPayment.create({ data: { branchId: b.id, date: old(3, 5), amountCdf: 15_000, status: "approved" } }); // historical defaults: settlementDirection "none", flowDirection "branch_to_us"
      await prisma.branchGoodsSettlement.create({ data: { branchId: b.id, date: old(4, 5), currency: "CDF", totalValue: 3_000, status: "approved" } }); // legacy shape: totalValue only
      const st = (await getBranchStatement({ branchId: b.id, ...ALL, currency: "CDF" }))!.statements, report = await getReportTable("branch-settlement", { includeInactive: true });
      const detail = (await getBranchGoodsDetail(b.id))!, ledger = buildLedger(detail, "CDF");
      const surfaces = {
        "account page / API (list)": (await getBranchesWithGoodsBalances(undefined, undefined, true)).find((x) => x.id === b.id)!.balanceCdf,
        "single-account reader": (await getBranchGoodsBalanceOnly(b.id)).balanceCdf,
        statement: closingCdf(st), report: cell(report.rows[report.rowIds!.indexOf(b.id)][2]),
        "popup headline": detail.balanceCdf, "popup history": ledger[ledger.length - 1].balanceAfter,
        dashboard: (await getManagementSummary()).branches.cdf - dash, export: exported(st),
      };
      for (const [k, v] of Object.entries(surfaces)) assert.equal(v, 17_000, k);
      const cmp = (await accountComparison()).rows.find((r) => r.id === b.id)!;
      assert.deepEqual([cmp.oldCdf, cmp.newCdf, cmp.afterRepairCdf, cmp.rowsToMigrate], [-17_000, 17_000, 17_000, 1], "dry run: today −17,000 (previous convention) → +17,000; 1 row (its opening) to convert");
    } finally {
      for (const m of ["branchGoodsSettlement", "branchCashGiven", "branchPayment", "branchGoodsDispatch", "branchGoodsOpeningBalance"] as const) await (prisma[m] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany({ where: { branchId: b.id } });
      await prisma.branch.delete({ where: { id: b.id } });
    }
  });

  test("Customer: opening 10,000 + sales 20,000 − payments 5,000 = 25,000", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const c = await prisma.customer.create({ data: { name: `[test] mig-customer ${uniq()}` } });
    try {
      const dash = (await getManagementSummary()).customers.cdf;
      await prisma.customerOpeningBalance.create({ data: { customerId: c.id, amountCdf: toStored(10_000), amountUsd: 0, effectiveDate: old(0, 1) } });
      await prisma.customerSale.create({ data: { customerId: c.id, date: old(1, 5), currency: "CDF", amountCdf: 12_000 } });
      await prisma.customerSale.create({ data: { customerId: c.id, date: old(2, 5), currency: "CDF", amountCdf: 8_000 } });
      await prisma.customerPayment.create({ data: { customerId: c.id, date: old(3, 5), amountCdf: 5_000, status: "approved" } });
      const st = (await getCustomerStatement({ customerId: c.id, ...ALL, currency: "CDF" }))!.statements, report = await getReportTable("customer-balance", {});
      const surfaces = {
        "account page / API (list)": (await getCustomersWithBalances()).find((x) => x.id === c.id)!.balanceCdf,
        "single-account reader": (await getCustomerBalanceOnly(c.id))!.balanceCdf,
        statement: closingCdf(st), report: cell(report.rows[report.rowIds!.indexOf(c.id)][2]),
        popup: (await getCustomerDetail(c.id))!.balanceCdf, dashboard: (await getManagementSummary()).customers.cdf - dash, export: exported(st),
      };
      for (const [k, v] of Object.entries(surfaces)) assert.equal(v, 25_000, k);
    } finally {
      await prisma.customerPayment.deleteMany({ where: { customerId: c.id } });
      await prisma.customerSale.deleteMany({ where: { customerId: c.id } });
      await prisma.customerOpeningBalance.deleteMany({ where: { customerId: c.id } });
      await prisma.customer.delete({ where: { id: c.id } });
    }
  });

  test("Supplier: opening 10,000 − purchases 20,000 + payments 5,000 − cash received 2,000 + settlement 3,000 = −4,000 (Supplier data needs NO migration)", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const s = await prisma.supplier.create({ data: { name: `[test] mig-supplier ${uniq()}` } }), b = await prisma.branch.create({ data: { name: `[test] mig-supplier-branch ${uniq()}`, type: "branch" } });
    try {
      const dash = (await getManagementSummary()).suppliers.cdf;
      await prisma.supplierOpeningBalance.create({ data: { supplierId: s.id, amountCdf: 10_000, amountUsd: 0, effectiveDate: old(0, 1) } }); // stored = business, unchanged
      await prisma.supplierPurchase.create({ data: { supplierId: s.id, date: old(1, 5), totalAmount: 20_000, currency: "CDF" } });
      await prisma.supplierPayment.create({ data: { supplierId: s.id, date: old(2, 5), amountCdf: 5_000, status: "approved" } }); // pre-`kind` shape
      await prisma.supplierPayment.create({ data: { supplierId: s.id, kind: "receive_cash", date: old(3, 5), amountCdf: 2_000, status: "approved" } });
      await prisma.supplierGoodsSettlement.create({ data: { supplierId: s.id, branchId: b.id, date: old(4, 5), currency: "CDF", totalValue: 3_000, status: "approved" } });
      const st = (await getSupplierStatement({ supplierId: s.id, ...ALL, currency: "CDF" }))!.statements, report = await getReportTable("outstanding-balance", {});
      const surfaces = {
        "account page / API (list)": (await getSuppliersWithBalances()).find((x) => x.id === s.id)!.balanceCdf,
        "single-account reader": (await getSupplierBalanceOnly(s.id)).balanceCdf,
        statement: closingCdf(st), report: cell(report.rows[report.rowIds!.indexOf(s.id)][2]),
        popup: (await getSupplierDetail(s.id))!.balanceCdf, dashboard: (await getManagementSummary()).suppliers.cdf - dash, export: exported(st),
      };
      for (const [k, v] of Object.entries(surfaces)) assert.equal(v, -4_000, k);
      const cmp = (await accountComparison()).rows.find((r) => r.id === s.id)!;
      assert.deepEqual([cmp.oldCdf, cmp.newCdf, cmp.rowsToMigrate], [-4_000, -4_000, 0], "identical before and after; nothing to migrate");
    } finally {
      await prisma.supplierGoodsSettlement.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplierPayment.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplierPurchase.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplierOpeningBalance.deleteMany({ where: { supplierId: s.id } });
      await prisma.supplier.delete({ where: { id: s.id } });
      await prisma.branch.delete({ where: { id: b.id } });
    }
  });
});

describe("opening-balance plan — every stored row is classified, none is assumed correct", () => {
  test("−X = reliable (owes → +X); +X via the toggle = reliable (credit → −X); +X typed before the toggle, and any +X customer row = MANUAL REVIEW; 0 = no change", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const mk = (n: string) => prisma.branch.create({ data: { name: `[test] mig-plan-${n} ${uniq()}`, type: "branch" } });
    const [owes, toggled, typed, zero] = await Promise.all([mk("owes"), mk("toggled"), mk("typed"), mk("zero")]);
    const [cOwes, cPlus] = await Promise.all(["owes", "plus"].map((n) => prisma.customer.create({ data: { name: `[test] mig-plan-c-${n} ${uniq()}` } })));
    try {
      const eff = old(0, 1);
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: owes.id, amountCdf: -500_000, amountUsd: 0, effectiveDate: eff } });
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: toggled.id, amountCdf: 300_000, amountUsd: 0, effectiveDate: eff } }); // updatedAt = now ≥ toggle date
      const typedRow = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: typed.id, amountCdf: 700_000, amountUsd: 0, effectiveDate: eff } });
      // Back-date ONLY this throwaway row's updatedAt (a raw UPDATE, since @updatedAt can't be set through the client).
      await prisma.$executeRaw`UPDATE "BranchGoodsOpeningBalance" SET "updatedAt" = ${new Date(ERA_B_START.getTime() - 86_400_000)} WHERE id = ${typedRow.id}`;
      await prisma.branchGoodsOpeningBalance.create({ data: { branchId: zero.id, amountCdf: 0, amountUsd: 0, effectiveDate: eff } });
      await prisma.customerOpeningBalance.create({ data: { customerId: cOwes.id, amountCdf: -90_000, amountUsd: 0, effectiveDate: eff } });
      await prisma.customerOpeningBalance.create({ data: { customerId: cPlus.id, amountCdf: 40_000, amountUsd: 0, effectiveDate: eff } });

      const plan = await planOpeningBalances({ branchIds: [owes.id, toggled.id, typed.id, zero.id], customerIds: [cOwes.id, cPlus.id] });
      const of = (id: string) => plan.find((r) => r.accountId === id)!;
      assert.deepEqual([of(owes.id).newCdf, of(owes.id).action, of(owes.id).confidence], [500_000, "convert", "reliable"]);
      assert.deepEqual([of(toggled.id).newCdf, of(toggled.id).confidence], [-300_000, "reliable"]);
      assert.deepEqual([of(typed.id).newCdf, of(typed.id).confidence], [-700_000, "MANUAL REVIEW"]);
      assert.match(of(typed.id).reason, /BEFORE the toggle existed/);
      assert.deepEqual([of(zero.id).action, of(zero.id).confidence], ["marker-only", "reliable"]);
      assert.deepEqual([of(cOwes.id).newCdf, of(cOwes.id).confidence], [90_000, "reliable"]);
      assert.deepEqual([of(cPlus.id).newCdf, of(cPlus.id).confidence], [-40_000, "MANUAL REVIEW"]);
      // Planning is read-only: the stored rows are exactly what they were.
      assert.equal((await prisma.branchGoodsOpeningBalance.findUnique({ where: { branchId: owes.id } }))!.amountCdf, -500_000);
      assert.equal((await prisma.customerOpeningBalance.findUnique({ where: { customerId: cPlus.id } }))!.amountCdf, 40_000);
    } finally {
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: [owes.id, toggled.id, typed.id, zero.id] } } });
      await prisma.branch.deleteMany({ where: { id: { in: [owes.id, toggled.id, typed.id, zero.id] } } });
      await prisma.customerOpeningBalance.deleteMany({ where: { customerId: { in: [cOwes.id, cPlus.id] } } });
      await prisma.customer.deleteMany({ where: { id: { in: [cOwes.id, cPlus.id] } } });
    }
  });

  test("transaction tables: amounts only (no negative amounts), one stored direction (BranchPayment.flowDirection); snapshots are inventoried, never touched", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const inv = await transactionInventory();
    assert.equal(inv.length, 9);
    for (const row of inv) assert.equal(row.negativeAmounts, 0, `${row.table}: a negative stored amount would invert its effect under any formula`);
    assert.deepEqual(inv.filter((r) => r.migrate !== 0).map((r) => r.table), ["BranchPayment"]);
    const snaps = await snapshotInventory();
    assert.ok(Array.isArray(snaps.savedStatements) && Array.isArray(snaps.generatedReports));
  });
});

describe("CLI guards — nothing runs without a confirmed backup and an explicit, reviewed id list", () => {
  const run = (args: string[]) => { try { return { code: 0, out: String(execFileSync("npx", ["tsx", "scripts/migrate-account-balance-convention.ts", ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })), err: "" }; } catch (e) { const x = e as { status?: number; stderr?: Buffer; stdout?: Buffer }; return { code: x.status ?? 1, out: String(x.stdout ?? ""), err: String(x.stderr ?? "") }; } };
  const snapshot = async () => JSON.stringify([await prisma.branchGoodsOpeningBalance.findMany({ orderBy: { id: "asc" } }), await prisma.customerOpeningBalance.findMany({ orderBy: { id: "asc" } }), await prisma.auditLog.count()]);

  test("the dry run (no flags) changes nothing; --apply and --rollback are REFUSED without --confirm-backup; --apply is REFUSED without --openings", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const before = await snapshot();
    const dry = run([]);
    assert.equal(dry.code, 0);
    assert.match(dry.out, /DRY RUN — nothing was changed\./);
    for (const args of [["--apply"], ["--rollback"], ["--apply", "--openings=abc"]]) {
      const r = run(args);
      assert.equal(r.code, 2, args.join(" "));
      assert.match(r.err, /REFUSED: pass --confirm-backup/);
    }
    const noIds = run(["--apply", "--confirm-backup"]);
    assert.equal(noIds.code, 2);
    assert.match(noIds.err, /REFUSED: --apply needs --openings=/);
    assert.equal(await snapshot(), before, "rows and audit log untouched by every refused invocation and by the dry run");
  });
});

describe("apply / idempotency / safety / rollback — on throwaway accounts only", () => {
  const db = new PrismaClient();
  after(async () => { await db.$disconnect(); });

  test("converts ONLY approved reliable rows, value + marker together, balances unchanged; second run = 0 changes; rollback restores exactly", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const testStartedAt = new Date();
    const mk = (n: string) => prisma.branch.create({ data: { name: `[test] mig-apply-${n} ${uniq()}`, type: "branch" } });
    const [owes, review, zero, unapproved] = await Promise.all([mk("owes"), mk("review"), mk("zero"), mk("unapproved")]);
    const cust = await prisma.customer.create({ data: { name: `[test] mig-apply-c ${uniq()}` } });
    const ids = [owes.id, review.id, zero.id, unapproved.id];
    const scope = { branchIds: ids, customerIds: [cust.id] };
    try {
      const eff = old(0, 1);
      const rOwes = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: owes.id, amountCdf: -65_780_250, amountUsd: -28_725, effectiveDate: eff, notes: "BBF" } });
      const rReview = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: review.id, amountCdf: 56_927_110, amountUsd: 24_859, effectiveDate: eff } });
      await prisma.$executeRaw`UPDATE "BranchGoodsOpeningBalance" SET "updatedAt" = ${new Date(ERA_B_START.getTime() - 86_400_000)} WHERE id = ${rReview.id}`;
      const rZero = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: zero.id, amountCdf: 0, amountUsd: 0, effectiveDate: eff } });
      const rUnapproved = await prisma.branchGoodsOpeningBalance.create({ data: { branchId: unapproved.id, amountCdf: -1_000, amountUsd: 0, effectiveDate: eff } });
      const rCust = await prisma.customerOpeningBalance.create({ data: { customerId: cust.id, amountCdf: -90_000, amountUsd: 0, effectiveDate: eff } });
      await prisma.branchGoodsDispatch.create({ data: { branchId: owes.id, date: old(1, 5), currency: "CDF", totalValue: 1_000_000, status: "approved" } });
      const balances = async () => Promise.all([...ids.map(async (id) => (await getBranchGoodsBalanceOnly(id)).balanceCdf), (async () => (await getCustomerBalanceOnly(cust.id))!.balanceCdf)()]);
      const before = await balances();
      assert.deepEqual(before, [66_780_250, -56_927_110, 0, 1_000, 90_000]);
      const untouched = async (id: string) => JSON.stringify(await prisma.branchGoodsOpeningBalance.findUnique({ where: { id } }));
      const reviewBefore = await untouched(rReview.id), owesMeta = (await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rOwes.id } }))!;
      const audit0 = await prisma.auditLog.count();

      // SAFETY 1 — approving a MANUAL REVIEW row aborts everything.
      const plan = await planOpeningBalances(scope);
      await assert.rejects(applyOpeningMigration(plan, [rOwes.id, rReview.id], db), /MANUAL REVIEW/);
      // SAFETY 2 — an unknown id aborts everything.
      await assert.rejects(applyOpeningMigration(plan, [rOwes.id, "does-not-exist"], db), /does not exist in the plan/);
      assert.equal((await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rOwes.id } }))!.convention, "legacy", "nothing was half-applied");
      assert.equal(await prisma.auditLog.count(), audit0);

      // APPLY — only rOwes and the customer row are approved.
      const logs = await applyOpeningMigration(plan, [rOwes.id, rCust.id], db);
      assert.deepEqual(logs.map((l) => [l.rowId, l.migrationType]).sort(), [[rCust.id, "opening-balance-convert"], [rOwes.id, "opening-balance-convert"], [rZero.id, "opening-balance-marker-only"]].sort());
      const after = (await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rOwes.id } }))!;
      assert.deepEqual([after.amountCdf, after.amountUsd, after.convention], [65_780_250, 28_725, "business"], "database opening = business opening");
      assert.deepEqual([after.notes, after.effectiveDate.toISOString(), after.updatedAt.toISOString(), after.createdAt.toISOString(), after.branchId], [owesMeta.notes, owesMeta.effectiveDate.toISOString(), owesMeta.updatedAt.toISOString(), owesMeta.createdAt.toISOString(), owesMeta.branchId], "notes, dates, updatedAt and ids untouched");
      assert.equal((await prisma.customerOpeningBalance.findUnique({ where: { id: rCust.id } }))!.amountCdf, 90_000);
      assert.equal((await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rZero.id } }))!.convention, "business");
      assert.equal(await untouched(rReview.id), reviewBefore, "the MANUAL_REVIEW row is byte-for-byte untouched");
      assert.equal((await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rUnapproved.id } }))!.convention, "legacy", "a reliable row that was NOT approved is not converted");
      assert.deepEqual(await balances(), before, "every balance is IDENTICAL before and after — value and marker moved together");
      assert.equal(await prisma.auditLog.count(), audit0 + 3, "one audit entry per changed row");
      const entry = await prisma.auditLog.findFirst({ where: { detail: { startsWith: `${MIGRATION_TAG} opening-balance-convert` }, newValues: { contains: rOwes.id } } });
      assert.deepEqual([JSON.parse(entry!.previousValues!).amountCdf, JSON.parse(entry!.newValues!).amountCdf, JSON.parse(entry!.newValues!).convention], [-65_780_250, 65_780_250, "business"]);

      // IDEMPOTENT — a second run (fresh plan) and a replay of the ORIGINAL plan both change nothing.
      assert.deepEqual(await applyOpeningMigration(await planOpeningBalances(scope), [rOwes.id, rCust.id], db), []);
      await assert.rejects(applyOpeningMigration(plan, [rOwes.id], db), /no longer matches the dry run/, "a stale plan can never convert a row twice");
      assert.equal((await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rOwes.id } }))!.amountCdf, 65_780_250);
      assert.equal(await prisma.auditLog.count(), audit0 + 3);
      assert.equal((await planOpeningBalances(scope)).find((r) => r.rowId === rOwes.id)!.action, "done");

      // SAFETY 3 — a value edited after the dry run aborts.
      const stalePlan = await planOpeningBalances(scope);
      await prisma.$executeRaw`UPDATE "BranchGoodsOpeningBalance" SET "amountCdf" = -2000 WHERE id = ${rUnapproved.id}`;
      await assert.rejects(applyOpeningMigration(stalePlan, [rUnapproved.id], db), /no longer matches the dry run/);
      assert.equal((await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rUnapproved.id } }))!.amountCdf, -2_000);

      // ROLLBACK — exactly the logged rows go back; balances still identical; second rollback = 0.
      const rolled = await rollbackOpeningMigration(db, { rowIds: [rOwes.id, rCust.id, rZero.id] });
      assert.equal(rolled.length, 3);
      const back = (await prisma.branchGoodsOpeningBalance.findUnique({ where: { id: rOwes.id } }))!;
      assert.deepEqual([back.amountCdf, back.amountUsd, back.convention], [-65_780_250, -28_725, "legacy"]);
      assert.deepEqual((await balances()).slice(0, 3), before.slice(0, 3));
      assert.deepEqual(await rollbackOpeningMigration(db, { rowIds: [rOwes.id, rCust.id, rZero.id] }), []);
    } finally {
      // This test's own migration audit entries (local test database only — see `before`).
      await prisma.auditLog.deleteMany({ where: { detail: { startsWith: MIGRATION_TAG }, createdAt: { gte: testStartedAt } } });
      await prisma.branchGoodsDispatch.deleteMany({ where: { branchId: { in: ids } } });
      await prisma.branchGoodsOpeningBalance.deleteMany({ where: { branchId: { in: ids } } });
      await prisma.branch.deleteMany({ where: { id: { in: ids } } });
      await prisma.customerOpeningBalance.deleteMany({ where: { customerId: cust.id } });
      await prisma.customer.delete({ where: { id: cust.id } });
    }
  });
});
