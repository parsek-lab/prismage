import { THEME_SETTINGS, type ThemeSetting } from 'shared';

/** Persisted per browser as a cache of the user profile value. */
export const THEME_STORAGE_KEY = 'prismage-theme';

/**
 * `system` resolves to light only when the OS prefers light. Dark is the
 * fallback for a dark preference, no preference and a missing `matchMedia`.
 */
export const LIGHT_PREFERENCE_QUERY = '(prefers-color-scheme: light)';

export const THEMES = THEME_SETTINGS;

export type Theme = ThemeSetting;
export type ResolvedTheme = 'light' | 'dark';

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** A missing, invalid or unreadable value resolves to `system`. */
export function readStoredTheme(read: () => string | null): Theme {
  try {
    const value = read();
    return isTheme(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

/** `sgajo` is a dark-type theme: it resolves to `dark` and adds `data-theme` on top. */
export function resolveTheme(theme: Theme, systemPrefersLight: boolean): ResolvedTheme {
  if (theme === 'light') return 'light';
  if (theme === 'dark' || theme === 'sgajo') return 'dark';
  return systemPrefersLight ? 'light' : 'dark';
}

/**
 * Toggles the shadcn `dark` class and keeps `color-scheme` in sync. Themes that
 * override the dark tokens (`sgajo`) also set `data-theme`.
 */
export function applyTheme(resolved: ResolvedTheme, root: HTMLElement, theme?: Theme): void {
  root.classList.toggle('dark', resolved === 'dark');
  if (theme === 'sgajo') root.dataset.theme = 'sgajo';
  else delete root.dataset.theme;
  root.style.colorScheme = resolved;
}
