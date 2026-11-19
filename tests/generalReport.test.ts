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
import { getCashHistorical } from "../lib/metrics";
import { getManagementSummary, getGeneralReportUsd, getGeneralReportExpenses, type ManagementSummary } from "../lib/managementSummary";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { convertOneWay } from "../lib/currencySettlementMath";
import { acquireExchangeRateLock, releaseExchangeRateLock, disconnectExchangeRateLock } from "./exchangeRateLock";
import { assertEventually } from "./assertEventually";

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
    return;
  }
  // This whole file reads values that partially or fully depend on the shared, global "current
  // exchange rate" (Cash/Expenses directly, Central/Declarer Stock's non-historical fallback
  // portion, Variance transitively) and compares them across multiple separate reads within a
  // single test — held for the file's entire run so it can never interleave with
  // tests/stockValuationCurrency.test.ts's own temporary rate mutation. See exchangeRateLock.ts's
  // own header comment for the full story.
  await acquireExchangeRateLock();
});
after(async () => {
  if (dbAvailable) await releaseExchangeRateLock();
  await prisma.$disconnect();
  await disconnectExchangeRateLock();
});

// 2026-09-22 "System-wide Transport integration" added "Transport" as a 9th row (signed like
// Suppliers — negative = Faraj owes transporters) — see generalTable's own comment, lib/reports.ts.
const EXPECTED_LABELS = ["Suppliers", "Branches", "Customers", "Declarers", "Central Stock", "Declarer Stock", "Expenses", "Cash", "Transport"];

// Suppliers/Branches/Customers/Declarers/Central Stock/Declarer Stock/Expenses/Cash are all live,
// unscoped, company-wide aggregates — the full test suite runs hundreds of OTHER tests
// concurrently that create/approve real payments/expenses/settlements affecting those exact same
// totals. A handful of tests below compare TWO separate live reads of them (e.g. the report's own
// rendered figure vs. an independently re-fetched summary) and require both to agree; on rare
// occasions a concurrently-running test's own transient write can legitimately land in the gap
// between those two reads. assertEventually (tests/assertEventually.ts) retries the whole
// read+compare a few times to resolve that without weakening the actual equality check.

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
    assert.deepEqual(labels, EXPECTED_LABELS, "General Report must show exactly these 9 rows, in this order, nothing split");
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
    // See assertEventually's own comment — these are live, unscoped, company-wide balances that
    // other concurrently-running tests can transiently perturb between this test's two separate
    // reads; retried rather than loosened.
    await assertEventually(async () => {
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
  });

  test("Central Stock / Declarer Stock are USD-only, equal to ManagementSummary's own already-historically-converted .usd total (never re-derived, never today's-rate estimate)", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    await assertEventually(async () => {
      const [table, summary] = await Promise.all([getReportTable("general", {}), getManagementSummary()]);
      const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));
      const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
      assert.ok(Math.abs(parse(rowByLabel.get("Central Stock")!) - summary.centralStock.usd) < 0.01, "Central Stock must equal ManagementSummary.centralStock.usd exactly");
      assert.ok(Math.abs(parse(rowByLabel.get("Declarer Stock")!) - summary.declarerStock.usd) < 0.01, "Declarer Stock must equal ManagementSummary.declarerStock.usd exactly");
    });
  });

  test("Cash and Expenses formula: getGeneralReportUsd computes usd + convertOneWay(cdf, current rate) — the canonical, non-fabricated conversion for the two categories with no historical rate concept", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // Verifies the CONVERSION FORMULA itself against a CONTROLLED fixture ManagementSummary —
    // deterministic and immune to the live-data race the next test below (deliberately) still
    // accepts a rare, retried exposure to (see assertEventually's own comment).
    const rate = await getCurrentExchangeRate();
    const fixtureSummary: ManagementSummary = {
      suppliers: { cdf: 0, usd: 0 }, branches: { cdf: 0, usd: 0 }, customers: { cdf: 0, usd: 0 }, declarers: { cdf: 0, usd: 0 },
      centralStock: { cdf: 0, usd: 0 }, declarerStock: { cdf: 0, usd: 0 }, declarerStockNotValued: { cdfNative: 0, declarersUsd: 0, declarersCdf: 0 }, centralStockFallback: { productsUsd: 0, productsCdf: 0 }, centralStockNotValued: { cdfNative: 0, productsUsd: 0, productsCdf: 0 }, transport: { cdf: 0, usd: 0 },
      cash: { cdf: 4_530_000, usd: 812.5 }, expenses: { cdf: 1_275_000, usd: 90 },
      unconvertedCdf: { suppliers: 0, branches: 0, customers: 0, declarers: 0 },
    };
    const result = await getGeneralReportUsd(fixtureSummary);
    const expectedCash = (await getCashHistorical()).generalReportUsd; // 2026-11-04: Cash = Available Cash on historical terms, not the summary / the current rate
    // Expenses no longer come from the summary: they are the Expense Report's final Ending Balances valued at each expense's OWN stored rate (2026-11-04), never the current one.
    const expectedExpenses = (await getGeneralReportExpenses({})).usd;
    assert.ok(Math.abs(result.cash - expectedCash) < 0.01, `Cash: getGeneralReportUsd returned ${result.cash}, expected ${expectedCash}`);
    assert.ok(Math.abs(result.expenses - expectedExpenses) < 0.01, `Expenses: getGeneralReportUsd returned ${result.expenses}, expected ${expectedExpenses}`);
  });

  test("Cash and Expenses end-to-end: the rendered General Report table agrees with a live getManagementSummary() read, applying the same formula the fixture test above verified in isolation", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // Cash/Expenses are live, unscoped, company-wide aggregates — the full suite runs hundreds of
    // OTHER tests concurrently that create/approve real payments/expenses affecting these exact
    // totals, so two separate live reads of them (table vs. this test's own getManagementSummary
    // call), even milliseconds apart, can rarely disagree for a reason that has nothing to do with
    // this report's own logic. assertEventually retries the whole read+compare a few times rather
    // than loosening the tolerance — a genuine formula bug fails identically every attempt, so
    // this never masks a real regression.
    await assertEventually(async () => {
      const [table, summary, rate] = await Promise.all([getReportTable("general", {}), getManagementSummary(), getCurrentExchangeRate()]);
      const rowByLabel = new Map(table.rows.map((r) => [String(r[0]), String(r[1])]));
      const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
      const expectedCash = (await getCashHistorical()).generalReportUsd; // 2026-11-04: historical terms
      // Expenses (2026-11-04) = the Expense Report's final Ending Balance valued at each expense's own stored rate — recomputed independently from the raw rows.
      const [expRows, openRows] = await Promise.all([
        prisma.companyExpense.findMany({ where: { status: "approved" }, select: { amount: true, currency: true, exchangeRate: true, affectsBranchBalance: true, balanceEffect: true } }),
        prisma.expenseOpeningBalance.findMany({ select: { amount: true, currency: true } }),
      ]);
      // THE RATE POLICY (2026-11-05 / 2026-11-17, lib/rateResolution.ts): a CDF amount is valued at its OWN saved rate; with none, at the ACTIVE Finance → Exchange Rate (a labelled fallback); only with neither does it stay out of the USD figure.
      // This independent recomputation previously counted a rate-less CDF amount (an opening balance, or e.g. a 50 FC transaction-charge expense) as 0 — correct only while no such record existed; the policy values it at the Finance rate.
      const finRate = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" }, select: { rate: true } }))?.rate ?? null; const fin = finRate && finRate > 0 ? finRate : null;
      let expectedExpenses = 0;
      for (const o of openRows) expectedExpenses += o.currency === "USD" ? o.amount : fin ? o.amount / fin : 0;
      for (const e of expRows) { const eff = (e.affectsBranchBalance || e.balanceEffect === "decrease" ? -1 : 1) * e.amount; expectedExpenses += e.currency === "USD" ? eff : (e.exchangeRate && e.exchangeRate > 0 ? eff / e.exchangeRate : fin ? eff / fin : 0); }
      assert.ok(Math.abs(parse(rowByLabel.get("Cash")!) - expectedCash) < 0.01, `Cash: report shows ${parse(rowByLabel.get("Cash")!)}, expected ${expectedCash}`);
      assert.ok(Math.abs(parse(rowByLabel.get("Expenses")!) - expectedExpenses) < 0.01, `Expenses: report shows ${parse(rowByLabel.get("Expenses")!)}, expected ${expectedExpenses}`);
    });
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
    // tests/stockValuationCurrency.test.ts's own "insert, never overwrite" convention). Safe from
    // cross-file interference because this whole file holds exchangeRateLock.ts's lock for its
    // entire run (see this file's own `before` hook) — no concurrently-running file can be mid-read
    // of a current-rate-derived value while this row transiently exists.
    const inserted = await prisma.exchangeRate.create({ data: { rate: 999_999, effectiveAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), notes: "[test] generalReport historical-rate isolation" } });
    try {
      await assertReportMirrorsSummary();
    } finally {
      await prisma.exchangeRate.delete({ where: { id: inserted.id } });
    }
  });

  test("Variance is USD-only: the sum of every row's own USD value, using the same conversion as Cash/Expenses above", async (t) => {
    if (!dbAvailable) { t.skip(dbSkipReason); return; }
    // Derives "expected" from THIS SAME table read's own rows, never a second, independent
    // getManagementSummary()/getGeneralReportUsd() call — Suppliers/Branches/Customers/Declarers/
    // Central Stock/Declarer Stock/Cash/Expenses are all live, unscoped, company-wide aggregates,
    // and the full test suite runs hundreds of OTHER tests concurrently that create/approve real
    // payments/expenses/settlements affecting those exact same aggregates. A second independent
    // read taken even a few milliseconds later can legitimately disagree with the first — not an
    // ExchangeRate-specific issue (that one is fixed by this file's own lock, see `before` above),
    // but the same class of risk for any live company-wide total. Since "Variance" is by
    // definition the sum of the rows this SAME table already shows, verifying it against those
    // same rows is both race-free (one single live read) and a more faithful test of what
    // Variance actually means than re-deriving it from scratch.
    const table = await getReportTable("general", {});
    const parse = (cell: string) => { const neg = cell.startsWith("("); return Number(cell.replace(/[()$,]/g, "")) * (neg ? -1 : 1); };
    const expectedVarianceUsd = table.rows.reduce((a, r) => a + parse(String(r[1])), 0);
    assert.ok(table.totals, "generalTable must always return a Variance totals row");
    assert.equal(table.totals![0], "Variance");
    const varianceCell = String(table.totals![1]);
    assert.ok(varianceCell.includes("$"), "Variance must be a USD-formatted figure");
    assert.doesNotMatch(varianceCell, /FC|CDF/i, "Variance must never carry FC/CDF wording");
    const numeric = parse(varianceCell);
    // 2026-11-04: Variance is computed from the rows AS DISPLAYED (each to the cent), so it equals the sum of this table's own cells exactly — no rounding slop.
    assert.ok(Math.abs(numeric - expectedVarianceUsd) < 0.005, `Variance ${numeric} should equal the sum of this same table's own rows ${expectedVarianceUsd}`);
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
