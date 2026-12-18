import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LOCALES } from 'shared';
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';
import { isLocale, useLanguage } from './use-language';

/** Glyph shared by every locale: flags misrepresent languages, so a language glyph is used. */
export const LANGUAGE_ICON = Languages;

export function LanguageRadioGroup() {
  const { t } = useTranslation('common');
  const { locale, setLocale } = useLanguage();
  return (
    <DropdownMenuRadioGroup
      value={locale}
      onValueChange={(value) => isLocale(value) && setLocale(value)}
    >
      {SUPPORTED_LOCALES.map((value) => (
        <DropdownMenuRadioItem key={value} value={value}>
          {t(`language.${value}`)}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}
