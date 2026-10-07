-- Customer Sales deduct Central Stock (2026-10-07). Additive, nullable-free with a default: every
-- existing sale keeps stockAccounted = false (a purely financial record that never touched stock
-- and still doesn't); only sales created from now on are written with true by createCustomerSale.
ALTER TABLE "CustomerSale" ADD COLUMN "stockAccounted" BOOLEAN NOT NULL DEFAULT false;
