-- Submission decision workflow: audit fields, review notes and attachments.
-- Enum values are added first; they are not used in the same transaction.

ALTER TYPE "ActivityType" ADD VALUE IF NOT EXISTS 'SUBMISSION_REVIEWED';
ALTER TYPE "ActivityType" ADD VALUE IF NOT EXISTS 'SUBMISSION_APPROVED';
ALTER TYPE "ActivityType" ADD VALUE IF NOT EXISTS 'SUBMISSION_REJECTED';

ALTER TABLE "Expert"
  ADD COLUMN IF NOT EXISTS "cvUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "cvFilename" TEXT;

ALTER TABLE "Submission"
  ADD COLUMN IF NOT EXISTS "locale" TEXT NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedById" TEXT,
  ADD COLUMN IF NOT EXISTS "decisionNote" TEXT,
  ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT,
  ADD COLUMN IF NOT EXISTS "expertId" TEXT;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Submission_reviewedById_fkey') THEN
    ALTER TABLE "Submission"
      ADD CONSTRAINT "Submission_reviewedById_fkey"
      FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Submission_expertId_fkey') THEN
    ALTER TABLE "Submission"
      ADD CONSTRAINT "Submission_expertId_fkey"
      FOREIGN KEY ("expertId") REFERENCES "Expert"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$do$;

CREATE INDEX IF NOT EXISTS "Submission_reviewedAt_idx" ON "Submission"("reviewedAt");

CREATE TYPE "SubmissionAttachmentKind" AS ENUM ('CV', 'DOCUMENT');

CREATE TABLE IF NOT EXISTS "SubmissionNote" (
  "id" TEXT NOT NULL,
  "submissionId" TEXT NOT NULL,
  "authorId" TEXT,
  "fromStatus" "SubmissionStatus",
  "toStatus" "SubmissionStatus",
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "SubmissionNote_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SubmissionAttachment" (
  "id" TEXT NOT NULL,
  "submissionId" TEXT NOT NULL,
  "kind" "SubmissionAttachmentKind" NOT NULL DEFAULT 'DOCUMENT',
  "filename" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "SubmissionAttachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SubmissionAttachment_storageKey_key" UNIQUE ("storageKey")
);

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SubmissionNote_submissionId_fkey') THEN
    ALTER TABLE "SubmissionNote"
      ADD CONSTRAINT "SubmissionNote_submissionId_fkey"
      FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SubmissionNote_authorId_fkey') THEN
    ALTER TABLE "SubmissionNote"
      ADD CONSTRAINT "SubmissionNote_authorId_fkey"
      FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SubmissionAttachment_submissionId_fkey') THEN
    ALTER TABLE "SubmissionAttachment"
      ADD CONSTRAINT "SubmissionAttachment_submissionId_fkey"
      FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$do$;

CREATE INDEX IF NOT EXISTS "SubmissionNote_submissionId_createdAt_idx"
  ON "SubmissionNote"("submissionId", "createdAt");
CREATE INDEX IF NOT EXISTS "SubmissionAttachment_submissionId_kind_createdAt_idx"
  ON "SubmissionAttachment"("submissionId", "kind", "createdAt");
