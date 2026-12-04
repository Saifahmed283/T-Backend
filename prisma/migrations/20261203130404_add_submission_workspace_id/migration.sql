/*
  Backfill strategy:
  1. Add workspaceId as nullable
  2. Backfill all existing submissions to the public workspace (slug = 'terramorph')
  3. Make workspaceId NOT NULL
  4. Add foreign key and indexes
*/

-- Step 1: Add nullable workspaceId column
ALTER TABLE "Submission" ADD COLUMN "workspaceId" TEXT;

-- Step 2: Backfill existing submissions to the public workspace
UPDATE "Submission" SET "workspaceId" = w."id"
FROM "Workspace" w
WHERE w."slug" = 'terramorph';

-- Step 3: Make workspaceId NOT NULL
ALTER TABLE "Submission" ALTER COLUMN "workspaceId" SET NOT NULL;

-- Drop old indexes that don't include workspaceId
DROP INDEX "Submission_email_idx";
DROP INDEX "Submission_kind_createdAt_idx";
DROP INDEX "Submission_reviewedAt_idx";
DROP INDEX "Submission_status_createdAt_idx";

-- Step 4: Add foreign key and new composite indexes
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Submission_workspaceId_kind_createdAt_idx" ON "Submission"("workspaceId", "kind", "createdAt");
CREATE INDEX "Submission_workspaceId_email_idx" ON "Submission"("workspaceId", "email");
CREATE INDEX "Submission_workspaceId_status_createdAt_idx" ON "Submission"("workspaceId", "status", "createdAt");
CREATE INDEX "Submission_workspaceId_reviewedAt_idx" ON "Submission"("workspaceId", "reviewedAt");