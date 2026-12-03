// Move specific pre-rule Declarer records onto the definitive workflow (PURCHASE = declaration charge, DISPATCH = inventory only). DRY-RUN unless --apply.
//
//   npx tsx scripts/reconcileDeclarerCharges.ts --declarer <id> [--exclude-dispatch <id>]... [--charge-purchase <id>]... [--apply]
//
// Refuses anything but a local test database (set ALLOW_NON_LOCAL=1 only after the owner has reviewed the dry-run for THAT database — never run against production by habit).
// Prints the exact rollback (previous snapshots / purchase ids). See scripts/declarerChargeReconciliationPlan.ts for the read-only per-declarer picture.
import "./ensureServerOnlyStub";
import { prisma } from "../lib/db";
import { reconcileDeclarerCharges } from "../lib/declarerChargeReconcile";

const arg = (name: string) => process.argv.flatMap((a, i, all) => (a === name && all[i + 1] ? [all[i + 1]] : []));
(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (process.env.ALLOW_NON_LOCAL !== "1" && !(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL is not a local test database."); process.exit(2); }
  const declarerId = arg("--declarer")[0];
  if (!declarerId) { console.error("--declarer <id> is required"); process.exit(2); }
  const r = await reconcileDeclarerCharges({ declarerId, excludeDispatchIds: arg("--exclude-dispatch"), chargePurchaseIds: arg("--charge-purchase") }, { apply: process.argv.includes("--apply") });
  console.log(JSON.stringify(r, null, 2));
  if (!r.ok) process.exit(1);
  console.log(r.applied ? "APPLIED." : "DRY RUN — nothing changed. Re-run with --apply to apply.");
  await prisma.$disconnect(); process.exit(0);
})();
