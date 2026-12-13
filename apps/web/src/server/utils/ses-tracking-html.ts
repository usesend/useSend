import { Parser } from "htmlparser2";
import { isUnsubscribeLink } from "~/server/utils/unsubscribe-link";

/**
 * SES wraps tracked links unless the anchor has `ses:no-track` (see SES metrics FAQ).
 * Apply to unsubscribe / preference URLs so opt-outs are not counted as engagement clicks.
 *
 * @see https://docs.aws.amazon.com/ses/latest/dg/faqs-metrics.html
 */
export function addSesNoTrackToUnsubscribeLinks(html: string): string {
  if (!/unsubscribe/i.test(html)) {
    return html;
  }

  // Insert at source offsets so we never reserialize the sender's HTML.
  let output = "";
  let cursor = 0;
  const parser = new Parser({
    onopentag(name, attributes) {
      if (
        name !== "a" ||
        "ses:no-track" in attributes ||
        !isUnsubscribeLink(attributes.href)
      ) {
        return;
      }
      const afterTagName = parser.startIndex + 2;
      output += html.slice(cursor, afterTagName) + " ses:no-track";
      cursor = afterTagName;
    },
  });
  parser.end(html);
  return output + html.slice(cursor);
}
