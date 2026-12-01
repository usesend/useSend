import { db } from "~/server/db";
import { UnsendApiError } from "~/server/public-api/api-error";
import { readInboundAttachment } from "~/server/service/inbound-email-service";

export const INBOUND_PAGE_SIZE_MAX = 100;

const listSelect = {
  id: true,
  fromAddress: true,
  toAddresses: true,
  subject: true,
  receivedAt: true,
  calendarMethod: true,
  rsvpStatus: true,
  rsvpAttendee: true,
  domain: { select: { id: true, name: true } },
} as const;

const attachmentSelect = {
  id: true,
  filename: true,
  contentType: true,
  size: true,
} as const;

const detailSelect = {
  ...listSelect,
  text: true,
  html: true,
  eventUid: true,
  attachments: { select: attachmentSelect, orderBy: { id: "asc" } },
} as const;

type InboundRow = {
  id: number;
  fromAddress: string;
  toAddresses: string[];
  subject: string | null;
  receivedAt: Date;
  calendarMethod: string | null;
  rsvpStatus: string | null;
  rsvpAttendee: string | null;
  domain: { id: number; name: string };
  text?: string | null;
  html?: string | null;
  eventUid?: string | null;
  attachments?: { id: number; filename: string; contentType: string; size: number }[];
};

function toApi(row: InboundRow) {
  return {
    id: row.id,
    from: row.fromAddress,
    to: row.toAddresses,
    subject: row.subject,
    receivedAt: row.receivedAt,
    domain: row.domain,
    calendarMethod: row.calendarMethod,
    rsvpStatus: row.rsvpStatus,
    rsvpAttendee: row.rsvpAttendee,
  };
}

/**
 * Received mail for the team, newest first. `restrictedDomainId` comes from a
 * domain-restricted API key: such a key only sees mail for its own domain.
 */
export async function listInboundEmails(
  teamId: number,
  options: {
    page: number;
    limit: number;
    domainId?: number;
    restrictedDomainId?: number | null;
  },
) {
  const { page, limit, domainId, restrictedDomainId } = options;

  // A restricted key asking for another domain gets an empty page, not an error.
  if (restrictedDomainId && domainId && domainId !== restrictedDomainId) {
    return {
      emails: [],
      pagination: {
        page,
        limit,
        totalCount: 0,
        totalPages: 0,
        hasNext: false,
        hasPrev: page > 1,
      },
    };
  }

  const effectiveDomainId = restrictedDomainId ?? domainId;
  const where = {
    teamId,
    ...(effectiveDomainId ? { domainId: effectiveDomainId } : {}),
  };

  const [rows, total] = await Promise.all([
    db.inboundEmail.findMany({
      where,
      select: listSelect,
      orderBy: { receivedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    db.inboundEmail.count({ where }),
  ]);

  return {
    emails: rows.map(toApi),
    pagination: {
      page,
      limit,
      totalCount: total,
      totalPages: Math.ceil(total / limit),
      hasNext: page * limit < total,
      hasPrev: page > 1,
    },
  };
}

/** One received message with its text and HTML bodies. */
export async function getInboundEmail(
  teamId: number,
  id: number,
  restrictedDomainId?: number | null,
) {
  const row = await db.inboundEmail.findFirst({
    where: {
      id,
      teamId,
      ...(restrictedDomainId ? { domainId: restrictedDomainId } : {}),
    },
    select: detailSelect,
  });

  if (!row) {
    throw new UnsendApiError({
      code: "NOT_FOUND",
      message: "Inbound email not found",
    });
  }

  return {
    ...toApi(row),
    text: row.text ?? null,
    html: row.html ?? null,
    eventUid: row.eventUid ?? null,
    attachments: row.attachments ?? [],
  };
}

/**
 * The bytes of one attachment of a received message. Scoped the same way as
 * getInboundEmail, so a domain-restricted key cannot read other domains' files.
 */
export async function getInboundAttachment(
  teamId: number,
  emailId: number,
  attachmentId: number,
  restrictedDomainId?: number | null,
) {
  const row = await db.inboundAttachment.findFirst({
    where: {
      id: attachmentId,
      inboundEmailId: emailId,
      inboundEmail: {
        teamId,
        ...(restrictedDomainId ? { domainId: restrictedDomainId } : {}),
      },
    },
    select: { filename: true, contentType: true, s3Key: true },
  });

  if (!row) {
    throw new UnsendApiError({
      code: "NOT_FOUND",
      message: "Inbound attachment not found",
    });
  }

  return {
    filename: row.filename,
    contentType: row.contentType,
    body: await readInboundAttachment(row.s3Key),
  };
}
