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
import { fmtDateInput } from "../lib/format";

const prisma = new PrismaClient();

export const ERA_B_START = new Date("2026-09-12T21:30:30.000Z"); // commit 7743f5c
export const ERA_C_START = new Date("2026-09-12T23:18:27.000Z"); // commit 36dfcc4

export function classifyEra(createdAt: Date): "A" | "B" | "C" {
  if (createdAt < ERA_B_START) return "A";
  if (createdAt < ERA_C_START) return "B";
  return "C";
}

async function main() {
  const apply = process.argv.includes("--apply");

  const rows = await prisma.branchPayment.findMany({
    where: { flowDirection: "us_to_branch" },
    select: { id: true, seq: true, branchId: true, createdAt: true, date: true, amountCdf: true, amountUsd: true },
    orderBy: { createdAt: "asc" },
  });

  const eraB = rows.filter((r) => classifyEra(r.createdAt) === "B");
  const eraC = rows.filter((r) => classifyEra(r.createdAt) === "C");

  console.log(`Era C (mechanically-flawed, safe to correct): ${eraC.length} row(s)`);
  for (const r of eraC) {
    console.log(`  #${r.seq}  branch=${r.branchId}  date=${fmtDateInput(r.date)}  CDF=${r.amountCdf}  USD=${r.amountUsd}  createdAt=${r.createdAt.toISOString()}`);
  }

  console.log(`\nEra B (genuine staff choice at entry time — REVIEW MANUALLY, never auto-corrected): ${eraB.length} row(s)`);
  for (const r of eraB) {
    console.log(`  #${r.seq}  branch=${r.branchId}  date=${fmtDateInput(r.date)}  CDF=${r.amountCdf}  USD=${r.amountUsd}  createdAt=${r.createdAt.toISOString()}`);
  }

  if (!apply) {
    console.log("\nDRY RUN — no changes made. Re-run with --apply to correct the Era C rows listed above.");
    return;
  }
  if (eraC.length === 0) {
    console.log("\nNothing to apply.");
    return;
  }
  const result = await prisma.branchPayment.updateMany({
    where: { id: { in: eraC.map((r) => r.id) } },
    data: { flowDirection: "branch_to_us" },
  });
  console.log(`\nUpdated ${result.count} row(s). Only flowDirection changed — no amount/date field was touched.`);
  console.log("Affected branches' outstanding balances will now reflect the corrected direction the next time they're computed.");
}

// Guarded so tests/branchPaymentFlowDirection.test.ts can import this module's pure
// classifyEra/ERA_B_START/ERA_C_START exports without triggering a real database dry run.
if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
