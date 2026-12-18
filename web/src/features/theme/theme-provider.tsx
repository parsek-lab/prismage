import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { meSchema } from 'shared';
import { toast } from 'sonner';
import { useMe } from '@/features/auth/use-me';
import { api } from '@/lib/api';
import { ThemeContext, type ThemeContextValue } from './theme-context';
import {
  applyTheme,
  LIGHT_PREFERENCE_QUERY,
  readStoredTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  type Theme,
} from './theme';

/** The cache only covers the first paint; the user profile is the source of truth. */
function readCachedTheme(): Theme {
  return readStoredTheme(() => window.localStorage.getItem(THEME_STORAGE_KEY));
}

function writeCachedTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage unavailable (private mode): the profile still holds the choice.
  }
}

function systemPrefersLight(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(LIGHT_PREFERENCE_QUERY).matches === true;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common');
  const client = useQueryClient();
  const me = useMe();
  const [cached, setCached] = useState<Theme>(readCachedTheme);
  const [pending, setPending] = useState<Theme | null>(null);
  const [prefersLight, setPrefersLight] = useState(systemPrefersLight);

  const serverTheme = me.data?.theme;
  // The server value wins as soon as it is known; the cache covers `/login` and
  // the moment before the profile loads.
  const theme = pending ?? serverTheme ?? cached;

  // Follow live OS preference changes; they only affect the `system` setting.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(LIGHT_PREFERENCE_QUERY);
    const update = (event: MediaQueryListEvent) => setPrefersLight(event.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  // Keep the cache aligned with the profile so the next first paint matches.
  useEffect(() => {
    if (serverTheme) writeCachedTheme(serverTheme);
  }, [serverTheme]);

  const resolvedTheme = resolveTheme(theme, prefersLight);

  useEffect(() => {
    applyTheme(resolvedTheme, document.documentElement, theme);
  }, [resolvedTheme, theme]);

  const setTheme = useCallback(
    (next: Theme) => {
      // No profile yet (anonymous or /login): only the local cache can hold it.
      if (!serverTheme) {
        setCached(next);
        writeCachedTheme(next);
        return;
      }
      setPending(next);
      void (async () => {
        try {
          const updated = meSchema.parse(
            await api('/users/me', { method: 'PATCH', body: JSON.stringify({ theme: next }) }),
          );
          client.setQueryData(['me'], updated);
          writeCachedTheme(next);
        } catch {
          // Reverting happens through `pending`; the profile value is unchanged.
          toast.error(t('theme.saveFailed'));
        } finally {
          setPending(null);
        }
      })();
    },
    [client, serverTheme, t],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
