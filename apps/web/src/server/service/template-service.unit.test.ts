import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultTheme } from "@usesend/email-editor/src/theme/tokens";
import { newBlockId } from "@usesend/email-editor/src/document/ids";
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  getTemplate,
  getTemplates,
  updateTemplate,
} from "~/server/service/template-service";

const template = vi.hoisted(() => ({
  count: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("~/server/db", () => ({ db: { template } }));
vi.mock("~/server/service/storage-service", () => ({
  isStorageConfigured: () => false,
}));

const source = {
  id: "tpl",
  teamId: 1,
  name: "Welcome",
  subject: "Hello",
  content: JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
    ],
  }),
  html: "<p>Old</p>",
};

describe("templates", () => {
  beforeEach(() => {
    template.findUnique.mockImplementation(({ where }) =>
      where.id === source.id && where.teamId === source.teamId ? source : null,
    );
  });

  it("rejects another team's ID before rendering or writing", async () => {
    const error = { code: "NOT_FOUND", message: "Template not found" };
    await expect(getTemplate(2, source.id)).rejects.toMatchObject(error);
    await expect(
      updateTemplate(2, { templateId: source.id, content: "invalid" }),
    ).rejects.toMatchObject(error);
    await expect(deleteTemplate(2, source.id)).rejects.toMatchObject(error);
    await expect(duplicateTemplate(2, source.id)).rejects.toMatchObject(error);
    expect(template.create).not.toHaveBeenCalled();
    expect(template.update).not.toHaveBeenCalled();
    expect(template.delete).not.toHaveBeenCalled();
  });

  it("lists and counts only the requested team's templates", async () => {
    template.count.mockResolvedValue(61);
    template.findMany.mockResolvedValue([source]);
    await expect(getTemplates(1, 3)).resolves.toEqual({
      templates: [source],
      totalPage: 3,
    });
    expect(template.count).toHaveBeenCalledWith({ where: { teamId: 1 } });
    expect(template.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: 1 }, take: 30, skip: 60 }),
    );
    await expect(getTemplate(1, source.id)).resolves.toEqual({
      ...source,
      imageUploadSupported: false,
    });
  });

  it("creates and deletes within the supplied team", async () => {
    await createTemplate(2, source);
    expect(template.create).toHaveBeenCalledWith({
      data: { teamId: 2, name: source.name, subject: source.subject },
    });
    await deleteTemplate(1, source.id);
    expect(template.delete).toHaveBeenCalledWith({
      where: { id: source.id, teamId: 1 },
    });
  });

  it("renders the updated content", async () => {
    await updateTemplate(1, { templateId: source.id, content: source.content });
    expect(template.update).toHaveBeenCalledWith({
      where: { id: source.id, teamId: 1 },
      data: expect.objectContaining({
        content: source.content,
        html: expect.stringContaining("Hello"),
      }),
    });
  });

  it.each([{ name: "New" }, { subject: "New subject" }])(
    "leaves cached HTML untouched when saving %j",
    async (changes) => {
      await updateTemplate(1, { templateId: source.id, ...changes });
      const { data } = template.update.mock.calls[0]![0];
      expect(data).toMatchObject(changes);
      expect(data).not.toHaveProperty("content");
      expect(data).not.toHaveProperty("html");
    },
  );

  it("clears cached HTML when explicitly clearing content", async () => {
    await updateTemplate(1, { templateId: source.id, content: "" });
    expect(template.update).toHaveBeenCalledWith({
      where: { id: source.id, teamId: 1 },
      data: expect.objectContaining({ content: "", html: null }),
    });
  });

  it("remints v2 block IDs on duplicate without changing variable IDs or the HTML cache", async () => {
    const blockId = newBlockId();
    const content = JSON.stringify({
      type: "doc",
      sourceKind: "visual",
      schemaVersion: 2,
      rendererVersion: 2,
      theme: { base: defaultTheme, overrides: {} },
      content: [
        {
          type: "paragraph",
          attrs: { blockId },
          content: [{ type: "variable", attrs: { id: "firstName" } }],
        },
      ],
    });
    template.findUnique.mockResolvedValueOnce({ ...source, content });
    await duplicateTemplate(1, source.id);
    const data = template.create.mock.calls[0]![0].data;
    expect(data.html).toBe(source.html);
    expect(data.content).not.toContain(blockId);
    expect(data.content).toContain('"id":"firstName"');
  });
  it("copies editor content and cached HTML", async () => {
    await duplicateTemplate(1, source.id);
    expect(template.create).toHaveBeenCalledWith({
      data: {
        name: "Welcome (Copy)",
        teamId: 1,
        subject: source.subject,
        content: source.content,
        html: source.html,
      },
    });
  });
});
