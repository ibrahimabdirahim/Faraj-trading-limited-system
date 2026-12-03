-- Definitive Declarer workflow (2026-12-03): the declaration charge is created by the PURCHASE.
-- Additive and idempotent. Every existing purchase keeps false (its charge stays what earlier approved dispatches established); only purchases saved from now on are true.
ALTER TABLE "SupplierPurchase" ADD COLUMN IF NOT EXISTS "declarationOnPurchase" BOOLEAN NOT NULL DEFAULT false;
