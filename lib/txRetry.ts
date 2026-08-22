import type { Prisma } from "@prisma/client";
import { prisma } from "./db";

// Thrown for an expected, user-facing business-rule rejection inside a withAdvisoryLock callback
// (e.g. "This exceeds Available Cash", "already approved by someone else") — the app's
// established convention is to never surface a raw caught error's `.message` to the client (see
// app/error.tsx), so callers check `instanceof RejectedError` to know when it's actually safe to
// return `err.message` as-is versus falling back to a generic message for anything unexpected
// (a genuine DB/connection error) that slipped out of the same catch block.
export class RejectedError extends Error {}

// Concurrency guard for approval flows that read-check-write an aggregate (Available Cash,
// warehouse stock) before committing — Distribution/SupplierPayment/CurrencyConversion/
// CompanyExpense approval. Two of these approved in the same instant can each read a "safe"
// snapshot under Postgres's default READ COMMITTED and still jointly overdraw/oversell, because
// a plain row-level status check only protects against a double-submit of the SAME row, not a
// DIFFERENT row's concurrent write changing the aggregate out from under it.
//
// Uses a Postgres advisory lock (`pg_advisory_xact_lock`) as the critical-section mutex, rather
// than Prisma's Serializable isolation level — Serializable would require every read that feeds
// the aggregate (getAvailableCash's 5-way Promise.all across lib/metrics.ts, several of which
// are React `cache()`-memoized) to run through the same `tx` client to be conflict-detectable,
// which means retrofitting the whole cash-calculation pipeline. An advisory lock instead just
// serializes concurrent callers of the SAME key: the first to acquire it runs its
// read-check-write section to completion (commit or rollback) before the next one is even
// allowed to start theirs, so ordinary `prisma.x()` reads taken after acquiring the lock are
// automatically safe — no retry logic needed, and lib/metrics.ts is untouched. The lock is
// released automatically at transaction end (commit or rollback), never held across requests.
export const LOCK = {
  AVAILABLE_CASH: 1, // one global mutex — CurrencyConversion touches both CDF and USD legs at
  // once, so per-currency locks would need a fixed acquisition order to avoid deadlock; a single
  // lock sidesteps that entirely and the critical sections here are short.
  WAREHOUSE_STOCK: 2, // objId = hashtext(warehouseBranchId) — per-warehouse, not global, so
  // approvals against different warehouses never block each other.
  SUPPLIER_BALANCE: 3, // objId = hashtext(supplierId) — per-supplier, not global. Guards
  // approveSupplierPayment's read-check-write against that ONE supplier's outstanding balance;
  // unlike Available Cash (one shared company-wide pool), two suppliers' balances never
  // interact, so payments to different suppliers approved at the same instant never block
  // each other.
  BRANCH_STOCK: 4, // objId = hashtext(branchId) — per-branch, not global. Guards
  // approveSupplierGoodsSettlement's read-check-write against that ONE branch's available
  // inventory (a settlement can touch several products in one branch at once; locking the whole
  // branch, not each product, keeps the acquisition order trivial with SUPPLIER_BALANCE below).
} as const;

// Acquires multiple advisory locks in the CALLER'S given order, inside one transaction — for a
// flow that must guard two independent aggregates at once (e.g. approveSupplierGoodsSettlement
// needs both SUPPLIER_BALANCE and BRANCH_STOCK). Every caller that needs more than one lock MUST
// always request them in the same relative order across the whole codebase, or two such callers
// could deadlock each acquiring the other's lock first — there is currently exactly one such
// caller, so this is a non-issue today, but keep it that way if a second one is ever added.
export async function withAdvisoryLocks<T>(
  locks: [classId: number, objKey: string | number][],
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    for (const [classId, objKey] of locks) {
      if (typeof objKey === "number") {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${classId}::int, ${objKey}::int)`;
      } else {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${classId}::int, hashtext(${objKey}))`;
      }
    }
    return fn(tx);
  });
}

export async function withAdvisoryLock<T>(
  classId: number,
  objKey: string | number,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    if (typeof objKey === "number") {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${classId}::int, ${objKey}::int)`;
    } else {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${classId}::int, hashtext(${objKey}))`;
    }
    return fn(tx);
  });
}
