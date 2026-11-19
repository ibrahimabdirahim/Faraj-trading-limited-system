// The Faraj General Report's period selection — ONE client-safe, pure definition shared by the
// on-screen worksheet (components/reports/ManagementDashboard.tsx, the period toolbar) and the
// export builder (generalTable, lib/reports.ts — Print/PDF/Excel/CSV), so the screen and every
// exported document describe the selected period with the same words and the same validation
// (2026-10-01 "General Report date, customer balance & accuracy audit").
//
// A period is a pair of inclusive "YYYY-MM-DD" business dates (lib/businessDate.ts — calendar
// days in the company's own Africa/Lubumbashi business calendar, never instants). "Single Date"
// is simply from === to. Internally every consumer turns `to` into an EXCLUSIVE next-day bound
// (parseReportFilters, lib/reports.ts: to = parseBusinessDate(to) + 1 day), so a single date
// covers exactly [that day 00:00, next day 00:00) — never the previous or following day.
//
// What the period MEANS for each row (see getManagementSummary, lib/managementSummary.ts):
//   Suppliers / Branches / Customers / Declarers  = the CLOSING BALANCE as at the end of `to`
//     (every eligible transaction dated on or before `to`, folded by the canonical balance
//     functions). It is a balance, not a period movement — the start date does not change it.
//   Expenses = the APPROVED expense records (the Expenses module's own) dated inside the period; all-time when no period.
//   Central Stock / Declarer Stock / Cash / Transport = always the live figure as of
//     today; no historical reconstruction exists for them anywhere in this app.
// Both facts are spelled out in the heading rather than implied by the row layout.
import { isValidBusinessDate, formatBusinessDate, compareBusinessDates } from "./businessDate";
import { fmt } from "./format";

export type GeneralReportPeriod = { from: string; to: string };
export type GeneralReportPeriodParse = { ok: true; period: GeneralReportPeriod | null } | { ok: false; error: string };

export const GENERAL_REPORT_PERIOD_ERRORS = {
  incomplete: "Choose both a start date and an end date.",
  invalid: "Enter a valid date (YYYY-MM-DD).",
  reversed: "The end date cannot be earlier than the start date.",
} as const;

// Validates the raw ?from=&to= strings. Both empty = no period (the live report). Anything
// half-filled, malformed or reversed is an explicit error — never silently coerced into a range.
export function parseGeneralReportPeriod(from: string, to: string): GeneralReportPeriodParse {
  if (!from && !to) return { ok: true, period: null };
  if (!from || !to) return { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.incomplete };
  if (!isValidBusinessDate(from) || !isValidBusinessDate(to)) return { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.invalid };
  if (compareBusinessDates(to, from) < 0) return { ok: false, error: GENERAL_REPORT_PERIOD_ERRORS.reversed };
  return { ok: true, period: { from, to } };
}

export function isSingleDatePeriod(p: GeneralReportPeriod): boolean {
  return p.from === p.to;
}

// "28 Sep 2026" for a single date, "01 Sep 2026 → 30 Sep 2026" for a range.
export function generalReportPeriodLabel(p: GeneralReportPeriod): string {
  return isSingleDatePeriod(p) ? formatBusinessDate(p.from) : `${formatBusinessDate(p.from)} → ${formatBusinessDate(p.to)}`;
}

// The CDF amounts a USD-only row could NOT convert (getGeneralReportUsd, lib/managementSummary.ts),
// by row label, each with WHY: "stored" = the transaction or opening balance carries no stored
// exchange rate (Suppliers/Branches/Customers/Declarers; independent of today's rate); "current"
// = no current exchange rate is configured (the live rows). The two groups never overlap.
export type UnconvertedReason = "stored" | "current";
export type UnconvertedCdf = { label: string; cdf: number; reason: UnconvertedReason }[];
export const UNCONVERTED_REASON_TEXT: Record<UnconvertedReason, string> = {
  stored: "no stored exchange rate on the transaction or opening balance",
  current: "no current exchange rate is configured",
};

// The nine General Report rows' unconverted CDF, in row order — the ONE list the screen and the
// exports both describe.
export function unconvertedEntries(usd: { unconvertedCdf: { suppliers: number; branches: number; customers: number; declarers: number; centralStock: number; declarerStock: number; expenses: number; cash: number; transport: number } }): UnconvertedCdf {
  const u = usd.unconvertedCdf;
  return [
    { label: "Suppliers", cdf: u.suppliers, reason: "stored" }, { label: "Branches", cdf: u.branches, reason: "stored" },
    { label: "Customers", cdf: u.customers, reason: "stored" }, { label: "Declarers", cdf: u.declarers, reason: "stored" },
    { label: "Central Stock", cdf: u.centralStock, reason: "current" }, { label: "Declarer Stock", cdf: u.declarerStock, reason: "stored" },
    { label: "Expenses", cdf: u.expenses, reason: "stored" }, { label: "Cash", cdf: u.cash, reason: "stored" }, { label: "Transport", cdf: u.transport, reason: "stored" },
  ];
}

export type GeneralReportScope = {
  // The one line the exported documents show as "Period: …" (reportingPeriodFromSubtitle takes
  // everything after the subtitle's LAST " — ", so this text must never contain " — " itself).
  periodText: string;
  // The full subtitle: "<scope> — <periodText>".
  subtitle: string;
  // The two scope sentences the on-screen worksheet shows on their own lines.
  balanceNote: string;
  todayNote: string;
  // "28 Sep 2026" — the day the four balance rows close on (today's label when no period is set).
  closingLabel: string;
  // Present only when a current exchange rate is missing AND some CDF amount was left unconverted.
  rateNote: string | null;
};

export const BALANCE_ROWS_LABEL = "Suppliers/Branches/Customers/Declarers";
export const TODAY_ROWS_LABEL = "Central Stock/Declarer Stock/Cash/Transport";
// The rows that are ALWAYS the live (current) figure — no historical reconstruction exists for them (2026-11-19 investigation, docs/FARAJ_OS_SYSTEM_CONTEXT.md): stock quantities and costs are current-state readers, Cash is the
// current Available Cash (the Faraj Cash Flow worksheet below offers any explicit date range separately), and Transport is the Drivers List's current balance. Expenses is NOT in this list: it is the Ending Balance as at the period end.
export const LIVE_ROW_KEYS = ["centralStock", "declarerStock", "cash", "transport"] as const;
// The one sentence that tells a reader which rows do NOT follow a selected period (null when no period is selected — then every row is "as of today"). Shown on screen and carried into every export's notes, so a live figure is never
// mistaken for the selected historical period.
export function generalReportBasisNote(period: GeneralReportPeriod | null, todayLabel: string): string {
  const base = "Reporting basis: Suppliers, Branches, Customers, Declarers and Expenses reflect closing balances as of the selected period end. Central Stock, Declarer Stock, Cash and Transport show LIVE current balances because historical as-of reporting is not currently supported for these features.";
  if (!period) return base;
  return `Selected period ${generalReportPeriodLabel(period)} (closing ${formatBusinessDate(period.to)}; LIVE figures as of ${todayLabel}). ${base}`;
}

// One sentence, no " — " (it travels inside the exported "Period:" line): which rows, how much
// CDF (signed, in each row's own account convention), and why. Each amount appears exactly once.
export function missingRateNote(unconverted: UnconvertedCdf): string | null {
  const groups = (["stored", "current"] as const)
    .map((reason) => ({ reason, items: unconverted.filter((u) => u.reason === reason && Math.round(u.cdf) !== 0) }))
    .filter((g) => g.items.length > 0);
  if (groups.length === 0) return null;
  return `CDF amounts not included in the USD figures or in Variance: ${groups.map((g) => `${g.items.map((u) => `${u.label} ${fmt(u.cdf)} FC`).join(", ")} (${UNCONVERTED_REASON_TEXT[g.reason]})`).join("; ")}`;
}

// 2026-10-01 "Simplify General Report UI": the heading the report and its exports carry is ONLY the
// period ("as of 01 Oct 2026", "28 Sep 2026", "01 Sep 2026 → 30 Sep 2026"). The scope sentences and
// the missing-rate note are still computed here (backend diagnostics, tests, any future surface)
// but no longer travel inside `subtitle`/`periodText`.
export function describeGeneralReportScope(period: GeneralReportPeriod | null, todayLabel: string, unconverted: UnconvertedCdf = []): GeneralReportScope {
  const rateNote = missingRateNote(unconverted);
  if (!period) {
    const balanceNote = `${BALANCE_ROWS_LABEL}: current balances as of today (${todayLabel})`;
    const todayNote = `${TODAY_ROWS_LABEL}: as of today (${todayLabel}); Expenses: ending balance as of today`;
    return {
      periodText: `as of ${todayLabel}`,
      subtitle: `Current financial and inventory position — as of ${todayLabel}`,
      balanceNote, todayNote, closingLabel: todayLabel, rateNote,
    };
  }
  const closing = formatBusinessDate(period.to);
  const single = isSingleDatePeriod(period);
  const label = generalReportPeriodLabel(period);
  const balanceNote = single
    ? `${BALANCE_ROWS_LABEL}: closing balances as at the end of ${closing} (single date)`
    : `${BALANCE_ROWS_LABEL}: closing balances as at the end of ${closing} (selected period ${label}; the start date does not change a closing balance)`;
  const todayNote = `${TODAY_ROWS_LABEL}: as of today (${todayLabel}), not scoped to the selected period; Expenses: ending balance as at ${closing}`;
  return { periodText: label, subtitle: `${BALANCE_ROWS_LABEL} — ${label}`, balanceNote, todayNote, closingLabel: closing, rateNote };
}

// The period part of an exported filename ("2026-09-28" or "2026-09-01_to_2026-09-30"), so a
// downloaded single-date/range report identifies its period even in a format with no heading (CSV).
export function generalReportFilenamePeriod(period: GeneralReportPeriod | null): string {
  if (!period) return "";
  return isSingleDatePeriod(period) ? `-${period.from}` : `-${period.from}_to_${period.to}`;
}
