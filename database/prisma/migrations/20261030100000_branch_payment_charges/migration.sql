-- Branch payment charges (2026-10-30): additive only — every existing row keeps 0 charges.
ALTER TABLE "BranchPayment" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
ALTER TABLE "BranchCashGiven" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
ALTER TABLE "BranchToBranchPayment" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
