-- Supplier Goods Settlement no longer involves a branch (2026-09-27): the column becomes optional so
-- new settlements store no branch. Additive only — every existing row keeps its branch; nothing is
-- rewritten and no foreign key changes.
ALTER TABLE "SupplierGoodsSettlement" ALTER COLUMN "branchId" DROP NOT NULL;
