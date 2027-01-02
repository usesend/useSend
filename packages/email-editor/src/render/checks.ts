import { Parser } from "htmlparser2";
import type { Id } from "../document/ids";
import {
  contactKey,
  extractVariables,
  unsubscribeKey,
  confirmationKey,
  type Context,
  safeUrl,
} from "../document/variables";

export const checkNames = {
  inbox: "Subject & preview text",
  unsubscribe: "Unsubscribe link",
  confirmation: "Confirmation link",
  links: "Links & buttons",
  variables: "Personalization fallbacks",
  images: "Images & alt text",
  text: "Plain-text version",
  size: "Email size",
  body: "Email content",
};
export type Finding = {
  code: string;
  check: keyof typeof checkNames;
  severity: "block" | "warning" | "info";
  message: string;
  blockId: Id | null;
  field?: string;
};
export const gmailLimit = 102400;
export function emailSize(bytes: number) {
  return {
    bytes,
    limit: gmailLimit,
    remaining: gmailLimit - bytes,
    code:
      bytes >= gmailLimit ? "CLIP_LIKELY" : bytes >= 90000 ? "CLIP_NEAR" : null,
  };
}
export function summarizeChecks(findings: Finding[], kind: Context["kind"]) {
  const errors = findings.filter((f) => f.severity === "block");
  const suggestions = findings.filter((f) => f.severity === "warning");
  const passed = (Object.keys(checkNames) as Finding["check"][]).filter(
    (key) =>
      (key !== "unsubscribe" || kind === "campaign") &&
      (key !== "confirmation" || kind === "doubleOptIn") &&
      !findings.some((f) => f.check === key && f.severity !== "info"),
  );
  return { errors, suggestions, passed };
}
export function inspectHtml(html: string, action?: string) {
  let hasAction = false,
    unsafeDestination = false,
    readable = false,
    anchor = false;
  const links: string[] = [];
  const images: { alt?: string; src?: string; linked: boolean }[] = [];
  const hidden: boolean[] = [];
  let inLink = false;
  const parser = new Parser({
    onattribute(name, value) {
      // Inspect decoded values, including numeric entities and browser-ignored
      // whitespace, even on static attributes that needed no substitution.
      if (
        ["href", "src", "xlink:href"].includes(name) &&
        /^(?:javascript|vbscript|data):/i.test(
          value.trimStart().replace(/[\t\r\n]/g, ""),
        )
      )
        unsafeDestination = true;
    },
    onopentag(name, a) {
      hidden.push(
        !!hidden[hidden.length - 1] ||
          ["style", "script", "head", "template", "title"].includes(name) ||
          a.hidden !== undefined ||
          a["data-usesend-preview"] !== undefined ||
          /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:;|$)|mso-hide\s*:\s*all)/i.test(
            a.style ?? "",
          ),
      );
      if (name === "a") {
        inLink = true;
        const href = a.href ?? "";
        if (a.href !== undefined) links.push(href);
        anchor = action
          ? href === action
          : /^\{\{\s*(?:usesend|unsend)_unsubscribe_url\s*\}\}$/i.test(href);
      }
      if (name === "img") {
        images.push({ alt: a.alt, src: a.src, linked: inLink });
        if (a.src && !hidden[hidden.length - 1]) {
          readable = true;
          if (anchor && safeUrl(a.src, true)) hasAction = true;
        }
      }
    },
    ontext(s) {
      if (
        hidden[hidden.length - 1] ||
        !s.replace(/[\u200b-\u200f]/g, "").trim()
      )
        return;
      readable = true;
      if (anchor) hasAction = true;
    },
    onclosetag(name) {
      hidden.pop();
      if (name === "a") {
        anchor = false;
        inLink = false;
      }
    },
  });
  parser.end(html);
  return { hasAction, unsafeDestination, readable, links, images };
}

export function createChecks(ctx: Context) {
  const findings: Finding[] = [];
  let overflow = false;
  const destinations: { blockId: Id | null; href: string }[] = [];
  const allowed = new Set(
    [...ctx.allowedKeys, "email", "firstName", "lastName"].map(contactKey),
  );
  function add(
    check: Finding["check"],
    code: string,
    message: string,
    blockId: Id | null = null,
    severity: Finding["severity"] = "block",
    field?: string,
  ) {
    const finding = { check, code, message, blockId, severity, field };
    if (findings.length < 100) findings.push(finding);
    else {
      overflow = true;
      if (severity === "block" && !findings.some((f) => f.code === code)) {
        const index = findings.findIndex(
          (f) =>
            f.severity !== "block" ||
            findings.some((other) => other !== f && other.code === f.code),
        );
        if (index >= 0) findings[index] = finding;
      }
    }
  }
  function variables(s: string, id: Id | null = null, field = "body") {
    for (const { key, fallback } of extractVariables(s)) {
      if (
        ctx.kind !== "template" &&
        (unsubscribeKey(contactKey(key)) || confirmationKey(contactKey(key)))
      ) {
        if (field !== "body")
          add(
            "inbox",
            "ACTION_IN_HEADER",
            "Move the action link into the email body.",
            id,
            "block",
            field,
          );
        continue;
      }
      if (ctx.kind === "campaign" && !allowed.has(contactKey(key)))
        add(
          "variables",
          "UNKNOWN_VARIABLE",
          "Check that this field is available for your audience.",
          id,
          "warning",
          field,
        );
      if (!fallback)
        add(
          "variables",
          "NO_FALLBACK",
          "Add a fallback for recipients missing this value.",
          id,
          "warning",
          field,
        );
    }
  }
  function link(href: string, id: Id | null, webOnly = false, image = false) {
    // A template can pin a full destination or a component of a safe URL.
    // Never make a dangerous scheme clickable just because it contains a token.
    const placeholder =
      ctx.purpose === "cache" &&
      href.includes("{{") &&
      (/^\{\{[^{}]+\}\}$/.test(href) ||
        safeUrl(href.replace(/\{\{[^{}]+\}\}/g, "value"), webOnly));
    if (!safeUrl(href, webOnly) && !placeholder) {
      add(
        image ? "images" : "links",
        image
          ? "IMAGE_UNHOSTED"
          : !href
            ? "URL_MISSING"
            : href.includes("{{")
              ? "URL_UNRESOLVED"
              : "URL_INVALID",
        image
          ? "Use a hosted image URL."
          : "Add a valid destination for this link.",
        id,
      );
      return undefined;
    }
    if (!image) destinations.push({ blockId: id, href });
    return href;
  }
  function alt(
    value: string | null | undefined,
    linked: boolean,
    id: Id | null,
  ) {
    if (value === "" && !linked)
      add("images", "DECORATIVE_IMAGE", "Decorative image.", id, "info");
    else if (!value?.trim() || /^image$/i.test(value))
      add(
        "images",
        linked && value === "" ? "ALT_EMPTY" : "ALT_MISSING",
        "Add descriptive alt text.",
        id,
        "warning",
        "alt",
      );
  }
  function finish(
    data: {
      html: string;
      text: string;
      subject: string;
      previewText: string | null;
      byteSize: number;
    },
    profile: "visual" | "classic" | "html",
  ) {
    const { html, text, subject, previewText, byteSize } = data;
    const action =
      ctx.kind === "campaign" ? ctx.actions.unsubscribe : ctx.actions.confirm;
    const inspection = inspectHtml(html, action);
    if (!subject.trim())
      add(
        "inbox",
        "SUBJECT_REQUIRED",
        "Add a subject.",
        null,
        "block",
        "subject",
      );
    if (/[\r\n\0]/.test(subject))
      add(
        "inbox",
        "HEADER_INVALID",
        "Remove control characters from the subject.",
      );
    if (!previewText?.trim() && ctx.kind === "campaign")
      add(
        "inbox",
        "PREVIEW_MISSING",
        "Add a short inbox preview.",
        null,
        "warning",
        "previewText",
      );
    if ((previewText?.length ?? 0) > 150)
      add(
        "inbox",
        "PREVIEW_LONG",
        "Keep preview text under 150 characters.",
        null,
        "warning",
        "previewText",
      );
    variables(ctx.subject, null, "subject");
    variables(ctx.previewText ?? "", null, "previewText");
    if (!inspection.readable)
      add("body", "EMPTY_BODY", "Add content to this email.");
    if (!text.trim())
      add(
        "text",
        "TEXT_EMPTY",
        "Add readable copy for plain-text readers.",
        null,
        "warning",
      );
    if (profile !== "visual") {
      if (profile === "html" && inspection.unsafeDestination)
        add(
          "links",
          "URL_INVALID",
          "Remove unsafe link or image destinations.",
        );
      for (const href of inspection.links) {
        if (profile === "html" && href.startsWith("#")) continue;
        link(href, null);
      }
      for (const image of inspection.images) {
        alt(image.alt, image.linked, null);
        if (profile === "html" && /^cid:\S+$/i.test(image.src ?? "")) continue;
        link(image.src ?? "", null, true, true);
      }
    }
    const compactText = text.replace(/\s/g, "");
    const survives =
      inspection.hasAction &&
      (action ? compactText.includes(action) : ctx.purpose === "cache");
    if (!survives && ctx.kind === "campaign")
      add(
        "unsubscribe",
        "UNSUBSCRIBE_REQUIRED",
        "Add a visible unsubscribe link.",
      );
    if (!survives && ctx.kind === "doubleOptIn")
      add(
        "confirmation",
        "CONFIRM_REQUIRED",
        "Add a visible confirmation link.",
      );
    if (
      !ctx.explicitText &&
      destinations.some((d) => !compactText.includes(d.href))
    )
      add(
        "text",
        "TEXT_LINK_MISSING",
        "Check that all links appear in plain text.",
        null,
        "warning",
      );
    const size = emailSize(byteSize);
    if (size.code)
      add(
        "size",
        size.code,
        "Gmail may clip this email. Consider shortening it.",
        null,
        "warning",
        "size",
      );
    return {
      findings,
      overflow,
      destinations,
      size,
      ...summarizeChecks(findings, ctx.kind),
    };
  }
  return { add, variables, link, alt, finish };
}
export type Checks = ReturnType<typeof createChecks>;
