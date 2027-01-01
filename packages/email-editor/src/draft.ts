import { getSchema, JSONContent } from "@tiptap/core";
import { extensions } from "./extensions";
import { mapFooters } from "./extensions/UnsubsubscribeExtension";

export function readDraft(content: string | null, html?: string | null) {
  if (!content) {
    if (html) return { kind: "html", html } as const;
    return { kind: "visual", content: undefined } as const;
  }
  try {
    const parsed: JSONContent = JSON.parse(content);
    if (parsed.type !== "doc") throw new Error();
    const doc = mapFooters(parsed, "read");
    const node = getSchema(extensions({})).nodeFromJSON(doc);
    if (node.childCount) node.check();
    node.descendants((child) => {
      if (child.type.name === "image" && /^\s*blob:/i.test(child.attrs.src))
        throw new Error();
    });
    return {
      kind: "visual",
      content: node.childCount ? doc : undefined,
    } as const;
  } catch {
    return { kind: "recovery", original: content } as const;
  }
}

export function serializeDraft(doc: JSONContent) {
  return JSON.stringify(mapFooters(doc, "write"));
}
