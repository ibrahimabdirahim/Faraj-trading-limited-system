// THE one description of the current cash position's window for every screen that shows it
// (2026-09-25 "Enforce Dashboard Available Cash / Cash Flow date parity"). The window itself is
// resolved ONLY by getCanonicalCashWindow (lib/metrics.ts) — this file never resolves a window,
// it only turns that resolved window into the strings a screen shows or a date picker holds, so
// the Dashboard's Available Cash card, the Finance page, the Faraj Cash Flow worksheet and the
// Dashboard Cash Flow panel all print the identical label for the identical bounds.
//
// The window's `to` is EXCLUSIVE (tomorrow's business date); every string here is the INCLUSIVE
// business-date equivalent (today), which is what a person reads and what a date picker holds.
// Client-safe: no Prisma, no server-only import (lib/format's formatters are plain functions).
import { fmtDate, fmtDateInput } from "./format";

export type CashWindowLike = { from: Date | null; to: Date };

export const CASH_POSITION_LABEL = "Cash Position";
const DAY_MS = 24 * 60 * 60 * 1000;

export type CashWindowDescription = {
  // Date-picker values: "" when the window has no lower bound (no effective Opening Cash Balance).
  fromInput: string; toInput: string;
  // "10 Sep 2026 – 24 Sep 2026" (or "through 24 Sep 2026" without a lower bound) — the one string
  // every screen shows for the current cash position.
  label: string;
  openingEffective: boolean;
};

export function describeCashWindow(window: CashWindowLike): CashWindowDescription {
  const lastDay = new Date(window.to.getTime() - DAY_MS);
  const toInput = fmtDateInput(lastDay);
  const fromInput = window.from ? fmtDateInput(window.from) : "";
  return {
    fromInput, toInput,
    label: window.from ? `${fmtDate(fromInput)} – ${fmtDate(toInput)}` : `through ${fmtDate(toInput)}`,
    openingEffective: !!window.from,
  };
}
