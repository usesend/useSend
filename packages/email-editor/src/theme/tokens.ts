import type { BrandTheme } from "./schema";

export const fonts = {
  inter: "Inter,Arial,Helvetica,sans-serif",
  system: "Arial,Helvetica,sans-serif",
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'Consolas,"Courier New",monospace',
};
export const typography = {
  headings: [
    { fontSize: 36, lineHeight: "40px", fontWeight: 800 },
    { fontSize: 30, lineHeight: "36px", fontWeight: 700 },
    { fontSize: 24, lineHeight: "38px", fontWeight: 600 },
  ],
  footer: { fontSize: 13, lineHeight: "20px" },
  gap: 20,
  headingGap: 12,
  imageGap: 32,
  itemGap: 8,
  mobileGutter: 16,
};
function freeze(theme: BrandTheme) {
  for (const value of Object.values(theme))
    if (value && typeof value === "object") Object.freeze(value);
  return Object.freeze(theme);
}
export const defaultTheme = freeze({
  version: 1,
  layout: "styled",
  colors: {
    canvas: "#f4f5f7",
    card: "#ffffff",
    text: "#374151",
    heading: "#111827",
    muted: "#526075",
    link: "#1d4ed8",
    rule: "#e5e7eb",
    accent: "#000000",
    codeBackground: "#f3f4f6",
    codeText: "#111827",
  },
  dark: null,
  logo: { light: null, dark: null, width: 120, alt: "" },
  font: { body: "inter", heading: "inter", size: 15, lineHeight: 1.6 },
  card: { width: 600, paddingX: 24, paddingY: 24, radius: 0 },
  button: {
    alignment: "left",
    buttonColor: Object.freeze({ token: "brand" } as const),
    textColor: "#ffffff",
    paddingX: 34,
    paddingY: 12,
    borderWidth: 1,
    borderColor: Object.freeze({ token: "brand" } as const),
    borderRadius: 4,
  },
  footer: {
    company: "",
    address: "",
    reason: "You signed up for updates.",
    unsubscribeLabel: "Unsubscribe",
  },
});
export const classicTheme = freeze({
  ...defaultTheme,
  card: { ...defaultTheme.card, paddingX: 8, paddingY: 8 },
  colors: {
    ...defaultTheme.colors,
    canvas: "#ffffff",
    muted: "#64748b",
    link: "#3b82f6",
    rule: "#eaeaea",
  },
});
export const ratioWeights = {
  "50/50": [1, 1],
  "33/67": [1, 2],
  "67/33": [2, 1],
  "33/33/33": [1, 1, 1],
};
export function columnWidths(
  ratio: keyof typeof ratioWeights,
  available: number,
  gap: number,
) {
  const weights = ratioWeights[ratio];
  let remaining = available - gap * (weights.length - 1);
  const unit = remaining / weights.reduce((a, b) => a + b, 0);
  return weights.map((weight, i) => {
    const width =
      i === weights.length - 1 ? remaining : Math.floor(weight * unit);
    remaining -= width;
    return width;
  });
}
