-- CreateEnum
CREATE TYPE "FeedbackStatus" AS ENUM ('OPEN', 'ADDED', 'MISSING', 'DISMISSED');

-- AlterTable
ALTER TABLE "Feedback" ADD COLUMN     "questionId" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "status" "FeedbackStatus" NOT NULL DEFAULT 'OPEN',
ADD COLUMN     "testSet" TEXT;

-- CreateTable
CREATE TABLE "EvaluationRun" (
    "id" TEXT NOT NULL,
    "testSet" TEXT NOT NULL,
    "k" INTEGER NOT NULL,
    "scored" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "passages" INTEGER NOT NULL,
    "summary" JSONB NOT NULL,
    "ranks" JSONB NOT NULL,
    "config" JSONB NOT NULL,
    "tookMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EvaluationRun_testSet_createdAt_idx" ON "EvaluationRun"("testSet", "createdAt");

-- CreateIndex
CREATE INDEX "Feedback_status_idx" ON "Feedback"("status");
