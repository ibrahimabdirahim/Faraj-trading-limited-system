-- PROPOSAL ONLY — NOT a migration, NOT applied anywhere (kept outside database/prisma/migrations on purpose).
-- Goal: make "at most ONE line-allocated Transport per source dispatch / purchase" a database rule, as a backstop to the per-source advisory lock in
-- syncLineTransport (lib/lineTransport.ts) which already prevents it in the application.
--
-- SAFETY: a unique index FAILS to build if duplicates already exist, and `prisma migrate deploy` would then fail the Render deploy. So:
--   1. Run the pre-check below (or scripts/reconcile-transport-ledger.ts check L1) against production FIRST, read-only.
--   2. Only if it returns ZERO rows, ship the two statements as an additive migration (partial indexes; no column change; no data touched).
--   3. If it returns rows, do NOT add the index: the duplicates are real financial records that need a business decision (which one is the obligation?)
--      — they are never deleted or merged automatically.
-- Prisma cannot express partial unique indexes in schema.prisma, so this would be a raw-SQL migration (schema.prisma unchanged; `migrate diff` stays clean
-- because Prisma ignores indexes it does not model).

-- Pre-check (read-only): sources that already have more than one line-allocated obligation
SELECT "dispatchId" AS source_id, 'dispatch' AS kind, COUNT(*) AS n FROM "Transport" WHERE "lineAllocated" AND "dispatchId" IS NOT NULL GROUP BY "dispatchId" HAVING COUNT(*) > 1
UNION ALL
SELECT "purchaseId", 'purchase', COUNT(*) FROM "Transport" WHERE "lineAllocated" AND "purchaseId" IS NOT NULL GROUP BY "purchaseId" HAVING COUNT(*) > 1;

-- Proposed migration body (only if the pre-check is empty):
-- CREATE UNIQUE INDEX "Transport_dispatchId_lineAllocated_key" ON "Transport" ("dispatchId") WHERE "lineAllocated" = true AND "dispatchId" IS NOT NULL;
-- CREATE UNIQUE INDEX "Transport_purchaseId_lineAllocated_key" ON "Transport" ("purchaseId") WHERE "lineAllocated" = true AND "purchaseId" IS NOT NULL;
