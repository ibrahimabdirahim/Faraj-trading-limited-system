// THE canonical "which transactions count on top of an opening balance" rule. An opening balance
// entered with effective date E already incorporates everything before E, so a transaction dated
// BEFORE E is not part of the account any more — not of its balance, and not of its statement. A
// transaction dated ON or AFTER E counts. No opening balance = every transaction counts.
//
// Every balance fold and every statement builder takes its eligible rows from HERE, so a balance
// and its own statement can never disagree about which rows exist (2026-09-21: the statement
// builders applied no cut-off, so a supplier payment dated before the opening date appeared on the
// statement while the balance — correctly — ignored it). Dates are day-granular business dates.
// Pure: no database, no "server-only", so folds, builders, client code and scripts all share it.
export function eligibleSinceOpening<T extends { date: Date }>(rows: T[], opening: { effectiveDate: Date } | null | undefined): T[] {
  return opening ? rows.filter((r) => r.date >= opening.effectiveDate) : rows;
}

// Is an opening balance in force by the END of a period (`periodEnd` exclusive — the day after the
// last day, exactly how every report's `to` is built)? An opening entered with effective date E is
// the balance AS AT E; a report that closes before E has no recorded balance for the account yet.
export function isOpeningEffectiveBy(opening: { effectiveDate: Date } | null | undefined, periodEnd: Date): boolean {
  return !!opening && opening.effectiveDate < periodEnd;
}

// The opening balance a fold should use for a period closing at `periodEnd` (2026-10-01 "General
// Report accounting accuracy"): unchanged when it is in force by then; otherwise the SAME row with
// its amounts zeroed — the effective date is kept on purpose, so the "transactions before E are
// already inside the opening" cut-off (eligibleSinceOpening) still applies and nothing dated before
// E is counted on top of a balance that is not there yet. The stored row is never modified.
export function openingAmountsAsOf<T extends { effectiveDate: Date; amountCdf: number; amountUsd: number }>(opening: T | null | undefined, periodEnd: Date): T | null {
  if (!opening) return null;
  return isOpeningEffectiveBy(opening, periodEnd) ? opening : { ...opening, amountCdf: 0, amountUsd: 0 };
}
