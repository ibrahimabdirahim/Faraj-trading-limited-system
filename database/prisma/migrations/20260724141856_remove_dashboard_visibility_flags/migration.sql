-- Reverts the dashboard visibility feature (per-user showTotalCashCollected /
-- showAvailableCash / showSensitiveFinancials flags). Uses IF EXISTS since it's not
-- guaranteed every environment applied the migration that originally added these columns
-- before this revert was authored.
-- AlterTable
ALTER TABLE "User" DROP COLUMN IF EXISTS "showTotalCashCollected",
DROP COLUMN IF EXISTS "showAvailableCash",
DROP COLUMN IF EXISTS "showSensitiveFinancials";
