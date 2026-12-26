import { Parser } from "htmlparser2";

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
  const preview = `<div data-usesend-preview="" style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(previewText)}</div>`;
  return html.slice(0, bodyStart) + preview + html.slice(bodyStart);
}

export function toPlainHtml(text: string) {
  return `<pre style="font-family: inherit; white-space: pre-wrap; margin: 0;">${escapeHtml(text)}</pre>`;
}
