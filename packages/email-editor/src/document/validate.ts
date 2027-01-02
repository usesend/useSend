import type { JSONContent } from "@tiptap/core";
import { z } from "zod";
import { backfillBlockIds, type Identity } from "./normalize";
import {
  byteLength,
  maxSourceBytes,
  sourceSchema,
  validChild,
  visualDocumentSchema,
  withinLimits,
  type Source,
} from "./schema";

const classicTypes = new Set([
  "paragraph",
  "heading",
  "text",
  "hardBreak",
  "variable",
  "blockquote",
  "codeBlock",
  "horizontalRule",
  "button",
  "logo",
  "image",
  "spacer",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "unsubscribeFooter",
]);
const classicMarks = new Set([
  "bold",
  "italic",
  "underline",
  "strike",
  "code",
  "textStyle",
  "link",
]);
export function isLegacyDocument(doc: JSONContent) {
  function valid(n: JSONContent, parent: string): boolean {
    if (
      !n.type ||
      !classicTypes.has(n.type) ||
      !validChild(parent, n.type, true)
    )
      return false;
    if (
      n.type === "heading" &&
      ![1, 2, 3].includes(Number(n.attrs?.level ?? 1))
    )
      return false;
    if (n.type === "text" && typeof n.text !== "string") return false;
    if (n.type === "variable" && typeof n.attrs?.id !== "string") return false;
    if (!validAttributes(n.attrs)) return false;
    if (
      n.type === "button" &&
      (typeof n.attrs?.text !== "string" || typeof n.attrs.url !== "string")
    )
      return false;
    if (["image", "logo"].includes(n.type) && typeof n.attrs?.src !== "string")
      return false;
    if (
      n.marks &&
      (!Array.isArray(n.marks) ||
        !n.marks.every(
          (m) =>
            classicMarks.has(m?.type) &&
            validAttributes(m.attrs) &&
            (m.type !== "link" || typeof m.attrs?.href === "string"),
        ))
    )
      return false;
    return !n.content || n.content.every((c) => valid(c, n.type!));
  }
  return (
    withinLimits(doc) &&
    doc.type === "doc" &&
    doc.schemaVersion === undefined &&
    doc.sourceKind === undefined &&
    doc.rendererVersion === undefined &&
    Array.isArray(doc.content) &&
    doc.content.every((n) => valid(n, "doc"))
  );
}
function validAttributes(attrs: unknown) {
  return (
    attrs == null ||
    (typeof attrs === "object" &&
      !Array.isArray(attrs) &&
      Object.values(attrs).every((v) => v === null || typeof v !== "object"))
  );
}
export type LegacyDocument = JSONContent & {
  type: "doc";
  schemaVersion?: never;
  sourceKind?: never;
};
export type ReadableSource = Source | LegacyDocument;
export function parseStoredSource(
  stored: { content?: string | null; html?: string | null },
  ref?: Identity,
) {
  let versioned = false;
  const recovery = (code: string) => ({
    status: "recovery" as const,
    versioned,
    issues: [{ code, path: [], message: "Unable to read this email." }],
    original: stored,
  });
  try {
    if (!stored.content) {
      const raw = sourceSchema.safeParse({
        schemaVersion: 2,
        sourceKind: "html",
        html: stored.html ?? "",
      });
      return raw.success
        ? { status: "ready" as const, source: raw.data }
        : recovery("LIMIT_EXCEEDED");
    }
    if (byteLength(stored.content) > maxSourceBytes)
      return recovery("LIMIT_EXCEEDED");
    const doc = JSON.parse(stored.content);
    if (
      doc?.schemaVersion !== undefined ||
      doc?.rendererVersion !== undefined ||
      doc?.sourceKind !== undefined
    ) {
      versioned = true;
      const parsed = visualDocumentSchema.safeParse(doc);
      return parsed.success
        ? { status: "ready" as const, source: parsed.data }
        : recovery("INVALID_DOCUMENT");
    }
    if (!isLegacyDocument(doc)) return recovery("INVALID_DOCUMENT");
    return {
      status: "legacy" as const,
      source: (ref ? backfillBlockIds(doc, ref) : doc) as LegacyDocument,
    };
  } catch {
    return recovery("INVALID_JSON");
  }
}
export function validateForSave(input: unknown, kind?: Identity["kind"]) {
  return sourceSchema
    .superRefine((doc, ctx) => {
      if (
        (kind === "doubleOptIn" && doc.sourceKind === "html") ||
        (kind &&
          kind !== "campaign" &&
          doc.sourceKind === "visual" &&
          doc.content.some((n) => n.type === "unsubscribeFooter"))
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Unsupported source for this email",
        });
    })
    .safeParse(input);
}
export function validateForDelivery(input: unknown, kind?: Identity["kind"]) {
  const result = validateForSave(input, kind);
  if (!result.success) return result;
  return sourceSchema
    .refine(
      (source) => source.sourceKind !== "html" || !!source.html.trim(),
      "Empty email",
    )
    .safeParse(result.data);
}
