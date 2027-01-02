import { Parser } from "htmlparser2";
import { compile } from "html-to-text";

export const toEmailText = compile({
  selectors: [
    { selector: "div[data-usesend-preview]", format: "skip" },
    { selector: "img", format: "skip" },
  ],
});

export function escapeHtml(input: string) {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function addCampaignPreview(html: string, previewText?: string) {
  if (!previewText?.trim()) return html;

  // Preserve the original markup. For HTML fragments, prepend the preview.
  let bodyStart = 0;
  const parser = new Parser({
    onopentag(name) {
      if (name === "body") {
        bodyStart = parser.endIndex + 1;
        parser.pause();
      }
    },
  });
  parser.end(html);
  // Match jsx-email's Preview padding so inbox snippets don't include body text.
  const padding = "\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff".repeat(
    Math.max(0, 150 - previewText.length),
  );
  const preview = `<div data-usesend-preview="" style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(previewText)}${padding}</div>`;
  return html.slice(0, bodyStart) + preview + html.slice(bodyStart);
}

export function toPlainHtml(text: string) {
  return `<pre style="font-family: inherit; white-space: pre-wrap; margin: 0;">${escapeHtml(text)}</pre>`;
}
