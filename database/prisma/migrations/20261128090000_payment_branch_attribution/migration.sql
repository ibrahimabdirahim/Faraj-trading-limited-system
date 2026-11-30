-- Branch-attributed Supplier / Declarer payments. Additive: existing rows default to false (no historical branch balance changes).
ALTER TABLE "SupplierPayment" ADD COLUMN "affectsBranchBalance" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DeclarerPayment" ADD COLUMN "affectsBranchBalance" BOOLEAN NOT NULL DEFAULT false;

-- A payment still PENDING has had no effect yet, so it follows the new rule when it is approved.
UPDATE "SupplierPayment" SET "affectsBranchBalance" = true WHERE "branchId" IS NOT NULL AND "status" <> 'approved' AND "kind" = 'payment';
UPDATE "DeclarerPayment" SET "affectsBranchBalance" = true WHERE "branchId" IS NOT NULL AND "status" <> 'approved';
