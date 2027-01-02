import { z } from "zod";
import {
  alignment,
  brandThemeSchema,
  button,
  paint,
  pixels,
  themeOverridesSchema,
  token,
} from "../theme/schema";
import { validId, type Id, inlineTypes } from "./ids";

export { brandThemeSchema };
export const maxSourceBytes = 1024 * 1024;
export const byteLength = (value: string) =>
  new TextEncoder().encode(value).byteLength;
export function withinLimits(input: unknown) {
  try {
    if (byteLength(JSON.stringify(input)) > maxSourceBytes) return false;
    let count = 0,
      blocks = 0;
    const stack = [{ node: input, depth: 0 }];
    while (stack.length) {
      const { node, depth } = stack.pop()!;
      if (depth > 16 || ++count > 10000 || !node || typeof node !== "object")
        return false;
      if (
        depth &&
        "type" in node &&
        typeof node.type === "string" &&
        !inlineTypes.has(node.type) &&
        ++blocks > 2000
      )
        return false;
      if ("content" in node) {
        if (!Array.isArray(node.content) || node.content.length > 10000)
          return false;
        for (const child of node.content)
          stack.push({ node: child, depth: depth + 1 });
      }
    }
    return true;
  } catch {
    return false;
  }
}
const url = z.string().max(4096);
const nullable = z.string().nullable().default(null);
const markSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.enum(["bold", "italic", "underline", "strike", "code"]) })
    .strict(),
  z
    .object({
      type: z.literal("link"),
      attrs: z
        .object({
          href: url,
          target: z.enum(["_blank", "_self"]).nullable().default(null),
          rel: nullable,
          class: nullable,
          title: nullable,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("textStyle"),
      attrs: z
        .object({
          color: paint.nullable().default(null),
          token: token.nullish(),
          fontSize: pixels(10, 72).nullish(),
          fontWeight: z.number().min(100).max(900).multipleOf(100).nullish(),
        })
        .strict(),
    })
    .strict(),
]);
export type Mark = z.infer<typeof markSchema>;
const marks = z
  .array(markSchema)
  .max(7)
  .refine(
    (list) =>
      new Set(list.map((m) => m.type)).size === list.length &&
      !(list.length > 1 && list.some((m) => m.type === "code")),
  )
  .optional();
const blockId = z.custom<Id>(validId);
const align = alignment.default("left");
const textAlign = z
  .enum(["left", "right", "center", "justify"])
  .nullable()
  .default(null);
const content = z.array(z.unknown()).min(1);
const inline = z.array(z.unknown()).default([]);
const image = {
  blockId,
  src: url,
  alt: nullable,
  title: nullable,
  alignment: alignment.default("center"),
  externalLink: url.nullable().default(null),
  width: pixels(1, 8192).nullable().default(null),
  height: pixels(1, 8192).nullable().default(null),
  borderWidth: pixels(0, 12).default(0),
  borderRadius: pixels(0, 100).default(0),
  borderColor: paint.default("#000000"),
  darkSrc: url.optional(),
  bytes: z.number().int().nonnegative().optional(),
  intrinsicWidth: pixels(1, 8192).optional(),
};
const social = z
  .object({
    network: z.enum([
      "website",
      "linkedin",
      "github",
      "x",
      "instagram",
      "youtube",
      "facebook",
    ]),
    url,
    label: z.string().max(120),
  })
  .strict();
function container<T extends string, A extends z.ZodRawShape>(
  type: T,
  attrs: A,
  children: typeof inline | typeof content = content,
) {
  return z
    .object({
      type: z.literal(type),
      attrs: z.object({ ...attrs, blockId }).strict(),
      content: children,
    })
    .strict();
}
const nodeSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("text"), text: z.string().min(1), marks })
    .strict(),
  z
    .object({
      type: z.literal("variable"),
      attrs: z
        .object({
          id: z.string().trim().min(1).max(4096),
          name: nullable,
          fallback: nullable,
        })
        .strict(),
      marks,
    })
    .strict(),
  z.object({ type: z.literal("hardBreak"), marks }).strict(),
  container("paragraph", { textAlign }, inline),
  container(
    "heading",
    { textAlign, level: z.union([z.literal(1), z.literal(2), z.literal(3)]) },
    inline,
  ),
  container("codeBlock", { language: nullable }, inline),
  container("blockquote", {}),
  container("listItem", {}),
  container("bulletList", {}),
  container("orderedList", {
    start: z.number().int().positive().default(1),
    type: z.enum(["1", "a", "A", "i", "I"]).nullish(),
  }),
  container("taskList", {}),
  container("taskItem", { checked: z.boolean() }),
  container("columns", {
    ratio: z.enum(["50/50", "33/67", "67/33", "33/33/33"]),
    gap: pixels(0, 40),
    stackOnMobile: z.literal(true),
  }),
  container("column", {}),
  container("unsubscribeFooter", {
    component: z.literal("unsubscribeFooter").default("unsubscribeFooter"),
  }),
  container("callout", {
    tone: z.enum(["info", "success", "warning"]),
    background: paint.optional(),
    borderColor: paint.optional(),
  }),
  z
    .object({
      type: z.literal("button"),
      attrs: button
        .partial()
        .extend({
          blockId,
          component: z.literal("button").default("button"),
          text: z.string(),
          url,
          width: pixels(1, 8192).optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("horizontalRule"),
      attrs: z.object({ blockId }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("spacer"),
      attrs: z.object({ blockId, height: pixels(1, 256) }).strict(),
    })
    .strict(),
  z
    .object({ type: z.literal("image"), attrs: z.object(image).strict() })
    .strict(),
  z
    .object({
      type: z.literal("logo"),
      attrs: z
        .object({
          ...image,
          src: url.optional(),
          size: z.enum(["sm", "md", "lg"]).optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("socialLinks"),
      attrs: z
        .object({
          blockId,
          alignment: align,
          links: z.array(social).min(1).max(8),
        })
        .strict(),
    })
    .strict(),
]);
interface Children {
  content: VisualNode[];
}
type Tree<N> = N extends { content: unknown[] }
  ? Omit<N, "content"> & Children
  : N;
export type VisualNode = Tree<z.infer<typeof nodeSchema>>;
export type Block = Exclude<
  VisualNode,
  {
    type:
      "text" | "hardBreak" | "variable" | "column" | "listItem" | "taskItem";
  }
>;
const lists = ["bulletList", "orderedList", "taskList"];
export function validChild(parent: string, type: string, legacy = false) {
  switch (parent) {
    case "paragraph":
    case "heading":
      return inlineTypes.has(type);
    case "codeBlock":
      return type === "text";
    case "columns":
      return type === "column";
    case "bulletList":
    case "orderedList":
      return type === "listItem";
    case "taskList":
      return type === "taskItem";
    case "unsubscribeFooter":
      return type === "paragraph" || (legacy && inlineTypes.has(type));
    case "doc":
    case "column":
    case "listItem":
    case "taskItem":
    case "callout":
    case "blockquote":
      return (
        !inlineTypes.has(type) &&
        !["listItem", "taskItem", "column", "doc"].includes(type) &&
        (legacy ||
          parent === "doc" ||
          !["columns", "unsubscribeFooter"].includes(type))
      );
    default:
      return false;
  }
}
const root = z
  .object({
    schemaVersion: z.literal(2),
    sourceKind: z.literal("visual"),
    rendererVersion: z.union([z.literal(1), z.literal(2)]),
    type: z.literal("doc"),
    theme: z
      .object({ base: brandThemeSchema, overrides: themeOverridesSchema })
      .strict(),
    content,
  })
  .strict();
export const visualDocumentSchema = z
  .unknown()
  .refine(withinLimits, "Document limit exceeded")
  .pipe(root)
  .transform((doc, ctx) => {
    const ids = new Set<string>();
    let footer = false,
      failed = false;
    function parse(
      input: unknown,
      parents: string[],
      path: (string | number)[],
    ): VisualNode {
      function fail(message: string) {
        if (!failed) ctx.addIssue({ code: "custom", path, message });
        failed = true;
        return z.NEVER;
      }
      if (failed) return z.NEVER;
      const parsed = nodeSchema.safeParse(input);
      if (!parsed.success) return fail("Invalid or unsupported node");
      const n = parsed.data;
      const parent = parents[parents.length - 1]!;
      if (
        !validChild(parent, n.type) ||
        (parent === "codeBlock" && n.type === "text" && n.marks)
      )
        return fail("Invalid child");
      if ("attrs" in n && "blockId" in n.attrs) {
        if (ids.has(n.attrs.blockId)) return fail("Duplicate block ID");
        ids.add(n.attrs.blockId);
      }
      if (n.type === "unsubscribeFooter") {
        if (footer) return fail("Duplicate footer");
        footer = true;
      }
      if (
        doc.rendererVersion === 1 &&
        ["callout", "columns", "socialLinks"].includes(n.type)
      )
        return fail("Unsupported classic block");
      if (
        n.type === "columns" &&
        n.content.length !== (n.attrs.ratio === "33/33/33" ? 3 : 2)
      )
        return fail("Invalid column count");
      if (n.type === "callout" && parents.includes("callout"))
        return fail("Nested callout");
      if (
        lists.includes(n.type) &&
        parents.filter((p) => lists.includes(p)).length >= 4
      )
        return fail("Too many list levels");
      if (!("content" in n)) return n;
      const children = n.content.map((child, i) =>
        parse(child, [...parents, n.type], [...path, "content", i]),
      );
      if (
        (n.type === "listItem" || n.type === "taskItem") &&
        children[0]?.type !== "paragraph"
      )
        return fail("Expected paragraph");
      return { ...n, content: children };
    }
    return {
      ...doc,
      content: doc.content.map((n, i) =>
        parse(n, ["doc"], ["content", i]),
      ) as Block[],
    };
  });
export type VisualDocument = z.infer<typeof visualDocumentSchema>;
export const rawSchema = z
  .object({
    schemaVersion: z.literal(2),
    sourceKind: z.literal("html"),
    html: z.string().refine((s) => byteLength(s) <= maxSourceBytes),
  })
  .strict();
export const sourceSchema = z.union([rawSchema, visualDocumentSchema]);
export type Source = z.infer<typeof sourceSchema>;
