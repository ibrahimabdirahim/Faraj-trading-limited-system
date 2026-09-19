// Blocks an accidental double-submit (double-click, slow-network retry, browser back/forward
// resubmit) from creating two rows for what was really one user action — a short window that
// only matches an EXACT repeat of the same entity+date+amounts, never a legitimate second
// transaction made later. Mirrors CurrencyConversion's own duplicate guard (see
// createCurrencyConversion in app/actions.ts), generalized with a time window since payments/
// purchases/settlements/dispatches/expenses (unlike a currency conversion) can legitimately
// repeat the same amounts on the same day as two genuinely separate transactions — just not
// within seconds of each other.
//
// Lives here (rather than as a private helper inside app/actions.ts, where it originated) so a
// plain lib file that needs the exact same guard — e.g. lib/branchDailyLink.ts's
// createLinkedBranchPaymentForReport, which runs inside createDailyReport's own transaction but
// must reuse createBranchPayment's identical dedup rule rather than a second, parallel one — can
// import it directly. "use server" files (app/actions.ts) may only export async Server Actions,
// so this couldn't stay there as a shared export.
const DUPLICATE_SUBMIT_WINDOW_MS = 15_000;
export function recentSubmitWindow(): Date {
  return new Date(Date.now() - DUPLICATE_SUBMIT_WINDOW_MS);
}
export const DUPLICATE_SUBMIT_ERROR = "An identical entry was just submitted seconds ago — this looks like a duplicate double-submission, not a new transaction. Refresh the page to confirm before trying again.";
