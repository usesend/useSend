import { EmailContent } from "~/types";
import { db } from "../db";
import { UnsendApiError } from "~/server/public-api/api-error";
import { EmailQueueService } from "./email-queue-service";
import {
  validateDomainFromEmail,
  validateApiKeyDomainAccess,
} from "./domain-service";
import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { logger } from "../logger/log";
import { SuppressionService } from "./suppression-service";
import { sanitizeCustomHeaders } from "~/server/utils/email-headers";
import { Prisma } from "@prisma/client";

async function checkIfValidEmail(emailId: string) {
  const email = await db.email.findUnique({
    where: { id: emailId },
  });

  if (!email || !email.domainId) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Email not found",
    });
  }

  const domain = await db.domain.findUnique({
    where: { id: email.domainId },
  });

  if (!domain) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Email not found",
    });
  }

  return { email, domain };
}

export const replaceVariables = (
  text: string,
  variables: Record<string, string>
) => {
  return Object.keys(variables).reduce((accum, key) => {
    // Plain string split/join so keys and values are always treated literally
    return accum.split(`{{${key}}}`).join(variables[key] ?? "");
  }, text);
};

type LoadedTemplate = { subject: string; renderer: EmailRenderer | null };

const RENDERABLE_LEAF_NODE_TYPES = new Set([
  "variable",
  "button",
  "image",
  "logo",
  "horizontalRule",
]);

function hasRenderableNode(node: unknown): boolean {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return false;
  }
  const record = node as Record<string, unknown>;
  if (record.type === "text") {
    return typeof record.text === "string" && record.text.trim().length > 0;
  }
  if (
    typeof record.type === "string" &&
    RENDERABLE_LEAF_NODE_TYPES.has(record.type)
  ) {
    return true;
  }
  return Array.isArray(record.content) && record.content.some(hasRenderableNode);
}

function hasRenderableTemplateContent(content: unknown): boolean {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return false;
  }
  const nodes = (content as Record<string, unknown>).content;
  return Array.isArray(nodes) && nodes.some(hasRenderableNode);
}

async function loadTeamTemplate(
  templateId: string,
  teamId: number
): Promise<LoadedTemplate> {
  const template = await db.template.findUnique({
    where: { id: templateId, teamId },
  });

  if (!template) {
    throw new UnsendApiError({
      code: "NOT_FOUND",
      message: "Template not found",
    });
  }

  const rawContent = template.content?.trim();
  if (!rawContent) {
    return {
      subject: template.subject || "",
      renderer: null,
    };
  }

  let content;
  try {
    content = JSON.parse(rawContent);
  } catch {
    // The API logs unhandled errors, and JSON.parse can quote template content.
    throw new SyntaxError("Invalid template content JSON");
  }

  return {
    subject: template.subject || "",
    renderer: hasRenderableTemplateContent(content)
      ? new EmailRenderer(content)
      : null,
  };
}

async function renderTemplate(
  template: LoadedTemplate,
  variables: Record<string, string> = {}
) {
  // {{}} for link replacements
  const modifiedVariables = {
    ...variables,
    ...Object.keys(variables).reduce(
      (acc, key) => {
        acc[`{{${key}}}`] = variables[key] || "";
        return acc;
      },
      {} as Record<string, string>
    ),
  };

  return {
    subject: replaceVariables(template.subject, variables),
    html: template.renderer
      ? await template.renderer.render({
          shouldReplaceVariableValues: true,
          variableValues: modifiedVariables,
        })
      : undefined,
  };
}

/**
 Send transactional email
 */
export async function sendEmail(
  emailContent: EmailContent & {
    teamId: number;
    apiKeyId?: number;
    /**
     * false keeps the html and text out of the stored email: they go to the
     * send queue only. For system emails (sign-in codes, invites) that
     * self-hosted sends under a team, so the team can't read them back.
     */
    storeBody?: boolean;
  }
) {
  const {
    to,
    from,
    subject: subjectFromApiCall,
    templateId,
    variables,
    text,
    html: htmlFromApiCall,
    teamId,
    attachments,
    replyTo,
    cc,
    bcc,
    scheduledAt,
    apiKeyId,
    inReplyToId,
    headers,
    storeBody = true,
  } = emailContent;
  let subject = subjectFromApiCall;
  let html = htmlFromApiCall;

  let domain: Awaited<ReturnType<typeof validateDomainFromEmail>>;

  // If this is an API call with an API key, validate domain access
  if (apiKeyId) {
    const apiKey = await db.apiKey.findUnique({
      where: { id: apiKeyId },
      include: { domain: true },
    });

    if (!apiKey) {
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: "Invalid API key",
      });
    }

    domain = await validateApiKeyDomainAccess(from, teamId, apiKey);
  } else {
    // For non-API calls (dashboard, etc.), use regular domain validation
    domain = await validateDomainFromEmail(from, teamId);
  }

  const template = templateId
    ? await loadTeamTemplate(templateId, teamId)
    : undefined;

  if (template) {
    const rendered = await renderTemplate(template, variables);
    subject = rendered.subject;
    if (rendered.html !== undefined) {
      html = rendered.html;
    }
  }

  if (!text && !html) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Either text or html is required",
    });
  }

  // Check for suppressed emails before sending
  const toEmails = Array.isArray(to) ? to : [to];
  const ccEmails = cc ? (Array.isArray(cc) ? cc : [cc]) : [];
  const bccEmails = bcc ? (Array.isArray(bcc) ? bcc : [bcc]) : [];

  // Collect all unique emails to check for suppressions
  const allEmailsToCheck = [
    ...new Set([...toEmails, ...ccEmails, ...bccEmails]),
  ];

  const suppressionResults = await SuppressionService.checkMultipleEmails(
    allEmailsToCheck,
    teamId
  );

  // Filter each field separately
  const filteredToEmails = toEmails.filter(
    (email) => !suppressionResults[email]
  );
  const filteredCcEmails = ccEmails.filter(
    (email) => !suppressionResults[email]
  );
  const filteredBccEmails = bccEmails.filter(
    (email) => !suppressionResults[email]
  );

  // Only block the email if all TO recipients are suppressed
  if (filteredToEmails.length === 0) {
    logger.info(
      {
        toCount: toEmails.length,
        teamId,
      },
      "All TO recipients are suppressed. No emails to send."
    );

    const email = await db.email.create({
      data: {
        to: toEmails,
        from,
        subject: subject as string,
        teamId,
        domainId: domain.id,
        latestStatus: "SUPPRESSED",
        apiId: apiKeyId,
        text: storeBody ? text : undefined,
        html: storeBody ? html : undefined,
        cc: ccEmails.length > 0 ? ccEmails : undefined,
        bcc: bccEmails.length > 0 ? bccEmails : undefined,
        inReplyToId,
      },
    });

    await db.emailEvent.create({
      data: {
        emailId: email.id,
        status: "SUPPRESSED",
        data: {
          error: "All TO recipients are suppressed. No emails to send.",
        },
        teamId,
      },
    });

    return email;
  }

  // Log if any CC/BCC emails were filtered out
  if (ccEmails.length > filteredCcEmails.length) {
    logger.info(
      {
        originalCcCount: ccEmails.length,
        suppressedCcCount: ccEmails.length - filteredCcEmails.length,
        teamId,
      },
      "Some CC recipients were suppressed and filtered out."
    );
  }

  if (bccEmails.length > filteredBccEmails.length) {
    logger.info(
      {
        originalBccCount: bccEmails.length,
        suppressedBccCount: bccEmails.length - filteredBccEmails.length,
        teamId,
      },
      "Some BCC recipients were suppressed and filtered out."
    );
  }

  if (inReplyToId) {
    const email = await db.email.findUnique({
      where: {
        id: inReplyToId,
        teamId,
      },
    });

    if (!email) {
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: '"inReplyTo" is invalid',
      });
    }
  }

  const scheduledAtDate = scheduledAt ? new Date(scheduledAt) : undefined;
  const delay = scheduledAtDate
    ? Math.max(0, scheduledAtDate.getTime() - Date.now())
    : undefined;

  const email = await db.email.create({
    data: {
      to: filteredToEmails,
      from,
      subject: subject as string,
      replyTo: replyTo
        ? Array.isArray(replyTo)
          ? replyTo
          : [replyTo]
        : undefined,
      cc: filteredCcEmails.length > 0 ? filteredCcEmails : undefined,
      bcc: filteredBccEmails.length > 0 ? filteredBccEmails : undefined,
      text: storeBody ? text : undefined,
      html: storeBody ? html : undefined,
      teamId,
      domainId: domain.id,
      attachments: attachments ? JSON.stringify(attachments) : undefined,
      scheduledAt: scheduledAtDate,
      latestStatus: scheduledAtDate ? "SCHEDULED" : "QUEUED",
      apiId: apiKeyId,
      inReplyToId,
      headers: headers ? JSON.stringify(headers) : undefined,
    },
  });

  try {
    await EmailQueueService.queueEmail(
      email.id,
      teamId,
      domain.region,
      true,
      undefined,
      delay,
      storeBody ? undefined : { text, html }
    );
  } catch (error: any) {
    await db.emailEvent.create({
      data: {
        emailId: email.id,
        status: "FAILED",
        data: {
          error: error.toString(),
        },
        teamId,
      },
    });
    await db.email.update({
      where: { id: email.id },
      data: { latestStatus: "FAILED" },
    });
    throw error;
  }

  return email;
}

export async function updateEmail(
  emailId: string,
  {
    scheduledAt,
  }: {
    scheduledAt?: string;
  }
) {
  const { email, domain } = await checkIfValidEmail(emailId);

  if (email.latestStatus !== "SCHEDULED") {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Email already processed",
    });
  }

  const scheduledAtDate = scheduledAt ? new Date(scheduledAt) : undefined;
  const delay = scheduledAtDate
    ? Math.max(0, scheduledAtDate.getTime() - Date.now())
    : undefined;

  await db.email.update({
    where: { id: emailId },
    data: {
      scheduledAt: scheduledAtDate,
    },
  });

  await EmailQueueService.changeDelay(emailId, domain.region, true, delay ?? 0);
}

export async function cancelEmail(emailId: string) {
  const { email, domain } = await checkIfValidEmail(emailId);

  if (email.latestStatus !== "SCHEDULED") {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Email already processed",
    });
  }

  await EmailQueueService.chancelEmail(emailId, domain.region, true);

  await db.email.update({
    where: { id: emailId },
    data: {
      latestStatus: "CANCELLED",
    },
  });

  await db.emailEvent.create({
    data: {
      emailId,
      status: "CANCELLED",
      teamId: email.teamId,
    },
  });
}

/**
 * Send multiple emails in bulk (up to 100 at a time)
 * Handles template rendering, variable replacement, and efficient bulk queuing
 */
export async function sendBulkEmails(
  emailContents: Array<
    EmailContent & {
      teamId: number;
      apiKeyId?: number;
    }
  >
) {
  if (emailContents.length === 0) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "No emails provided for bulk send",
    });
  }

  if (emailContents.length > 100) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Cannot send more than 100 emails in a single bulk request",
    });
  }

  // Enforce domain-restricted API keys on every sender before any email
  // records (including suppressed ones) are created
  const apiKeyCache = new Map<
    number,
    Awaited<ReturnType<typeof db.apiKey.findUnique>>
  >();
  for (const { apiKeyId, from, teamId } of emailContents) {
    if (!apiKeyId) {
      continue;
    }

    if (!apiKeyCache.has(apiKeyId)) {
      apiKeyCache.set(
        apiKeyId,
        await db.apiKey.findUnique({
          where: { id: apiKeyId },
          include: { domain: true },
        }),
      );
    }

    const apiKey = apiKeyCache.get(apiKeyId);
    if (!apiKey) {
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: "Invalid API key",
      });
    }

    if (apiKey.domainId) {
      await validateApiKeyDomainAccess(from, teamId, apiKey);
    }
  }

  // Load every referenced template up front so an unknown one or a missing
  // body fails the request before any email records are created
  const templateCache = new Map<string, LoadedTemplate>();
  const templateCacheKey = (teamId: number, templateId: string) =>
    `${teamId}:${templateId}`;
  for (const { teamId, templateId, text, html, to } of emailContents) {
    let template: LoadedTemplate | undefined;
    if (templateId) {
      const key = templateCacheKey(teamId, templateId);
      if (!templateCache.has(key)) {
        templateCache.set(key, await loadTeamTemplate(templateId, teamId));
      }
      template = templateCache.get(key);
    }
    if (!text && !html && !template?.renderer) {
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: `Either text or html is required for email to ${to}`,
      });
    }
  }

  // Filter out suppressed emails
  const emailChecks = await Promise.all(
    emailContents.map(async (content, index) => {
      const toEmails = Array.isArray(content.to) ? content.to : [content.to];
      const ccEmails = content.cc
        ? Array.isArray(content.cc)
          ? content.cc
          : [content.cc]
        : [];
      const bccEmails = content.bcc
        ? Array.isArray(content.bcc)
          ? content.bcc
          : [content.bcc]
        : [];

      // Collect all unique emails to check for suppressions
      const allEmailsToCheck = [
        ...new Set([...toEmails, ...ccEmails, ...bccEmails]),
      ];

      const suppressionResults = await SuppressionService.checkMultipleEmails(
        allEmailsToCheck,
        content.teamId
      );

      // Filter each field separately
      const filteredToEmails = toEmails.filter(
        (email) => !suppressionResults[email]
      );
      const filteredCcEmails = ccEmails.filter(
        (email) => !suppressionResults[email]
      );
      const filteredBccEmails = bccEmails.filter(
        (email) => !suppressionResults[email]
      );

      // Only consider it suppressed if all TO recipients are suppressed
      const hasSuppressedToEmails = filteredToEmails.length === 0;

      return {
        originalIndex: index,
        content: {
          ...content,
          to: filteredToEmails,
          cc: filteredCcEmails.length > 0 ? filteredCcEmails : undefined,
          bcc: filteredBccEmails.length > 0 ? filteredBccEmails : undefined,
        },
        suppressed: hasSuppressedToEmails,
      };
    })
  );

  const validEmails = emailChecks.filter((check) => !check.suppressed);
  const suppressedEmailsInfo = emailChecks.filter((check) => check.suppressed);

  // Log suppressed emails for reporting
  if (suppressedEmailsInfo.length > 0) {
    logger.info(
      {
        suppressedCount: suppressedEmailsInfo.length,
        totalCount: emailContents.length,
      },
      "Filtered suppressed emails from bulk send"
    );
  }

  // Update emailContents to only include valid emails
  const filteredEmailContents = validEmails.map((check) => check.content);

  // Create suppressed email records
  const suppressedEmails = [];
  for (const suppressedInfo of suppressedEmailsInfo) {
    const originalContent = emailContents[suppressedInfo.originalIndex];
    if (!originalContent) continue;

    const {
      to,
      from,
      subject: subjectFromApiCall,
      templateId,
      variables,
      text,
      html: htmlFromApiCall,
      teamId,
      attachments,
      replyTo,
      cc,
      bcc,
      scheduledAt,
      apiKeyId,
      inReplyToId,
    } = originalContent;

    let subject = subjectFromApiCall;
    let html = htmlFromApiCall;

    // Validate domain for suppressed email too
    const domain = await validateDomainFromEmail(from, teamId);

    // Process template if specified
    const template =
      templateId && templateCache.get(templateCacheKey(teamId, templateId));
    if (template) {
      const rendered = await renderTemplate(template, variables);
      subject = rendered.subject;
      if (rendered.html !== undefined) {
        html = rendered.html;
      }
    }

    const originalToEmails = Array.isArray(originalContent.to)
      ? originalContent.to
      : [originalContent.to];
    const originalCcEmails = originalContent.cc
      ? Array.isArray(originalContent.cc)
        ? originalContent.cc
        : [originalContent.cc]
      : [];
    const originalBccEmails = originalContent.bcc
      ? Array.isArray(originalContent.bcc)
        ? originalContent.bcc
        : [originalContent.bcc]
      : [];

    const email = await db.email.create({
      data: {
        to: originalToEmails,
        from,
        subject: subject as string,
        replyTo: replyTo
          ? Array.isArray(replyTo)
            ? replyTo
            : [replyTo]
          : undefined,
        cc: originalCcEmails.length > 0 ? originalCcEmails : undefined,
        bcc: originalBccEmails.length > 0 ? originalBccEmails : undefined,
        text,
        html,
        teamId,
        domainId: domain.id,
        attachments: attachments ? JSON.stringify(attachments) : undefined,
        scheduledAt: scheduledAt ? new Date(scheduledAt) : undefined,
        latestStatus: "SUPPRESSED",
        apiId: apiKeyId,
        inReplyToId,
        headers: originalContent.headers
          ? JSON.stringify(originalContent.headers)
          : undefined,
      },
    });

    await db.emailEvent.create({
      data: {
        emailId: email.id,
        status: "SUPPRESSED",
        data: {
          error: "All TO recipients are suppressed. No emails to send.",
        },
        teamId,
      },
    });

    suppressedEmails.push({
      email,
      originalIndex: suppressedInfo.originalIndex,
    });
  }

  if (filteredEmailContents.length === 0) {
    // Return only suppressed emails if no valid emails to send
    return suppressedEmails.map((item) => item.email);
  }

  // Group emails by domain to minimize domain validations
  const emailsByDomain = new Map<
    string,
    {
      domain: Awaited<ReturnType<typeof validateDomainFromEmail>>;
      emails: typeof filteredEmailContents;
    }
  >();

  // First pass: validate domains and group emails
  for (const content of filteredEmailContents) {
    const { from } = content;
    if (!emailsByDomain.has(from)) {
      const domain = await validateDomainFromEmail(from, content.teamId);
      emailsByDomain.set(from, { domain, emails: [] });
    }
    emailsByDomain.get(from)?.emails.push(content);
  }

  const createdEmails = [];
  const queueJobs = [];

  // Process each domain group
  for (const { domain, emails } of emailsByDomain.values()) {
    // Process emails in each domain group
    for (const content of emails) {
      const {
        to,
        from,
        subject: subjectFromApiCall,
        templateId,
        variables,
        text,
        html: htmlFromApiCall,
        teamId,
        attachments,
        replyTo,
        cc,
        bcc,
        scheduledAt,
        apiKeyId,
        headers,
      } = content;

      // Find the original index for this email
      const originalIndex =
        validEmails.find((check) => check.content === content)?.originalIndex ??
        -1;

      let subject = subjectFromApiCall;
      let html = htmlFromApiCall;

      // Process template if specified
      const template =
        templateId && templateCache.get(templateCacheKey(teamId, templateId));
      if (template) {
        const rendered = await renderTemplate(template, variables);
        subject = rendered.subject;
        if (rendered.html !== undefined) {
          html = rendered.html;
        }
      }

      if (!text && !html) {
        throw new UnsendApiError({
          code: "BAD_REQUEST",
          message: `Either text or html is required for email to ${to}`,
        });
      }

      const scheduledAtDate = scheduledAt ? new Date(scheduledAt) : undefined;
      const delay = scheduledAtDate
        ? Math.max(0, scheduledAtDate.getTime() - Date.now())
        : undefined;

      try {
        const email = await db.email.create({
          data: {
            to: Array.isArray(to) ? to : [to],
            from,
            subject: subject as string,
            replyTo: replyTo
              ? Array.isArray(replyTo)
                ? replyTo
                : [replyTo]
              : undefined,
            cc: cc && cc.length > 0 ? cc : undefined,
            bcc: bcc && bcc.length > 0 ? bcc : undefined,
            text,
            html,
            teamId,
            domainId: domain.id,
            attachments: attachments ? JSON.stringify(attachments) : undefined,
            scheduledAt: scheduledAtDate,
            latestStatus: scheduledAtDate ? "SCHEDULED" : "QUEUED",
            apiId: apiKeyId,
            headers: headers ? JSON.stringify(headers) : undefined,
          },
        });

        createdEmails.push({ email, originalIndex });

        // Prepare queue job
        queueJobs.push({
          emailId: email.id,
          teamId,
          region: domain.region,
          transactional: true, // Bulk emails are still transactional
          delay,
          timestamp: Date.now(),
        });
      } catch (error) {
        logger.error(
          {
            teamId,
            originalIndex,
            errorName: error instanceof Error ? error.name : "UnknownError",
          },
          `Failed to create email record for recipient`
        );
        // Continue processing other emails
      }
    }
  }

  if (queueJobs.length === 0) {
    throw new UnsendApiError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Failed to create any email records",
    });
  }

  // Bulk queue all jobs
  try {
    await EmailQueueService.queueBulk(queueJobs);
  } catch (error: any) {
    // Mark all created emails as failed
    await Promise.all(
      createdEmails.map(async (email) => {
        await db.emailEvent.create({
          data: {
            emailId: email.email.id,
            status: "FAILED",
            data: {
              error: error.toString(),
            },
            teamId: email.email.teamId,
          },
        });
        await db.email.update({
          where: { id: email.email.id },
          data: { latestStatus: "FAILED" },
        });
      })
    );
    throw error;
  }

  // Combine and sort all emails by original index to preserve order
  const allEmails = [...suppressedEmails, ...createdEmails];
  allEmails.sort((a, b) => a.originalIndex - b.originalIndex);

  // Return just the email objects in the correct order
  return allEmails.map((item) => item.email);
}
