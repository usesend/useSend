import { DomainStatus } from "@prisma/client";
import { createHash, createHmac, timingSafeEqual } from "crypto";
import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { env } from "~/env";
import {
  DEFAULT_DOUBLE_OPT_IN_CONTENT,
  DEFAULT_DOUBLE_OPT_IN_SUBJECT,
} from "~/lib/constants/double-opt-in";
import { db } from "~/server/db";
import { logger } from "~/server/logger/log";
import { sendEmail } from "~/server/service/email-service";
import {
  type DomainDbClient,
  validateDomainFromEmail,
} from "~/server/service/domain-service";

const DOUBLE_OPT_IN_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

function createDoubleOptInHash(
  contactId: string,
  expiresAt: number,
  email: string,
) {
  if (!env.NEXTAUTH_SECRET) throw new Error("Missing signing secret");
  const signature = createHmac("sha256", env.NEXTAUTH_SECRET)
    .update(JSON.stringify(["double-opt-in", contactId, expiresAt, email]))
    .digest("hex");
  return `v2.${signature}`;
}

function replaceTemplateTokens(
  value: string,
  variables: Record<string, string | undefined>,
) {
  return Object.entries(variables).reduce((acc, [key, replacement]) => {
    if (replacement === undefined) {
      return acc;
    }

    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokenRegex = new RegExp(`\\{\\{\\s*${escapedKey}\\s*\\}\\}`, "gi");
    return acc.replace(tokenRegex, () => replacement);
  }, value);
}

function createDoubleOptInConfirmationUrl(contactId: string, email: string) {
  const expiresAt = Date.now() + DOUBLE_OPT_IN_EXPIRY_MS;
  const hash = createDoubleOptInHash(contactId, expiresAt, email);
  const searchParams = new URLSearchParams({
    contactId,
    expiresAt: String(expiresAt),
    hash,
  });

  return `${env.NEXTAUTH_URL}/subscribe?${searchParams.toString()}`;
}

/**
 * The sender used when a contact book has no double opt-in sender set:
 * hello@ the team's oldest verified domain, or null if it has none.
 */
export async function getDoubleOptInFallbackFrom(
  teamId: number,
  client: DomainDbClient = db,
) {
  const domain = await client.domain.findFirst({
    where: {
      teamId,
      status: DomainStatus.SUCCESS,
    },
    select: {
      name: true,
    },
    orderBy: {
      createdAt: "asc",
    },
  });

  return domain ? `hello@${domain.name}` : null;
}

export async function sendDoubleOptInConfirmationEmail({
  contactId,
  contactBookId,
  teamId,
}: {
  contactId: string;
  contactBookId: string;
  teamId: number;
}) {
  const contact = await db.contact.findUnique({
    where: { id: contactId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      contactBookId: true,
      contactBook: {
        select: {
          id: true,
          name: true,
          doubleOptInEnabled: true,
          doubleOptInFrom: true,
          doubleOptInSubject: true,
          doubleOptInContent: true,
        },
      },
    },
  });

  if (!contact || contact.contactBookId !== contactBookId) {
    throw new Error("Contact not found for double opt-in email");
  }

  if (!contact.contactBook.doubleOptInEnabled) {
    return;
  }

  const configuredFrom = contact.contactBook.doubleOptInFrom?.trim();
  let from: string;

  if (!configuredFrom) {
    const fallbackFrom = await getDoubleOptInFallbackFrom(teamId);

    if (!fallbackFrom) {
      throw new Error(
        "Double opt-in requires at least one verified domain to send confirmation emails",
      );
    }

    from = fallbackFrom;
  } else {
    from = configuredFrom;
  }

  const confirmationUrl = createDoubleOptInConfirmationUrl(
    contact.id,
    contact.email,
  );

  const variableValues: Record<string, string> = {
    email: contact.email,
    firstName: contact.firstName ?? "",
    lastName: contact.lastName ?? "",
    doubleOptInUrl: confirmationUrl,
  };

  const content =
    contact.contactBook.doubleOptInContent ?? DEFAULT_DOUBLE_OPT_IN_CONTENT;

  let html: string;

  try {
    const renderer = new EmailRenderer(JSON.parse(content));
    html = await renderer.render({
      shouldReplaceVariableValues: true,
      variableValues,
      linkValues: {
        "{{doubleOptInUrl}}": confirmationUrl,
        doubleOptInUrl: confirmationUrl,
      },
    });
  } catch (error) {
    logger.error(
      {
        error,
        contactBookId,
      },
      "[DoubleOptInService]: Failed to render custom template, using fallback HTML",
    );

    html = `<p>Please confirm your subscription by clicking <a href="${confirmationUrl}">this link</a>.</p>`;
  }

  const subject = replaceTemplateTokens(
    contact.contactBook.doubleOptInSubject ?? DEFAULT_DOUBLE_OPT_IN_SUBJECT,
    variableValues,
  );

  await validateDomainFromEmail(from, teamId);

  await sendEmail({
    to: contact.email,
    from,
    subject,
    html: replaceTemplateTokens(html, { doubleOptInUrl: confirmationUrl }),
    teamId,
  });
}

export async function confirmDoubleOptInSubscription({
  contactId,
  expiresAt,
  hash,
}: {
  contactId: string;
  expiresAt: string;
  hash: string;
}) {
  const expiresAtTimestamp = Number(expiresAt);

  if (!Number.isFinite(expiresAtTimestamp)) {
    throw new Error("Invalid confirmation link");
  }

  if (Date.now() > expiresAtTimestamp) {
    throw new Error("Confirmation link has expired");
  }

  if (!/^(?:v2\.)?[a-f0-9]{64}$/.test(hash)) {
    throw new Error("Invalid confirmation link");
  }

  const existingContact = await db.contact.findUnique({
    where: { id: contactId },
  });
  if (!existingContact) throw new Error("Invalid confirmation link");

  // Legacy links live for seven days and were signed without the email address.
  const legacy = !hash.startsWith("v2.");
  const expectedHash = legacy
    ? createHash("sha256")
        .update(`${contactId}-${expiresAtTimestamp}-${env.NEXTAUTH_SECRET}`)
        .digest("hex")
    : createDoubleOptInHash(
        contactId,
        expiresAtTimestamp,
        existingContact.email,
      );
  const providedHashBuffer = Buffer.from(hash, "utf-8");
  const expectedHashBuffer = Buffer.from(expectedHash, "utf-8");
  if (
    providedHashBuffer.length !== expectedHashBuffer.length ||
    !timingSafeEqual(providedHashBuffer, expectedHashBuffer)
  ) {
    throw new Error("Invalid confirmation link");
  }

  if (existingContact.unsubscribeReason != null) {
    throw new Error("Invalid confirmation link");
  }
  if (existingContact.subscribed) {
    return existingContact;
  }

  // An edited contact's legacy link cannot prove which address received it.
  const sentAt = expiresAtTimestamp - DOUBLE_OPT_IN_EXPIRY_MS;
  if (legacy && existingContact.updatedAt.getTime() > sentAt) {
    throw new Error("Invalid confirmation link");
  }

  // Recheck the pending state and address at write time so only the first
  // confirmation wins, even if another tab or a dashboard edit raced us.
  const [confirmed] = await db.contact.updateManyAndReturn({
    where: {
      id: contactId,
      email: existingContact.email,
      subscribed: false,
      unsubscribeReason: null,
    },
    data: {
      subscribed: true,
      doubleOptInConfirmedAt: new Date(),
    },
  });
  if (confirmed) return confirmed;

  const current = await db.contact.findUnique({ where: { id: contactId } });
  if (
    current?.email !== existingContact.email ||
    !current.subscribed ||
    current.unsubscribeReason != null ||
    !current.doubleOptInConfirmedAt
  ) {
    throw new Error("Invalid confirmation link");
  }
  return current;
}
