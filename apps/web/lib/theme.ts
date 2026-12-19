/**
 * The person's light or dark choice (Spec 10, R10.6 to R10.8). Stored in a cookie so the root
 * layout renders the chosen theme on the server and the first paint never flashes the other one.
 * No cookie, or a value this code does not know, means dark.
 */
export const THEME_COOKIE = 'tessera-theme';
export const THEMES = ['dark', 'light'] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = 'dark';
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export function parseTheme(value: string | null | undefined): Theme {
  return value === 'light' || value === 'dark' ? value : DEFAULT_THEME;
}

export function otherTheme(theme: Theme): Theme {
  return theme === 'dark' ? 'light' : 'dark';
}

/** The `document.cookie` assignment that remembers `theme` for a year on the current host. */
export function themeCookie(theme: Theme): string {
  return `${THEME_COOKIE}=${theme}; Max-Age=${ONE_YEAR_SECONDS}; Path=/; SameSite=Lax`;
}

/** The switch's label names the theme it switches to (R10.6). */
export function switchLabel(current: Theme): string {
  return current === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
}
