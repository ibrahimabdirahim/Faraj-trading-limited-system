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
// warehouse stock) before committing — SupplierPayment/CurrencyConversion/CompanyExpense
// approval. Two of these approved in the same instant can each read a "safe"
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
  // 2 is WAREHOUSE_STOCK, previously used by Product Distribution's create/approve flow —
  // removed along with that feature, not reused here to avoid any confusion with old code/logs
  // referencing it.
  SUPPLIER_BALANCE: 3, // objId = hashtext(supplierId) — per-supplier, not global. Guards
  // approveSupplierPayment's/approveSupplierGoodsSettlement's read-check-write against that ONE
  // supplier's outstanding balance; unlike Available Cash (one shared company-wide pool), two
  // suppliers' balances never interact, so approvals against different suppliers at the same
  // instant never block each other.
  BRANCH_GOODS_BALANCE: 5, // objId = hashtext(branchId) — per-branch, not global. Guards
  // approveBranchPayment's/approveBranchGoodsDispatch's read-check-write against that ONE
  // branch's outstanding goods balance; two branches' balances never interact, so approvals
  // against different branches at the same instant never block each other. (4 is BRANCH_STOCK,
  // previously used and removed by the Supplier Goods Settlement feature's final design — not
  // reused here to avoid any confusion with old code/logs referencing it.)
  CREATE_DEDUP: 6, // objId = hashtext(supplierId or branchId) — guards the duplicate-submission
  // check in createSupplierPayment/createBranchPayment/createSupplierPurchase/
  // createSupplierGoodsSettlement/createBranchGoodsDispatch/createCompanyExpense. A plain
  // findFirst-then-create (no lock) is a check-then-act race: two truly concurrent requests for
  // the same entity (double-click, or two browser tabs submitting at once) can both pass the
  // "no duplicate yet" check before either commits, and both create a row — proven with a real
  // two-context Playwright test during the production-readiness audit. This lock serializes
  // concurrent creates for the SAME entity only (different suppliers/branches never block each
  // other), so the second request's check always runs after the first one's create has
  // committed.
  // 7 was DECLARATION_BALANCE, previously used by approveDeclarationPayment — removed along
  // with the Declaration feature (2026-09-11), not reused here to avoid any confusion with old
  // code/logs referencing it.
  WAREHOUSE_STOCK: 8, // objId = hashtext(warehouseId) — per-warehouse, not global. Added
  // 2026-09-06 to guard approveBranchGoodsDispatch's own read-check-write against Central Stock
  // going negative; that check was deliberately REMOVED 2026-09-07 (Goods Dispatch no longer
  // checks or is blocked by stock availability at all — see approveBranchGoodsDispatch's own
  // comment), so this lock's only remaining user is checkPurchaseStockReduction
  // (updateSupplierPurchase/voidSupplierPurchase guarding a PURCHASE edit/void from being the
  // direct cause of Central Stock going negative) — kept under the same id rather than
  // renumbered, since it's still the same "guard Central Stock against a concurrent write" lock,
  // just with one fewer caller. Two warehouses' stock never interact, so calls against different
  // warehouses at the same instant never block each other. A fresh id, not a reuse of the retired
  // 2/4 (see BRANCH_GOODS_BALANCE's comment) — this is a new, unrelated feature.
  DECLARER_STOCK: 9, // objId = hashtext(declarerId) — per-declarer, not global. Added
  // 2026-09-13 to guard createDeclarerDispatch/updateDeclarerDispatch/approveDeclarerDispatch's
  // own read-check-write against Declarer Stock going negative (unlike WAREHOUSE_STOCK's Central
  // Stock check, this one was never removed — Declarer Dispatch must never exceed what was
  // actually purchased for that declarer). Two declarers' stock never interact, so calls against
  // different declarers at the same instant never block each other.
  BRANCH_STOCK: 10, // objId = hashtext(branchId) — per-branch, not global. Added 2026-09-13 to
  // guard createBranchGoodsSettlement/updateBranchGoodsSettlement/approveBranchGoodsSettlement's
  // own read-check-write against Branch Stock going negative (a Goods Settlement is a RETURN of
  // goods, so it must never exceed what a branch actually holds — unlike BRANCH_GOODS_BALANCE
  // below, which guards the branch's separate FINANCIAL outstanding balance and is never touched
  // by this feature). Two branches' stock never interact, so calls against different branches at
  // the same instant never block each other.
} as const;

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

// Same as withAdvisoryLock, but for a caller that must guard two independent aggregates at once
// inside ONE transaction (e.g. a single write that touches both a branch's financial Outstanding
// Balance AND a warehouse's available stock) — a single withAdvisoryLock call can't do this since
// each one opens its own transaction. Locks are acquired in the order given; every caller of this
// function must acquire them in the SAME fixed order every time, so this never introduces a
// deadlock cycle with itself. Currently unused (2026-09-07 — its one caller,
// approveBranchGoodsDispatch, dropped its own stock-availability check and with it its second
// lock; see that function's own comment) but kept for the next caller that needs this shape.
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
