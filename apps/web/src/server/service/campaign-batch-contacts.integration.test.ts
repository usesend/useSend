import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "~/server/db";
import { getCampaignBatchContacts } from "~/server/service/campaign-batch-contacts";
import { createTeam } from "~/test/factories/core";
import {
  closeIntegrationConnections,
  integrationEnabled,
  resetDatabase,
} from "~/test/integration/helpers";

const describeIntegration = integrationEnabled ? describe : describe.skip;

describeIntegration("campaign batch pagination", () => {
  beforeEach(resetDatabase);
  afterAll(closeIntegrationConnections);

  it.each(["unsubscribed", "deleted"])(
    "returns the next subscriber when the cursor contact was %s",
    async (change) => {
      const team = await createTeam();
      const book = await db.contactBook.create({
        data: { teamId: team.id, name: "News", properties: {} },
      });
      await db.contact.createMany({
        data: ["e", "b", "a", "d", "c"].map((id) => ({
          id,
          contactBookId: book.id,
          email: `${id}@example.com`,
          subscribed: id !== "c",
          properties: {},
        })),
      });
      const first = await getCampaignBatchContacts(book.id, null, 2);
      expect(first.map((contact) => contact.id)).toEqual(["a", "b"]);
      const where = { id: "b" };
      if (change === "deleted") {
        await db.contact.delete({ where });
      } else {
        await db.contact.update({ where, data: { subscribed: false } });
      }
      const next = await getCampaignBatchContacts(book.id, "b", 2);
      expect(next.map((contact) => contact.id)).toEqual(["d", "e"]);
    },
  );
});
