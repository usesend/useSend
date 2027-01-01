import { NodeViewWrapper, NodeViewContent } from "@tiptap/react";

export function UnsubscribeFooterComponent() {
  return (
    <NodeViewWrapper
      className="react-component footer"
      data-unsend-component="unsubscribeFooter"
      draggable="true"
      data-drag-handle=""
    >
      <NodeViewContent className="content" />
    </NodeViewWrapper>
  );
}
