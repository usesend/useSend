import { TRPCError } from "@trpc/server";
import { db } from "~/server/db";
import {
  duplicateEmailContent,
  renderEmailContent,
} from "~/server/service/email-render-service";
import { isStorageConfigured } from "~/server/service/storage-service";

export async function getTemplates(teamId: number, page = 1) {
  const limit = 30;
  const where = { teamId };
  const [count, templates] = await Promise.all([
    db.template.count({ where }),
    db.template.findMany({
      where,
      select: {
        id: true,
        name: true,
        subject: true,
        createdAt: true,
        updatedAt: true,
        html: true,
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return { templates, totalPage: Math.ceil(count / limit) };
}

async function requireTemplate(teamId: number, templateId: string) {
  const template = await db.template.findUnique({
    where: { id: templateId, teamId },
  });
  if (!template) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Template not found" });
  }
  return template;
}

export async function getTemplate(teamId: number, templateId: string) {
  const template = await requireTemplate(teamId, templateId);
  return { ...template, imageUploadSupported: isStorageConfigured() };
}

export function createTemplate(
  teamId: number,
  { name, subject }: { name: string; subject: string },
) {
  return db.template.create({ data: { name, subject, teamId } });
}

type TemplateChanges = {
  name?: string;
  subject?: string;
  content?: string;
};

// tRPC checks ownership before parsing changes. Bind the write to that same ID.
export async function prepareTemplateUpdate(
  teamId: number,
  templateId: string,
) {
  await requireTemplate(teamId, templateId);
  return async ({ name, subject, content }: TemplateChanges) => {
    const body =
      content === undefined
        ? {}
        : { content, html: content ? await renderEmailContent(content) : null };
    return db.template.update({
      where: { id: templateId, teamId },
      data: { name, subject, ...body },
    });
  };
}

export async function updateTemplate(
  teamId: number,
  input: TemplateChanges & { templateId: string },
) {
  const update = await prepareTemplateUpdate(teamId, input.templateId);
  return update(input);
}

export async function deleteTemplate(teamId: number, templateId: string) {
  await requireTemplate(teamId, templateId);
  return db.template.delete({ where: { id: templateId, teamId } });
}

export async function duplicateTemplate(teamId: number, templateId: string) {
  const template = await requireTemplate(teamId, templateId);
  return db.template.create({
    data: {
      name: `${template.name} (Copy)`,
      subject: template.subject,
      content: duplicateEmailContent(template.content),
      html: template.html,
      teamId,
    },
  });
}
