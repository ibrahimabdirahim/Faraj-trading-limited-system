// Test helper (2026-11-19): reads the SIMPLIFIED Supplier Transport Report — eight columns (Date, Transport Ref, Source, Transporter, Cost, Paid, Outstanding, Status), every amount as text with its own currency
// ("12,000 FC", "$250.00", a negative in parentheses), and a TOTAL row whose amount cells carry one amount per currency joined by " · ".
import { parseReportMoney } from "../../lib/reportCellSort";
type T = { columns: string[]; rows: (string | number)[][]; totals?: (string | number)[] };
export const REPORT_COLUMNS = ["Date", "Transport Ref", "Source", "Transporter", "Cost", "Paid", "Outstanding", "Status"];
// One amount cell → per-currency numbers ("1,015,000 FC · $60.00" → { CDF: 1015000, USD: 60 }); "(x FC)" is negative; a currency that is absent is 0.
export function cellAmounts(cell: string | number | undefined): { CDF: number; USD: number } {
  const out = { CDF: 0, USD: 0 };
  for (const p of String(cell ?? "").split(" · ")) { const n = parseReportMoney(p); if (n == null) continue; if (/\$/.test(p)) out.USD += n; else out.CDF += n; }
  return out;
}
export const totalsOf = (t: T) => ({ label: String(t.totals![0]), cost: cellAmounts(t.totals![t.columns.indexOf("Cost")]), paid: cellAmounts(t.totals![t.columns.indexOf("Paid")]), outstanding: cellAmounts(t.totals![t.columns.indexOf("Outstanding")]) });
export const rowFor = (t: T, ref: string) => t.rows.find((r) => r[1] === ref);
export const rowAmounts = (t: T, row: (string | number)[]) => ({ cost: cellAmounts(row[t.columns.indexOf("Cost")]), paid: cellAmounts(row[t.columns.indexOf("Paid")]), outstanding: cellAmounts(row[t.columns.indexOf("Outstanding")]) });
