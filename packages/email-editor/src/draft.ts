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
    const schema = getSchema(extensions({}));
    const node = schema.nodeFromJSON(doc);
    if (node.childCount) node.check();
    // Older editors persisted local previews. Leave an editable line in
    // their place and keep the exact source available for recovery.
    let repaired = false;
    const replacePreview = (child: JSONContent): JSONContent => {
      if (child.type === "image" && /^\s*blob:/i.test(child.attrs?.src)) {
        repaired = true;
        return { type: "paragraph" };
      }
      if (child.content) child.content = child.content.map(replacePreview);
      return child;
    };
    replacePreview(doc);
    if (repaired) {
      schema.nodeFromJSON(doc).check();
      return { kind: "visual", content: doc, original: content } as const;
    }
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
