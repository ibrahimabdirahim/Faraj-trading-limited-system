/*
  Warnings:

  - Made the column `quantity` on table `SupplierGoodsSettlementLine` required. This step will fail if there are existing NULL values in that column.

*/

-- AlterTable: add unitValue first (defaulted to 0 so existing rows backfill automatically)
ALTER TABLE "SupplierGoodsSettlementLine" ADD COLUMN "unitValue" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- Backfill: any pre-existing NULL quantity becomes 1, so the unitValue backfilled below
-- (lineTotal / quantity) exactly reproduces that row's real, already-authoritative lineTotal
-- if quantity x unitValue is ever re-derived for it (1 x lineTotal = lineTotal). lineTotal
-- itself is never rewritten by this migration -- no historical financial value changes.
UPDATE "SupplierGoodsSettlementLine" SET "quantity" = 1 WHERE "quantity" IS NULL;

-- Backfill unitValue for existing rows so it reflects a sensible per-unit value instead of a
-- flat 0 (relevant only if an old settlement is ever reopened for editing); never divides by zero.
UPDATE "SupplierGoodsSettlementLine" SET "unitValue" = "lineTotal" / "quantity" WHERE "quantity" > 0;

-- quantity is now always populated and calculation-relevant -- make it required.
ALTER TABLE "SupplierGoodsSettlementLine" ALTER COLUMN "quantity" SET NOT NULL;
