// Test helper (2026-11-19): reads the SIMPLIFIED Supplier Transport Report — six columns (Date, Transport Ref, Source, Transporter, Outstanding, Status; Cost and Paid were removed from the display 2026-11-19), every amount as text with its own currency
// ("12,000 FC", "$250.00", a negative in parentheses), and a TOTAL row whose amount cells carry one amount per currency joined by " · ".
import { parseReportMoney } from "../../lib/reportCellSort";
type T = { columns: string[]; rows: (string | number)[][]; totals?: (string | number)[] };
export const REPORT_COLUMNS = ["Date", "Transport Ref", "Source", "Transporter", "Outstanding", "Status"];
// One amount cell → per-currency numbers ("1,015,000 FC · $60.00" → { CDF: 1015000, USD: 60 }); "(x FC)" is negative; a currency that is absent is 0.
export function cellAmounts(cell: string | number | undefined): { CDF: number; USD: number } {
  const out = { CDF: 0, USD: 0 };
  for (const p of String(cell ?? "").split(" · ")) { const n = parseReportMoney(p); if (n == null) continue; if (/\$/.test(p)) out.USD += n; else out.CDF += n; }
  return out;
}
export const totalsOf = (t: T) => ({ label: String(t.totals![0]), outstanding: cellAmounts(t.totals![t.columns.indexOf("Outstanding")]) });
export const rowFor = (t: T, ref: string) => t.rows.find((r) => r[1] === ref);
export const rowAmounts = (t: T, row: (string | number)[]) => ({ outstanding: cellAmounts(row[t.columns.indexOf("Outstanding")]) });

// Gross figures behind the Net Driver Outstanding (2026-11-19: the report no longer DISPLAYS Cost and Paid — the data stays in the shared aggregation, read here directly):
// cost = approved obligations + driver openings, paid = approved Transport payments + all approved Other payments; cost − paid = net outstanding.
export async function grossTotals() {
  const { getDrivers } = await import("../../lib/drivers"); const { aggregateDriverOutstanding } = await import("../../lib/driverOutstanding");
  const a = aggregateDriverOutstanding((await getDrivers({ withTransport: true })).flatMap((d) => d.transport));
  const pick = (c: "CDF" | "USD") => ({ cost: a[c].grossObligations + a[c].openings, paid: a[c].grossApprovedPayments + a[c].otherPayments, net: a[c].net });
  return { CDF: pick("CDF"), USD: pick("USD"), cost: { CDF: a.CDF.grossObligations + a.CDF.openings, USD: a.USD.grossObligations + a.USD.openings }, paid: { CDF: a.CDF.grossApprovedPayments + a.CDF.otherPayments, USD: a.USD.grossApprovedPayments + a.USD.otherPayments } };
}
