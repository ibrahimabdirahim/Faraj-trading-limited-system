-- CreateTable
CREATE TABLE "GoalActivityLog" (
    "id" TEXT NOT NULL,
    "goalId" TEXT NOT NULL,
    "userId" TEXT,
    "kind" TEXT NOT NULL,
    "previousValue" DOUBLE PRECISION,
    "newValue" DOUBLE PRECISION,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoalActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoalActivityLog_goalId_idx" ON "GoalActivityLog"("goalId");

-- CreateIndex
CREATE INDEX "GoalActivityLog_createdAt_idx" ON "GoalActivityLog"("createdAt");

-- AddForeignKey
ALTER TABLE "GoalActivityLog" ADD CONSTRAINT "GoalActivityLog_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "Goal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoalActivityLog" ADD CONSTRAINT "GoalActivityLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
