-- Payment charges (2026-10-30): additive only — every existing row keeps 0 charges / no source link.
ALTER TABLE "SupplierPayment" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
ALTER TABLE "DeclarerPayment" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
ALTER TABLE "TransportPayment" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
ALTER TABLE "DriverPayment" ADD COLUMN "charges" DOUBLE PRECISION NOT NULL DEFAULT 0, ADD COLUMN "chargesCurrency" TEXT NOT NULL DEFAULT 'CDF';
ALTER TABLE "CompanyExpense" ADD COLUMN "sourceType" TEXT, ADD COLUMN "sourceId" TEXT;
CREATE UNIQUE INDEX "CompanyExpense_sourceType_sourceId_key" ON "CompanyExpense"("sourceType", "sourceId");
