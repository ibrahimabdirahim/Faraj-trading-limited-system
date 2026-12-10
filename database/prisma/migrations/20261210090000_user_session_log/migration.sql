-- Additive only: a new session-history table and one index. No existing table, column or row is changed.
CREATE TABLE "UserSessionLog" (
    "id" TEXT NOT NULL,
    "sessionRef" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "loginAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT NOT NULL DEFAULT '',
    "userAgent" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "UserSessionLog_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UserSessionLog_sessionRef_key" ON "UserSessionLog"("sessionRef");
CREATE INDEX "UserSessionLog_userId_loginAt_idx" ON "UserSessionLog"("userId", "loginAt");
CREATE INDEX "UserSessionLog_loginAt_idx" ON "UserSessionLog"("loginAt");
CREATE INDEX "UserSessionLog_endedAt_lastSeenAt_idx" ON "UserSessionLog"("endedAt", "lastSeenAt");
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
ALTER TABLE "UserSessionLog" ADD CONSTRAINT "UserSessionLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
