import { extname } from "node:path";
import { z } from "@hono/zod-openapi";
import { lookup } from "mime-types";

const inlineImageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const mimeTypePattern =
  /^[A-Za-z0-9!#$%&'*+.^_`|~-]+\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

export const attachmentSchema = z
  .object({
    filename: z
      .string()
      .min(1)
      .refine(
        (filename) => !/\p{Cc}/u.test(filename),
        "Filename must not contain control characters",
      ),
    content: z.string().min(1).openapi({
      description: "Base64-encoded attachment content",
    }),
    contentId: z
      .string()
      .regex(
        /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)?$/,
        "Invalid attachment content ID",
      )
      .optional()
      .openapi({
        description:
          'Bare ID for an inline image. Use the same ID in the HTML, for example <img src="cid:banner">. IDs must be unique within an email.',
        example: "banner",
      }),
    contentType: z
      .string()
      .regex(mimeTypePattern, "Invalid attachment content type")
      .optional()
      .openapi({
        description:
          "Inline image media type. Supports PNG, JPEG, GIF and WebP. If omitted, the filename extension must identify the type. Regular attachments use their filename for type inference.",
        example: "image/png",
      }),
    contentDisposition: z.enum(["inline", "attachment"]).optional().openapi({
      description:
        "Inline images require a content ID. The disposition defaults to inline when a content ID is supplied.",
      example: "inline",
    }),
  })
  .transform((attachment, ctx) => {
    const { contentId, contentDisposition, filename } = attachment;
    if (
      (contentDisposition === "inline" && !contentId) ||
      (contentDisposition === "attachment" && contentId)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentDisposition"],
        message: "Only inline attachments can have a content ID",
      });
      return z.NEVER;
    }

    if (!contentId) return attachment;

    const filenameType = lookup(extname(filename));
    const contentType = attachment.contentType?.toLowerCase() ?? filenameType;
    if (
      !contentType ||
      !inlineImageTypes.has(contentType) ||
      (filenameType && filenameType !== contentType)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentType"],
        message:
          "Inline attachments require a PNG, JPEG, GIF or WebP type that matches the filename when recognized",
      });
      return z.NEVER;
    }

    return { ...attachment, contentType };
  });

const attachmentsSchema = z
  .array(attachmentSchema)
  .max(10)
  .superRefine((attachments, ctx) => {
    const seen = new Set<string>();
    for (const [index, { contentId }] of attachments.entries()) {
      if (!contentId) continue;
      if (seen.has(contentId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "contentId"],
          message: "Duplicate attachment content ID",
        });
      }
      seen.add(contentId);
    }
  });

/**
 * Reusable Zod schema for a single email payload used in public API requests.
 */
export const emailSchema = z
  .object({
    to: z.string().or(z.array(z.string())),
    from: z.string(),
    subject: z.string().min(1).optional().openapi({
      description: "Optional when templateId is provided",
    }),
    templateId: z.string().optional().openapi({
      description: "ID of a template from the dashboard",
    }),
    variables: z.record(z.string()).optional(),
    replyTo: z.string().or(z.array(z.string())).optional(),
    cc: z.string().or(z.array(z.string())).optional(),
    bcc: z.string().or(z.array(z.string())).optional(),
    text: z.string().min(1).optional().nullable(),
    html: z.coerce.string().min(1).optional().nullable(),
    headers: z.record(z.string().min(1)).optional().openapi({
      description: "Custom headers. Reserved names and unsafe values are filtered.",
    }),
    attachments: attachmentsSchema.optional(),
    scheduledAt: z.string().datetime({ offset: true }).optional(), // Ensure ISO 8601 format with offset
    inReplyToId: z.string().optional().nullable(),
  })
  .refine(
    (data) => !!data.subject || !!data.templateId,
    "Either subject or templateId must be provided.",
  )
  .refine(
    (data) => !!data.text || !!data.html || !!data.templateId,
    "Either text or html content must be provided when no templateId is supplied.",
  );
