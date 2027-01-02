import { Contact } from "@prisma/client";
import {
  contactKey,
  replaceTokens,
} from "@usesend/email-editor/src/document/variables";
import { getContactPropertyValue } from "~/lib/contact-properties";

type ContactValues = Pick<
  Contact,
  "email" | "firstName" | "lastName" | "properties"
>;

export const BUILT_IN_CONTACT_VARIABLES = [
  "email",
  "firstName",
  "lastName",
] as const;

export function getContactReplacementValue({
  contact,
  key,
  allowedVariables,
}: {
  contact: ContactValues;
  key: string;
  allowedVariables: string[];
}) {
  const normalizedKey = key.toLowerCase();

  if (normalizedKey === "email") {
    return contact.email;
  }

  if (normalizedKey === "firstname") {
    return contact.firstName;
  }

  if (normalizedKey === "lastname") {
    return contact.lastName;
  }

  const variableMap = new Map(
    allowedVariables.map((variable) => [variable.toLowerCase(), variable]),
  );
  const matchedVariable = variableMap.get(normalizedKey);
  if (!matchedVariable) {
    return undefined;
  }

  if (!contact.properties || typeof contact.properties !== "object") {
    return undefined;
  }

  return getContactPropertyValue(
    contact.properties as Record<string, unknown>,
    matchedVariable,
    allowedVariables,
  );
}

export function replaceContactVariables(
  value: string,
  contact: ContactValues,
  allowedVariables: string[],
) {
  const allowed = new Set(
    [...BUILT_IN_CONTACT_VARIABLES, ...allowedVariables].map(contactKey),
  );
  return replaceTokens(value, ({ raw: match, key: input, fallback }) => {
    const key = contactKey(input);
    if (!allowed.has(key)) {
      return match;
    }

    const contactValue = getContactReplacementValue({
      contact,
      key,
      allowedVariables,
    });

    if (contactValue && contactValue.length > 0) {
      return contactValue;
    }

    return fallback ?? "";
  });
}
