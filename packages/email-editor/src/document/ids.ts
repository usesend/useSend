import { nanoid } from "nanoid";
import type { JSONContent } from "@tiptap/core";

export type Id = `blk_${string}`;
export const validId = (value: unknown): value is Id =>
  typeof value === "string" && /^blk_[A-Za-z0-9_-]{21}$/.test(value);
export const newBlockId = (): Id => `blk_${nanoid(21)}`;
export const inlineTypes = new Set(["text", "hardBreak", "variable"]);
export function isAddressable(node: JSONContent) {
  return !!node.type && node.type !== "doc" && !inlineTypes.has(node.type);
}
export function remintBlockIds<T extends JSONContent>(node: T): T {
  return {
    ...node,
    ...(isAddressable(node)
      ? { attrs: { ...node.attrs, blockId: newBlockId() } }
      : {}),
    ...(node.content ? { content: node.content.map(remintBlockIds) } : {}),
  };
}
