import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { getCampaignUnsubscribeVariableValues } from "~/lib/constants/campaign";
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

export function campaignHasUnsubscribePlaceholder(
  ...sources: Array<string | null | undefined>
) {
  return unsubscribePatterns.some((regex) =>
    sources.some((source) => (source ? regex.test(source) : false)),
  );
}

export function replaceUnsubscribePlaceholders(html: string, url: string) {
  return unsubscribePatterns.reduce((acc, regex) => {
    return acc.replace(new RegExp(regex.source, "gi"), url);
  }, html);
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
