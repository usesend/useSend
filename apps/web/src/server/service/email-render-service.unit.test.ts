import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { describe, expect, it, vi } from "vitest";
import {
  renderEmailContent,
  renderEmailPreview,
  prepareCampaignSource,
  readEmailSource,
  renderSource,
} from "~/server/service/email-render-service";

const { write, sign, queue } = vi.hoisted(() => ({
  write: vi.fn(),
  sign: vi.fn(),
  queue: vi.fn(),
}));
vi.mock("~/server/db", () => ({
  db: { campaign: { update: write }, template: { update: write } },
}));
vi.mock("~/server/utils/unsubscribe-link", () => ({
  createUnsubscribeUrl: sign,
}));
vi.mock("~/server/service/email-queue-service", () => ({
  EmailQueueService: { queueEmail: queue },
}));

const content = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "variable", attrs: { id: "firstName", fallback: "friend" } },
        { type: "variable", attrs: { id: "usesend_unsubscribe_url" } },
        {
          type: "text",
          text: "Unsubscribe",
          marks: [
            { type: "link", attrs: { href: "{{unsend_unsubscribe_url}}" } },
          ],
        },
      ],
    },
  ],
};

describe("email rendering", () => {
  it("renders nested classic footers and normalizes multiline preview copy while rejecting subject newlines", async () => {
    const json = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "unsubscribeFooter",
              content: content.content[0]!.content.slice(-1),
            },
          ],
        },
      ],
    });
    const options = {
      kind: "campaign",
      purpose: "delivery",
      subject: "Hello",
      previewText: "News\r\nfor\nAda",
      actions: { unsubscribe: "https://example.test/off" },
    } as const;
    await expect(
      prepareCampaignSource({ ...options, content: json }),
    ).resolves.toContain("{{unsend_unsubscribe_url}}");
    const source = readEmailSource({ content: json });
    const result = await renderSource(source, options);
    expect(result.html).toContain('href="https://example.test/off"');
    expect(result.html).toContain("News for Ada\u00a0");
    expect(result.text).not.toContain("News for Ada");
    await expect(
      renderSource(source, {
        ...options,
        subject: "News\r\nBcc: x@example.test",
      }),
    ).rejects.toThrow(/subject/);
  });
  it("keeps stored content unpersonalized and delivery links personalized", async () => {
    const json = JSON.stringify(content);
    expect(await renderEmailContent(json)).toBe(
      await new EmailRenderer(content).render(),
    );
    const sent = await renderEmailContent(json, {
      variables: { FIRSTNAME: "Sam" },
      unsubscribeUrl: "https://example.test/unsubscribe",
    });
    expect(sent).toContain("Sam");
    expect(sent).toContain('href="https://example.test/unsubscribe"');
  });

  it("previews TipTap JSON without persisting, signing, tracking or queueing", async () => {
    const json = JSON.stringify(content);
    const variables = {
      FIRSTNAME: "Sam",
      USESEND_UNSUBSCRIBE_URL: "https://example.test/unsubscribe?id=123",
    };
    const html = await renderEmailPreview({ content, variables });
    expect(html).toContain("Sam");
    expect(html).toContain('href="#"');
    expect(html).not.toMatch(/unsubscribe_url|\/unsubscribe|hash=|<img/i);
    expect(await renderEmailPreview({ content: json, variables })).toBe(html);
    expect(JSON.stringify(content)).toBe(json);
    expect(await renderEmailPreview({ content })).toContain("friend");
    expect(write).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
  });

  it("uses contact fallbacks, custom fields and inert unsubscribe aliases in HTML", async () => {
    const html = await renderEmailPreview({
      html: 'Hi {{contact.firstName}} at {{company}}, {{lastName,fallback=friend}}. <a href="{{ USESEND_UNSUBSCRIBE_URL }}">Off</a> {{unsend_unsubscribe_url}} <a href="https://example.test">View</a>',
      variables: {
        firstname: "Ada",
        COMPANY: "Acme",
        unsend_unsubscribe_url: "override",
      },
    });
    expect(html).toBe(
      'Hi Ada at Acme, friend. <a href="#">Off</a> # <a href="https://example.test">View</a>',
    );
    expect(write).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
  });
});
