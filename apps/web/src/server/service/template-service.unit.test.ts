import { beforeEach, describe, expect, it, vi } from "vitest";

const render = vi.hoisted(() => vi.fn().mockResolvedValue("<p>rendered</p>"));

vi.mock("@usesend/email-editor/src/renderer", () => ({
  EmailRenderer: class {
    render = render;
  },
}));

vi.mock("~/server/db", () => ({
  db: {
    template: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { db } from "~/server/db";
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  resolveTemplateHtml,
  updateTemplate,
} from "~/server/service/template-service";

describe("template-service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    render.mockResolvedValue("<p>rendered</p>");
  });

  describe("createTemplate", () => {
    it("requires name and subject", async () => {
      await expect(
        createTemplate(1, { subject: "Hi" } as never),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("renders HTML from editor content when given", async () => {
      vi.mocked(db.template.create).mockResolvedValueOnce({ id: "t1" } as never);
      const content = JSON.stringify({ type: "doc", content: [] });

      await createTemplate(7, { name: "A", subject: "S", content });

      expect(render).toHaveBeenCalled();
      expect(db.template.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          teamId: 7,
          html: "<p>rendered</p>",
          content,
        }),
        select: expect.anything(),
      });
    });

    it("stores raw HTML when no editor content is given", async () => {
      vi.mocked(db.template.create).mockResolvedValueOnce({ id: "t2" } as never);

      await createTemplate(7, { name: "A", subject: "S", html: "<h1>Hi</h1>" });

      expect(render).not.toHaveBeenCalled();
      expect(db.template.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ html: "<h1>Hi</h1>" }),
        select: expect.anything(),
      });
    });

    it("rejects content that is not valid JSON", async () => {
      await expect(
        createTemplate(1, { name: "A", subject: "S", content: "{nope" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
  });

  describe("getTemplate / updateTemplate / deleteTemplate", () => {
    it("returns NOT_FOUND for a template outside the team", async () => {
      vi.mocked(db.template.findFirst).mockResolvedValueOnce(null);
      await expect(getTemplate(1, "missing")).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });

    it("update checks ownership before writing", async () => {
      vi.mocked(db.template.findFirst).mockResolvedValueOnce(null);
      await expect(
        updateTemplate(1, "other-team", { name: "X" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(db.template.update).not.toHaveBeenCalled();
    });

    it("delete checks ownership before deleting", async () => {
      vi.mocked(db.template.findFirst).mockResolvedValueOnce(null);
      await expect(deleteTemplate(1, "other-team")).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(db.template.delete).not.toHaveBeenCalled();
    });
  });

  describe("listTemplates", () => {
    it("pages 30 at a time and reports next/prev", async () => {
      vi.mocked(db.template.count).mockResolvedValueOnce(65);

      const result = await listTemplates(1, 2);

      expect(db.template.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 30, take: 30 }),
      );
      expect(result.pagination).toEqual({
        page: 2,
        limit: 30,
        totalCount: 65,
        totalPages: 3,
        hasNext: true,
        hasPrev: true,
      });
    });
  });
});

describe("resolveTemplateHtml", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    render.mockResolvedValue("<p>rendered</p>");
  });

  it("returns undefined when neither content nor html is given", async () => {
    expect(await resolveTemplateHtml({})).toBeUndefined();
  });

  it("keeps raw html as-is when there is no editor content", async () => {
    expect(await resolveTemplateHtml({ html: "<p>raw</p>" })).toBe("<p>raw</p>");
    expect(render).not.toHaveBeenCalled();
  });

  it("renders the HTML from editor content when given", async () => {
    const json = JSON.stringify({ type: "doc", content: [] });
    expect(await resolveTemplateHtml({ content: json })).toBe("<p>rendered</p>");
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("rejects editor content that is not valid JSON", async () => {
    await expect(resolveTemplateHtml({ content: "{nope" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("updateTemplate keeps the stored body on a rename", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.template.findFirst).mockResolvedValue({ id: "t1" } as never);
  });

  it("does not write html when only the name changes", async () => {
    await updateTemplate(1, "t1", { name: "Renamed" });
    const data = vi.mocked(db.template.update).mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(data).toEqual({ name: "Renamed" });
    expect(data).not.toHaveProperty("html");
  });
});

