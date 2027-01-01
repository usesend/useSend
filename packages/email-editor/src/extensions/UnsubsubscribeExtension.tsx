import { JSONContent, mergeAttributes, Node } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";

import { UnsubscribeFooterComponent } from "../nodes/unsubscribe-footer";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    unsubscribeFooter: {
      setUnsubscribeFooter: () => ReturnType;
    };
  }
}

export const UnsubscribeFooterExtension = Node.create({
  name: "unsubscribeFooter",
  group: "block",
  content: "inline*",

  addAttributes() {
    return {
      component: {
        default: "unsubscribeFooter",
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: `unsub`,
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "unsub",
      mergeAttributes(
        {
          "data-unsend-component": "unsubscribeFooter",
          class: "footer",
          contenteditable: "true",
        },
        HTMLAttributes
      ),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(UnsubscribeFooterComponent);
  },
});

// ProseMirror cannot mix inline and block content in a single node spec.
// The second node name is private to the editor, never a storage type.
export const WrappedFooter = UnsubscribeFooterExtension.extend({
  name: "wrappedFooter",
  content: "paragraph+",
  isolating: true,
  parseHTML() {
    return [
      {
        tag: "unsub",
        priority: 51,
        getAttrs: (element) =>
          element.querySelector(":scope > p") ? {} : false,
      },
    ];
  },
});

export function mapFooters(
  node: JSONContent,
  direction: "read" | "write"
): JSONContent {
  if (!node.content) return node;
  let type = node.type;
  if (
    direction === "read" &&
    type === "unsubscribeFooter" &&
    node.content[0]?.type === "paragraph"
  ) {
    type = WrappedFooter.name;
  } else if (direction === "write" && type === WrappedFooter.name) {
    type = "unsubscribeFooter";
  }
  return {
    ...node,
    type,
    content: node.content.map((child) => mapFooters(child, direction)),
  };
}
