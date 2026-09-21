-- Transport per product line: additive, defaulted columns only — no existing row changes meaning.
ALTER TABLE "SupplierPurchaseLine" ADD COLUMN "transportCost" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "DeclarerDispatchLine" ADD COLUMN "transportCost" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Transport" ADD COLUMN "lineAllocated" BOOLEAN NOT NULL DEFAULT false;
