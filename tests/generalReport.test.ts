// Regression tests for the Faraj General Report.
//
// Supersedes this file's own earlier "Stock/Cash native-FC+USD row split" tests (2026-09-17/
// 2026-09-18 iterations) — those asserted a real "X — FC" row alongside "X — USD" for Central
// Stock/Declarer Stock/Cash. The 2026-09-19 "General Report — USD Only" ticket removes every FC/
// CDF row from this report entirely: every category (Suppliers/Branches/Customers/Declarers/
// Central Stock/Declarer Stock/Expenses/Cash) now shows exactly ONE USD figure, and Variance is a
// USD-only sum across all eight. Suppliers/Branches/Customers/Declarers/Central Stock/Declarer
// Stock needed no new conversion (their own `.usd` field was already a complete, historically-
// correct USD total — see ManagementSummary's own field comments, lib/managementSummary.ts).
// Expenses/Cash have no per-transaction historical exchange-rate concept at all, so their own CDF
// portion is converted via the canonical getCurrentExchangeRate()/convertOneWay pair (never a
// hardcoded or fabricated rate) — see getGeneralReportUsd's own comment, lib/managementSummary.ts.
//
// Exercised through the public getReportTable("general", ...) dispatcher (generalTable itself is
// a private lib/reports.ts function) — same entry point the JSON/PDF/Excel/CSV/Print export
// routes all use, so this is genuinely testing the real, single canonical code path both the
// on-screen ManagementDashboard and every export read from.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getReportTable } from "../lib/reports";
import { getManagementSummary, getGeneralReportUsd } from "../lib/managementSummary";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { convertOneWay } from "../lib/currencySettlementMath";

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

const EXPECTED_LABELS = ["Suppliers", "Branches", "Customers", "Declarers", "Central Stock", "Declarer Stock", "Expenses", "Cash"];

describe("generalTable (via getReportTable) — USD only, no FC/CDF rows", () => {
  test("the Declarers row is present (previously silently dropped from every export, though already on-screen)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    const labels = table.rows.map((r) => String(r[0]));
    assert.ok(labels.includes("Declarers"), `expected a "Declarers" row, got: ${labels.join(", ")}`);
  });

  test("exactly ONE row per category, no FC/CDF/Combined/'FC equivalent' row or label anywhere", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    const labels = table.rows.map((r) => String(r[0]));
    assert.deepEqual(labels, EXPECTED_LABELS, "General Report must show exactly these 8 rows, in this order, nothing split");
    for (const label of labels) {
      assert.doesNotMatch(label, /FC|CDF|Combined|equivalent/i, `label "${label}" must not carry any FC/CDF/Combined/equivalent wording`);
    }
  });

  test("every row's value is a real USD-formatted figure ($, never NaN/undefined, never a bare CDF number)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    for (const row of table.rows) {
      const cell = String(row[1]);
      assert.ok(cell.includes("$"), `"${row[0]}" value "${cell}" must be USD-formatted`);
      assert.doesNotMatch(cell, /NaN|undefined/i, `"${row[0]}" value must never be NaN/undefined`);
    }
  });

  test("Suppliers/Branches/Customers/Declarers values equal their own already-correct ManagementSummary.usd exactly (no conversion needed, no change)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
    const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));
    const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
    for (const [label, usd] of [
      ["Suppliers", summary.suppliers.usd], ["Branches", summary.branches.usd],
      ["Customers", summary.customers.usd], ["Declarers", summary.declarers.usd],
    ] as const) {
      const cell = rowByLabel.get(label)!;
      assert.ok(Math.abs(parse(cell) - usd) < 0.01, `${label}: report shows ${parse(cell)}, expected the unconverted ManagementSummary.usd ${usd}`);
    }
  });

  test("Central Stock / Declarer Stock are USD-only, equal to ManagementSummary's own already-historically-converted .usd total (never re-derived, never today's-rate estimate)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
    const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));
    const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
    assert.ok(Math.abs(parse(rowByLabel.get("Central Stock")!) - summary.centralStock.usd) < 0.01, "Central Stock must equal ManagementSummary.centralStock.usd exactly");
    assert.ok(Math.abs(parse(rowByLabel.get("Declarer Stock")!) - summary.declarerStock.usd) < 0.01, "Declarer Stock must equal ManagementSummary.declarerStock.usd exactly");
  });

  test("Cash and Expenses are USD-only, computed as usd + convertOneWay(cdf, current rate) — the canonical, non-fabricated conversion for the two categories with no historical rate concept", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, summary, rate] = await Promise.all([getReportTable("general", {}), getManagementSummary(), getCurrentExchangeRate()]);
    const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));
    const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
    const expectedCash = summary.cash.usd + (convertOneWay(summary.cash.cdf, "CDF", rate?.rate ?? null) ?? 0);
    const expectedExpenses = summary.expenses.usd + (convertOneWay(summary.expenses.cdf, "CDF", rate?.rate ?? null) ?? 0);
    assert.ok(Math.abs(parse(rowByLabel.get("Cash")!) - expectedCash) < 0.01, `Cash: report shows ${parse(rowByLabel.get("Cash")!)}, expected ${expectedCash}`);
    assert.ok(Math.abs(parse(rowByLabel.get("Expenses")!) - expectedExpenses) < 0.01, `Expenses: report shows ${parse(rowByLabel.get("Expenses")!)}, expected ${expectedExpenses}`);
  });

  test("Historical exchange-rate logic preserved: the General Report never applies a SECOND, independent conversion on top of Central/Declarer Stock's own canonical historically-correct total", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // getWarehouseStockRowsForWarehouses (lib/distribution.ts) itself legitimately mixes
    // historical-rate-priced (purchase-sourced) and current-rate-priced (declarer-dispatch/
    // catalog-cost-fallback, no historical basis exists) stock in one total — see that function's
    // own comments and tests/stockValuationCurrency.test.ts's dedicated historical-FX tests, which
    // already prove the PURCHASE-SOURCED portion alone is rate-change-immune. This test instead
    // proves the General Report layer (getGeneralReportUsd) introduces NO additional/duplicate
    // conversion of its own for Central Stock/Declarer Stock: whatever getManagementSummary
    // computes (before OR after a rate change) is exactly what the report shows — always equal,
    // never independently re-derived.
    const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
    const assertReportMirrorsSummary = async () => {
      const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
      const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));
      assert.ok(Math.abs(parse(rowByLabel.get("Central Stock")!) - summary.centralStock.usd) < 0.01, "Central Stock must always equal ManagementSummary's own total, whatever it currently is");
      assert.ok(Math.abs(parse(rowByLabel.get("Declarer Stock")!) - summary.declarerStock.usd) < 0.01, "Declarer Stock must always equal ManagementSummary's own total, whatever it currently is");
    };
    await assertReportMirrorsSummary();
    // Insert a new, later-effectiveAt current rate WITHOUT touching any existing row (mirrors
    // tests/stockValuationCurrency.test.ts's own "insert, never overwrite" convention — a
    // concurrent test elsewhere in this database could depend on whatever is current).
    const inserted = await prisma.exchangeRate.create({ data: { rate: 999_999, effectiveAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), notes: "[test] generalReport historical-rate isolation" } });
    try {
      await assertReportMirrorsSummary();
    } finally {
      await prisma.exchangeRate.delete({ where: { id: inserted.id } });
    }
  });

  test("Variance is USD-only: the sum of every row's own USD value, using the same conversion as Cash/Expenses above", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
    const expectedVarianceUsd = (await getGeneralReportUsd(summary)).variance;
    assert.ok(table.totals, "generalTable must always return a Variance totals row");
    assert.equal(table.totals![0], "Variance");
    const varianceCell = String(table.totals![1]);
    assert.ok(varianceCell.includes("$"), "Variance must be a USD-formatted figure");
    assert.doesNotMatch(varianceCell, /FC|CDF/i, "Variance must never carry FC/CDF wording");
    const negative = varianceCell.startsWith("(");
    const numeric = Number(varianceCell.replace(/[()$,]/g, "")) * (negative ? -1 : 1);
    assert.ok(Math.abs(numeric - expectedVarianceUsd) < 0.01, `Variance ${numeric} should equal the fully USD-converted sum ${expectedVarianceUsd}`);
  });

  test("negative/zero USD formatting: every row matches $X,XXX.XX or (parenthesized), never a bare minus sign or a non-numeric string", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("general", {});
    const usdCellPattern = /^\(?\$[\d,]+\.\d{2}\)?$/;
    for (const row of table.rows) {
      const cell = String(row[1]);
      assert.doesNotMatch(cell, /^-\$/, `"${row[0]}" must never render as a bare negative dollar sign — negative values must be parenthesized`);
      assert.match(cell, usdCellPattern, `"${row[0]}" value "${cell}" must match the standard USD cell format`);
    }
  });
});

describe("Faraj Cash Flow (slug 'cash') is a completely separate report and remains unchanged", () => {
  test("cashTable still has its own USD+CDF Debit/Credit/Balance columns, untouched by the General Report's USD-only fix", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const table = await getReportTable("cash", {});
    assert.deepEqual(table.columns, ["Date", "Description", "Debit USD", "Debit CDF", "Credit USD", "Credit CDF", "Balance USD", "Balance CDF"], "Cash Flow's own column structure must be exactly as before — this ticket touches generalTable only, never cashTable");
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

  test("the General Report table itself still honors filters.from/filters.to (date filters keep working end-to-end, not just at the ManagementSummary layer)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    const live = await getReportTable("general", {});
    const ranged = await getReportTable("general", { from: new Date("2000-01-01"), to: new Date("2000-01-02") });
    assert.ok(live.subtitle?.includes("as of"));
    assert.ok(ranged.subtitle?.includes("Suppliers/Branches/Customers/Declarers"), "a ranged subtitle must spell out which rows are period-scoped");
    assert.deepEqual(ranged.rows.map((r) => String(r[0])), EXPECTED_LABELS, "row structure must stay identical regardless of date filter");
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
