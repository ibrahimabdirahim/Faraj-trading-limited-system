// Tests for PHASE 1 of the account-balance convention migration (2026-09-21): the dry run.
//   • §21 — EXISTING (historical, pre-deployment-shaped) data gives the business formulas' result on
//     every surface; nothing "starts from zero".
//   • The opening-balance plan classifies every stored row: reliable vs MANUAL REVIEW.
//   • The script is read-only and refuses --apply in this phase.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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
import { planOpeningBalances, accountComparison, transactionInventory, snapshotInventory } from "../scripts/migrate-account-balance-convention";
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
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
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

      const plan = await planOpeningBalances();
      const of = (id: string) => plan.find((r) => r.accountId === id)!;
      assert.deepEqual([of(owes.id).newCdf, of(owes.id).action, of(owes.id).confidence], [500_000, "convert", "reliable"]);
      assert.deepEqual([of(toggled.id).newCdf, of(toggled.id).confidence], [-300_000, "reliable"]);
      assert.deepEqual([of(typed.id).newCdf, of(typed.id).confidence], [-700_000, "MANUAL REVIEW"]);
      assert.match(of(typed.id).reason, /BEFORE the toggle existed/);
      assert.deepEqual([of(zero.id).action, of(zero.id).confidence], ["none (zero)", "reliable"]);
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

describe("the script itself — read-only, and --apply is refused in this phase", () => {
  test("source contains no Prisma write of any kind", () => {
    const src = read("scripts/migrate-account-balance-convention.ts").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe|\$transaction)\(/);
  });

  test("`--apply` exits non-zero with REFUSED and changes nothing", async (t) => {
    if (!dbAvailable) return t.skip(dbSkipReason);
    const before = JSON.stringify(await prisma.branchGoodsOpeningBalance.findMany({ orderBy: { id: "asc" } }));
    let code = 0, stderr = "";
    try { execFileSync("npx", ["tsx", "scripts/migrate-account-balance-convention.ts", "--apply"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (e) { const err = e as { status?: number; stderr?: Buffer }; code = err.status ?? 1; stderr = String(err.stderr ?? ""); }
    assert.equal(code, 2);
    assert.match(stderr, /REFUSED/);
    assert.equal(JSON.stringify(await prisma.branchGoodsOpeningBalance.findMany({ orderBy: { id: "asc" } })), before);
  });
});
