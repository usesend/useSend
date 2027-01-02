import type { TeamTheme, EmailTheme, Paint } from "./schema";
import { defaultTheme } from "./tokens";

export function resolveTheme(
  base: TeamTheme = defaultTheme,
  email: EmailTheme = {},
  block: EmailTheme = {},
) {
  const merge = (theme: TeamTheme, change: EmailTheme): TeamTheme => ({
    ...theme,
    ...change,
    colors: { ...theme.colors, ...change.colors },
    font: { ...theme.font, ...change.font },
    card: { ...theme.card, ...change.card },
    button: { ...theme.button, ...change.button },
    logo: { ...theme.logo, ...change.logo },
    footer: { ...theme.footer, ...change.footer },
  });
  const theme = merge(merge(base, email), block);
  const tokens = {
    ...theme.colors,
    brand: theme.colors.accent,
    body: theme.colors.text,
  };
  const paint = (value: Paint) =>
    typeof value === "string" ? value : tokens[value.token];
  return { ...theme, tokens, paint };
}
