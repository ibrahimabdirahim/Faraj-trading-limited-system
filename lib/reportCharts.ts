// Derives a small, curated set of chart specs directly from an already-computed ReportTable (and
// its optional branchPerformance section) — no new queries, works across all 15 report types.
// Two chart kinds only: a single-hue "trend" line or a single-hue "breakdown" bar. Deliberately
// no multi-series/grouped/donut chart type — several combinations of this app's existing color
// tokens (e.g. --good vs --crit) aren't reliably distinguishable, so every chart here stays
// single-series and relies on hue alone for exactly one metric at a time.
import type { ReportTable } from "./reports";

export type ChartPoint = { name: string; value: number };
export type ChartSeries = { kind: "trend" | "breakdown"; metricLabel: string; data: ChartPoint[] };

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
    case "branch": case "profit": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Profit CDF"), "Profit CDF");
      if (b1) specs.push(b1);
      const b2 = branchPerformanceScoreSpec(table);
      if (b2) specs.push(b2);
      break;
    }
    case "expense": {
      const b1 = breakdownFromColumns(table, col("Category"), col("CDF"), "Expenses (CDF)");
      if (b1) specs.push(b1);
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
      const b1 = groupSumTop(table.rows, col("Type"), col("Out CDF"), "Cash Out by Type (CDF)");
      if (b1) specs.push(b1);
      break;
    }
    case "purchase": {
      const b1 = groupSumTop(table.rows, col("Supplier"), col("Amount"), "Purchases by Supplier");
      if (b1) specs.push(b1);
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
      const b1 = breakdownFromColumns(table, col("Supplier"), col("Outstanding CDF"), "Outstanding Balance (CDF)");
      if (b1) specs.push(b1);
      break;
    }
    case "inventory": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Weekly USD"), "Weekly Valuation (USD)");
      const b2 = breakdownFromColumns(table, col("Branch"), col("Monthly USD"), "Monthly Valuation (USD)");
      if (b1) specs.push(b1);
      if (b2) specs.push(b2);
      break;
    }
    case "distribution": {
      const b1 = groupSumTop(table.rows, col("Branch"), col("Sent"), "Quantity Distributed by Branch");
      if (b1) specs.push(b1);
      const b2 = groupSumTop(table.rows, col("Product"), col("Sent"), "Quantity Distributed by Product");
      if (b2) specs.push(b2);
      break;
    }
    case "company-expense": {
      const b1 = groupSumTop(table.rows, col("Category"), col("Amount"), "Expenses by Category");
      if (b1) specs.push(b1);
      const b2 = groupSumTop(table.rows, col("Branch"), col("Amount"), "Expenses by Branch");
      if (b2) specs.push(b2);
      break;
    }
    case "profit-monthly": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Amount"), "Monthly Profit");
      if (b1) specs.push(b1);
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
    case "profit-performance": {
      const b1 = breakdownFromColumns(table, col("Branch"), col("Cash CDF"), "Cash Collected (CDF)");
      if (b1) specs.push(b1);
      const b2 = breakdownFromColumns(table, col("Branch"), col("Monthly Profit"), "Monthly Profit");
      if (b2) specs.push(b2);
      break;
    }
  }

  if (!specs.length) {
    const fallback = pickDefaultSpec(table);
    if (fallback) specs.push(fallback);
  }
  return specs.filter((s) => s.data.length > 0).slice(0, 4);
}
