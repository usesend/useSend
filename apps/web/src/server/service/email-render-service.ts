import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { Parser } from "htmlparser2";
import { getCampaignUnsubscribeVariableValues } from "~/lib/constants/campaign";
import { escapeHtml } from "~/server/utils/email-content";
import {
  createCaseInsensitiveVariableValues,
  replaceContactVariables,
} from "~/server/utils/contact-variable-replacement";

type EditorContent =
  string | NonNullable<ConstructorParameters<typeof EmailRenderer>[0]>;
type Variables = Record<string, string | null>;

const unsubscribeTokens = [
  "{{unsend_unsubscribe_url}}",
  "{{usesend_unsubscribe_url}}",
] as const;

const unsubscribePatterns = unsubscribeTokens.map((placeholder) => {
  const inner = placeholder.replace(/[{}]/g, "").trim();
  return new RegExp(`\\{\\{\\s*${inner}\\s*\\}}`, "i");
});

const unsubscribeTargets = unsubscribePatterns.map(
  (pattern) => new RegExp(`^${pattern.source}$`, "i"),
);

export function replaceUnsubscribePlaceholders(html: string, url: string) {
  return unsubscribePatterns.reduce((acc, regex) => {
    return acc.replace(new RegExp(regex.source, "gi"), url);
  }, html);
}

// Parse at source offsets so the sender's markup and conditional comments survive.
export function inspectCampaignHtml(html: string, unsubscribeUrl?: string) {
  let bodyStart = 0;
  let hasUnsubscribeLink = false;
  const parser = new Parser({
    onopentag(name, { href }) {
      if (name === "body" && !bodyStart) bodyStart = parser.endIndex + 1;
      if (name !== "a" || !href) return;
      const target = href.trim();
      if (
        unsubscribeUrl
          ? target === unsubscribeUrl
          : unsubscribeTargets.some((pattern) => pattern.test(target))
      ) {
        hasUnsubscribeLink = true;
      }
    },
  });
  parser.end(html);
  return { bodyStart, hasUnsubscribeLink };
}

export function prepareCampaignDelivery(
  html: string,
  unsubscribeUrl: string,
  previewText?: string,
) {
  const { bodyStart, hasUnsubscribeLink } = inspectCampaignHtml(
    html,
    unsubscribeUrl,
  );
  if (!hasUnsubscribeLink) {
    throw new Error("Campaign must include an unsubscribe link before sending");
  }
  if (!previewText?.trim()) return html;
  const preview = `<div data-usesend-preview="" style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(previewText)}</div>`;
  return html.slice(0, bodyStart) + preview + html.slice(bodyStart);
}

export function renderEmailContent(
  content: EditorContent,
  personalization?: {
    variables: Record<string, string | null | undefined>;
    unsubscribeUrl: string;
  },
) {
  const renderer = new EmailRenderer(
    typeof content === "string" ? JSON.parse(content) : content,
  );
  if (!personalization) return renderer.render();

  const { variables, unsubscribeUrl } = personalization;
  return renderer.render({
    shouldReplaceVariableValues: true,
    variableValues: createCaseInsensitiveVariableValues({
      ...variables,
      ...getCampaignUnsubscribeVariableValues(unsubscribeUrl),
    }),
    linkValues: Object.fromEntries(
      unsubscribeTokens.map((token) => [token, unsubscribeUrl]),
    ),
  });
}

// Render draft input only. Never sign a link, enqueue an email or add tracking.
export async function renderEmailPreview(
  input: ({ content: EditorContent } | { html: string }) & {
    variables?: Variables;
  },
) {
  const samples = Object.fromEntries(
    Object.entries(input.variables ?? {}).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  if ("content" in input) {
    const html = await renderEmailContent(input.content, {
      variables: samples,
      unsubscribeUrl: "#",
    });
    return replaceUnsubscribePlaceholders(html, "#");
  }

  const values = { ...samples, ...getCampaignUnsubscribeVariableValues("#") };
  return replaceContactVariables(
    input.html,
    {
      email: samples.email ?? "",
      firstName: samples.firstname ?? null,
      lastName: samples.lastname ?? null,
      properties: values,
    },
    Object.keys(values),
  );
}
