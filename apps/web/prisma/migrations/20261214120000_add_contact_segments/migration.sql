-- CreateTable
CREATE TABLE "ContactSegment" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactBookId" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContactSegment_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN "contactSegmentId" TEXT, ADD COLUMN "segmentBookId" TEXT, ADD COLUMN "segmentSnapshot" JSONB;

-- Old schedulers can enqueue jobs on the original queue during a rollback.
-- Old workers skip a null contactBookId. Reject old writers setting it back.
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_segment_book_check" CHECK (
  ("contactSegmentId" IS NULL AND "segmentBookId" IS NULL AND "segmentSnapshot" IS NULL)
  OR ("contactSegmentId" IS NOT NULL AND "segmentBookId" IS NOT NULL AND "contactBookId" IS NULL)
) NOT VALID;

-- CreateIndex
CREATE UNIQUE INDEX "ContactSegment_contactBookId_name_key" ON "ContactSegment"("contactBookId", "name");

-- CreateIndex
CREATE INDEX "ContactSegment_contactBookId_createdAt_idx" ON "ContactSegment"("contactBookId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "ContactSegment" ADD CONSTRAINT "ContactSegment_contactBookId_fkey" FOREIGN KEY ("contactBookId") REFERENCES "ContactBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
