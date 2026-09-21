// Regression tests for system-wide table column sorting (2026-09-21).
//
// ONE canonical system: lib/useSortableRows.ts (sortRows comparator + click state) and
// components/shared/SortableHeader.tsx (a real <button> in the <th>, aria-sort, chevron). Every
// table's sorters return the row's UNDERLYING value; the generic report table — whose cells are
// already formatted by the time they reach the browser — goes through lib/reportCellSort.ts.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sortRows } from "../lib/useSortableRows";
import { reportCellSortValue, hasRunningBalanceColumn } from "../lib/reportCellSort";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const order = <T extends { id: string }>(rows: T[], valueOf: (r: T) => number | string | null | undefined, dir: "asc" | "desc") => sortRows(rows, valueOf, dir).map((r) => r.id).join("");

describe("sortRows — the one comparator behind every table", () => {
  test("1–3: ascending, descending, and the two are exact mirrors for distinct values", () => {
    const rows = [{ id: "a", v: 3 }, { id: "b", v: 1 }, { id: "c", v: 2 }];
    assert.equal(order(rows, (r) => r.v, "asc"), "bca");
    assert.equal(order(rows, (r) => r.v, "desc"), "acb");
  });

  test("4: dates — 'YYYY-MM-DD' business-date strings sort chronologically; the DISPLAYED text would not", () => {
    const rows = [{ id: "a", d: "2026-09-10" }, { id: "b", d: "2026-10-01" }, { id: "c", d: "2026-09-09" }, { id: "d", d: "2025-12-31" }];
    assert.equal(order(rows, (r) => r.d, "asc"), "dcab");
    assert.equal(order(rows, (r) => r.d, "desc"), "bacd");
    assert.equal(["10 Sep 2026", "01 Oct 2026", "09 Sep 2026"].sort()[0], "01 Oct 2026", "alphabetical order of the displayed dates is wrong");
  });

  test("5/6: numbers and currency amounts sort numerically — including negatives, zero and decimals", () => {
    const rows = [{ id: "a", v: 100_000 }, { id: "b", v: 2_000 }, { id: "c", v: 50_000 }, { id: "d", v: 10_000 }, { id: "e", v: -5.5 }, { id: "f", v: 0 }];
    assert.equal(order(rows, (r) => r.v, "asc"), "efbdca");
    assert.deepEqual(["100,000", "2,000", "50,000", "10,000"].sort(), ["10,000", "100,000", "2,000", "50,000"], "…which string sorting gets wrong");
    const usd = [{ id: "a", v: 100 }, { id: "b", v: 20 }, { id: "c", v: 5 }];
    assert.equal(order(usd, (r) => r.v, "asc"), "cba", '"$100" < "$20" < "$5" as strings; 5 < 20 < 100 as amounts');
  });

  test("7/8: text and status sort alphabetically, case-insensitively and numeric-aware", () => {
    const rows = [{ id: "a", v: "zawadi" }, { id: "b", v: "Amani" }, { id: "c", v: "bahati" }];
    assert.equal(order(rows, (r) => r.v, "asc"), "bca");
    const refs = [{ id: "a", v: "REF-20" }, { id: "b", v: "REF-3" }, { id: "c", v: "ref-100" }];
    assert.equal(order(refs, (r) => r.v, "asc"), "bac");
    const status = [{ id: "a", v: "pending" }, { id: "b", v: "approved" }, { id: "c", v: "rejected" }, { id: "d", v: "draft" }];
    assert.equal(order(status, (r) => r.v, "asc"), "bdac");
  });

  test("9–11: '', null, undefined and NaN are 'no value' — always LAST, both directions, never a crash or NaN comparison", () => {
    const rows: { id: string; v: number | string | null | undefined }[] = [{ id: "a", v: null }, { id: "b", v: 5 }, { id: "c", v: undefined }, { id: "d", v: 1 }, { id: "e", v: NaN }, { id: "f", v: "" }, { id: "g", v: "  " }];
    assert.equal(order(rows, (r) => r.v, "asc"), "dbacefg");
    assert.equal(order(rows, (r) => r.v, "desc"), "bdacefg");
    assert.equal(order([{ id: "a", v: 0 }, { id: "b", v: null }, { id: "c", v: -1 }], (r) => r.v, "asc"), "cab", "zero is a real value, not an empty one");
  });

  test("12/13: duplicates keep their incoming order in BOTH directions (stable), so results are deterministic", () => {
    const rows = [{ id: "a", v: 1 }, { id: "b", v: 1 }, { id: "c", v: 0 }, { id: "d", v: 1 }];
    assert.equal(order(rows, (r) => r.v, "asc"), "cabd");
    assert.equal(order(rows, (r) => r.v, "desc"), "abdc");
    for (let i = 0; i < 5; i++) assert.equal(order(rows, (r) => r.v, "asc"), "cabd");
  });

  test("14/15: search/filter first, THEN sort — only the filtered rows are ordered", () => {
    const rows = [{ id: "a", product: "AFRICA", value: 30 }, { id: "b", product: "FROMA", value: 99 }, { id: "c", product: "africa", value: 10 }, { id: "d", product: "AFRICA 2", value: 20 }];
    const filtered = rows.filter((r) => r.product.toLowerCase().includes("africa"));
    assert.equal(order(filtered, (r) => r.value, "desc"), "adc");
  });

  test("20: pure — never mutates the input array or its rows", () => {
    const rows = [{ id: "a", v: 2 }, { id: "b", v: 1 }];
    const snapshot = JSON.stringify(rows);
    const out = sortRows(rows, (r) => r.v, "asc");
    assert.equal(JSON.stringify(rows), snapshot);
    assert.notEqual(out, rows);
    assert.equal(out[0], rows[1], "same row objects, new order");
  });
});

describe("generic report table — typed sort values from already-formatted cells", () => {
  test("dates, money in both currencies, percentages, raw numbers and blanks", () => {
    assert.equal(reportCellSortValue("09 Sep 2026"), 20260909);
    assert.equal(reportCellSortValue("01 Oct 2026"), 20261001);
    assert.equal(reportCellSortValue("2026-09-09"), 20260909);
    assert.equal(reportCellSortValue("1,000 FC"), 1000);
    assert.equal(reportCellSortValue("$1,200.50"), 1200.5);
    assert.equal(reportCellSortValue("-$5"), -5);
    assert.equal(reportCellSortValue("12.5%"), 12.5);
    assert.equal(reportCellSortValue(42), 42);
    for (const blank of ["—", "-", "", "   ", null, undefined, NaN]) assert.equal(reportCellSortValue(blank as never), null);
    assert.equal(reportCellSortValue("Kambale Transport"), "Kambale Transport");
    assert.equal(reportCellSortValue("1,000 FC · $5"), "1,000 FC · $5", "a two-amount cell stays text — never half-parsed");
  });

  test("a report column sorts correctly end to end, and totals are not part of the rows", () => {
    const rows: (string | number)[][] = [["10 Sep 2026", "B", "60,075 FC"], ["09 Sep 2026", "A", "380,400 FC"], ["11 Sep 2026", "C", "—"], ["01 Oct 2026", "D", "32,600 FC"]];
    assert.deepEqual(sortRows(rows, (r) => reportCellSortValue(r[0]), "asc").map((r) => r[1]), ["A", "B", "C", "D"]);
    assert.deepEqual(sortRows(rows, (r) => reportCellSortValue(r[2]), "asc").map((r) => r[1]), ["D", "B", "A", "C"]);
    const preview = read("components/reports/ReportPreview.tsx");
    assert.match(preview, /sortRows\(unsortedRows, \(row\) => reportCellSortValue\(row\[sort\.col\]\), sort\.dir\)/);
    assert.match(preview, /\{totals && \(\s*<tfoot className="report-totals-row">/, "totals stay a separate <tfoot>");
    assert.match(preview, /const pairs = table\.rows\.map\(\(row, i\) => \(\{ row, id: \(table\.rowIds \?\? \[\]\)\[i\] \}\)\);/, "a row's View link id travels with the row");
  });

  test("running-balance ledgers are never sortable", () => {
    assert.equal(hasRunningBalanceColumn(["Date", "Description", "Debit USD", "Credit USD", "Balance USD", "Balance CDF"]), true);
    assert.equal(hasRunningBalanceColumn(["Branch", "Opening Balance", "Ending Balance"]), false);
    assert.equal(hasRunningBalanceColumn(["Branch", "Closing Balance USD", "Outstanding CDF"]), false);
    for (const f of ["components/reports/StatementLedger.tsx", "components/reports/CashFlowPanel.tsx"]) assert.doesNotMatch(read(f), /SortableHeader|useSortableRows/, `${f} keeps chronological order`);
  });
});

describe("Audit Log — server-side sort through an explicit allowlist", () => {
  const actions = read("app/actions.ts");
  test("a column KEY maps to an approved orderBy; anything else falls back to the default; id is always the final key", () => {
    const block = actions.slice(actions.indexOf("const AUDIT_LOG_SORT_FIELDS"), actions.indexOf("function auditLogRowsToItems("));
    for (const key of ["when", "actor", "role", "action", "entity", "detail", "branch", "ip"]) assert.match(block, new RegExp(`\\b${key}: \\(dir\\) =>`), key);
    assert.match(block, /Object\.prototype\.hasOwnProperty\.call\(AUDIT_LOG_SORT_FIELDS, sort\.key\)/, "no prototype keys, no arbitrary field names");
    assert.match(block, /const dir = sort\?\.dir === "asc" \? "asc" : "desc";/, "direction is normalised, never passed through");
    assert.match(block, /return field \? \[field\(dir\), \{ id: "desc" \}\] : \[\{ createdAt: "desc" \}, \{ id: "desc" \}\];/);
    assert.doesNotMatch(block, /\[sort\.key\]: |orderBy: \{ \[/, "the client string never becomes a Prisma field name");
  });

  test("still permission-checked and read-only; the table re-queries page 1 on a header click and pages in that order", () => {
    const fn = actions.slice(actions.indexOf("export async function getAuditLogPage("));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    assert.match(body, /requirePermission\("audit-log", "view"\)/);
    assert.doesNotMatch(body, /\.(create|update|delete|upsert)(Many)?\(|audit\(/);
    const table = read("components/audit/AuditLogTable.tsx");
    assert.match(table, /getAuditLogPage\(0, currentFilters, sort\)/);
    assert.match(table, /getAuditLogPage\(items\.length, currentFilters, sort\)/);
    assert.match(table, /\}, \[q, userId, action, entity, from, to, sort\]\);/);
  });
});

describe("wiring across the app", () => {
  const UPDATED = [
    "components/suppliers/PurchasesTable.tsx", "components/suppliers/PaymentsTable.tsx", "components/suppliers/DeclarerPaymentsTable.tsx",
    "components/suppliers/GoodsReceivedTable.tsx", "components/suppliers/GoodsSettlementsTable.tsx", "components/suppliers/SuppliersTable.tsx",
    "components/suppliers/DeclarersTable.tsx", "components/suppliers/DeclarerDispatchTable.tsx", "components/suppliers/TransportPayableTable.tsx",
    "components/branches/accounts/BranchDispatchesTable.tsx", "components/branches/accounts/BranchGoodsSettlementsTable.tsx",
    "components/branches/accounts/BranchPaymentsTable.tsx", "components/branches/accounts/BranchAccountsListTable.tsx",
    "components/branches/BranchPerformanceOverviewTable.tsx", "components/customers/SalesTable.tsx", "components/customers/CustomerPaymentsTable.tsx",
    "components/customers/CustomersTable.tsx", "components/daily-reports/DailyReportsTable.tsx", "components/daily-reports/TrashTable.tsx",
    "components/expenses/ExpensesTable.tsx", "components/expenses/CategoriesTable.tsx", "components/inventory/StockAdjustmentsTable.tsx",
    "components/inventory/ValuationHistoryTable.tsx", "components/inventory/WarehouseStockTable.tsx", "components/inventory/BranchStockTable.tsx",
    "components/inventory/DeclarerStockTable.tsx", "components/inventory/DeclarerStockGroupModal.tsx", "components/inventory/DriversTable.tsx",
    "components/products/ProductsTable.tsx", "components/products/ProductDetailModal.tsx", "components/products/LowStockCard.tsx",
    "components/users/UsersTable.tsx", "components/branchProfit/ProfitTable.tsx", "components/branchProfit/MonthlyBranchProfitTrashTable.tsx",
    "components/finance/CurrencyConversionHistory.tsx", "components/finance/ExchangeRatePanel.tsx", "components/reports/ReportHistoryPageClient.tsx",
    "components/dashboard/RecentActivityPanel.tsx", "components/dashboard/SupplierPaymentSummaryWidget.tsx", "components/audit/AuditLogTable.tsx",
    "components/reports/ReportPreview.tsx",
  ];

  test("every updated table uses the ONE shared header component (no per-table sort UI was created)", () => {
    for (const f of UPDATED) assert.match(read(f), /makeSortableHeader|<SortableHeader /, f);
    const made = fs.readdirSync(path.join(__dirname, "../components"), { recursive: true }).map(String).filter((f) => /Sort\w*\.tsx$/.test(f) && !f.endsWith("SortableHeader.tsx"));
    assert.deepEqual(made, [], "no DeclarerDispatchSort.tsx / CustomerSalesSort.tsx style components");
  });

  test("client-sorted tables render from the sorted list and never sort by calling the server", () => {
    for (const f of UPDATED) {
      if (/AuditLogTable|ReportPreview/.test(f)) continue;
      const src = read(f);
      assert.match(src, /useSortableRows\(/, f);
      assert.match(src, /sorted(: \w+)?[,} ]/, f);
      assert.doesNotMatch(src, /toggleSort\([^)]*\)[^;\n]*(router|await|fetch)/, f);
    }
  });

  test("first click ascending, second descending, a new column restarts ascending; no initial sort unless a table already had one", () => {
    const hook = read("lib/useSortableRows.ts");
    assert.match(hook, /if \(key === sortKey\) setSortDir\(\(d\) => \(d === "asc" \? "desc" : "asc"\)\);/);
    assert.match(hook, /else \{ setSortKey\(key\); setSortDir\(options\?\.firstClickDir \?\? "asc"\); \}/);
    assert.match(hook, /if \(!sortKey\) return rows;/);
  });

  test("18/19 accessibility + 17 touch: a real button, aria-sort ascending/descending/none, a non-colour indicator, a focus ring", () => {
    const header = read("components/shared/SortableHeader.tsx");
    assert.match(header, /aria-sort=\{active \? \(dir === "asc" \? "ascending" : "descending"\) : "none"\}/);
    assert.match(header, /<button\s+type="button"\s+className="sort-header-btn"/);
    assert.match(header, /transform: active && dir === "asc" \? "rotate\(180deg\)" : undefined/);
    assert.match(header, /opacity: active \? 1 : 0\.35/, "only the active column's chevron is solid");
    const css = read("app/globals.css");
    assert.match(css, /\.sort-header-btn:focus-visible\{outline:/);
    assert.match(css, /\.sort-header-btn\{[^}]*min-height:/, "a touch-sized target");
  });

  test("action / checkbox columns stay plain <th>, and forms' entry tables + document line-item tables are untouched", () => {
    assert.match(read("components/suppliers/PaymentsTable.tsx"), /<th style=\{\{ width: 32 \}\}><RowCheckbox/);
    for (const f of ["components/suppliers/TransactionProductLines.tsx", "components/customers/SaleProductLines.tsx", "components/suppliers/DeclarerDispatchForm.tsx", "components/customers/SaleDetailModal.tsx", "components/users/PermissionMatrixForm.tsx"]) {
      assert.doesNotMatch(read(f), /SortableHeader|useSortableRows/, f);
    }
  });
});
