-- Branch Stock valuation (2026-10-07): the Central Stock carrying unit cost captured on each
-- Branch Goods Dispatch line at approval, so inventory value moves with the goods.
-- Additive only: two nullable columns, no default, no backfill — every existing line keeps NULL
-- ("historical cost not captured"); no row is read, rewritten or deleted.
ALTER TABLE "BranchGoodsDispatchLine" ADD COLUMN "inventoryUnitCost" DOUBLE PRECISION;
ALTER TABLE "BranchGoodsDispatchLine" ADD COLUMN "inventoryCostCurrency" TEXT;
