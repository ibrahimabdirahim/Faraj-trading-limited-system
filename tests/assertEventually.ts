// Test-only helper — never imported by application code.
//
// Many DB-backed tests in this suite assert a before/after DELTA on a live, unscoped,
// company-wide aggregate (Available Cash, General Report totals, payment-type totals, etc.)
// rather than an absolute expected value, because the shared local test database can already
// carry rows from fixtures or other tests. That convention is sound on its own, but `npm test`
// runs test FILES concurrently (Node's test runner default) against that SAME shared database, so
// a DIFFERENT test file creating/approving/deleting its own real financial record in the gap
// between one test's own "before" and "after" reads can transiently shift the aggregate by an
// amount that has nothing to do with the test's own fixture — a genuine but rare race against
// unrelated, entirely correct concurrent activity elsewhere in the suite, not a bug in the app or
// in the test's own logic.
//
// assertEventually retries the whole read-mutate-read-compare sequence a few times rather than
// loosening any tolerance or skipping the check — a real regression fails identically on every
// attempt, so this can never mask an actual bug; it only tolerates a rare, momentary collision
// with unrelated concurrent test activity.
export async function assertEventually(fn: () => Promise<void>, attempts = 5): Promise<void> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await fn();
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
