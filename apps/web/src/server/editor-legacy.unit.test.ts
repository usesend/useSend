import { describe, expect, it } from "vitest";
import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { DomUtils, parseDocument } from "htmlparser2";

describe("classic mail compatibility", () => {
  it("renders legacy nested tasks as text, including empty items", async () => {
    const html = await new EmailRenderer({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Done" }],
                },
                {
                  type: "taskList",
                  content: [
                    {
                      type: "taskItem",
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: "Open" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            { type: "taskItem" },
          ],
        },
      ],
    }).render();
    expect(html).toContain("<li>[x] Done<ul");
    expect(html).toContain("<li>[ ] Open</li>");
    expect(html).toContain("<li>[ ] </li>");
    expect(html).not.toContain("<input");
  });

  it("retains classic list containers", async () => {
    const html = await new EmailRenderer({
      type: "doc",
      content: [
        {
          type: "orderedList",
          content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
        },
      ],
    }).render();
    expect(html).toMatch(/<ol [^>]+>.*?<table .*?<li /s);
  });

  it("uses the saved pixel size and keeps decorative alt separate from missing alt", async () => {
    const html = await new EmailRenderer({
      type: "doc",
      content: [
        {
          type: "image",
          attrs: {
            src: "https://example.com/1",
            alt: "",
            width: 140,
            height: 70,
            borderWidth: "1px",
          },
        },
        { type: "image", attrs: { src: "https://example.com/2", width: "48" } },
      ],
    }).render();
    const images = DomUtils.getElementsByTagName(
      "img",
      parseDocument(html),
    ).map((image) => image.attribs);
    expect(images[0]).toMatchObject({ width: "140", alt: "" });
    expect(images[0]?.style).toContain("height:auto");
    expect(images[0]?.style).toContain("width:140px");
    expect(images[0]?.style).toContain("border-width:1px");
    expect(images[1]).not.toHaveProperty("alt");
    for (const image of images) expect(image).not.toHaveProperty("title");
  });
});
