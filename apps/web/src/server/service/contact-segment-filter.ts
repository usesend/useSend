import { Prisma } from "@prisma/client";
import type {
  ContactSegmentCondition,
  ContactSegmentDefinition,
} from "~/lib/contact-segments";

export function buildContactSegmentWhere(
  definition: ContactSegmentDefinition,
): Prisma.ContactWhereInput {
  // Fields were canonicalized on save. Never reinterpret frozen rules using
  // the book's current variable names.
  return {
    AND: definition.conditions.map(buildContactSegmentConditionWhere),
  };
}

function buildContactSegmentConditionWhere(
  condition: ContactSegmentCondition,
): Prisma.ContactWhereInput {
  const path = [condition.field];

  switch (condition.operator) {
    case "equals":
      return {
        properties: {
          path,
          equals: condition.value,
        },
      };
    case "contains":
      return {
        properties: {
          path,
          // Prisma implements string_contains with a PostgreSQL LIKE pattern.
          string_contains: condition.value?.replace(/[\\%_]/g, "\\$&"),
        },
      };
    case "isSet":
    case "isNotSet":
      // A missing key extracts as SQL NULL, distinct from a JSON null.
      const unset: Prisma.ContactWhereInput = {
        OR: [
          { properties: { path, equals: Prisma.AnyNull } },
          { properties: { path, equals: "" } },
        ],
      };
      return condition.operator === "isSet" ? { NOT: unset } : unset;
  }
}
