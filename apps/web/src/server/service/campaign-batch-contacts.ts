import { db } from "~/server/db";

export function getCampaignBatchContacts(
  contactBookId: string,
  lastCursor: string | null,
  batchSize: number,
) {
  // The last processed contact may have unsubscribed or been deleted.
  return db.contact.findMany({
    where: {
      contactBookId,
      subscribed: true,
      ...(lastCursor ? { id: { gt: lastCursor } } : {}),
    },
    orderBy: { id: "asc" },
    take: batchSize,
  });
}
