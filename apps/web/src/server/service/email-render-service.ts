import {
  renderEmailDocument,
  type ReadableSource,
  type Context,
} from "@usesend/email-editor/src/render";
import { parseStoredSource } from "@usesend/email-editor/src/document/validate";
import { remintBlockIds } from "@usesend/email-editor/src/document/ids";
import {
  replaceTokens,
  unsubscribeKey,
} from "@usesend/email-editor/src/document/variables";
import { inspectHtml } from "@usesend/email-editor/src/render/checks";
import { addCampaignPreview, toEmailText } from "~/server/utils/email-content";
import { UnsendApiError } from "~/server/public-api/api-error";

type EditorContent = string | Record<string, unknown>;
type Variables = Record<string, string | null | undefined>;
export type { ReadableSource };

// Keep the exact source for classic and recovery copies. Versioned blocks
// belong to the new draft; the derived HTML contains no block IDs.
export function duplicateEmailContent(content: string | null) {
  if (!content) return content;
  const parsed = parseStoredSource({ content });
  return parsed.status === "ready" && parsed.source.sourceKind === "visual"
    ? JSON.stringify(remintBlockIds(parsed.source))
    : content;
}

export function readEmailSource(stored: {
  content?: string | null;
  html?: string | null;
}): ReadableSource {
  const parsed = parseStoredSource(stored);
  if (parsed.status === "recovery") {
    if (parsed.issues[0]?.code === "INVALID_JSON")
      throw new SyntaxError("Invalid email JSON");
    throw new Error("Invalid email content");
  }
  return parsed.source;
}

export async function renderSource(
  source: ReadableSource,
  params: {
    kind: Context["kind"];
    purpose: Context["purpose"];
    subject?: string;
    previewText?: string | null;
    variables?: Variables;
    actions?: Context["actions"];
    explicitText?: string;
  },
) {
  const entries = Object.entries(params.variables ?? {});
  const result = await renderEmailDocument(
    source,
    {
      kind: params.kind,
      purpose: params.purpose,
      subject: params.subject ?? "",
      previewText: params.previewText ?? null,
      values: new Map(entries.map(([k, v]) => [k, v ?? null])),
      allowedKeys: entries.map(([k]) => k),
      actions: params.actions ?? {},
      explicitText: params.explicitText,
    },
    { addPreview: addCampaignPreview, toText: toEmailText },
  );
  if (!result.ok)
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Invalid email content",
    });
  const strict = source.sourceKind === "visual" && source.rendererVersion === 2;
  if (params.purpose === "delivery" || params.purpose === "preflight") {
    const blocker = result.value.checks.errors.find(
      (f) =>
        strict ||
        ["HEADER_INVALID", "SUBJECT_REQUIRED", "EMPTY_BODY"].includes(f.code),
    );
    if (blocker)
      throw new UnsendApiError({
        code: "BAD_REQUEST",
        message: blocker.message,
      });
  }
  return result.value;
}

export function campaignHasUnsubscribePlaceholder(html: string) {
  const { hasAction, visibleMarker } = inspectHtml(html);
  return hasAction || visibleMarker;
}
export function replaceUnsubscribePlaceholders(html: string, url: string) {
  return replaceTokens(html, (t) => (unsubscribeKey(t.key) ? url : t.raw));
}

export async function prepareCampaignSource(input: {
  content?: string | null;
  html?: string | null;
  subject?: string;
  previewText?: string | null;
}) {
  const source = readEmailSource(input);
  const context = {
    kind: "campaign",
    subject: input.subject,
    previewText: input.previewText,
  } as const;
  if (source.sourceKind === "visual" && source.rendererVersion === 2) {
    await renderSource(source, { ...context, purpose: "preflight" });
  }
  const { html } = await renderSource(source, { ...context, purpose: "cache" });
  if (!campaignHasUnsubscribePlaceholder(html))
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "Campaign must include an unsubscribe link before sending",
    });
  return html;
}

function editorSource(content: EditorContent) {
  return readEmailSource({
    content: typeof content === "string" ? content : JSON.stringify(content),
  });
}
export async function renderEmailContent(
  content: EditorContent,
  personalization?: { variables: Variables; unsubscribeUrl: string },
) {
  const result = await renderSource(editorSource(content), {
    kind: "campaign",
    purpose: personalization ? "delivery" : "cache",
    subject: "Email",
    variables: personalization?.variables,
    actions: { unsubscribe: personalization?.unsubscribeUrl },
  });
  return result.html;
}

// Preview never signs links, adds tracking or enqueues a message.
export async function renderEmailPreview(
  input: ({ content: EditorContent } | { html: string }) & {
    variables?: Variables;
  },
) {
  const source =
    "content" in input ? editorSource(input.content) : readEmailSource(input);
  const result = await renderSource(source, {
    kind: "campaign",
    purpose: "preview",
    variables: input.variables,
  });
  return result.html;
}
