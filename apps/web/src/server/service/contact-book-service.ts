import { CampaignStatus } from "@prisma/client";
import {
  DEFAULT_DOUBLE_OPT_IN_CONTENT,
  DEFAULT_DOUBLE_OPT_IN_SUBJECT,
  hasDoubleOptInUrlPlaceholder,
  NEW_CONTACT_BOOK_DOUBLE_OPT_IN_DEFAULTS,
} from "~/lib/constants/double-opt-in";
import { db } from "../db";
import { UnsendApiError } from "../public-api/api-error";
import {
  type DomainDbClient,
  validateDomainFromEmail,
} from "~/server/service/domain-service";
import { LimitService } from "./limit-service";
import { withPlanLimitLock } from "./plan-limit-lock";
import {
  normalizeContactBookVariables,
  validateContactBookVariables,
} from "./contact-variable-service";

type ContactBookDbClient = Pick<typeof db, "contactBook">;

export async function getContactBooks(teamId: number, search?: string) {
  return db.contactBook.findMany({
    where: {
      teamId,
      ...(search ? { name: { contains: search, mode: "insensitive" } } : {}),
    },
    select: {
      id: true,
      name: true,
      teamId: true,
      properties: true,
      variables: true,
      emoji: true,
      createdAt: true,
      updatedAt: true,
      doubleOptInEnabled: true,
      doubleOptInFrom: true,
      doubleOptInSubject: true,
      doubleOptInContent: true,
      _count: {
        select: { contacts: true },
      },
    },
  });
}

export async function createContactBook(
  teamId: number,
  name: string,
  variables?: string[],
) {
  // Always the global client: the lock must cover the commit, which a
  // caller-supplied transaction would outlive.
  return withPlanLimitLock(teamId, "contactBook", () =>
    createContactBookUnlocked(teamId, name, variables, db),
  );
}

/**
 * Creates a contact book without taking the plan-limit lock. Only for callers
 * that create it inside their own transaction: they must hold
 * `withPlanLimitLock(teamId, "contactBook", ...)` around the whole transaction,
 * so the lock lasts until the insert is committed.
 */
export async function createContactBookUnlocked(
  teamId: number,
  name: string,
  variables?: string[],
  client: ContactBookDbClient = db,
) {
  const { isLimitReached, reason } =
    await LimitService.checkContactBookLimit(teamId);

  if (isLimitReached) {
    throw new UnsendApiError({
      code: "FORBIDDEN",
      message: reason ?? "Contact book limit reached",
    });
  }

  const normalizedVariables = normalizeContactBookVariables(variables);

  try {
    validateContactBookVariables(normalizedVariables);
  } catch (error) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid variables",
    });
  }

  const created = await client.contactBook.create({
    data: {
      name,
      teamId,
      properties: {},
      variables: normalizedVariables,
      ...NEW_CONTACT_BOOK_DOUBLE_OPT_IN_DEFAULTS,
    },
  });

  return created;
}

export async function getContactBookDetails(contactBookId: string) {
  const [totalContacts, unsubscribedContacts, campaigns] = await Promise.all([
    db.contact.count({
      where: { contactBookId },
    }),
    db.contact.count({
      where: { contactBookId, subscribed: false },
    }),
    db.campaign.findMany({
      where: {
        OR: [{ contactBookId }, { segmentBookId: contactBookId }],
        status: CampaignStatus.SENT,
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 2,
    }),
  ]);

  return {
    totalContacts,
    unsubscribedContacts,
    campaigns,
  };
}

export async function updateContactBook(
  contactBookId: string,
  data: {
    name?: string;
    properties?: Record<string, string>;
    emoji?: string;
    variables?: string[];
    doubleOptInEnabled?: boolean;
    doubleOptInFrom?: string | null;
    doubleOptInSubject?: string;
    doubleOptInContent?: string;
  },
  client: ContactBookDbClient & DomainDbClient = db,
) {
  const restData = { ...data };
  delete restData.variables;

  const normalizedVariables =
    data.variables === undefined
      ? undefined
      : normalizeContactBookVariables(data.variables);

  if (normalizedVariables !== undefined) {
    try {
      validateContactBookVariables(normalizedVariables);
    } catch (error) {
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: error instanceof Error ? error.message : "Invalid variables",
      });
    }
  }

  const updateData: {
    name?: string;
    properties?: Record<string, string>;
    emoji?: string;
    variables?: string[];
    doubleOptInEnabled?: boolean;
    doubleOptInFrom?: string | null;
    doubleOptInSubject?: string;
    doubleOptInContent?: string;
  } = {
    ...restData,
    ...(normalizedVariables !== undefined
      ? { variables: normalizedVariables }
      : {}),
  };

  if (data.doubleOptInFrom !== undefined) {
    const normalizedFrom = data.doubleOptInFrom?.trim() ?? "";

    if (!normalizedFrom) {
      updateData.doubleOptInFrom = null;
    } else {
      const contactBook = await client.contactBook.findUnique({
        where: { id: contactBookId },
        select: { teamId: true },
      });

      if (!contactBook) {
        throw new UnsendApiError({
          code: "BAD_REQUEST",
          message: "Contact book not found",
        });
      }

      await validateDomainFromEmail(normalizedFrom, contactBook.teamId, client);
      updateData.doubleOptInFrom = normalizedFrom;
    }
  }

  if (
    data.doubleOptInContent !== undefined &&
    !data.doubleOptInContent.trim()
  ) {
    updateData.doubleOptInContent = DEFAULT_DOUBLE_OPT_IN_CONTENT;
  } else if (
    data.doubleOptInContent !== undefined &&
    !hasDoubleOptInUrlPlaceholder(data.doubleOptInContent)
  ) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message:
        "Double opt-in email content must include the {{doubleOptInUrl}} placeholder",
    });
  }

  if (
    data.doubleOptInSubject !== undefined &&
    !data.doubleOptInSubject.trim()
  ) {
    updateData.doubleOptInSubject = DEFAULT_DOUBLE_OPT_IN_SUBJECT;
  }

  if (data.doubleOptInEnabled === true) {
    const contactBook = await client.contactBook.findUnique({
      where: { id: contactBookId },
      select: {
        doubleOptInSubject: true,
        doubleOptInContent: true,
      },
    });

    if (!updateData.doubleOptInSubject && !contactBook?.doubleOptInSubject) {
      updateData.doubleOptInSubject = DEFAULT_DOUBLE_OPT_IN_SUBJECT;
    }

    if (!updateData.doubleOptInContent && !contactBook?.doubleOptInContent) {
      updateData.doubleOptInContent = DEFAULT_DOUBLE_OPT_IN_CONTENT;
    }
  }

  return client.contactBook.update({
    where: { id: contactBookId },
    data: updateData,
  });
}

export async function deleteContactBook(contactBookId: string) {
  const deleted = await db.contactBook.delete({ where: { id: contactBookId } });

  return deleted;
}
