import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DEFAULT_LOCALE, meSchema, SUPPORTED_LOCALES, type SupportedLocale } from 'shared';
import { toast } from 'sonner';
import { useMe } from '@/features/auth/use-me';
import i18n from '@/i18n';
import { api } from '@/lib/api';

export function isLocale(value: unknown): value is SupportedLocale {
  return SUPPORTED_LOCALES.some((locale) => locale === value);
}

/** Applies the signed-in user's locale to the UI; guests and unknown values use the default. */
export function useLanguageSync(): void {
  const me = useMe();
  const stored = me.data?.locale;
  const known = !me.isPending;
  useEffect(() => {
    if (!known) return;
    const next = isLocale(stored) ? stored : DEFAULT_LOCALE;
    if (i18n.language !== next) void i18n.changeLanguage(next);
  }, [known, stored]);
}

export function useLanguage() {
  const { t } = useTranslation('common');
  const client = useQueryClient();
  const current = isLocale(i18n.resolvedLanguage) ? i18n.resolvedLanguage : DEFAULT_LOCALE;

  const setLocale = useCallback(
    (next: SupportedLocale) => {
      if (next === current) return;
      void i18n.changeLanguage(next);
      void (async () => {
        try {
          client.setQueryData(
            ['me'],
            meSchema.parse(
              await api('/users/me', { method: 'PATCH', body: JSON.stringify({ locale: next }) }),
            ),
          );
        } catch {
          void i18n.changeLanguage(current);
          toast.error(t('language.saveFailed', { lng: current }));
        }
      })();
    },
    [client, current, t],
  );

  return { locale: current, setLocale };
}
