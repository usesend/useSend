import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  backfillBlockIds,
  normalizeLegacyDocument,
} from "@usesend/email-editor/src/document/normalize";
import {
  newBlockId,
  remintBlockIds,
  validId,
} from "@usesend/email-editor/src/document/ids";
import {
  visualDocumentSchema,
  withinLimits,
} from "@usesend/email-editor/src/document/schema";
import {
  parseStoredSource,
  validateForSave,
} from "@usesend/email-editor/src/document/validate";
import { defaultTheme } from "@usesend/email-editor/src/theme/tokens";
import { resolveTheme } from "@usesend/email-editor/src/theme/resolve";
import {
  bindings,
  extractVariables,
} from "@usesend/email-editor/src/document/variables";

const ref = { teamId: 7, kind: "campaign", draftId: "demo" } as const;
const p = { type: "paragraph", attrs: { blockId: newBlockId() } };
const doc = (...content: unknown[]) => ({
  type: "doc",
  sourceKind: "visual",
  schemaVersion: 2,
  rendererVersion: 2,
  theme: { base: defaultTheme, overrides: {} },
  content,
});
describe("versioned editor documents", () => {
  it("rejects oversized inherited strings on the base theme and overrides", () => {
    for (const change of [
      { logo: { ...defaultTheme.logo, alt: "x".repeat(201) } },
      { logo: { ...defaultTheme.logo, light: "x".repeat(2049) } },
      { logo: { ...defaultTheme.logo, dark: "x".repeat(2049) } },
      { footer: { ...defaultTheme.footer, reason: "x".repeat(501) } },
      { footer: { ...defaultTheme.footer, unsubscribeLabel: "x".repeat(101) } },
      {
        colors: { ...defaultTheme.colors, text: `rgb(${" ".repeat(70)}1,2,3)` },
      },
    ]) {
      const source = doc(p);
      for (const theme of [
        { base: defaultTheme, overrides: change },
        { base: { ...defaultTheme, ...change }, overrides: {} },
      ])
        expect(
          visualDocumentSchema.safeParse({ ...source, theme }).success,
        ).toBe(false);
    }
  });
  it("keeps v2 footers top-level", () => {
    const nested = {
      type: "blockquote",
      attrs: { blockId: newBlockId() },
      content: [
        {
          type: "unsubscribeFooter",
          attrs: { blockId: newBlockId() },
          content: [p],
        },
      ],
    };
    expect(visualDocumentSchema.safeParse(doc(nested)).success).toBe(false);
  });
  it("reserves IDs before deterministic backfill without mutating original bytes", () => {
    const expected =
      "blk_" +
      createHash("sha256")
        .update(
          JSON.stringify([
            "usesend:block:1",
            7,
            "campaign",
            "demo",
            [0],
            "paragraph",
            0,
          ]),
        )
        .digest("base64url")
        .slice(0, 21);
    const original = {
      type: "doc",
      content: [
        { type: "paragraph" },
        { type: "paragraph", attrs: { blockId: expected } },
      ],
    };
    const bytes = JSON.stringify(original);
    const result = backfillBlockIds(original, ref);
    expect(result.content?.[0]?.attrs?.blockId).not.toBe(expected);
    expect(result.content?.[1]?.attrs?.blockId).toBe(expected);
    expect(backfillBlockIds(original, ref)).toEqual(result);
    expect(JSON.stringify(original)).toBe(bytes);
    expect(
      backfillBlockIds({ type: "doc", content: [{ type: "paragraph" }] }, ref)
        .content?.[0]?.attrs?.blockId,
    ).toBe(expected);
  });
  it("preserves legacy inline footer runs and following siblings, reminting only blocks on copy", () => {
    const variable = {
      type: "variable",
      attrs: { id: "firstName", fallback: "" },
    };
    const legacy = {
      type: "doc",
      content: [
        {
          type: "unsubscribeFooter",
          content: [variable, { type: "hardBreak" }],
        },
        p,
        { type: "spacer", attrs: { height: "lg" } },
      ],
    };
    const normalized = normalizeLegacyDocument(legacy, ref);
    expect(normalized.content).toMatchObject([
      {
        type: "unsubscribeFooter",
        content: [
          { type: "paragraph", content: [variable, { type: "hardBreak" }] },
        ],
      },
      p,
      { type: "spacer", attrs: { height: 32 } },
    ]);
    expect(
      visualDocumentSchema.parse(JSON.parse(JSON.stringify(normalized))),
    ).toEqual(normalized);
    const copy = remintBlockIds(normalized);
    expect(validId(copy.content[0]?.attrs.blockId)).toBe(true);
    expect(copy.content[0]?.attrs.blockId).not.toBe(
      normalized.content[0]?.attrs.blockId,
    );
    expect(JSON.stringify(copy)).toContain('"id":"firstName"');
  });
  it("recovers invalid JSON or unknown nodes without choosing stale HTML", () => {
    for (const content of [
      "bad",
      JSON.stringify({ type: "doc", content: [{ type: "constructor" }] }),
      JSON.stringify(doc(p, p)),
    ]) {
      const stored = { content, html: "old" };
      expect(parseStoredSource(stored)).toMatchObject({
        status: "recovery",
        original: stored,
      });
    }
    expect(parseStoredSource({ html: "  <P/> " })).toMatchObject({
      status: "ready",
      source: { html: "  <P/> " },
    });
  });
  it("normalizes bounded CSS sizes and color, rejects unknown attrs and illegal tree shapes", () => {
    const button = {
      type: "button",
      attrs: {
        blockId: newBlockId(),
        url: "",
        text: "",
        borderWidth: "1px",
        buttonColor: "rgb(1,2,3)",
      },
    };
    expect(
      visualDocumentSchema.parse(doc(button)).content[0]?.attrs,
    ).toMatchObject({ borderWidth: 1, buttonColor: "#010203" });
    for (const bad of [
      doc(),
      doc(p, p),
      doc({ type: "paragraph" }),
      doc({ ...button, content: [] }),
      doc({ ...p, attrs: { ...p.attrs, style: "color:red" } }),
      doc({
        ...p,
        content: [
          {
            type: "text",
            text: "x",
            marks: [{ type: "code" }, { type: "bold" }],
          },
        ],
      }),
      doc({
        type: "columns",
        attrs: {
          blockId: newBlockId(),
          ratio: "50/50",
          gap: 20,
          stackOnMobile: true,
        },
        content: [p],
      }),
    ]) {
      expect(validateForSave(bad).success).toBe(false);
    }
  });
  it("bounds bytes, nodes, blocks and depth before descending", () => {
    expect(withinLimits(doc({ type: "text", text: "✉".repeat(350000) }))).toBe(
      false,
    );
    expect(withinLimits(doc(...Array(10000).fill({ type: "hardBreak" })))).toBe(
      false,
    );
    expect(withinLimits(doc(...Array(2001).fill(p)))).toBe(false);
    let nested: unknown = p;
    for (let i = 0; i < 1000; i++)
      nested = { type: "blockquote", content: [nested] };
    expect(validateForSave(doc(nested)).success).toBe(false);
  });
  it("uses pinned team, email, then block colors without mutating defaults", () => {
    const theme = resolveTheme(
      defaultTheme,
      { colors: { accent: "#abcdef" }, layout: "plain" },
      { colors: { text: "#123456" } },
    );
    expect(theme.paint(theme.button.buttonColor)).toBe("#abcdef");
    expect(theme.tokens.body).toBe("#123456");
    expect(defaultTheme.layout).toBe("styled");
  });
  it("resolves each fallback once and protects aliases from caller values", () => {
    const input =
      "{{contact.firstName, fallback = A,B}} / {{firstName,fallback=C}} {{name}} {{unsend_unsubscribe_url}}";
    expect([...extractVariables(input)]).toHaveLength(4);
    const values = new Map([
      ["NAME", "$&{{name}}"],
      ["unsend_unsubscribe_url", "spoof"],
    ]);
    const b = bindings({
      kind: "campaign",
      purpose: "delivery",
      subject: "",
      previewText: null,
      allowedKeys: ["name"],
      values,
      actions: { unsubscribe: "real" },
    });
    expect(b.replace(input)).toBe("A,B / C $&{{name}} real");
  });
});
