export type Variable = {
  key: string;
  fallback?: string;
  raw: string;
  start: number;
  end: number;
};
export function* extractVariables(input: string): Generator<Variable> {
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf("{{", cursor);
    if (start < 0) return;
    const close = input.indexOf("}}", start + 2);
    if (close < 0) return;
    cursor = close + 2;
    const expression = input.slice(start + 2, close).trim();
    const delimiter = /,\s*fallback\s*=/i.exec(expression);
    const key = expression.slice(0, delimiter?.index).trim();
    if (key)
      yield {
        key,
        raw: input.slice(start, cursor),
        start,
        end: cursor,
        fallback: delimiter
          ? expression.slice(delimiter.index + delimiter[0].length).trim()
          : undefined,
      };
  }
}
export const maxRenderedBytes = 4 * 1024 * 1024;
export function replaceTokens(
  input: string,
  resolve: (token: Variable) => string,
) {
  let cursor = 0,
    result = "";
  for (const token of extractVariables(input)) {
    const value = resolve(token);
    if (result.length + token.start - cursor + value.length > maxRenderedBytes)
      throw Error("Expansion limit exceeded");
    result += input.slice(cursor, token.start) + value;
    cursor = token.end;
  }
  return result + input.slice(cursor);
}
export const unsubscribeKey = (key: string) =>
  /^(?:usesend|unsend)_unsubscribe_url$/i.test(key);
export const confirmationKey = (key: string) => /^doubleoptinurl$/i.test(key);
export const contactKey = (key: string) =>
  key.replace(/^contact\./i, "").toLowerCase();
export type Context = {
  kind: "campaign" | "template" | "doubleOptIn";
  purpose: "cache" | "preview" | "test" | "preflight" | "delivery";
  subject: string;
  previewText: string | null;
  values: ReadonlyMap<string, string | null>;
  allowedKeys: readonly string[];
  actions: { unsubscribe?: string; confirm?: string };
  explicitText?: string;
};
export function bindings(ctx: Context, classic = false) {
  const transactional = ctx.kind === "template";
  const keyFor = (key: string) => (transactional ? key : contactKey(key));
  const allowed = new Set(
    [...ctx.allowedKeys, "firstName", "lastName", "email"].map(keyFor),
  );
  const values = new Map<string, string | null>();
  // Check the template without inventing replacements for missing data on
  // an actual contact. The real delivery is validated independently.
  const sample =
    ctx.kind === "campaign" &&
    ctx.values.size === 0 &&
    (ctx.purpose === "preflight" || ctx.purpose === "preview");
  for (const [key, value] of ctx.values)
    if (transactional || allowed.has(keyFor(key)))
      values.set(keyFor(key), value);
  const action = (key: string) =>
    ctx.kind === "campaign" && unsubscribeKey(contactKey(key))
      ? ctx.actions.unsubscribe
      : ctx.kind === "doubleOptIn" && confirmationKey(contactKey(key))
        ? ctx.actions.confirm
        : undefined;
  const protectedKey = (key: string) =>
    !transactional &&
    (unsubscribeKey(contactKey(key)) || confirmationKey(contactKey(key)));
  let remaining = maxRenderedBytes;
  function value(
    key: string,
    fallback?: string | null,
    raw = `{{${key}${fallback != null ? `,fallback=${fallback}` : ""}}}`,
    wholeDestination = false,
  ) {
    if (ctx.purpose === "cache") return raw;
    const normalized = keyFor(key);
    const exact = transactional ? raw.slice(2, -2) : normalized;
    const stored = values.has(exact)
      ? values.get(exact)
      : values.get(normalized);
    const example =
      sample && allowed.has(normalized)
        ? wholeDestination
          ? "https://example.invalid/"
          : normalized === "email"
            ? "reader@example.invalid"
            : "Reader"
        : undefined;
    const resolved = protectedKey(key)
      ? (action(key) ?? "")
      : stored ||
        (fallback ??
          example ??
          (classic && !values.has(normalized) ? raw : ""));
    remaining -= resolved.length;
    if (remaining < 0) throw Error("Expansion limit exceeded");
    return resolved;
  }
  const replace = (s: string) =>
    replaceTokens(s, (t) => value(t.key, t.fallback, t.raw));
  function destination(s: string) {
    if (ctx.purpose === "cache") return s;
    if (ctx.kind === "doubleOptIn" && confirmationKey(s))
      return action(s) ?? "";
    if (transactional && values.has(s)) return value(s);
    return replaceTokens(s, (t) => {
      const replacement = value(t.key, t.fallback, t.raw, t.raw === s);
      if (t.raw === s) return replacement;
      if (!replacement || replacement === t.raw || protectedKey(t.key))
        return t.raw;
      return encodeURIComponent(replacement);
    });
  }
  return { value, replace, destination, protectedKey, action };
}
export type Bindings = ReturnType<typeof bindings>;
export function safeUrl(value: string, webOnly = false) {
  if (
    !value ||
    value.length > 4096 ||
    value.includes("{{") ||
    /[\s\\\p{Cc}]/u.test(value)
  )
    return false;
  if (!webOnly && /^(?:mailto|tel):[^/?#]+/i.test(value)) return true;
  if (!/^https?:\/\/[^/]/i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password && !!parsed.hostname;
  } catch {
    return false;
  }
}
