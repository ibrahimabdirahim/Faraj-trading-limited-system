-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "ipAddress" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "role" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "userAgent" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "LoginAttempt" ADD COLUMN     "ipAddress" TEXT NOT NULL DEFAULT '';
