import type { Contact, Prisma } from "@prisma/client";
import { getContactPropertyValue } from "~/lib/contact-properties";
import type { ContactSegmentDefinition } from "~/lib/contact-segments";
import { db } from "~/server/db";

export function matchesSegment(
  properties: Prisma.JsonValue,
  definition: ContactSegmentDefinition,
) {
  return definition.conditions.every(({ field, operator, value }) => {
    const actual = getContactPropertyValue(
      properties as Prisma.JsonObject,
      field,
    );
    switch (operator) {
      case "equals":
        return actual === value;
      case "contains":
        return value !== undefined && !!actual?.includes(value);
      case "isSet":
        return !!actual;
      case "isNotSet":
        return !actual;
    }
  });
}

// Prisma JSON paths are case-sensitive. Scan bounded pages in the existing
// (contactBookId, id) index order, using the renderer's exact key resolution.
// Never stop at an empty *matching* page: later contacts may still match.
export async function scanSegment(
  where: Prisma.ContactWhereInput,
  definition: ContactSegmentDefinition,
  {
    after,
    skip = 0,
    take = 0,
    countAll = false,
  }: {
    after?: string | null;
    skip?: number;
    take?: number;
    countAll?: boolean;
  } = {},
) {
  const contacts: Contact[] = [];
  let count = 0;
  const pageSize = 1000;
  for (;;) {
    const query = {
      where: { ...where, ...(after && { id: { gt: after } }) },
      orderBy: { id: "asc" as const },
      take: pageSize,
    };
    const page = take
      ? await db.contact.findMany(query)
      : await db.contact.findMany({
          ...query,
          select: { id: true, properties: true },
        });
    for (const contact of page) {
      if (!matchesSegment(contact.properties, definition)) continue;
      count++;
      if (count > skip && contacts.length < take && "email" in contact) {
        contacts.push(contact as Contact);
        if (!countAll && contacts.length === take) return { contacts, count };
      }
    }
    if (page.length < pageSize) return { contacts, count };
    after = page[page.length - 1]!.id;
  }
}

export async function countAudience(
  where: Prisma.ContactWhereInput,
  definition?: ContactSegmentDefinition,
) {
  return definition
    ? (await scanSegment(where, definition)).count
    : db.contact.count({ where });
}
