import { nanoid } from "nanoid";
import { byteLength } from "./document/schema";
import {
  type ReadableSource,
  isLegacyDocument,
  validateForSave,
} from "./document/validate";
import {
  type Context,
  bindings,
  contactKey,
  maxRenderedBytes,
  replaceTokens,
  confirmationKey,
  unsubscribeKey,
} from "./document/variables";
import { createChecks, type Finding } from "./render/checks";
import { LegacyRenderer } from "./render/legacy";
import { renderRaw } from "./render/raw";
import { renderVisual } from "./render/visual";

export type { Context, ReadableSource };
export type RenderTools = {
  addPreview: (html: string, preview?: string) => string;
  toText: (html: string) => string;
};
function failure(code: string, message: string) {
  const issues: Finding[] = [
    { code, message, check: "body", severity: "block", blockId: null },
  ];
  return { ok: false as const, issues };
}
function legacyOptions(ctx: Context) {
  if (ctx.purpose === "cache") return {};
  const values = new Map<string, string | null>();
  const keyFor = ctx.kind === "campaign" ? contactKey : (s: string) => s;
  for (const [key, value] of ctx.values) values.set(keyFor(key), value);
  let remaining = maxRenderedBytes;
  function limited(value: string | null | undefined) {
    remaining -= value?.length ?? 0;
    if (remaining < 0) throw Error("Expansion limit exceeded");
    return value;
  }
  const action = (key: string) => {
    if (ctx.kind === "campaign" && unsubscribeKey(contactKey(key)))
      return ctx.actions.unsubscribe;
    if (ctx.kind === "doubleOptIn" && confirmationKey(key))
      return ctx.actions.confirm;
  };
  const resolve = (key: string) =>
    limited(action(key) ?? values.get(keyFor(key)));
  return {
    shouldReplaceVariableValues: true,
    resolve,
    resolveActions: (s: string) =>
      replaceTokens(s, (t) => limited(action(t.key)) ?? t.raw),
    resolveLink: (s: string) =>
      replaceTokens(s, (t) => resolve(t.key) || t.raw),
  };
}
export async function renderEmailDocument(
  input: ReadableSource,
  context: Context,
  tools: RenderTools,
) {
  try {
    let source: ReadableSource;
    if (input?.sourceKind === undefined && isLegacyDocument(input))
      source = input;
    else {
      const parsed = validateForSave(input, context.kind);
      if (!parsed.success)
        return failure("INVALID_DOCUMENT", "Check the email structure.");
      source = parsed.data;
    }
    const profile =
      source.sourceKind === "html"
        ? "html"
        : source.rendererVersion === 2
          ? "visual"
          : "classic";
    const cache = context.purpose === "cache";
    const review = ["preview", "test", "preflight"].includes(context.purpose);
    const sentinel = review
      ? `https://preview.invalid/${nanoid().replaceAll("-", "_")}`
      : "";
    const ctx = review
      ? { ...context, actions: { unsubscribe: sentinel, confirm: sentinel } }
      : context;
    const checks = createChecks(ctx);
    const b = bindings(ctx, profile !== "visual");
    const subject = b.replace(ctx.subject);
    const previewText =
      ctx.previewText === null
        ? null
        : b.replace(ctx.previewText).replace(/[\r\n]+/g, " ");
    let html: string;
    if (source.sourceKind === "html") {
      checks.variables(source.html);
      html = renderRaw(source.html, cache ? undefined : b);
    } else if (source.sourceKind === "visual" && source.rendererVersion === 2) {
      html = await renderVisual(source, b, checks);
    } else {
      html = await new LegacyRenderer(source, legacyOptions(ctx)).render();
    }
    if (!cache && ctx.kind === "campaign")
      html = tools.addPreview(html, previewText ?? undefined);
    if (byteLength(html) > maxRenderedBytes)
      return failure("LIMIT_EXCEEDED", "Reduce the size of this email.");
    const text = ctx.explicitText ?? tools.toText(html);
    const inert = review && ctx.purpose !== "preflight";
    const outputHtml = inert ? html.replaceAll(sentinel, "#") : html;
    const data = {
      html,
      text,
      subject,
      previewText,
      byteSize: byteLength(outputHtml),
    };
    const summary = checks.finish(data, profile);
    if (inert) {
      data.html = outputHtml;
      data.text = text.replaceAll(sentinel, "#");
      data.subject = subject.replaceAll(sentinel, "#");
      data.previewText = previewText?.replaceAll(sentinel, "#") ?? null;
      for (const destination of summary.destinations)
        if (destination.href === sentinel) destination.href = "#";
    }
    return {
      ok: true as const,
      value: {
        ...data,
        checks: summary,
        preflight: summary.findings,
        warnings: summary.suggestions,
        destinations: summary.destinations,
      },
    };
  } catch {
    return failure("RENDER_FAILED", "This email could not be rendered.");
  }
}
