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
