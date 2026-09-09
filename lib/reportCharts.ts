// Derives a small, curated set of chart specs directly from an already-computed ReportTable (and
// its optional branchPerformance section) — no new queries, works across all report types.
// Four chart kinds: a single-hue "trend" line, a single-hue "breakdown" bar, a "donut" (share of
// a total by category), and a "grouped" bar (two related metrics side by side per category).
// Donut slices are capped at the validated 3-hue set (see app/globals.css's --chart-1/2/3 and
// ExpenseBreakdownChart.tsx) plus a muted "Other" — a pie has no adjacent-only ordering (any two
// slices can sit next to each other), so it only gets the slots proven safe under an *all-pairs*
// CVD comparison, never the full 8-hue categorical set. Grouped bars use two fixed, per-spec
// colors (chosen by the caller from the validated category-color table), not a cycled palette.
import type { ReportTable } from "./reports";

export type ChartPoint = { name: string; value: number; color?: string };
export type GroupedPoint = { name: string; a: number; b: number };
export type ChartSeries =
  | { kind: "trend"; metricLabel: string; data: ChartPoint[] }
  | { kind: "breakdown"; metricLabel: string; data: ChartPoint[] }
  | { kind: "donut"; metricLabel: string; data: ChartPoint[] }
  | { kind: "grouped"; metricLabel: string; seriesLabels: [string, string]; seriesColors: [string, string]; data: GroupedPoint[] };

// Matches fmtDate's "01 Jan 2026" output — the shape every date column in lib/reports.ts uses.
const DATE_RE = /^\d{2}\s[A-Za-z]{3}\s\d{4}$/;

function trendFromColumns(table: ReportTable, nameCol: number, valueCol: number, metricLabel: string): ChartSeries | null {
  if (nameCol < 0 || valueCol < 0) return null;
  const data = table.rows.map((r) => ({ name: String(r[nameCol]), value: Number(r[valueCol]) || 0 }));
  return data.length ? { kind: "trend", metricLabel, data } : null;
}

function breakdownFromColumns(table: ReportTable, nameCol: number, valueCol: number, metricLabel: string, n = 8): ChartSeries | null {
  if (nameCol < 0 || valueCol < 0) return null;
  const data = table.rows
    .map((r) => ({ name: String(r[nameCol]), value: Number(r[valueCol]) || 0 }))
    .filter((d) => d.value !== 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, n);
  return data.length ? { kind: "breakdown", metricLabel, data } : null;
}

function breakdownFromRows(rows: (string | number)[][], nameCol: number, valueCol: number, metricLabel: string, n = 8): ChartSeries | null {
  if (nameCol < 0 || valueCol < 0) return null;
  const data = rows
    .map((r) => ({ name: String(r[nameCol]), value: Number(r[valueCol]) || 0 }))
    .filter((d) => d.value !== 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, n);
  return data.length ? { kind: "breakdown", metricLabel, data } : null;
}

// Aggregates raw transaction-level rows (one row per purchase/payment/ledger entry) by a
// grouping column (e.g. Supplier) before charting — the generic per-row picker would otherwise
// produce one bar per transaction instead of one per entity.
function groupSumTop(rows: (string | number)[][], nameCol: number, valueCol: number, metricLabel: string, n = 8): ChartSeries | null {
  if (nameCol < 0 || valueCol < 0) return null;
  const totals = new Map<string, number>();
  for (const r of rows) {
    const name = String(r[nameCol]);
    totals.set(name, (totals.get(name) ?? 0) + (Number(r[valueCol]) || 0));
  }
  const data = [...totals.entries()]
    .map(([name, value]) => ({ name, value }))
    .filter((d) => d.value !== 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, n);
  return data.length ? { kind: "breakdown", metricLabel, data } : null;
}

// Aggregates raw transaction-level rows by a grouping column into TWO summed value columns at
// once (e.g. Sent vs Confirmed per Branch) — the two-value sibling of groupSumTop, for "grouped"
// specs built from per-transaction rows rather than one-row-per-entity tables.
function groupedSumTop(rows: (string | number)[][], nameCol: number, aCol: number, bCol: number, metricLabel: string, seriesLabels: [string, string], seriesColors: [string, string], n = 8): ChartSeries | null {
  if (nameCol < 0 || aCol < 0 || bCol < 0) return null;
  const totals = new Map<string, { a: number; b: number }>();
  for (const r of rows) {
    const name = String(r[nameCol]);
    const cur = totals.get(name) ?? { a: 0, b: 0 };
    cur.a += Number(r[aCol]) || 0;
    cur.b += Number(r[bCol]) || 0;
    totals.set(name, cur);
  }
  const data = [...totals.entries()]
    .map(([name, v]) => ({ name, ...v }))
    .filter((d) => d.a !== 0 || d.b !== 0)
    .sort((a, b) => (b.a + b.b) - (a.a + a.b))
    .slice(0, n);
  return data.length ? { kind: "grouped", metricLabel, seriesLabels, seriesColors, data } : null;
}

// One-row-per-entity sibling of groupedSumTop — reads two value columns directly off the table
// instead of aggregating transaction rows.
function groupedFromColumns(table: ReportTable, nameCol: number, aCol: number, bCol: number, metricLabel: string, seriesLabels: [string, string], seriesColors: [string, string], n = 8): ChartSeries | null {
  if (nameCol < 0 || aCol < 0 || bCol < 0) return null;
  const data = table.rows
    .map((r) => ({ name: String(r[nameCol]), a: Number(r[aCol]) || 0, b: Number(r[bCol]) || 0 }))
    .filter((d) => d.a !== 0 || d.b !== 0)
    .slice(0, n);
  return data.length ? { kind: "grouped", metricLabel, seriesLabels, seriesColors, data } : null;
}

// Validated 3-hue set for donut slices (see ExpenseBreakdownChart.tsx) — every categorical
// breakdown-by-share chart in Reports folds into the top 3 + a muted "Other", never more.
const DONUT_SLOTS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"];
const DONUT_OTHER = "var(--muted)";

function donutFromEntries(entries: { name: string; value: number }[], metricLabel: string): ChartSeries | null {
  const sorted = entries.filter((d) => d.value > 0).sort((a, b) => b.value - a.value);
  if (!sorted.length) return null;
  const data: ChartPoint[] = sorted.slice(0, 3).map((d, i) => ({ ...d, color: DONUT_SLOTS[i] }));
  const otherTotal = sorted.slice(3).reduce((a, d) => a + d.value, 0);
  if (otherTotal > 0) data.push({ name: "Other", value: otherTotal, color: DONUT_OTHER });
  return { kind: "donut", metricLabel, data };
}

function donutFromColumns(table: ReportTable, nameCol: number, valueCol: number, metricLabel: string): ChartSeries | null {
  if (nameCol < 0 || valueCol < 0) return null;
  return donutFromEntries(table.rows.map((r) => ({ name: String(r[nameCol]), value: Number(r[valueCol]) || 0 })), metricLabel);
}

function donutGroupSum(rows: (string | number)[][], nameCol: number, valueCol: number, metricLabel: string): ChartSeries | null {
  if (nameCol < 0 || valueCol < 0) return null;
  const totals = new Map<string, number>();
  for (const r of rows) {
    const name = String(r[nameCol]);
    totals.set(name, (totals.get(name) ?? 0) + (Number(r[valueCol]) || 0));
  }
  return donutFromEntries([...totals.entries()].map(([name, value]) => ({ name, value })), metricLabel);
}

// The original generic picker (trend if the first column is date-shaped, else a breakdown of
// the top 8 rows by the first meaningful numeric column) — kept as a fallback so a report type
// with no curated rule of its own never regresses to zero charts.
function pickDefaultSpec(table: ReportTable): ChartSeries | null {
  if (!table.rows.length || !table.numericCols.length) return null;
  const nameCol = table.columns.findIndex((_, i) => !table.numericCols.includes(i));
  if (nameCol === -1) return null;
  const primaryCol = table.numericCols.find((i) => table.columns[i] !== "Rank") ?? table.numericCols[0];
  const metricLabel = table.columns[primaryCol];
  const isTrend = nameCol === 0 && table.rows.every((r) => typeof r[nameCol] === "string" && DATE_RE.test(r[nameCol] as string));
  return isTrend ? trendFromColumns(table, nameCol, primaryCol, metricLabel) : breakdownFromColumns(table, nameCol, primaryCol, metricLabel);
}

function branchPerformanceScoreSpec(table: ReportTable): ChartSeries | null {
  const bp = table.branchPerformance;
  if (!bp) return null;
  const nameIdx = bp.columns.indexOf("Branch");
  const scoreIdx = bp.columns.indexOf("Score");
  return breakdownFromRows(bp.rows, nameIdx, scoreIdx, "Performance Score");
}

// Returns a curated 0-4 chart specs for this report's own shape/filters — never a new query,
// only derived from data already on `table`. Charts render in Preview/Full Screen/Print only
// (see ReportCharts.tsx); PDF/Excel stay chart-free.
export function buildChartSpecs(table: ReportTable): ChartSeries[] {
  const specs: ChartSeries[] = [];
  const col = (name: string) => table.columns.indexOf(name);

  switch (table.slug) {
    case "weekly": {
      const t1 = trendFromColumns(table, 0, col("Cash CDF"), "Cash CDF");
      const t2 = trendFromColumns(table, 0, col("Expenses CDF"), "Expenses CDF");
      if (t1) specs.push(t1);
      if (t2) specs.push(t2);
      break;
    }
    case "daily": case "monthly": case "annual": case "custom": case "finance": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Cash CDF"), "Cash CDF");
      const b2 = breakdownFromColumns(table, col("Branch"), col("Expenses CDF"), "Expenses CDF");
      if (b1) specs.push(b1);
      if (b2) specs.push(b2);
      const b3 = branchPerformanceScoreSpec(table);
      if (b3) specs.push(b3);
      break;
    }
    // Branch Comparison flagship. branchTable()'s "Revenue CDF" column is
    // sumRevenueAndExpenses()'s sum of each branch's own DailyReport.cashCdf (lib/metrics.ts) —
    // the same field BranchStatement's "Cash Collected" stat card shows for a single branch/day —
    // so "Revenue" and "Cash Collected" are the same number under this app's own terminology,
    // not two separate figures. Charts (and Phase 3's KPI cards) use the "Cash Collected" label.
    case "branch": {
      const d1 = donutFromColumns(table, col("Branch"), col("Revenue CDF"), "Cash Collected by Branch (CDF)");
      if (d1) specs.push(d1);
      const g1 = groupedFromColumns(table, col("Branch"), col("Revenue CDF"), col("Expenses CDF"), "Cash Collected vs Expenses (CDF)", ["Cash Collected", "Expenses"], ["var(--chart-1)", "var(--chart-8)"]);
      if (g1) specs.push(g1);
      const b1 = breakdownFromColumns(table, col("Branch"), col("Profit CDF"), "Profit by Branch (CDF)");
      if (b1) specs.push(b1);
      break;
    }
    case "profit": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Profit CDF"), "Profit CDF");
      if (b1) specs.push(b1);
      const b2 = branchPerformanceScoreSpec(table);
      if (b2) specs.push(b2);
      break;
    }
    // expenseTable() only has Category/CDF/USD — no Branch or date-of-month columns, so "by
    // branch" / "monthly trend" (from the spec's per-report chart list) aren't buildable here
    // without fabricating data; company-expense (a different, uncategorized slug) already has a
    // real per-branch breakdown for its own report type.
    case "expense": {
      const d1 = donutFromColumns(table, col("Category"), col("CDF"), "Expenses by Category (CDF)");
      if (d1) specs.push(d1);
      const usdIdx = col("USD");
      if (usdIdx !== -1 && table.rows.some((r) => Number(r[usdIdx]) > 0)) {
        const b2 = breakdownFromColumns(table, col("Category"), usdIdx, "Expenses (USD)");
        if (b2) specs.push(b2);
      }
      break;
    }
    case "cash": {
      const t1 = trendFromColumns(table, 0, col("Balance CDF"), "Cash Balance (CDF)");
      if (t1) specs.push(t1);
      const d1 = donutGroupSum(table.rows, col("Type"), col("Out CDF"), "Cash Out by Type (CDF)");
      if (d1) specs.push(d1);
      const g1 = groupedSumTop(table.rows, col("Type"), col("Out CDF"), col("Out USD"), "Cash Out — CDF vs USD", ["CDF", "USD"], ["var(--chart-1)", "var(--chart-3)"]);
      if (g1) specs.push(g1);
      break;
    }
    // Fixed 2026-09-08, updated 2026-09-09: purchaseTable (lib/reports.ts) used to have one
    // currency-blind "Amount" column (whatever currency each row happened to be in); this chart
    // summed that raw number straight across suppliers regardless of currency, silently adding
    // CDF and USD figures together. purchaseTable now has explicit "USD Amount"/"CDF Amount"
    // columns (each purchase's REAL dual-currency effect via its own stored rate, never today's)
    // — charted here as two separate per-currency breakdowns, same "always CDF, USD only when
    // real USD activity exists" pattern the outstanding-balance case below already uses, so CDF
    // and USD are never combined into one bar/number.
    //
    // 2026-09-09: purchaseTable is now one row per PRODUCT LINE, not one row per purchase — USD
    // Amount/CDF Amount are deliberately repeated on every product row of the same purchase (see
    // that function's own header comment), so summing table.rows directly here would count a
    // multi-product purchase's amount once per product line instead of once. Deduplicated by
    // Purchase Reference (col 1) first — any single row's USD/CDF Amount is representative of the
    // whole purchase, since they're identical across every one of its own rows.
    case "purchase": {
      const refIdx = col("Purchase Reference");
      const uniqueRows = refIdx === -1 ? table.rows : [...new Map(table.rows.map((r) => [r[refIdx], r])).values()];
      const b1 = groupSumTop(uniqueRows, col("Supplier"), col("CDF Amount"), "Purchases by Supplier (CDF)");
      if (b1) specs.push(b1);
      const usdIdx = col("USD Amount");
      if (usdIdx !== -1 && uniqueRows.some((r) => Number(r[usdIdx]) > 0)) {
        const b2 = groupSumTop(uniqueRows, col("Supplier"), usdIdx, "Purchases by Supplier (USD)");
        if (b2) specs.push(b2);
      }
      break;
    }
    case "payment": {
      const b1 = groupSumTop(table.rows, col("Supplier"), col("Paid CDF"), "Payments by Supplier (CDF)");
      if (b1) specs.push(b1);
      break;
    }
    case "goods-received": {
      const b1 = groupSumTop(table.rows, col("Supplier"), col("Quantity"), "Quantity Received by Supplier");
      if (b1) specs.push(b1);
      break;
    }
    case "outstanding-balance": {
      const d1 = donutFromColumns(table, col("Supplier"), col("Outstanding CDF"), "Outstanding Balance by Supplier (CDF)");
      if (d1) specs.push(d1);
      const g1 = groupedFromColumns(table, col("Supplier"), col("Purchases CDF"), col("Payments CDF"), "Purchases vs Payments (CDF)", ["Purchases", "Payments"], ["var(--chart-1)", "var(--chart-6)"]);
      if (g1) specs.push(g1);
      const usdIdx = col("Outstanding USD");
      if (usdIdx !== -1 && table.rows.some((r) => Number(r[usdIdx]) > 0)) {
        const b1 = breakdownFromColumns(table, col("Supplier"), usdIdx, "Outstanding Balance (USD)");
        if (b1) specs.push(b1);
      }
      break;
    }
    // declarationTable() keeps one currency per row (each Declaration is denominated in exactly
    // one of CDF/USD — see the schema comment) rather than splitting into "X CDF"/"X USD"
    // columns like every other supplier report — so a chart here must first split rows by
    // currency itself, never sum Outstanding/Total across rows of different currencies together.
    case "declaration": {
      const currIdx = col("Currency"), supplierIdx = col("Supplier"), outstandingIdx = col("Outstanding");
      if (currIdx !== -1 && supplierIdx !== -1 && outstandingIdx !== -1) {
        for (const cur of ["CDF", "USD"] as const) {
          const rows = table.rows.filter((r) => r[currIdx] === cur);
          const d = donutGroupSum(rows, supplierIdx, outstandingIdx, `Outstanding by Supplier (${cur})`);
          if (d) specs.push(d);
        }
      }
      break;
    }
    // inventoryTable() only has Branch/Weekly/Monthly valuation columns — no Product or
    // Warehouse dimension, so "stock value by product" / "warehouse vs branch" (from the spec's
    // per-report chart list) aren't buildable here without fabricating data.
    case "inventory": {
      const g1 = groupedFromColumns(table, col("Branch"), col("Weekly USD"), col("Monthly USD"), "Weekly vs Monthly Valuation (USD)", ["Weekly", "Monthly"], ["var(--chart-1)", "var(--chart-3)"]);
      if (g1) specs.push(g1);
      const d1 = donutFromColumns(table, col("Branch"), col("Monthly USD"), "Monthly Valuation by Branch (USD)");
      if (d1) specs.push(d1);
      break;
    }
    case "company-expense": {
      const b1 = groupSumTop(table.rows, col("Category"), col("Amount"), "Expenses by Category");
      if (b1) specs.push(b1);
      const b2 = groupSumTop(table.rows, col("Branch"), col("Amount"), "Expenses by Branch");
      if (b2) specs.push(b2);
      break;
    }
    // profitMonthlyTable() only has Branch/Amount/Currency/Notes — no Revenue/COGS/Gross Profit
    // breakdown (from the spec's per-report chart list) exists on this table.
    case "profit-monthly": {
      const d1 = donutFromColumns(table, col("Branch"), col("Amount"), "Monthly Profit by Branch");
      if (d1) specs.push(d1);
      break;
    }
    case "profit-branch": {
      // groupSumTop (not a straight trend) — Month/Year are separate columns here, not one
      // date-shaped column trendFromColumns can read, and this aggregates cleanly for either
      // shape the table can be in: one branch across many months, or many branches at once.
      const b1 = groupSumTop(table.rows, col("Branch"), col("Amount"), "Profit by Branch");
      if (b1) specs.push(b1);
      break;
    }
    case "profit-annual": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Total"), "Annual Profit (CDF)");
      if (b1) specs.push(b1);
      break;
    }
  }

  if (!specs.length) {
    const fallback = pickDefaultSpec(table);
    if (fallback) specs.push(fallback);
  }
  return specs.filter((s) => s.data.length > 0).slice(0, 4);
}
