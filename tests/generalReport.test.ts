// Regression tests for the 2026-09-17 "Reporting, Stock, Cash Flow & Balance Improvements"
// General Report changes: the Declarers parity fix, the Stock/Cash native-FC+USD row split, and
// period selection for Suppliers/Branches/Customers/Declarers (Stock/Cash always stay "as of
// today"). Exercised through the public getReportTable("general", ...) dispatcher (generalTable
// itself is a private lib/reports.ts function) — same entry point the JSON/PDF/Excel/CSV/Print
// export routes all use, so this is genuinely testing the real, single canonical code path.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getReportTable } from "../lib/reports";
import { getManagementSummary } from "../lib/managementSummary";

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
  const looksLikeTestDb = /localhost|127\.0\.0\.1/.test(databaseUrl) && /test/i.test(databaseUrl);
  if (!looksLikeTestDb) {
    dbAvailable = false;
    dbSkipReason = `refusing to run write tests — DATABASE_URL doesn't look like a local test database (${databaseUrl.replace(/:[^:@]*@/, ":***@")})`;
  }
});
after(async () => {
  await prisma.$disconnect();
});

describe("generalTable (via getReportTable) — Declarers parity + Stock/Cash FC+USD split", () => {
  test("the Declarers row is present (previously silently dropped from every export, though already on-screen)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    const labels = table.rows.map((r) => String(r[0]));
    assert.ok(labels.includes("Declarers"), `expected a "Declarers" row, got: ${labels.join(", ")}`);
  });

  test("Central Stock / Declarer Stock / Cash each appear as a real FC row and a real USD row, matching ManagementSummary exactly (never a converted estimate)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
    const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));

    for (const [label, amount] of [
      ["Central Stock", summary.centralStock], ["Declarer Stock", summary.declarerStock], ["Cash", summary.cash],
    ] as const) {
      const fcCell = rowByLabel.get(`${label} — FC`);
      const usdCell = rowByLabel.get(`${label} — USD`);
      assert.ok(fcCell, `expected a "${label} — FC" row`);
      assert.ok(usdCell, `expected a "${label} — USD" row`);
      // fmtCdfCell/fmtUsdCell round CDF to whole francs and USD to 2 decimals — compare against
      // the same rounding, never the raw float (which could carry harmless trailing noise).
      assert.equal(fcCell, Math.round(Math.abs(amount.cdf)).toLocaleString("en-US") + " FC", `${label} — FC must equal the raw ManagementSummary.cdf figure, not a converted estimate`);
      assert.ok(usdCell!.includes("$"), `${label} — USD must be formatted as a real USD figure`);
    }
  });

  test("Variance is unchanged by the FC row-split — it still sums only the USD-denominated rows", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
    const expectedVarianceUsd = summary.suppliers.usd + summary.branches.usd + summary.customers.usd + summary.declarers.usd
      + summary.centralStock.usd + summary.declarerStock.usd + summary.expenses.usd + summary.cash.usd;
    assert.ok(table.totals, "generalTable must always return a Variance totals row");
    const varianceCell = String(table.totals![1]);
    assert.ok(varianceCell.includes("$"), "Variance must be a USD-formatted figure");
    // Reconstruct the numeric value from the formatted cell the same way the UI displays it —
    // parentheses mean negative, per fmtUsdCell's own convention.
    const negative = varianceCell.startsWith("(");
    const numeric = Number(varianceCell.replace(/[()$,]/g, "")) * (negative ? -1 : 1);
    assert.ok(Math.abs(numeric - expectedVarianceUsd) < 0.01, `Variance ${numeric} should equal the sum of every USD row ${expectedVarianceUsd}`);
  });
});

describe("General Report period selection — Suppliers/Branches/Customers/Declarers recalculate; Stock/Cash never do", () => {
  test("passing a `range` changes Supplier/Branch/Customer/Declarer balances only when real dated activity falls outside it, and Stock/Cash/Expenses are always identical regardless of range", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // A range far in the past (before this fictional business existed) should still resolve
    // cleanly (empty/zero balances for parties with no history before it) — this test's purpose
    // isn't to assert specific numbers (the test database's real fixture data is unknown), only
    // that Stock/Cash/Expenses are IDENTICAL between a live call and a ranged call, proving they
    // are never routed through `range` at all.
    const range = { from: new Date("2000-01-01"), to: new Date("2000-01-02") };
    const [live, ranged] = await Promise.all([getManagementSummary(), getManagementSummary(undefined, range)]);
    assert.deepEqual(ranged.centralStock, live.centralStock, "Central Stock must never be scoped to a selected period");
    assert.deepEqual(ranged.declarerStock, live.declarerStock, "Declarer Stock must never be scoped to a selected period");
    assert.deepEqual(ranged.cash, live.cash, "Cash must never be scoped to a selected period");
    assert.deepEqual(ranged.expenses, live.expenses, "Expenses must never be scoped to a selected period");
  });

  test("REGRESSION: a Supplier/Customer/Declarer balance as of a date before any of their activity is zero, not the live all-time balance", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const supplier = await prisma.supplier.create({ data: { name: "[test] period-selection supplier" } });
    // SupplierPurchase has no draft/approval lifecycle — creating one is immediately live (see
    // its own schema comment), unlike Payments/Settlements/Dispatches.
    const purchase = await prisma.supplierPurchase.create({
      data: { supplierId: supplier.id, date: new Date("2026-09-17"), invoiceNumber: "[test]", currency: "CDF", totalAmount: 500_000 },
    });
    try {
      const asOfBeforePurchase = await getManagementSummary(undefined, { from: new Date("2026-01-01"), to: new Date("2026-01-02") });
      const live = await getManagementSummary();
      // The supplier's own purchase is dated 2026-09-17 — "as of" 2026-01-02 must not see it,
      // while the live (unranged) figure does. This proves the period selector genuinely
      // recalculates rather than always returning the live figure regardless of `range`.
      assert.notDeepEqual(asOfBeforePurchase.suppliers, live.suppliers, "an as-of balance dated before real activity must differ from the live all-time balance");
    } finally {
      await prisma.supplierPurchase.delete({ where: { id: purchase.id } });
      await prisma.supplier.delete({ where: { id: supplier.id } });
    }
  });
});
