-- Receive Cash: one defaulted column. Every existing row stays a payment.
ALTER TABLE "SupplierPayment" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'payment';
