import type { JSONContent } from "@tiptap/core";
import { LegacyRenderer, type EmailRendererOption } from "./render/legacy";
import { renderEmailDocument } from "./render";
import { isLegacyDocument, type ReadableSource } from "./document/validate";

export { renderEmailDocument };
export type {
  RenderConfig,
  ThemeOptions,
  MarkType,
  AllowedSpacers,
  VariableFormatter,
} from "./render/legacy";

// Compatibility API for callers that only consume HTML.
export class EmailRenderer extends LegacyRenderer {
  constructor(
    private readonly doc: JSONContent = { type: "doc", content: [] },
    private readonly defaults: EmailRendererOption = {},
  ) {
    super(doc, defaults);
  }
  override async render(options?: EmailRendererOption) {
    if (this.doc.schemaVersion === undefined) {
      if (!isLegacyDocument(this.doc)) throw Error("Invalid email document");
      return super.render(options);
    }
    const config = { ...this.defaults, ...options };
    const campaign = this.doc.content?.some(
      (n) => n.type === "unsubscribeFooter",
    );
    const values = new Map(
      Object.entries({ ...config.variableValues, ...config.linkValues }),
    );
    const result = await renderEmailDocument(
      this.doc as ReadableSource,
      {
        purpose: config.shouldReplaceVariableValues ? "delivery" : "cache",
        kind: campaign ? "campaign" : "template",
        subject: "",
        previewText: null,
        values,
        allowedKeys: [...values.keys()],
        actions: {
          unsubscribe:
            values.get("{{usesend_unsubscribe_url}}") ??
            values.get("{{unsend_unsubscribe_url}}") ??
            undefined,
        },
      },
      { addPreview: (html) => html, toText: () => "" },
    );
    if (!result.ok) throw Error("Invalid email document");
    return result.value.html;
  }
}
