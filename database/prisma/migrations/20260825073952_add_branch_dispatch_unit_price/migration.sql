/*
  Warnings:

  - Made the column `quantity` on table `BranchGoodsDispatchLine` required. This step will fail if there are existing NULL values in that column.

*/

-- AlterTable: add unitPrice first (defaulted to 0 so existing rows backfill automatically)
ALTER TABLE "BranchGoodsDispatchLine" ADD COLUMN "unitPrice" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- Backfill: any pre-existing NULL quantity becomes 1, so the unitPrice backfilled below
-- (lineTotal / quantity) exactly reproduces that row's real, already-authoritative lineTotal
-- if quantity x unitPrice is ever re-derived for it (1 x lineTotal = lineTotal). lineTotal
-- itself is never rewritten by this migration -- no historical financial value changes.
UPDATE "BranchGoodsDispatchLine" SET "quantity" = 1 WHERE "quantity" IS NULL;

-- Backfill unitPrice for existing rows so it reflects a sensible per-unit value instead of a
-- flat 0 (relevant only if an old dispatch is ever reopened for editing); never divides by zero.
UPDATE "BranchGoodsDispatchLine" SET "unitPrice" = "lineTotal" / "quantity" WHERE "quantity" > 0;

-- quantity is now always populated and calculation-relevant -- make it required.
ALTER TABLE "BranchGoodsDispatchLine" ALTER COLUMN "quantity" SET NOT NULL;
