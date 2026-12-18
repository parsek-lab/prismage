/** Locales the UI ships translations for. English is the source locale. */
export const SUPPORTED_LOCALES = ['en', 'it'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: SupportedLocale = 'en';
