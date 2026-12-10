-- Additive: a payment can be reassigned to another driver. NULL (every existing row) = the dispatch's driver, so no balance changes and nothing is backfilled.
ALTER TABLE "TransportPayment" ADD COLUMN "driverId" TEXT;
CREATE INDEX "TransportPayment_driverId_idx" ON "TransportPayment"("driverId");
ALTER TABLE "TransportPayment" ADD CONSTRAINT "TransportPayment_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
