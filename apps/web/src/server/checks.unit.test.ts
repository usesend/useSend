import { describe, expect, it } from "vitest";
import {
  emailSize,
  inspectHtml,
} from "@usesend/email-editor/src/render/checks";
import {
  renderSource,
  readEmailSource,
} from "~/server/service/email-render-service";
import { defaultTheme } from "@usesend/email-editor/src/theme/tokens";
import { newBlockId } from "@usesend/email-editor/src/document/ids";
import { renderEmailDocument } from "@usesend/email-editor/src/render";

describe("Checks", () => {
  it.each([
    [89999, null],
    [90000, "CLIP_NEAR"],
    [102399, "CLIP_NEAR"],
    [102400, "CLIP_LIKELY"],
  ] as const)("measures %i bytes", (bytes, code) => {
    expect(emailSize(bytes)).toMatchObject({
      bytes,
      code,
      remaining: 102400 - bytes,
    });
  });
  it.each([
    '<!--<a href="{{unsend_unsubscribe_url}}">Stop</a>-->',
    '<p hidden><a href="{{unsend_unsubscribe_url}}">Stop</a></p>',
    '<a href="{{unsend_unsubscribe_url}}"></a>',
    '<a href="https://x.test/{{unsend_unsubscribe_url}}">Stop</a>',
    '<a style="display: none" href="{{unsend_unsubscribe_url}}">Stop</a>',
  ])("ignores unusable unsubscribe markup: %s", (html) => {
    expect(inspectHtml(html)).toMatchObject({
      hasAction: false,
    });
  });
  it.each([
    "javascript:alert(1)",
    "JaVa&#x09;Script:bad",
    "vbscript:bad",
    "data:text/html,bad",
  ])(
    "blocks static unsafe destinations in raw templates and campaigns: %s",
    async (href) => {
      for (const kind of ["template", "campaign"] as const) {
        const source = readEmailSource({
          html: `<a href="${href}">Open</a><a href="{{unsend_unsubscribe_url}}">Stop</a>`,
        });
        await expect(
          renderSource(source, {
            kind,
            subject: "News",
            purpose: "delivery",
            actions: { unsubscribe: "https://example.test/stop" },
            variables: { unsend_unsubscribe_url: "https://example.test/stop" },
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
    },
  );
  it("preserves valid static email links and rejects unquoted dynamic attributes", async () => {
    const html = `<a href="#details">Details</a><a href="mailto:a@example.test">Email</a><img src="cid:logo" alt="{{name}}"><p>{{name}}</p>`;
    const params = {
      kind: "template",
      subject: "Hi",
      purpose: "delivery",
      variables: { name: '" onload="bad' },
    } as const;
    const result = await renderSource(readEmailSource({ html }), params);
    expect(result.html).toBe(
      html.replaceAll("{{name}}", "&quot; onload=&quot;bad"),
    );
    await expect(
      renderSource(
        readEmailSource({ html: "<img src='cid:logo' alt={{name}}>" }),
        params,
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("distinguishes blocking errors, suggestions, decorative images and passes", async () => {
    const source = readEmailSource({
      content: JSON.stringify({
        type: "doc",
        schemaVersion: 2,
        sourceKind: "visual",
        rendererVersion: 2,
        theme: { base: defaultTheme, overrides: {} },
        content: [
          {
            type: "button",
            attrs: { blockId: newBlockId(), text: "", url: "" },
          },
          {
            type: "image",
            attrs: {
              blockId: newBlockId(),
              src: "https://example.com/1",
              alt: "",
            },
          },
          {
            type: "image",
            attrs: { blockId: newBlockId(), src: "https://example.com/2" },
          },
          {
            type: "paragraph",
            attrs: { blockId: newBlockId() },
            content: [
              {
                type: "text",
                text: "{{firstName}}!",
                marks: [{ type: "link", attrs: { href: "javascript:bad" } }],
              },
            ],
          },
        ],
      }),
    });
    const { checks, html } = await renderSource(source, {
      kind: "campaign",
      purpose: "preview",
    });
    expect(checks.errors.map((f) => f.code)).toEqual(
      expect.arrayContaining([
        "SUBJECT_REQUIRED",
        "CTA_TEXT",
        "URL_MISSING",
        "URL_INVALID",
        "UNSUBSCRIBE_REQUIRED",
      ]),
    );
    expect(checks.suggestions.map((f) => f.code)).toEqual(
      expect.arrayContaining(["NO_FALLBACK", "PREVIEW_MISSING", "ALT_MISSING"]),
    );
    expect(
      checks.findings.filter((f) => f.code === "ALT_MISSING"),
    ).toHaveLength(1);
    expect(checks.findings.map((f) => f.code)).toContain("DECORATIVE_IMAGE");
    expect(checks.passed).toContain("size");
    expect(html).not.toContain("javascript:");
  });
  it("renders raw HTML with source offsets and measures UTF-8 without serializing it", async () => {
    const html = `<!doctype HTML>\n<!-- {{name}} --><style>/*{{name}}*/</style><P class='a' title="{{name}}">🎵 &amp; {{name}}</P>\n`;
    const source = readEmailSource({ html });
    const cache = await renderSource(source, {
      kind: "template",
      purpose: "cache",
    });
    expect(cache.html).toBe(html);
    expect(cache.byteSize).toBe(Buffer.byteLength(html));
    const sent = await renderSource(source, {
      kind: "template",
      purpose: "delivery",
      subject: "Hi {{name}}",
      variables: { name: 'A<&"' },
    });
    expect(sent.subject).toBe('Hi A<&"');
    expect(sent.html).toBe(
      html
        .replace('title="{{name}}"', 'title="A&lt;&amp;&quot;"')
        .replace("{{name}}</P>", "A&lt;&amp;&quot;</P>"),
    );
  });
  it("returns a safe result for invalid sources and render exceptions", async () => {
    const ctx = {
      kind: "template",
      purpose: "delivery",
      subject: "Hi",
      previewText: null,
      values: new Map(),
      actions: {},
      allowedKeys: [],
    } as const;
    const tools = {
      addPreview: (s: string) => s,
      toText: () => {
        throw Error("secret");
      },
    };
    for (const source of [
      readEmailSource({ html: "ok" }),
      { type: "doc" as const, content: [{ type: "render" }] },
    ]) {
      const result = await renderEmailDocument(source, ctx, tools);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });
});
