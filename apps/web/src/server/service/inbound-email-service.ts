import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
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

/** Attachments beyond these limits are not stored; the message itself still is. */
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface StoredAttachment {
  filename: string;
  contentType: string;
  size: number;
  s3Key: string;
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
  const attachments = await storeAttachments(
    parsed,
    notification.mail.messageId,
    action.bucketName,
  );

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
          attachments: { create: attachments },
        },
        include: { attachments: { select: attachmentSelect, orderBy: { id: "asc" } } },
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
        attachments: row.attachments ?? [],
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

const attachmentSelect = {
  id: true,
  filename: true,
  contentType: true,
  size: true,
} as const;

/**
 * Uploads the message's file attachments to S3 and returns their metadata.
 * Inline parts (images referenced from the HTML body) are skipped.
 */
async function storeAttachments(
  parsed: ParsedMail,
  sesMessageId: string,
  bucket: string,
): Promise<StoredAttachment[]> {
  const candidates = (parsed.attachments ?? []).filter((a) => !a.related);
  const messageKey = sesMessageId.replace(/[^A-Za-z0-9._-]/g, "_");
  const stored: StoredAttachment[] = [];

  for (const [index, attachment] of candidates.entries()) {
    if (stored.length >= MAX_ATTACHMENTS) {
      logger.warn({ sesMessageId }, "Too many attachments; skipping the rest");
      break;
    }
    if (attachment.size > MAX_ATTACHMENT_BYTES) {
      logger.warn(
        { sesMessageId, filename: attachment.filename, size: attachment.size },
        "Attachment too large; not stored",
      );
      continue;
    }

    const filename = attachment.filename?.trim() || `attachment-${index + 1}`;
    const contentType = attachment.contentType || "application/octet-stream";
    const s3Key = `inbound-attachments/${messageKey}/${index}-${safeFileName(filename)}`;

    await getS3Client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: s3Key,
        Body: attachment.content,
        ContentType: contentType,
      }),
    );

    stored.push({ filename, contentType, size: attachment.size, s3Key });
  }

  return stored;
}

function safeFileName(filename: string): string {
  return filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "file";
}

/** Reads the stored bytes of an inbound attachment from S3. */
export async function readInboundAttachment(
  s3Key: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!env.SES_INBOUND_BUCKET) {
    throw new Error("SES_INBOUND_BUCKET is not set");
  }
  const object = await getS3Client().send(
    new GetObjectCommand({ Bucket: env.SES_INBOUND_BUCKET, Key: s3Key }),
  );
  if (!object.Body) {
    throw new Error(`Empty S3 object ${s3Key}`);
  }
  return new Uint8Array(await object.Body.transformToByteArray());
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
  attachments: { id: number; filename: string; contentType: string; size: number }[];
}) {
  const payload = {
    id: input.emailId,
    domainId: input.domainId,
    from: input.from,
    to: input.to,
    subject: input.subject,
    receivedAt: input.receivedAt.toISOString(),
    rsvp: input.rsvp,
    attachments: input.attachments,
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
