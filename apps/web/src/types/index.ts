import type { z } from "@hono/zod-openapi";
import type { attachmentSchema } from "~/server/public-api/schemas/email-schema";

export type EmailContent = {
  to: string | string[];
  from: string;
  subject?: string;
  templateId?: string;
  variables?: Record<string, string>;
  text?: string;
  html?: string;
  replyTo?: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  attachments?: Array<EmailAttachment>;
  headers?: Record<string, string>;
  unsubUrl?: string;
  scheduledAt?: string;
  inReplyToId?: string | null;
  sesTenantId?: string | null;
};

export type EmailAttachment = z.infer<typeof attachmentSchema>;
