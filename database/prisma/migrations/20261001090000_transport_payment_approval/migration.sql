-- Transport Payment approval lifecycle (same shape as SupplierPayment).
-- Existing rows were immediately effective before this change, so they stay approved + locked
-- (the column DEFAULTs below); balances and Available Cash do not move. New payments are created
-- "pending" explicitly by the application.
ALTER TABLE "TransportPayment"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN "locked" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "approvedAt" TIMESTAMP(3);

UPDATE "TransportPayment" SET "approvedAt" = "createdAt" WHERE "approvedAt" IS NULL;

CREATE INDEX "TransportPayment_status_date_idx" ON "TransportPayment"("status", "date");
