-- Cash historical rates (2026-11-04). Purely additive: two NULLABLE columns, no default, no backfill, no data change.
-- Every existing DailyReport / OpeningCashBalance keeps NULL = "no historical rate recorded" (reported as unconverted, never guessed).
ALTER TABLE "DailyReport" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
ALTER TABLE "OpeningCashBalance" ADD COLUMN "exchangeRate" DOUBLE PRECISION;
