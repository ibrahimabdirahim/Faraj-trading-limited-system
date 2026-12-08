-- Transport and driver payments snapshot the exchange rate (CDF per 1 USD) used when they were recorded.
-- Additive and nullable: existing rows keep NULL ("no recorded rate"). Nothing is back-filled.
ALTER TABLE "TransportPayment" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
ALTER TABLE "DriverPayment" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
