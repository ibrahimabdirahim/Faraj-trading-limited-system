-- Add direction support to CurrencyConversion, preserving existing rows: every conversion
-- recorded so far was CDF -> USD, so backfill "type" accordingly rather than losing data.
-- cdfAmount/usdAmount are renamed in place (not dropped + recreated) so existing values carry
-- straight over into amount/convertedAmount.

-- DropIndex
DROP INDEX "CurrencyConversion_date_cdfAmount_usdAmount_exchangeRate_idx";

-- AlterTable: add "type" with a temporary default so existing rows (and the NOT NULL
-- constraint) are satisfied, then rename the two amount columns.
ALTER TABLE "CurrencyConversion" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'CDF_TO_USD';
ALTER TABLE "CurrencyConversion" RENAME COLUMN "cdfAmount" TO "amount";
ALTER TABLE "CurrencyConversion" RENAME COLUMN "usdAmount" TO "convertedAmount";

-- CreateIndex
CREATE INDEX "CurrencyConversion_date_type_amount_convertedAmount_exchan_idx" ON "CurrencyConversion"("date", "type", "amount", "convertedAmount", "exchangeRate");
