-- AlterTable
ALTER TABLE "InboundEmail" ADD COLUMN     "calendarMethod" TEXT,
ADD COLUMN     "eventUid" TEXT,
ADD COLUMN     "rsvpAttendee" TEXT,
ADD COLUMN     "rsvpStatus" TEXT;

