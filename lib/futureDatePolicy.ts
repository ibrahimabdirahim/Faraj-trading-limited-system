// FUTURE TRANSACTION DATE POLICY (2026-10-05) — see docs/FARAJ_OS_SYSTEM_CONTEXT.md §9.
//
// An ACTUAL transaction (a payment made, a sale, a purchase, an expense, goods that moved, a
// currency conversion) cannot be dated after the current business date in the configured company
// timezone (Africa/Lubumbashi). It has not happened yet; and a future-dated row is counted by the
// live balances at once while the cash window and every report (which stop at today) leave it out
// until its date arrives — the two then disagree, which is how a production cash difference once
// arose (lib/metrics.ts getCanonicalCashWindow's own comment).
//
// Deliberately NOT a global rule. These keep accepting future dates, each for its own reason:
//   • opening balances (cash, supplier, customer, declarer, driver, branch, expense, transport) —
//     an effective date is the day the opening comes into force and may be set ahead of time
//     (lib/openingEligibility.ts counts it only once in force);
//   • a purchase's due date and a dispatch's arrival date — they describe the future by nature;
//   • tasks, reminders and goals — scheduling;
//   • inventory valuation "period ending" — the label of a period that may still be running;
//   • report / list date filters — a filter stores nothing.
//
// Enforced on the server (the picker's `max` is a convenience, never the authority) against the
// business calendar date — date-only comparison of "YYYY-MM-DD" strings, never an instant, never
// the server's or the browser's clock.
import { prisma } from "./db";
import { todayInZone } from "./format";
import { getConfiguredTimezone } from "./timezone";
import { isValidBusinessDate, formatBusinessDate, formatBusinessDateInput } from "./businessDate";
import { futureDateErrorMessage } from "./futureDateMessage";

// Pure — `today` is the current business date ("YYYY-MM-DD"). A malformed date returns null here:
// each action's own validation already reports that, with its own message.
export function futureBusinessDateError(date: string, today: string): string | null {
  if (typeof date !== "string" || !isValidBusinessDate(date)) return null;
  if (date.slice(0, 10) <= today) return null;
  return futureDateErrorMessage(formatBusinessDate(today));
}

// The models whose `date` is an actual transaction date.
export type TransactionDateModel =
  | "goodsReceipt" | "supplierPurchase" | "transportPayment" | "driverPayment" | "declarerPayment" | "declarerDispatch" | "supplierPayment"
  | "supplierGoodsSettlement" | "currencyConversion" | "customerSale" | "customerPayment" | "companyExpense"
  | "branchGoodsDispatch" | "branchGoodsSettlement" | "branchPayment" | "branchToBranchPayment" | "branchCashGiven" | "declarerStockAdjustment";

// For a server action. `existing` is given by an UPDATE: a record that already carries a future
// date (entered before this rule existed) can still be edited while that date is left as it is —
// its other fields corrected, or its date moved to today or earlier — but it cannot be moved to
// another future date. Nothing stored is ever rewritten by this check.
export async function futureTransactionDateError(date: string, existing?: { model: TransactionDateModel; id: string }): Promise<string | null> {
  const error = futureBusinessDateError(date, todayInZone(await getConfiguredTimezone()));
  if (!error || !existing) return error;
  const delegate = prisma[existing.model] as unknown as { findUnique(args: { where: { id: string }; select: { date: true } }): Promise<{ date: Date } | null> };
  const stored = await delegate.findUnique({ where: { id: existing.id }, select: { date: true } });
  return stored && formatBusinessDateInput(stored.date) === date.slice(0, 10) ? null : error;
}
