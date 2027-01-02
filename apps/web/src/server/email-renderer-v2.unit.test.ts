import { describe, expect, it } from "vitest";
import { newBlockId } from "@usesend/email-editor/src/document/ids";
import { visualDocumentSchema } from "@usesend/email-editor/src/document/schema";
import { defaultTheme } from "@usesend/email-editor/src/theme/tokens";
import { renderSource } from "~/server/service/email-render-service";
import { EmailRenderer } from "@usesend/email-editor/src/renderer";

function block(type: string, attrs: object = {}, content?: unknown[]) {
  return {
    type,
    attrs: { blockId: newBlockId(), ...attrs },
    ...(content ? { content } : {}),
  };
}
const text = (value: string) => ({ type: "text", text: value });
const p = (s: string) => block("paragraph", {}, [text(s)]);
function doc(...content: unknown[]) {
  return visualDocumentSchema.parse({
    schemaVersion: 2,
    rendererVersion: 2,
    sourceKind: "visual",
    theme: { base: defaultTheme, overrides: {} },
    type: "doc",
    content,
  });
}
const delivery = {
  kind: "template",
  subject: "News",
  purpose: "delivery",
} as const;
describe("visual renderer", () => {
  it.each(["left", "center", "right"])(
    "aligns %s with px borders and an escaped VML fallback",
    async (alignment) => {
      const source = doc(
        block("button", {
          text: "A & B",
          url: "https://example.test?a=1&b=2",
          alignment,
          borderWidth: "1",
        }),
      );
      const { html, text } = await renderSource(source, delivery);
      expect(html).toContain(
        `<td align="${alignment}" style="text-align:${alignment}">`,
      );
      expect(html).toContain("border-width:1px");
      expect(html).toContain("<v:roundrect");
      expect(html).toContain('strokeweight="1px"');
      expect(html).toContain("A &amp; B");
      expect(text).toContain("https://example.test?a=1&b=2");
    },
  );
  it("keeps 100 × 100 ASCII bullets below 35 KB with no per-item tables", async () => {
    const items = Array.from({ length: 100 }, () =>
      block("listItem", {}, [p("x".repeat(100))]),
    );
    const { html, byteSize } = await renderSource(
      doc(block("bulletList", {}, items)),
      delivery,
    );
    expect(byteSize).toBe(Buffer.byteLength(html));
    expect(byteSize).toBeLessThan(35000);
    expect(html.match(/<li\b/g)).toHaveLength(100);
    expect(
      html.slice(html.indexOf("<ul"), html.indexOf("</ul>")),
    ).not.toContain("<table");
  });
  it.each(["50/50", "33/67", "67/33", "33/33/33"])(
    "renders %s with mobile stacking and Outlook cells",
    async (ratio) => {
      const columns = ratio
        .split("/")
        .map((_, i) => block("column", {}, [p(`Column ${i}`)]));
      const { html, text } = await renderSource(
        doc(block("columns", { ratio, gap: 16, stackOnMobile: true }, columns)),
        delivery,
      );
      expect(html).toContain("@media(max-width:480px)");
      expect(html.match(/<td valign="top"/g)).toHaveLength(columns.length);
      expect(text).toMatch(/Column 0[\s\S]*Column 1/);
    },
  );
  it("renders tasks, lists, callout, media, code, social links and marked variables", async () => {
    const variable = {
      type: "variable",
      attrs: { id: "who" },
      marks: [
        { type: "bold" },
        { type: "italic" },
        { type: "underline" },
        { type: "strike" },
        { type: "textStyle", attrs: { color: { token: "brand" } } },
      ],
    };
    const source = doc(
      block("heading", { level: 2 }, [variable]),
      block("spacer", { height: 12 }),
      block("callout", { tone: "success" }, [p("Done")]),
      block("taskList", {}, [
        block("taskItem", { checked: true }, [p("one")]),
        block("taskItem", { checked: false }, [p("two")]),
      ]),
      block("orderedList", { start: 5 }, [
        block("listItem", {}, [p("five"), p("extra")]),
      ]),
      block("codeBlock", { language: "unknown" }, [text("<{{who}}>")]),
      block("horizontalRule"),
      block("logo", { src: "https://example.test/logo", size: "sm" }),
      block("image", { src: "https://example.test/img", width: 140, alt: "" }),
      block("socialLinks", {
        links: [
          { network: "github", url: "https://github.com", label: "Code" },
        ],
      }),
    );
    const { html } = await renderSource(source, {
      ...delivery,
      variables: { who: "Ada" },
    });
    for (const value of [
      "<strong>Ada</strong>",
      "[x] one",
      "[ ] two",
      'start="5"',
      "extra",
      "&#x3C;{{who}}>",
      'width="40"',
      'width="140"',
      "https://github.com",
    ])
      expect(html).toContain(value);
    expect(html).toMatch(/<img [^>]* alt(?:=""| )/);
  });
  it("renders independent concurrent options with classic constructor defaults", async () => {
    const renderer = new EmailRenderer(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "variable", attrs: { id: "who" } }],
          },
        ],
      },
      { shouldReplaceVariableValues: true, variableValues: { who: "First" } },
    );
    const [one, two] = await Promise.all([
      renderer.render(),
      renderer.render({ variableValues: { who: "Second" } }),
    ]);
    expect(one).toContain("First");
    expect(two).toContain("Second");
    expect(await renderer.render()).toBe(one);
  });
  it("requires a rendered action, inserts one padded preview, and keeps plain text complete", async () => {
    const options = {
      ...delivery,
      kind: "campaign" as const,
      subject: "Hi {{firstName}}",
      previewText: "Preview {{firstName}}",
      variables: { firstName: "Sam" },
      actions: { unsubscribe: "https://example.test/unsubscribe?id=1&sig=2" },
    };
    await expect(
      renderSource(doc(p("{{usesend_unsubscribe_url}}")), options),
    ).rejects.toThrow(/unsubscribe/);
    const anchor = {
      ...text("Stop"),
      marks: [{ type: "link", attrs: { href: "{{unsend_unsubscribe_url}}" } }],
    };
    const {
      html,
      text: plain,
      subject,
    } = await renderSource(
      doc(
        p("Message"),
        block("unsubscribeFooter", {}, [block("paragraph", {}, [anchor])]),
      ),
      options,
    );
    expect(subject).toBe("Hi Sam");
    expect(html.match(/data-usesend-preview/g)).toHaveLength(1);
    expect(html).toContain("Preview Sam\u00a0");
    expect(plain).not.toContain("Preview");
    expect(plain).toContain("Message");
    expect(plain).toContain(options.actions.unsubscribe);
  });
});
