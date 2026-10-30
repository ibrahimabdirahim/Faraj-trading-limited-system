// The two Faraj Cash Flow / Cash Report modes, named ONCE (2026-09-25 "Cash Report / Dashboard
// date-window parity") and shared by the server-side report builder (cashTable, lib/reports.ts —
// Print/PDF/Excel/CSV subtitles) and the on-screen worksheet (components/reports/CashFlowPanel.tsx),
// so the document and the screen always call the same thing by the same name. Client-safe: no
// Prisma, no server-only import.
//
//   CURRENT — the range IS the canonical cash window (getCanonicalCashWindow, lib/metrics.ts):
//             Opening Cash Balance effective date through the end of today's business date. Its
//             closing balance is Available Cash, the Dashboard figure.
//   CUSTOM  — any other range: a transaction listing for that period. Its closing balance is the
//             net of that period only (a windowed ledger starts at 0 and only contains the Opening
//             Balance row when the opening date falls inside the range) — never Available Cash.
export const CASH_REPORT_CURRENT_LABEL = "Current cash position";
export const CASH_REPORT_CUSTOM_LABEL = "Custom period";
export const CASH_REPORT_CUSTOM_NOTE = "opening balance brought forward from before the start date; closing balance at the end of this period, not Available Cash";

// First row of every date-bounded Cash Flow ledger: dated the selected From date, never the stored Opening Cash Balance's effective date.
export const CASH_BF_LABEL = "Opening Balance (Balance Brought Forward)";
