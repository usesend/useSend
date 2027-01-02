import { z } from "zod";

export const color = z
  .string()
  .max(64)
  .transform((value, ctx) => {
    if (/^#[\da-f]{3}$/i.test(value))
      return value.toLowerCase().replace(/[\da-f]/g, (x) => x + x);
    if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return value.toLowerCase();
    const rgb =
      /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0?\.\d+|[01]))?\s*\)$/i.exec(
        value,
      );
    if (rgb) {
      const bytes = rgb.slice(1, 4).map(Number);
      if (rgb[4]) bytes.push(Math.round(255 * Number(rgb[4])));
      if (bytes.every((x) => x <= 255))
        return "#" + bytes.map((x) => x.toString(16).padStart(2, "0")).join("");
    }
    ctx.addIssue({ code: "custom", message: "Invalid color" });
    return z.NEVER;
  });
export const token = z.enum([
  "brand",
  "heading",
  "body",
  "muted",
  "card",
  "canvas",
]);
export const paint = z.union([color, z.object({ token }).strict()]);
export const alignment = z.enum(["left", "center", "right"]);
export const pixels = (min: number, max: number) =>
  z.preprocess(
    (value) =>
      typeof value === "string" &&
      value.length <= 16 &&
      /^\d+(\.\d+)?(px)?$/.test(value)
        ? parseFloat(value)
        : value,
    z.number().finite().min(min).max(max),
  );
const font = z.enum(["inter", "system", "serif", "mono"]);
const colors = z
  .object({
    canvas: color,
    card: color,
    text: color,
    heading: color,
    muted: color,
    link: color,
    rule: color,
    accent: color,
    codeBackground: color,
    codeText: color,
  })
  .strict();
const logo = z
  .object({
    light: z.string().max(2048).nullable(),
    dark: z.string().max(2048).nullable(),
    alt: z.string().max(200),
    width: pixels(16, 320),
  })
  .strict();
const fonts = z
  .object({
    body: font,
    heading: font,
    size: pixels(12, 22),
    lineHeight: z.number().min(1.2).max(2),
  })
  .strict();
const padding = pixels(0, 64);
const card = z
  .object({
    width: pixels(480, 720),
    paddingX: padding,
    paddingY: padding,
    radius: pixels(0, 32),
  })
  .strict();
export const button = z
  .object({
    alignment,
    buttonColor: paint,
    textColor: paint,
    paddingX: padding,
    paddingY: padding,
    borderWidth: pixels(0, 12),
    borderColor: paint,
    borderRadius: pixels(0, 100),
  })
  .strict();
const footer = z
  .object({
    company: z.string().max(200),
    address: z.string().max(500),
    reason: z.string().max(500),
    unsubscribeLabel: z.string().max(100),
  })
  .strict();
const layout = z.enum(["styled", "plain"]);
export const brandThemeSchema = z
  .object({
    version: z.literal(1),
    layout,
    logo,
    colors,
    dark: colors.nullable(),
    font: fonts,
    card,
    button,
    footer,
  })
  .strict();
export const themeOverridesSchema = z
  .object({
    layout,
    logo: logo.partial(),
    colors: colors.partial(),
    dark: colors.nullable(),
    font: fonts.partial(),
    card: card.partial(),
    button: button.partial(),
    footer: footer.partial(),
  })
  .partial()
  .strict();
export type BrandTheme = z.infer<typeof brandThemeSchema>;
export type TeamTheme = BrandTheme;
export type EmailTheme = z.infer<typeof themeOverridesSchema>;
export type ThemeOverrides = EmailTheme;
export type Paint = z.infer<typeof paint>;
