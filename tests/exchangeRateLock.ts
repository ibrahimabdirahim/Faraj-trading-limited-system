// Test-only helper — never imported by application code. Fixes a pre-existing flaky-suite issue:
// getCurrentExchangeRate() (lib/currencySettlement.ts, production code, untouched here) reads
// "the ExchangeRate row with the latest effectiveAt" with no per-test scoping, by design — it
// models one real, company-wide FX rate, and there is deliberately no way to ask it for "the rate
// as of some other instant" outside of a real historical purchase's own stored rate. That's
// correct application behavior, but it means the ExchangeRate table is genuine shared global
// mutable state from any concurrent test's point of view.
//
// Two test files each temporarily insert a new, later-effectiveAt "current rate" row, assert
// against it, then delete it:
//   - tests/generalReport.test.ts ("Historical exchange-rate logic preserved" test)
//   - tests/stockValuationCurrency.test.ts ("current-rate-change doesn't affect historical
//     valuation" test)
// `npm test` runs test FILES concurrently (Node's test runner default), all against the same
// shared local test database, so one file's insert-assert-delete window can transiently change
// "current rate" out from under the OTHER file's tests.
//
// The blast radius is wider than just "tests that call getCurrentExchangeRate() directly": Cash
// and Expenses convert their CDF portion via the current rate (getGeneralReportUsd,
// lib/managementSummary.ts), AND Central Stock's own total (getWarehouseStockRowsForWarehouses,
// lib/distribution.ts) legitimately blends historical-rate-priced (purchase-sourced) stock with
// current-rate-priced stock (declarer-dispatch/catalog-cost-fallback buckets, which have no
// historical basis) — so even a test that only ever reads Central Stock, never the rate itself,
// can observe a different figure if the ambient current rate changes between two of its own
// separate reads. Trying to enumerate and lock only the individual tests that happen to be
// vulnerable is fragile (a General Report period-selection test that never touches ExchangeRate
// at all was still caught by this in practice, once found empirically).
//
// The robust fix: rather than a global --test-concurrency=1 (which would slow down or mask
// problems in the hundreds of unrelated tests that never touch this shared state), each of these
// two FILES holds this lock for its ENTIRE run (acquired once in `before`, released once in
// `after`) — this makes the two files mutually exclusive with each other (never running at the
// same time), while leaving them fully concurrent with every other test file in the suite, which
// never mutates or depends on the stability of ExchangeRate across multiple reads. Tests WITHIN
// one file already run sequentially by default (node:test's own behavior, unless a describe/test
// explicitly opts into concurrency, which neither file does), so holding the lock for the whole
// file introduces no additional risk beyond "this file waits its turn against the one other file
// that shares this state."
//
// Implementation: a Postgres SESSION-level advisory lock (pg_advisory_lock/pg_advisory_unlock —
// tied to the physical connection that acquired it, unlike pg_advisory_xact_lock which the real
// app uses in lib/txRetry.ts and which releases at transaction end — this lock must outlive many
// separate, plainly-committed statements across an entire test file, not one transaction). That
// requires a SINGLE stable connection for the whole acquire/release span, so this uses its own
// dedicated PrismaClient pinned to exactly one connection (connection_limit=1) — completely
// separate from lib/db.ts's own pooled client, which every production code path and the rest of
// the test suite keeps using unmodified. The lock is coordinated by Postgres itself, so it
// correctly serializes across the two files' separate processes/connections. Lock key (999001, 1)
// is a two-int advisory lock, matching the app's own pg_advisory_xact_lock convention
// (lib/txRetry.ts's LOCK object) in shape, but with a classId (999001) far outside that object's
// real range (1–8) so it can never collide with a genuine production lock running concurrently in
// the same test database.
import { PrismaClient } from "@prisma/client";

const LOCK_CLASS_ID = 999_001;
const LOCK_OBJ_KEY = 1;

let lockClient: PrismaClient | null = null;

function getLockClient(): PrismaClient {
  if (!lockClient) {
    const raw = process.env.DATABASE_URL ?? "";
    const url = new URL(raw);
    url.searchParams.set("connection_limit", "1");
    lockClient = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  }
  return lockClient;
}

// $executeRawUnsafe, not $queryRawUnsafe — pg_advisory_lock/unlock return `void`, which Prisma's
// query-result deserializer (built for typed result sets) can't handle; $execute* never attempts
// to deserialize a result set at all.
export async function acquireExchangeRateLock(): Promise<void> {
  await getLockClient().$executeRawUnsafe(`SELECT pg_advisory_lock(${LOCK_CLASS_ID}, ${LOCK_OBJ_KEY})`);
}

export async function releaseExchangeRateLock(): Promise<void> {
  await getLockClient().$executeRawUnsafe(`SELECT pg_advisory_unlock(${LOCK_CLASS_ID}, ${LOCK_OBJ_KEY})`);
}

export async function disconnectExchangeRateLock(): Promise<void> {
  if (lockClient) {
    await lockClient.$disconnect();
    lockClient = null;
  }
}
