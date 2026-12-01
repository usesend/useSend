import { z } from "zod";

export const TemplateSchema = z.object({
  id: z.string().openapi({
    description: "The ID of the template",
    example: "clx1234567890",
  }),
  name: z.string().openapi({
    description: "Template name",
    example: "Welcome email",
  }),
  subject: z.string().openapi({
    description: "Default subject line",
    example: "Welcome to useSend",
  }),
  html: z.string().nullable().openapi({
    description: "Rendered HTML of the template",
  }),
  createdAt: z.string().openapi({ description: "When the template was created" }),
  updatedAt: z.string().openapi({ description: "When the template was last updated" }),
});

export const TemplateInputSchema = z.object({
  name: z.string().min(1).optional(),
  subject: z.string().min(1).optional(),
  html: z.string().optional().openapi({
    description: "Raw HTML. Used when no editor content is given.",
  }),
  content: z.string().optional().openapi({
    description:
      "Editor JSON as a string. When given, the HTML is rendered from it.",
  }),
});
