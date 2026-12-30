/** The look a person picked, kept in a cookie so the page arrives already in it. */
export const THEME_COOKIE = "markie_theme";
export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

/** Dark is the default; anything unrecognised falls back to it. */
export function readTheme(value: string | undefined): Theme {
  return THEMES.find((t) => t === value) ?? "dark";
}
