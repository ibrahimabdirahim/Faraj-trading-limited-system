-- Declarer → Central transport costing (2026-10-07): the company FC/$ rate captured on a Declarer
-- Dispatch at approval, so Central Stock values its cross-currency transport (and landed cost)
-- at a historical rate instead of today's. Additive only: one nullable column, no default, no
-- backfill — every existing dispatch keeps NULL; no row is read, rewritten or deleted.
ALTER TABLE "DeclarerDispatch" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
