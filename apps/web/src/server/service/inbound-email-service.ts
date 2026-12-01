import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Prisma } from "@prisma/client";
import { simpleParser } from "mailparser";
import { env } from "~/env";
import { getAwsCredentialOptions } from "~/server/aws/credentials";
import { db } from "~/server/db";
import { logger } from "~/server/logger/log";
import { parseCalendarRsvp } from "~/server/service/calendar-rsvp";
import { WebhookService } from "~/server/service/webhook-service";
import type { CalendarRsvp } from "@usesend/lib/src/webhook/webhook-events";
import type { ParsedMail } from "mailparser";

/** Body of an SNS notification sent by an SES receipt rule with an S3 action. */
export interface SesInboundNotification {
  notificationType: string;
  mail: {
    messageId: string;
    source?: string;
    destination: string[];
  };
  receipt: {
    spamVerdict?: { status: string };
    virusVerdict?: { status: string };
    action?: {
      type: string;
      bucketName?: string;
      objectKey?: string;
    };
  };
}

export type InboundResult =
  | { status: "stored"; count: number }
  | { status: "ignored"; reason: string };

let s3Client: S3Client | undefined;

function getS3Client() {
  s3Client ??= new S3Client({
    region: env.AWS_DEFAULT_REGION,
    ...getAwsCredentialOptions(),
  });
  return s3Client;
}

function addressDomain(address: string): string | null {
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  return address.slice(at + 1).trim().toLowerCase() || null;
}

/**
 * Stores a received message for every verified domain it was addressed to.
 * The raw message is read from the S3 bucket SES wrote it to, parsed, and
 * saved once per domain. Duplicate notifications are ignored.
 */
export async function storeInboundNotification(
  notification: SesInboundNotification,
): Promise<InboundResult> {
  const action = notification.receipt?.action;
  if (action?.type !== "S3" || !action.bucketName || !action.objectKey) {
    return { status: "ignored", reason: "not an S3 receipt action" };
  }

  if (!env.SES_INBOUND_BUCKET || action.bucketName !== env.SES_INBOUND_BUCKET) {
    return { status: "ignored", reason: "unexpected bucket" };
  }

  // Spam or virus verdicts of FAIL are dropped; nothing is stored for them.
  if (
    notification.receipt.spamVerdict?.status === "FAIL" ||
    notification.receipt.virusVerdict?.status === "FAIL"
  ) {
    return { status: "ignored", reason: "failed spam or virus check" };
  }

  const recipientDomains = [
    ...new Set(
      notification.mail.destination
        .map(addressDomain)
        .filter((d): d is string => !!d),
    ),
  ];

  const domains = await db.domain.findMany({
    where: { name: { in: recipientDomains }, status: "SUCCESS" },
    select: { id: true, teamId: true },
  });

  if (domains.length === 0) {
    return { status: "ignored", reason: "no verified domain for recipients" };
  }

  const raw = await getS3Client().send(
    new GetObjectCommand({ Bucket: action.bucketName, Key: action.objectKey }),
  );
  if (!raw.Body) {
    throw new Error(`Empty S3 object ${action.objectKey}`);
  }
  const bytes = await raw.Body.transformToByteArray();
  const parsed = await simpleParser(Buffer.from(bytes));

  const toAddresses = notification.mail.destination;
  const fromAddress =
    parsed.from?.value[0]?.address ?? notification.mail.source ?? "";
  const receivedAt = parsed.date ?? new Date();
  const rsvp = findCalendarRsvp(parsed);

  let count = 0;
  for (const domain of domains) {
    try {
      const row = await db.inboundEmail.create({
        data: {
          teamId: domain.teamId,
          domainId: domain.id,
          sesMessageId: notification.mail.messageId,
          fromAddress,
          toAddresses,
          subject: parsed.subject ?? null,
          text: parsed.text ?? null,
          html: typeof parsed.html === "string" ? parsed.html : null,
          calendarMethod: rsvp?.method ?? null,
          rsvpStatus: rsvp?.status ?? null,
          rsvpAttendee: rsvp?.attendee ?? null,
          eventUid: rsvp?.eventUid ?? null,
          s3Bucket: action.bucketName,
          s3Key: action.objectKey,
          receivedAt,
        },
      });
      count++;

      await emitReceived({
        teamId: domain.teamId,
        domainId: domain.id,
        emailId: row.id,
        from: fromAddress,
        to: toAddresses,
        subject: parsed.subject ?? null,
        receivedAt,
        rsvp,
      });
    } catch (e) {
      // Same message delivered twice (SNS retries): the unique key rejects it.
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002"
      ) {
        continue;
      }
      throw e;
    }
  }

  logger.info(
    { messageId: notification.mail.messageId, stored: count },
    "Stored inbound email",
  );

  return { status: "stored", count };
}

/** Finds an invitation reply in the message's calendar part, if there is one. */
function findCalendarRsvp(parsed: ParsedMail): CalendarRsvp | null {
  for (const attachment of parsed.attachments ?? []) {
    if (
      attachment.contentType === "text/calendar" ||
      attachment.contentType === "application/ics"
    ) {
      const rsvp = parseCalendarRsvp(attachment.content.toString("utf8"));
      if (rsvp) return rsvp;
    }
  }
  return null;
}

/**
 * Emits email.received to the team's webhooks. A failed emit is logged and
 * does not fail the request, because the message is already stored.
 */
async function emitReceived(input: {
  teamId: number;
  domainId: number;
  emailId: number;
  from: string;
  to: string[];
  subject: string | null;
  receivedAt: Date;
  rsvp: CalendarRsvp | null;
}) {
  const payload = {
    id: input.emailId,
    domainId: input.domainId,
    from: input.from,
    to: input.to,
    subject: input.subject,
    receivedAt: input.receivedAt.toISOString(),
    rsvp: input.rsvp,
  };
  const options = { domainId: input.domainId };

  try {
    await WebhookService.emit(input.teamId, "email.received", payload, options);
  } catch (e) {
    logger.error(
      { err: e, emailId: input.emailId },
      "Failed to emit email.received webhook",
    );
  }

  if (!input.rsvp) return;

  try {
    await WebhookService.emit(
      input.teamId,
      "email.rsvp",
      { ...payload, rsvp: input.rsvp },
      options,
    );
  } catch (e) {
    logger.error(
      { err: e, emailId: input.emailId },
      "Failed to emit email.rsvp webhook",
    );
  }
}
