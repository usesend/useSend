import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { db } from "~/server/db";
import { UnsendApiError } from "~/server/public-api/api-error";

export const TEMPLATE_PAGE_SIZE = 30;

export type TemplateInput = {
  name?: string;
  subject?: string;
  /** Editor JSON. When given, the HTML is rendered from it. */
  content?: string;
  /** Raw HTML, stored as-is when no editor content is given. */
  html?: string;
};

const templateSelect = {
  id: true,
  name: true,
  subject: true,
  html: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Render HTML from editor JSON, or fall back to the raw HTML given. */
/**
 * Works out the `html` an update should write. Returns undefined when the
 * caller passed neither content nor html, so the stored body is left alone.
 */
export async function resolveTemplateHtml(
  input: Pick<TemplateInput, "content" | "html">,
): Promise<string | undefined> {
  if (input.content) {
    let json: unknown;
    try {
      json = JSON.parse(input.content);
    } catch {
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: "content must be valid JSON",
      });
    }
    const renderer = new EmailRenderer(json as never);
    return renderer.render();
  }
  return input.html;
}

export async function listTemplates(teamId: number, page: number) {
  const where = { teamId };
  const [templates, total] = await Promise.all([
    db.template.findMany({
      where,
      select: templateSelect,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * TEMPLATE_PAGE_SIZE,
      take: TEMPLATE_PAGE_SIZE,
    }),
    db.template.count({ where }),
  ]);

  return {
    templates,
    pagination: {
      page,
      limit: TEMPLATE_PAGE_SIZE,
      totalCount: total,
      totalPages: Math.ceil(total / TEMPLATE_PAGE_SIZE),
      hasNext: page * TEMPLATE_PAGE_SIZE < total,
      hasPrev: page > 1,
    },
  };
}

export async function getTemplate(teamId: number, id: string) {
  const template = await db.template.findFirst({
    where: { id, teamId },
    select: templateSelect,
  });
  if (!template) {
    throw new UnsendApiError({ code: "NOT_FOUND", message: "Template not found" });
  }
  return template;
}

export async function createTemplate(teamId: number, input: TemplateInput) {
  if (!input.name || !input.subject) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "name and subject are required",
    });
  }
  const html = await resolveTemplateHtml(input);
  return db.template.create({
    data: {
      teamId,
      name: input.name,
      subject: input.subject,
      content: input.content ?? null,
      html: html ?? null,
    },
    select: templateSelect,
  });
}

export async function updateTemplate(
  teamId: number,
  id: string,
  input: TemplateInput,
) {
  await getTemplate(teamId, id);

  const html = await resolveTemplateHtml(input);
  return db.template.update({
    where: { id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.subject !== undefined && { subject: input.subject }),
      ...(input.content !== undefined && { content: input.content }),
      ...(html !== undefined && { html }),
    },
    select: templateSelect,
  });
}

export async function deleteTemplate(teamId: number, id: string) {
  await getTemplate(teamId, id);
  await db.template.delete({ where: { id } });
}
