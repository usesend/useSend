import { afterAll, describe, expect, it } from "vitest";
import { db } from "~/server/db";
import { scanSegment } from "~/server/service/contact-segment-filter";
import { createTeamWithUser } from "~/test/factories/core";
import {
  closeIntegrationConnections,
  integrationEnabled,
} from "~/test/integration/helpers";
import type { ContactSegmentCondition } from "~/lib/contact-segments";

describe.skipIf(!integrationEnabled)("contact segments in PostgreSQL", () => {
  afterAll(closeIntegrationConnections);

  it("matches only subscribed contacts and treats missing, null and empty values as unset", async () => {
    const { team } = await createTeamWithUser();
    const book = await db.contactBook.create({
      data: {
        teamId: team.id,
        name: "Plans",
        properties: {},
        variables: ["plan"],
      },
    });
    const plans = [undefined, null, "", "paid", "10%_off", "paid"];
    await db.contact.createMany({
      data: plans.map((plan, index) => ({
        email: `${index}@example.com`,
        contactBookId: book.id,
        properties: plan === undefined ? {} : { PlAn: plan },
        subscribed: index !== 5,
      })),
    });
    const matching = async (
      condition: Omit<ContactSegmentCondition, "field">,
    ) => {
      const { contacts } = await scanSegment(
        { contactBookId: book.id, subscribed: true },
        { conditions: [{ field: "plan", ...condition }] },
        { take: 10 },
      );
      return contacts.map(({ email }) => email).sort();
    };
    expect(await matching({ operator: "isSet" })).toEqual([
      "3@example.com",
      "4@example.com",
    ]);
    expect(await matching({ operator: "isNotSet" })).toEqual([
      "0@example.com",
      "1@example.com",
      "2@example.com",
    ]);
    expect(await matching({ operator: "contains", value: "%_" })).toEqual([
      "4@example.com",
    ]);
    expect(await matching({ operator: "equals", value: "paid" })).toEqual([
      "3@example.com",
    ]);
  });
});
