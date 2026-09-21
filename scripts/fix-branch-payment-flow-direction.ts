// Corrects BranchPayment.flowDirection rows written mechanically as 'us_to_branch' — a direction
// that makes a payment INCREASE what the branch owes. The canonical rule (2026-09-21, see
// lib/currencySettlementMath.ts's deriveBranchPaymentFlowDirection) is that a Branch Payment always
// REDUCES the amount owed ('branch_to_us'). Rows got 'us_to_branch' mechanically twice: before the
// 2026-09-17 fix, and again between the 2026-09-20 "always subtract" change and 2026-09-21. Both
// fall inside Era C below, so this one script corrects both — run it again after deploying the
// 2026-09-21 fix even if it was already applied once before.
//
// Three commits established three distinct, mechanically-confirmed eras (verified via `git log`/
// `git show`, not assumed):
//   Era A (createdAt < 2026-09-12T21:30:30.000Z, commit 7743f5c): flowDirection didn't exist yet.
//     The migration that added it (`ALTER TABLE "BranchPayment" ADD COLUMN "flowDirection" TEXT
//     NOT NULL DEFAULT 'branch_to_us'`) backfilled every pre-existing row to 'branch_to_us' —
//     already matching the corrected rule. NOT touched by this script.
//   Era B (2026-09-12T21:30:30.000Z <= createdAt < 2026-09-12T23:18:27.000Z, commit 36dfcc4): a
//     manual "Branch paying us / We're paying branch back" toggle existed on the payment form —
//     a row with flowDirection='us_to_branch' here reflects a GENUINE staff choice, not a bug.
//     NEVER auto-corrected — listed for manual human review only.
//   Era C (createdAt >= 2026-09-12T23:18:27.000Z, i.e. most live data): the toggle was removed and
//     deriveBranchPaymentFlowDirection() was hardcoded to always return 'us_to_branch' — every row
//     in this era got that value mechanically, with no real per-payment judgment behind it. SAFE
//     to correct automatically.
//
// Era A rows that nevertheless store 'us_to_branch' can only have got it from a later EDIT (the
// column was backfilled to 'branch_to_us'); BranchPayment has no updatedAt and the audit log has no
// record id, so WHEN that edit happened — Era B (a genuine choice) or Era C (mechanical) — cannot
// be proven. They are listed for manual review and never auto-corrected.
//
// The dry run is the before/after safety report: totals, every affected row (id, reference, date,
// amounts, currency, current -> proposed direction, account effect) and each affected branch's
// balance now vs after. --apply is idempotent: it only updates rows that still store
// 'us_to_branch', so a second run changes 0 rows and writes no further audit entries. --apply
// requires --confirm-backup and --expect=<reviewed count>; --rollback reverses what was logged.
//
// Usage:
//   npx tsx scripts/fix-branch-payment-flow-direction.ts             (dry run — default, changes nothing)
//   npx tsx scripts/fix-branch-payment-flow-direction.ts --apply     (applies the Era C correction)
//
// Only ever touches the flowDirection column, only on Era C rows still set to 'us_to_branch' —
// never amountCdf/amountUsd/date/settlementDirection/exchangeRate/any other field. Point
// DATABASE_URL at whichever database you want to check before running — this script never assumes
// which one it's connected to. Run the dry run first against a copy/restore of production data to
// sanity-check the counts before anyone runs --apply for real.
import { PrismaClient } from "@prisma/client";
import { fmtDateInput, branchPaymentNumber } from "../lib/format";
import { foldBranchGoodsBalance } from "../lib/metrics";
import { applyCurrencySettlementDirection, type SettlementDirection } from "../lib/currencySettlementMath";
import { branchPaymentAccountSign } from "../lib/accountSigns";

const prisma = new PrismaClient();

export const ERA_B_START = new Date("2026-09-12T21:30:30.000Z"); // commit 7743f5c
export const ERA_C_START = new Date("2026-09-12T23:18:27.000Z"); // commit 36dfcc4

export function classifyEra(createdAt: Date): "A" | "B" | "C" {
  if (createdAt < ERA_B_START) return "A";
  if (createdAt < ERA_C_START) return "B";
  return "C";
}

export type RepairRow = {
  id: string; reference: string; branchId: string; branchName: string; era: "A" | "B" | "C"; status: string;
  date: string; createdAt: string; amountCdf: number; amountUsd: number; currency: string; exchangeRate: number | null;
  currentDirection: string; proposedDirection: string;
  // What this one payment does to the branch account (negative = owes), now and after the repair.
  currentEffectCdf: number; currentEffectUsd: number; proposedEffectCdf: number; proposedEffectUsd: number;
};
export type BranchImpact = { branchId: string; branchName: string; rows: number; beforeCdf: number; beforeUsd: number; afterCdf: number; afterUsd: number };
export type RepairPlan = { total: number; alreadyCorrect: number; toCorrect: RepairRow[]; manualReview: RepairRow[]; branchImpact: BranchImpact[] };

// Read-only. Everything the dry run prints, and the exact id list --apply will touch.
// `scope.branchIds` exists for the regression tests only (so they plan/apply against their own
// throwaway branches); the CLI never passes it and always covers the complete table.
export async function planRepair(db: PrismaClient = prisma, scope?: { branchIds: string[] }): Promise<RepairPlan> {
  const scoped = scope ? { branchId: { in: scope.branchIds } } : {};
  const [total, rows] = await Promise.all([
    db.branchPayment.count({ where: scoped }),
    db.branchPayment.findMany({ where: { ...scoped, flowDirection: "us_to_branch" }, include: { branch: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const describe = (r: (typeof rows)[number]): RepairRow => {
    const era = classifyEra(r.createdAt);
    const applied = applyCurrencySettlementDirection(r.amountCdf, r.amountUsd, (r.settlementDirection ?? "none") as SettlementDirection, r.exchangeRate);
    const counts = r.status === "approved"; // a pending payment has no account effect either way
    const currentSign = branchPaymentAccountSign(r.flowDirection), proposedSign = branchPaymentAccountSign(era === "C" ? "branch_to_us" : r.flowDirection);
    return {
      id: r.id, reference: r.referenceNumber || branchPaymentNumber(r.seq), branchId: r.branchId, branchName: r.branch.name, era, status: r.status,
      date: fmtDateInput(r.date), createdAt: r.createdAt.toISOString(), amountCdf: r.amountCdf, amountUsd: r.amountUsd,
      currency: r.amountCdf && r.amountUsd ? "CDF+USD" : r.amountUsd ? "USD" : "CDF", exchangeRate: r.exchangeRate,
      currentDirection: r.flowDirection, proposedDirection: era === "C" ? "branch_to_us" : r.flowDirection,
      // Account convention (lib/accountSigns.ts): positive = the branch owes Faraj. A normal Branch
      // Payment is NEGATIVE (reduces what is owed); a stored "us_to_branch" is POSITIVE (increases it).
      currentEffectCdf: counts ? currentSign * applied.cdf : 0, currentEffectUsd: counts ? currentSign * applied.usd : 0,
      proposedEffectCdf: counts ? proposedSign * applied.cdf : 0, proposedEffectUsd: counts ? proposedSign * applied.usd : 0,
    };
  };
  const described = rows.map(describe);
  const toCorrect = described.filter((r) => r.era === "C");
  const manualReview = described.filter((r) => r.era !== "C");

  // Each affected branch's balance through the app's own canonical fold, with the stored
  // directions as they are now vs with ONLY the Era C rows corrected. Nothing is written.
  const correctIds = new Set(toCorrect.map((r) => r.id));
  const branchImpact: BranchImpact[] = [];
  for (const branchId of [...new Set(toCorrect.map((r) => r.branchId))]) {
    const b = await db.branch.findUnique({
      where: { id: branchId },
      include: { goodsDispatches: { where: { status: "approved" } }, payments: { where: { status: "approved" } }, branchGoodsSettlements: { where: { status: "approved" } }, cashGiven: true, goodsOpeningBalance: true },
    });
    if (!b) continue;
    const before = foldBranchGoodsBalance(b.goodsDispatches, b.payments, b.goodsOpeningBalance, b.branchGoodsSettlements, b.cashGiven);
    const after = foldBranchGoodsBalance(b.goodsDispatches, b.payments.map((p) => (correctIds.has(p.id) ? { ...p, flowDirection: "branch_to_us" } : p)), b.goodsOpeningBalance, b.branchGoodsSettlements, b.cashGiven);
    branchImpact.push({ branchId, branchName: b.name, rows: toCorrect.filter((r) => r.branchId === branchId).length, beforeCdf: before.balanceCdf, beforeUsd: before.balanceUsd, afterCdf: after.balanceCdf, afterUsd: after.balanceUsd });
  }
  return { total, alreadyCorrect: total - rows.length, toCorrect, manualReview, branchImpact };
}

export const PAYMENT_REPAIR_TAG = "ACCOUNT-CONVENTION-MIGRATION branch-payment-flow-direction";

// Idempotent: each row is updated by its own guarded updateMany (`id` + still "us_to_branch"), so a
// row already corrected is never matched again and a second run changes 0 rows. Only flowDirection
// is written — ids, dates, amounts, currencies, rates, references, notes, status and createdAt are
// untouched; no row is created or deleted; no cash-flow figure reads flowDirection at all. EVERY
// changed payment gets its OWN AuditLog entry (id, old and new direction, reason, timestamp) — the
// complete rollback trail. All of it runs in one transaction.
export async function applyRepair(plan: RepairPlan, db: PrismaClient = prisma): Promise<number> {
  if (plan.toCorrect.length === 0) return 0;
  return db.$transaction(async (tx) => {
    let changed = 0;
    for (const r of plan.toCorrect) {
      const result = await tx.branchPayment.updateMany({ where: { id: r.id, flowDirection: "us_to_branch" }, data: { flowDirection: "branch_to_us" } });
      if (result.count === 0) continue;
      changed += result.count;
      await tx.auditLog.create({ data: {
        action: "update", entity: "BranchPayment", branchName: r.branchName,
        detail: `${PAYMENT_REPAIR_TAG}: ${r.reference} (${r.branchName}, ${r.date}) flowDirection us_to_branch -> branch_to_us. Reason: written mechanically in Era C; a Branch Payment must reduce what the branch owes. No amount, date, rate, reference or status changed.`,
        previousValues: JSON.stringify({ id: r.id, flowDirection: "us_to_branch" }), newValues: JSON.stringify({ id: r.id, flowDirection: "branch_to_us" }),
      } });
    }
    return changed;
  });
}

// Reverses exactly what applyRepair logged — only rows that still hold the repaired value.
export async function rollbackRepair(db: PrismaClient = prisma, scope?: { branchIds: string[] }): Promise<number> {
  const entries = await db.auditLog.findMany({ where: { entity: "BranchPayment", detail: { startsWith: `${PAYMENT_REPAIR_TAG}:` } }, orderBy: { createdAt: "desc" } });
  return db.$transaction(async (tx) => {
    let restored = 0;
    const seen = new Set<string>();
    for (const e of entries) {
      const { id } = JSON.parse(e.newValues ?? "{}") as { id?: string };
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const result = await tx.branchPayment.updateMany({ where: { id, flowDirection: "branch_to_us", ...(scope ? { branchId: { in: scope.branchIds } } : {}) }, data: { flowDirection: "us_to_branch" } });
      if (result.count === 0) continue;
      restored += result.count;
      await tx.auditLog.create({ data: { action: "update", entity: "BranchPayment", branchName: e.branchName, detail: `ACCOUNT-CONVENTION-MIGRATION branch-payment-rollback: payment ${id} flowDirection branch_to_us -> us_to_branch. Reverses AuditLog ${e.id}`, previousValues: JSON.stringify({ id, flowDirection: "branch_to_us" }), newValues: JSON.stringify({ id, flowDirection: "us_to_branch" }) } });
    }
    return restored;
  });
}

function printRows(rows: RepairRow[]) {
  for (const r of rows) {
    console.log(`  ${r.reference}  id=${r.id}  ${r.branchName}  date=${r.date}  ${r.currency}  CDF=${r.amountCdf}  USD=${r.amountUsd}  rate=${r.exchangeRate ?? "—"}  status=${r.status}  era=${r.era}`);
    console.log(`      direction: ${r.currentDirection} -> ${r.proposedDirection}   account effect: CDF ${r.currentEffectCdf} / USD ${r.currentEffectUsd}  ->  CDF ${r.proposedEffectCdf} / USD ${r.proposedEffectUsd}`);
  }
}

async function main() {
  const apply = process.argv.includes("--apply"), rollback = process.argv.includes("--rollback");
  if ((apply || rollback) && !process.argv.includes("--confirm-backup")) {
    console.error("REFUSED: pass --confirm-backup ONLY after verifying that a current database backup/snapshot exists. Nothing was changed.");
    process.exitCode = 2;
    return;
  }
  if (rollback) {
    console.log(`Rolled back ${await rollbackRepair()} Branch Payment(s) to us_to_branch (each logged in AuditLog).`);
    return;
  }
  console.log(`Database: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}\n`);
  const plan = await planRepair();

  console.log(`Branch Payment records inspected: ${plan.total}`);
  console.log(`  already correct (branch_to_us — Branch Payment = NEGATIVE, reduces what is owed): ${plan.alreadyCorrect}`);
  console.log(`  requiring correction (Era C, written mechanically):        ${plan.toCorrect.length}`);
  console.log(`  manual review only (never auto-corrected):                  ${plan.manualReview.length}`);

  console.log(`\nEra C (mechanically-flawed, safe to correct): ${plan.toCorrect.length} row(s)`);
  printRows(plan.toCorrect);
  console.log(`\nAffected branch balances (canonical fold; POSITIVE = branch owes Faraj):`);
  for (const b of plan.branchImpact) console.log(`  ${b.branchName} [${b.branchId}]  ${b.rows} row(s)  CDF ${b.beforeCdf} -> ${b.afterCdf}   USD ${b.beforeUsd} -> ${b.afterUsd}`);
  if (plan.branchImpact.length === 0) console.log("  none");

  console.log(`\nManual review — Era B (genuine staff choice) or Era A edited later (edit time unprovable) — NEVER auto-corrected: ${plan.manualReview.length} row(s)`);
  printRows(plan.manualReview);

  if (!apply) {
    console.log(`\nDRY RUN — no changes made. After review AND a verified backup:\n  npx tsx scripts/fix-branch-payment-flow-direction.ts --apply --confirm-backup --expect=${plan.toCorrect.length}`);
    return;
  }
  // The reviewed count must still be what the database holds — a payment recorded or edited
  // since the dry run changes the plan, and an unreviewed plan is never applied.
  const expected = Number(process.argv.find((a) => a.startsWith("--expect="))?.split("=")[1]);
  if (!Number.isFinite(expected) || expected !== plan.toCorrect.length) {
    console.error(`\nREFUSED: --apply needs --expect=<the reviewed number of Era C rows>. Reviewed: ${Number.isFinite(expected) ? expected : "(missing)"}; database now: ${plan.toCorrect.length}. Nothing was changed.`);
    process.exitCode = 2;
    return;
  }
  if (plan.toCorrect.length === 0) {
    console.log("\nNothing to apply — 0 rows changed.");
    return;
  }
  const count = await applyRepair(plan);
  console.log(`\nUpdated ${count} row(s). Only flowDirection changed — no amount/date/rate/reference field was touched, no row was created or deleted.`);
  console.log("Balances are computed from the rows on every read, so the affected branches show the corrected figure immediately.");
}

// Guarded so tests can import planRepair/applyRepair/classifyEra without triggering a real run.
if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
