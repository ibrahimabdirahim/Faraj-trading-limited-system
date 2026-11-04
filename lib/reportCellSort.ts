import type { SortValue } from "./useSortableRows";

// Sort values for the GENERIC report table (ReportPreview's DataTable). A ReportTable row is
// `(string | number)[]` — by the time it reaches the browser a cell is either a raw number or an
// already-formatted string (a business date such as "09 Sep 2026", money such as "1,000 FC" /
// "$1,200.50", a percentage, or plain text); no typed underlying value exists at this layer. This
// turns such a cell back into something that sorts correctly, so dates sort chronologically and
// amounts numerically instead of alphabetically. Display-only: it never feeds a total or a cell.
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function reportCellSortValue(cell: string | number | null | undefined): SortValue {
  if (cell == null) return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  const text = cell.trim();
  if (text === "" || text === "—" || text === "-") return null;
  const date = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(text); // formatBusinessDate's "09 Sep 2026"
  if (date && MONTHS[date[2].toLowerCase()]) return Number(date[3]) * 10000 + MONTHS[date[2].toLowerCase()] * 100 + Number(date[1]);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return Number(iso[1]) * 10000 + Number(iso[2]) * 100 + Number(iso[3]);
  // One amount: optional sign, optional $ / currency word either side, thousands separators, %.
  const amount = text.replace(/\s|,/g, "").replace(/^(-?)\$/, "$1").replace(/(FC|CDF|USD|%)$/i, "").replace(/^(FC|CDF|USD)/i, "");
  if (/^-?\d+(\.\d+)?$/.test(amount)) return Number(amount);
  return text;
}

// A report whose rows carry a RUNNING balance (the Cash Flow ledger's "Balance USD/CDF") is only
// meaningful in chronological order — re-sorting it would show balances that no longer follow from
// the row above. "Opening/Closing/Ending Balance" columns are per-row facts, not running totals.
export function hasRunningBalanceColumn(columns: string[]): boolean {
  return columns.some((c) => /^balance\b/i.test(c.trim()));
}

// The numeric value of ONE money cell of a report table — a raw number, or the string a table builder already formatted with fmtUsdCell /
// fmtCdfCell ("$1,200.50", "($505.05)", "(1,167,500 FC)", "-5.00"). null = not a usable amount (empty, "—", text, NaN, Infinity), so a caller can
// show "—" instead of the "$NaN" / "NaN FC" that Number("$1,200.50") used to produce. Display-only: it never feeds a total or a stored value.
export function parseReportMoney(cell: string | number | null | undefined): number | null {
  if (cell == null) return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  let text = cell.trim();
  if (text === "") return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1).trim(); }
  const amount = text.replace(/\s|,/g, "").replace(/^(-?)\$/, "$1").replace(/(FC|CDF|USD)$/i, "").replace(/^(FC|CDF|USD)/i, "");
  if (!/^-?\d+(\.\d+)?$/.test(amount)) return null;
  const n = Number(amount) * (negative ? -1 : 1);
  return Number.isFinite(n) ? n : null;
}
