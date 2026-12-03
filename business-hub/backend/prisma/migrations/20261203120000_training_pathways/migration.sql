-- DropIndex
DROP INDEX "TrainingRule_tenantId_positionId_itemCode_key";

-- AlterTable
ALTER TABLE "TrainingAssignment" ADD COLUMN     "requiredScore" INTEGER,
ADD COLUMN     "ruleId" TEXT,
ADD COLUMN     "stage" TEXT;

-- AlterTable
ALTER TABLE "TrainingRule" ADD COLUMN     "passScore" INTEGER,
ADD COLUMN     "stage" TEXT NOT NULL DEFAULT 'ALL',
ADD COLUMN     "targetPositionId" TEXT,
ALTER COLUMN "dueDays" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ReadinessReview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "targetPositionId" TEXT NOT NULL DEFAULT '',
    "required" INTEGER NOT NULL,
    "met" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "decision" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "reason" TEXT,
    "notifiedReady" BOOLEAN NOT NULL DEFAULT false,
    "notifiedDue" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReadinessReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReadinessReview_tenantId_employeeId_stage_targetPositionId_key" ON "ReadinessReview"("tenantId", "employeeId", "stage", "targetPositionId");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingRule_tenantId_positionId_itemCode_stage_key" ON "TrainingRule"("tenantId", "positionId", "itemCode", "stage");

