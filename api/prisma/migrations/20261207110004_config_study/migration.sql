-- CreateEnum
CREATE TYPE "StudyStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "ConfigStudy" (
    "id" TEXT NOT NULL,
    "testSet" TEXT NOT NULL,
    "status" "StudyStatus" NOT NULL DEFAULT 'RUNNING',
    "grid" JSONB NOT NULL,
    "progress" JSONB NOT NULL,
    "results" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ConfigStudy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConfigStudy_createdAt_idx" ON "ConfigStudy"("createdAt");
