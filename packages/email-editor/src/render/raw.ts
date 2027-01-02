import { Parser } from "htmlparser2";
import {
  type Bindings,
  replaceTokens,
  safeUrl,
  maxRenderedBytes,
} from "../document/variables";

function escape(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Apply edits at parser offsets so unaffected attributes, entities, comments,
// whitespace and even the doctype survive byte for byte.
export function renderRaw(html: string, b?: Bindings) {
  if (!b) return html;
  let cursor = 0,
    result = "";
  const stack: string[] = [];
  function edit(start: number, original: string, replacement: string) {
    if (original === replacement) return;
    if (
      start < cursor ||
      result.length + start - cursor + replacement.length > maxRenderedBytes
    )
      throw Error("Invalid expansion");
    result += html.slice(cursor, start) + replacement;
    cursor = start + original.length;
  }
  const text = (s: string) =>
    replaceTokens(s, (t) => {
      const value = b.value(t.key, t.fallback, t.raw);
      return value === t.raw ? t.raw : escape(value);
    });
  const parser = new Parser(
    {
      onopentag(name) {
        stack.push(name);
      },
      onclosetag() {
        stack.pop();
      },
      ontext(s) {
        if (
          s.includes("{{") &&
          !stack.some((name) =>
            ["script", "style", "code", "pre"].includes(name),
          )
        )
          edit(parser.startIndex, s, text(s));
      },
      onattribute(name, s, quote) {
        if (!s.includes("{{")) return;
        if (!quote || !["src", "alt", "title", "href"].includes(name))
          throw Error("Unsupported binding");
        const start = html.indexOf(quote, parser.startIndex) + 1;
        if (name === "href" || name === "src") {
          const dest = b.destination(s);
          if (!safeUrl(dest, name === "src"))
            throw Error("Invalid destination");
          edit(start, s, escape(dest.replaceAll("&amp;", "&")));
        } else edit(start, s, text(s));
      },
    },
    { decodeEntities: false },
  );
  parser.end(html);
  return result + html.slice(cursor);
}
