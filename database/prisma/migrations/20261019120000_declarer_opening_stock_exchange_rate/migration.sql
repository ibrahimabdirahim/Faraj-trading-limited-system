-- 2026-10-19 "Opening Goods exchange rate": optional CDF-per-USD rate recorded with a Declarer Opening
-- Goods line (same meaning as SupplierPurchase.exchangeRate). Additive and nullable: every existing
-- row keeps NULL — no historical rate is ever back-filled.
ALTER TABLE "DeclarerOpeningStock" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
