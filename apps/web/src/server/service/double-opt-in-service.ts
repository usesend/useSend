import { DomainStatus } from "@prisma/client";
import { createHash, timingSafeEqual } from "crypto";
import { renderSource } from "~/server/service/email-render-service";
import { parseStoredSource } from "@usesend/email-editor/src/document/validate";
import { bindings } from "@usesend/email-editor/src/document/variables";
import { env } from "~/env";
import {
  DEFAULT_DOUBLE_OPT_IN_CONTENT,
  DEFAULT_DOUBLE_OPT_IN_SUBJECT,
} from "~/lib/constants/double-opt-in";
import { db } from "../db";
import { logger } from "../logger/log";
import { sendEmail } from "./email-service";
import {
  type DomainDbClient,
  validateDomainFromEmail,
} from "~/server/service/domain-service";

const DOUBLE_OPT_IN_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

function createDoubleOptInHash(contactId: string, expiresAt: number) {
  return createHash("sha256")
    .update(`${contactId}-${expiresAt}-${env.NEXTAUTH_SECRET}`)
    .digest("hex");
}

function createDoubleOptInConfirmationUrl(contactId: string) {
  const expiresAt = Date.now() + DOUBLE_OPT_IN_EXPIRY_MS;
  const hash = createDoubleOptInHash(contactId, expiresAt);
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
    where: { id: contactId, contactBookId, contactBook: { teamId } },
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

  const confirmationUrl = createDoubleOptInConfirmationUrl(contact.id);

  const variableValues: Record<string, string> = {
    email: contact.email,
    firstName: contact.firstName ?? "",
    lastName: contact.lastName ?? "",
    doubleOptInUrl: confirmationUrl,
  };

  const content =
    contact.contactBook.doubleOptInContent ?? DEFAULT_DOUBLE_OPT_IN_CONTENT;

  let html: string;
  let subject =
    contact.contactBook.doubleOptInSubject?.trim() ||
    DEFAULT_DOUBLE_OPT_IN_SUBJECT;

  const parsed = parseStoredSource({ content });
  try {
    if (parsed.status === "recovery")
      throw new Error("Invalid confirmation content");
    ({ html, subject } = await renderSource(parsed.source, {
      kind: "doubleOptIn",
      purpose: "delivery",
      subject,
      variables: variableValues,
      actions: { confirm: confirmationUrl },
    }));
  } catch (error) {
    if (
      parsed.status === "recovery"
        ? parsed.versioned || parsed.issues[0]?.code === "LIMIT_EXCEEDED"
        : parsed.status === "ready" && parsed.source.sourceKind === "visual"
    )
      throw new Error("Invalid double opt-in content");
    logger.error(
      {
        errorName: error instanceof Error ? error.name : "UnknownError",
        contactBookId,
      },
      "[DoubleOptInService]: Failed to render custom template, using fallback HTML",
    );

    html = `<p>Please confirm your subscription by clicking <a href="${confirmationUrl}">this link</a>.</p>`;
    subject = bindings(
      {
        kind: "doubleOptIn",
        purpose: "delivery",
        subject,
        previewText: null,
        actions: { confirm: confirmationUrl },
        values: new Map(Object.entries(variableValues)),
        allowedKeys: [],
      },
      true,
    ).replace(subject);
  }

  await validateDomainFromEmail(from, teamId);

  await sendEmail({
    to: contact.email,
    from,
    subject,
    html,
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

  const expectedHash = createDoubleOptInHash(contactId, expiresAtTimestamp);
  const providedHashBuffer = Buffer.from(hash, "utf-8");
  const expectedHashBuffer = Buffer.from(expectedHash, "utf-8");
  if (
    providedHashBuffer.length !== expectedHashBuffer.length ||
    !timingSafeEqual(providedHashBuffer, expectedHashBuffer)
  ) {
    throw new Error("Invalid confirmation link");
  }

  const existingContact = await db.contact.findUnique({
    where: { id: contactId },
  });

  if (!existingContact) {
    throw new Error("Contact not found");
  }

  if (existingContact.subscribed || existingContact.unsubscribeReason != null) {
    return existingContact;
  }

  return db.contact.update({
    where: { id: contactId },
    data: {
      subscribed: true,
      unsubscribeReason: null,
    },
  });
}
