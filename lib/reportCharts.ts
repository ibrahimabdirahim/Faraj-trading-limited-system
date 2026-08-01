// Derives a simple chart series directly from an already-computed ReportTable — no new
// queries, works generically across all 15 report types. Two shapes: a "trend" line (when the
// table's first column is a date, e.g. the Weekly report) or a "breakdown" bar of the top 8
// rows by the first meaningful numeric metric (e.g. per-branch/per-supplier/per-category).
import type { ReportTable } from "./reports";

export type ChartPoint = { name: string; value: number };
export type ChartSeries = { kind: "trend" | "breakdown"; metricLabel: string; data: ChartPoint[] };

// Matches fmtDate's "01 Jan 2026" output — the shape every date column in lib/reports.ts uses.
const DATE_RE = /^\d{2}\s[A-Za-z]{3}\s\d{4}$/;

export function buildChartSeries(table: ReportTable): ChartSeries | null {
  if (!table.rows.length || !table.numericCols.length) return null;

  const nameCol = table.columns.findIndex((_, i) => !table.numericCols.includes(i));
  if (nameCol === -1) return null;
  // Skip a leading "Rank" column (numeric but not a meaningful metric) when picking the
  // primary figure to chart.
  const primaryCol = table.numericCols.find((i) => table.columns[i] !== "Rank") ?? table.numericCols[0];
  const metricLabel = table.columns[primaryCol];

  const isTrend = nameCol === 0 && table.rows.every((r) => typeof r[nameCol] === "string" && DATE_RE.test(r[nameCol] as string));
  if (isTrend) {
    return { kind: "trend", metricLabel, data: table.rows.map((r) => ({ name: String(r[nameCol]), value: Number(r[primaryCol]) || 0 })) };
  }

  const data = table.rows
    .map((r) => ({ name: String(r[nameCol]), value: Number(r[primaryCol]) || 0 }))
    .filter((d) => d.value !== 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);
  return data.length ? { kind: "breakdown", metricLabel, data } : null;
}
