-- AlterTable
ALTER TABLE "DeclarerDispatch" ADD COLUMN     "arrivalDate" TIMESTAMP(3),
ADD COLUMN     "driverId" TEXT,
ADD COLUMN     "driverName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "driverNo" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "Driver" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "driverNo" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'Active',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Driver_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeclarerDispatch_driverId_idx" ON "DeclarerDispatch"("driverId");

-- AddForeignKey
ALTER TABLE "DeclarerDispatch" ADD CONSTRAINT "DeclarerDispatch_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;
