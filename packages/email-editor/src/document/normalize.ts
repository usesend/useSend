import { createHash } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { isAddressable, validId, inlineTypes } from "./ids";
import { withinLimits, visualDocumentSchema } from "./schema";
import { classicTheme } from "../theme/tokens";

export type Identity = {
  teamId: number | string;
  kind: "campaign" | "template" | "doubleOptIn";
  draftId: string;
};

// Server only. Reserve existing IDs before visiting any of the missing ones.
export function backfillBlockIds(doc: JSONContent, ref: Identity) {
  if (!withinLimits(doc)) throw Error("Document limit exceeded");
  const ids = new Set<string>();
  function reserve(n: JSONContent) {
    if (validId(n.attrs?.blockId)) ids.add(n.attrs.blockId);
    n.content?.forEach(reserve);
  }
  reserve(doc);
  const kept = new Set<string>();
  function walk(n: JSONContent, path: number[]): JSONContent {
    const result = { ...n };
    if (isAddressable(n)) {
      let id = n.attrs?.blockId;
      if (!validId(id) || kept.has(id)) {
        let salt = 0;
        do {
          const seed = JSON.stringify([
            "usesend:block:1",
            ref.teamId,
            ref.kind,
            ref.draftId,
            path,
            n.type,
            salt++,
          ]);
          id =
            "blk_" +
            createHash("sha256").update(seed).digest("base64url").slice(0, 21);
        } while (ids.has(id));
        ids.add(id);
      }
      kept.add(id);
      result.attrs = { ...n.attrs, blockId: id };
    }
    if (n.content)
      result.content = n.content.map((child, i) => walk(child, [...path, i]));
    return result;
  }
  return walk(doc, []);
}

// An upgrade candidate only. Classic delivery always reads the original tree.
export function normalizeLegacyDocument(doc: JSONContent, ref: Identity) {
  const copy = backfillBlockIds(doc, ref);
  function normalize(n: JSONContent) {
    const attrs = n.attrs;
    if (n.type === "unsubscribeFooter") {
      const children: JSONContent[] = [];
      let run: JSONContent[] | undefined;
      for (const child of n.content ?? []) {
        if (inlineTypes.has(child.type ?? "")) {
          if (!run) {
            run = [];
            children.push({ type: "paragraph", content: run });
          }
          run.push(child);
        } else {
          run = undefined;
          children.push(child);
        }
      }
      n.content = children.length ? children : [{ type: "paragraph" }];
    }
    if (attrs && n.type === "spacer")
      attrs.height =
        new Map([
          ["sm", 8],
          ["md", 16],
          ["lg", 32],
          ["xl", 64],
        ]).get(attrs.height) ?? attrs.height;
    if (attrs && n.type === "logo") {
      n.type = "image";
      attrs.width =
        new Map([
          ["sm", 40],
          ["md", 48],
          ["lg", 64],
        ]).get(attrs.size) ?? attrs.size;
      delete attrs.size;
    }
    if (attrs && n.type === "image") {
      if (attrs.width === "auto") attrs.width = null;
      if (attrs.height === "auto") attrs.height = null;
    }
    if (attrs && n.type === "heading") attrs.level = Number(attrs.level);
    n.content?.forEach(normalize);
  }
  normalize(copy);
  return visualDocumentSchema.parse({
    ...backfillBlockIds(copy, ref),
    schemaVersion: 2,
    sourceKind: "visual",
    rendererVersion: 1,
    theme: { base: classicTheme, overrides: {} },
  });
}
