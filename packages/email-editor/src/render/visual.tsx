import { Fragment, type ReactNode, type CSSProperties } from "react";
import { Body, Head, Html, Raw, render } from "jsx-email";
import {
  byteLength,
  type VisualDocument,
  type VisualNode,
  type Mark,
} from "../document/schema";
import type { Id } from "../document/ids";
import { maxRenderedBytes, type Bindings } from "../document/variables";
import { columnWidths, fonts, typography } from "../theme/tokens";
import { resolveTheme } from "../theme/resolve";
import type { Checks } from "./checks";

const table = {
  role: "presentation",
  width: "100%",
  cellPadding: 0,
  cellSpacing: 0,
};
const mso = (content: string) => (
  <Raw content={`<!--[if mso]>${content}<![endif]-->`} />
);
// Bindings in an MSO comment need both XML escaping and comment safety.
const xml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll("-", "&#45;");
function gap(previous?: VisualNode, next?: VisualNode) {
  if (!previous || previous.type === "spacer" || next?.type === "spacer")
    return 0;
  switch (previous.type) {
    case "heading":
      return typography.headingGap;
    case "image":
    case "logo":
    case "horizontalRule":
      return typography.imageGap;
    case "taskItem":
    case "listItem":
      return typography.itemGap;
    default:
      return next?.type === "horizontalRule"
        ? typography.imageGap
        : typography.gap;
  }
}
export function renderVisual(doc: VisualDocument, b: Bindings, checks: Checks) {
  // Count each use of inherited fields and resolved values before jsx-email
  // serializes the tree. The final byte check also covers layout markup.
  let remaining = maxRenderedBytes;
  function reserve(
    value: string,
    context: "text" | "attribute" | "xml" = "text",
  ) {
    remaining -= byteLength(value);
    for (let i = 0; i < value.length && remaining >= 0; i++) {
      if (value[i] === "&") remaining -= 4;
      if (value[i] === "<") remaining -= 3;
      if (context !== "text" && value[i] === '"') remaining -= 5;
      if (context === "xml") {
        if (value[i] === ">") remaining -= 3;
        if (value[i] === "'") remaining -= 5;
        if (value[i] === "-") remaining -= 4;
      }
    }
    if (remaining < 0) throw Error("Expansion limit exceeded");
    return value;
  }
  const t = resolveTheme(doc.theme.base, doc.theme.overrides);
  const styled = t.layout === "styled";
  const gutter = styled ? t.card.paddingX : typography.mobileGutter;
  const styles = `*{box-sizing:border-box}a{word-break:break-word}.col{vertical-align:top;display:inline-block}@media(max-width:480px){.col{width:100%!important;display:block!important;padding:0 0 16px!important}.col:last-child{padding-bottom:0!important}.card{padding-left:${Math.min(16, gutter)}px!important;padding-right:${Math.min(16, gutter)}px!important}}`;
  function copy(s: string, id: Id, attribute = false) {
    checks.variables(s, id);
    return reserve(b.replace(s), attribute ? "attribute" : "text");
  }
  function link(s: string, id: Id, webOnly = false, image = false) {
    checks.variables(s, id);
    return checks.link(
      reserve(b.destination(s), "attribute"),
      id,
      webOnly,
      image,
    );
  }
  function mark(part: ReactNode, m: Mark, id: Id): ReactNode {
    switch (m.type) {
      case "bold":
        return <strong>{part}</strong>;
      case "italic":
        return <em>{part}</em>;
      case "underline":
        return <u>{part}</u>;
      case "strike":
        return <s>{part}</s>;
      case "code":
        return (
          <code
            style={{
              fontFamily: fonts.mono,
              backgroundColor: t.colors.codeBackground,
              color: t.colors.codeText,
            }}
          >
            {part}
          </code>
        );
      case "link": {
        const { href, title, rel, target, class: className } = m.attrs;
        return (
          <a
            href={link(href, id)}
            target={target ?? undefined}
            rel={rel ?? undefined}
            className={className ?? undefined}
            title={title ? copy(title, id, true) : undefined}
            style={{ color: t.colors.link }}
          >
            {part}
          </a>
        );
      }
      case "textStyle": {
        const { color, token, fontSize, fontWeight } = m.attrs;
        return (
          <span
            style={{
              color: token
                ? t.tokens[token]
                : color
                  ? t.paint(color)
                  : undefined,
              fontSize: fontSize ?? undefined,
              fontWeight: fontWeight ?? undefined,
            }}
          >
            {part}
          </span>
        );
      }
    }
  }
  function children(
    parent: VisualDocument | Extract<VisualNode, { content: VisualNode[] }>,
    width: number,
  ): ReactNode {
    return parent.content.map((child, i, all) => {
      const id =
        "attrs" in child && "blockId" in child.attrs
          ? child.attrs.blockId
          : parent.type !== "doc"
            ? parent.attrs.blockId
            : null;
      if (!id) throw Error("Missing block ID");
      const margin =
        parent.type === "unsubscribeFooter" ? 0 : gap(all[i - 1], child);
      return (
        <Fragment key={"attrs" in child && "blockId" in child.attrs ? id : i}>
          {block(child, id, Math.max(1, width), margin, parent.type, i)}
        </Fragment>
      );
    });
  }
  function block(
    n: VisualNode,
    id: Id,
    width: number,
    space: number,
    parent: string,
    index: number,
  ): ReactNode {
    const margin = `${space}px 0 0`;
    switch (n.type) {
      case "text":
      case "hardBreak":
      case "variable": {
        let content: ReactNode;
        if (n.type === "variable") {
          const { id: key, fallback } = n.attrs;
          checks.variables(
            `{{${key}${fallback != null ? `,fallback=${fallback}` : ""}}}`,
            id,
          );
          content = reserve(b.value(key, fallback));
        } else content = n.type === "text" ? copy(n.text, id) : <br />;
        return (
          n.marks?.reduce<ReactNode>((part, m) => mark(part, m, id), content) ??
          content
        );
      }
      case "paragraph":
        if (
          !index &&
          (parent === "listItem" || parent === "taskItem") &&
          !n.attrs.textAlign
        )
          return children(n, width);
        return (
          <p style={{ margin, textAlign: n.attrs.textAlign ?? undefined }}>
            {n.content.length ? children(n, width) : "\u00a0"}
          </p>
        );
      case "heading": {
        const Tag = (["h1", "h2", "h3"] as const)[n.attrs.level - 1]!;
        return (
          <Tag
            style={{
              margin,
              textAlign: n.attrs.textAlign ?? undefined,
              fontFamily: fonts[t.font.heading],
              color: t.colors.heading,
              ...typography.headings[n.attrs.level - 1],
            }}
          >
            {children(n, width)}
          </Tag>
        );
      }
      case "blockquote":
        return (
          <blockquote
            style={{
              margin,
              paddingLeft: 16,
              borderLeft: `3px solid ${t.colors.muted}`,
            }}
          >
            {children(n, width - 19)}
          </blockquote>
        );
      case "codeBlock":
        return (
          <pre
            style={{
              margin,
              whiteSpace: "pre-wrap",
              color: t.colors.codeText,
              background: t.colors.codeBackground,
              fontFamily: fonts.mono,
              padding: 14,
            }}
          >
            <code>
              {n.content
                .map((c) => (c.type === "text" ? reserve(c.text) : ""))
                .join("")}
            </code>
          </pre>
        );
      case "orderedList":
        return (
          <ol
            type={n.attrs.type ?? undefined}
            start={n.attrs.start}
            style={{ margin, paddingLeft: 24 }}
          >
            {children(n, width - 24)}
          </ol>
        );
      case "bulletList":
      case "taskList":
        return (
          <ul
            style={{
              margin,
              paddingLeft: 24,
              listStyle: n.type === "taskList" ? "none" : undefined,
            }}
          >
            {children(n, width - 24)}
          </ul>
        );
      case "taskItem":
      case "listItem":
        return (
          <li style={{ margin }}>
            {n.type === "taskItem" ? (n.attrs.checked ? "[x] " : "[ ] ") : null}
            {children(n, width)}
          </li>
        );
      case "horizontalRule":
        return (
          <hr
            style={{
              margin,
              border: 0,
              borderTop: `2px solid ${t.colors.rule}`,
            }}
          />
        );
      case "unsubscribeFooter":
        return (
          <div style={{ margin, color: t.colors.muted, ...typography.footer }}>
            {children(n, width)}
          </div>
        );
      case "socialLinks":
        return (
          <div style={{ margin, textAlign: n.attrs.alignment }}>
            {n.attrs.links.map((item, i) => {
              const label = copy(item.label, id);
              if (!label.trim())
                checks.add(
                  "links",
                  "CTA_TEXT",
                  "Add a label to this social link.",
                  id,
                );
              return (
                <a
                  key={i}
                  href={link(item.url, id, true)}
                  style={{ margin: "0 8px", color: t.colors.link }}
                >
                  {label}
                </a>
              );
            })}
          </div>
        );
      case "image":
      case "logo": {
        const a = n.attrs;
        const logo = n.type === "logo" ? t.logo : null;
        const src = link(a.src ?? logo?.light ?? "", id, true, true);
        const alt = a.alt ?? logo?.alt;
        const label = alt != null ? copy(alt, id, true) : undefined;
        checks.alt(label, !!a.externalLink, id);
        const size =
          n.type === "logo" && n.attrs.size
            ? { sm: 40, md: 48, lg: 64 }[n.attrs.size]
            : undefined;
        const w = Math.min(width, a.width ?? size ?? logo?.width ?? width);
        const image = (
          <img
            src={src}
            alt={label}
            title={a.title ? copy(a.title, id, true) : undefined}
            width={w}
            style={{
              width: `${w}px`,
              height: "auto",
              maxWidth: "100%",
              borderRadius: a.borderRadius,
              border: `${a.borderWidth}px solid ${t.paint(a.borderColor)}`,
            }}
          />
        );
        return (
          <div style={{ margin, lineHeight: "0px", textAlign: a.alignment }}>
            {a.externalLink ? (
              <a href={link(a.externalLink, id)}>{image}</a>
            ) : (
              image
            )}
          </div>
        );
      }
      case "button": {
        const a = { ...t.button, ...n.attrs };
        const { alignment, paddingX, paddingY, borderRadius, borderWidth } = a;
        const href = link(a.url, id),
          label = copy(a.text, id);
        if (!label.trim())
          checks.add("links", "CTA_TEXT", "Add a button label.", id);
        const h = 20 + 2 * (paddingY + borderWidth);
        const w = Math.min(
          width,
          a.width ?? Math.ceil(label.length * 8.5 + 2 * paddingX + 8),
        );
        const style: CSSProperties = {
          display: "inline-block",
          boxSizing: "border-box",
          maxWidth: "100%",
          textAlign: "center",
          width: a.width ? w : undefined,
          backgroundColor: t.paint(a.buttonColor),
          color: t.paint(a.textColor),
          borderColor: t.paint(a.borderColor),
          borderRadius: `${borderRadius}px`,
          borderWidth: `${borderWidth}px`,
          borderStyle: "solid",
          padding: `${paddingY}px ${paddingX}px`,
          fontSize: 15,
          lineHeight: "20px",
          fontWeight: 600,
          textDecoration: "none",
        };
        const arc = Math.min(100, Math.round((200 * borderRadius) / h));
        const vml =
          href &&
          `<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${xml(reserve(href, "xml"))}" style="height:${h}px;width:${w}px;v-text-anchor:middle" arcsize="${arc}%" stroke="${borderWidth ? "t" : "f"}" strokeweight="${style.borderWidth}" strokecolor="${style.borderColor}" fillcolor="${style.backgroundColor}"><w:anchorlock/><center style="font:bold 15px Arial;color:${style.color}">${xml(reserve(label, "xml"))}</center></v:roundrect>`;
        return (
          <table {...table} style={{ margin }}>
            <tbody>
              <tr>
                <td align={alignment} style={{ textAlign: alignment }}>
                  {vml && mso(vml)}
                  {href && <Raw content="<!--[if !mso]><!-->" />}
                  <a style={style} href={href}>
                    {label}
                  </a>
                  {href && <Raw content="<!--<![endif]-->" />}
                </td>
              </tr>
            </tbody>
          </table>
        );
      }
      case "spacer":
        return (
          <table {...table}>
            <tbody>
              <tr>
                <td
                  height={n.attrs.height}
                  style={
                    {
                      fontSize: 0,
                      lineHeight: 0,
                      msoLineHeightRule: "exactly",
                    } as CSSProperties
                  }
                >
                  {"\u00a0"}
                </td>
              </tr>
            </tbody>
          </table>
        );
      case "callout": {
        const { background, borderColor, tone } = n.attrs;
        const accent = {
          info: t.tokens.brand,
          success: "#15803d",
          warning: "#b45309",
        }[tone];
        return (
          <table {...table} style={{ margin }}>
            <tbody>
              <tr>
                <td
                  style={{
                    padding: 16,
                    borderLeft: `4px solid ${borderColor ? t.paint(borderColor) : accent}`,
                    backgroundColor: background
                      ? t.paint(background)
                      : t.colors.canvas,
                  }}
                >
                  {children(n, width - 36)}
                </td>
              </tr>
            </tbody>
          </table>
        );
      }
      case "column":
        return children(n, width);
      case "columns": {
        const widths = columnWidths(n.attrs.ratio, width, n.attrs.gap);
        return (
          <div style={{ margin, fontSize: 0 }}>
            {mso(
              `<table role="presentation" width="${width}" cellpadding="0" cellspacing="0"><tr>`,
            )}
            {n.content.map((child, i) => {
              if (child.type !== "column") throw Error("Invalid column");
              const w = widths[i]!,
                right = i === widths.length - 1 ? 0 : n.attrs.gap;
              return (
                <Fragment key={child.attrs.blockId}>
                  {mso(`<td valign="top" width="${w}">`)}
                  <div
                    className="col"
                    style={{
                      width: `${(100 * (w + right)) / width}%`,
                      paddingRight: right,
                      fontSize: t.font.size,
                      boxSizing: "border-box",
                    }}
                  >
                    {children(child, w)}
                  </div>
                  {mso(`</td>${right ? `<td width="${right}"></td>` : ""}`)}
                </Fragment>
              );
            })}
            {mso("</tr></table>")}
          </div>
        );
      }
      default:
        n satisfies never;
        throw Error("Unsupported node");
    }
  }
  return render(
    <Html>
      <Head>
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <style>{styles}</style>
      </Head>
      <Body
        style={{
          margin: 0,
          backgroundColor: styled ? t.colors.canvas : undefined,
        }}
      >
        <div
          className="card"
          style={{
            margin: styled ? "0 auto" : "0",
            maxWidth: styled ? t.card.width : undefined,
            padding: `${styled ? t.card.paddingY : gutter}px ${gutter}px`,
            borderRadius: styled ? t.card.radius : undefined,
            fontFamily: fonts[t.font.body],
            fontSize: t.font.size,
            lineHeight: t.font.lineHeight,
            color: t.colors.text,
            backgroundColor: styled ? t.colors.card : undefined,
            overflowWrap: "anywhere",
          }}
        >
          {children(doc, t.card.width - 2 * gutter)}
        </div>
      </Body>
    </Html>,
  );
}
