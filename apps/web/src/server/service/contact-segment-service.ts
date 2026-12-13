import { Prisma, type Campaign, type ContactBook } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  contactSegmentDefinitionSchema,
  normalizeContactSegmentDefinition,
  type ContactSegmentDefinition,
} from "~/lib/contact-segments";
import { db } from "~/server/db";
import { buildContactSegmentWhere } from "~/server/service/contact-segment-filter";

const snapshotSchema = z.object({
  name: z.string(),
  filters: contactSegmentDefinitionSchema,
});

export async function listSegments(contactBookId: string) {
  const segments = await db.contactSegment.findMany({
    where: { contactBookId },
    orderBy: { createdAt: "desc" },
  });
  return segments.map((segment) => ({
    ...segment,
    filters: contactSegmentDefinitionSchema.parse(segment.filters),
  }));
}

export async function saveSegment(
  book: Pick<ContactBook, "id" | "variables">,
  input: {
    segmentId?: string;
    name: string;
    definition: ContactSegmentDefinition;
  },
) {
  const filters = normalizeContactSegmentDefinition(
    input.definition,
    book.variables,
  );
  if (filters.conditions.some(({ field }) => !book.variables.includes(field))) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a custom variable from this contact book for each rule.",
    });
  }
  const data = { name: input.name, filters };
  try {
    return input.segmentId
      ? await db.contactSegment.update({
          where: { id: input.segmentId, contactBookId: book.id },
          data,
        })
      : await db.contactSegment.create({
          data: { ...data, contactBookId: book.id },
        });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "This contact book already has a segment with that name.",
      });
    }
    throw error;
  }
}

export async function getSegmentForContactBook(
  segmentId: string,
  contactBookId: string,
) {
  const segment = await db.contactSegment.findUnique({
    where: { id: segmentId, contactBookId },
  });
  if (!segment) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Segment not found. Select another audience.",
    });
  }
  return snapshotSchema.parse(segment);
}

export async function getSegmentWhereInput(
  contactBookId: string,
  segmentId?: string,
) {
  if (segmentId === undefined) return;
  const segment = await getSegmentForContactBook(segmentId, contactBookId);
  return buildContactSegmentWhere(segment.filters);
}

// Only drafts follow a live segment. Workers, retries and reschedules must
// either use the original rules or fail closed, even if the segment is gone.
export async function getCampaignSegment(campaign: Campaign) {
  if (campaign.segmentSnapshot != null)
    return snapshotSchema.parse(campaign.segmentSnapshot);
  if (campaign.contactSegmentId == null) return null;
  if (campaign.status !== "DRAFT" || !campaign.contactBookId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Missing campaign segment snapshot",
    });
  }
  return getSegmentForContactBook(
    campaign.contactSegmentId,
    campaign.contactBookId,
  );
}
